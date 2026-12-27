// SQLite layer on node:sqlite (built in, Node 22+). Zero external deps.
//
// - core.db: migrations run at startup from migrations/*.sql, tracked in a
//   `migrations` table.
// - per-project DBs: lazily opened at data/projects/<slug>.db, idle handles
//   closed after IDLE_MS so 50 quiet projects cost near zero.
// - every DB gets WAL + synchronous=NORMAL.
// - every query is timed; anything over SLOW_QUERY_MS is recorded into
//   slow_queries (core.db) so the admin UI can show it.

import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync, mkdirSync, existsSync, unlinkSync } from 'node:fs';
import path from 'node:path';

const SLOW_QUERY_MS = 10;
const IDLE_MS = 5 * 60 * 1000;

function applyPragmas(db) {
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA foreign_keys = ON');
}

// Wraps a DatabaseSync so every .run/.get/.all call is timed and slow
// queries are logged. `onSlowQuery(sql, ms)` is called for slow ones;
// the caller (core db bootstrap) wires this to insert into slow_queries.
function instrument(db, dbName, onSlowQuery, onActivity?) {
  // Marks the handle as generation-tracked: gen-keyed caches (content.ts,
  // server.ts) only engage when writes are guaranteed to bump db.gen.
  db.gen = 0;
  const rawPrepare = db.prepare.bind(db);
  // Statements are memoized per SQL text: the hot API path re-prepared the
  // same handful of queries on every request. Bounded so dynamic SQL cannot
  // grow it without limit.
  const cache = new Map();
  db.prepare = (sql) => {
    const hit = cache.get(sql);
    if (hit) return hit;
    const stmt = rawPrepare(sql);
    if (cache.size < 256) cache.set(sql, stmt);
    // Content generation: bumps on any write that can change API output, so the
    // response cache in server.ts drops itself. Decided once per statement.
    // projects and api_keys are included so the gen-keyed project-row and
    // API-key caches drop on create/rename/delete/revoke.
    const touchesContent = /\b(entries|collections|meta|projects|api_keys)\b/i.test(sql);
    for (const method of ['run', 'get', 'all']) {
      const raw = stmt[method].bind(stmt);
      stmt[method] = (...args) => {
        const start = performance.now();
        const result = raw(...args);
        if (onActivity) onActivity();
        if (touchesContent && method === 'run') db.gen = (db.gen ?? 0) + 1;
        const ms = performance.now() - start;
        if (ms > SLOW_QUERY_MS && onSlowQuery) {
          onSlowQuery(dbName, sql, ms);
        }
        return result;
      };
    }
    return stmt;
  };
  return db;
}

export function openCoreDb(dataDir, migrationsDir) {
  mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'core.db');
  const db = new DatabaseSync(dbPath);
  applyPragmas(db);
  runMigrations(db, migrationsDir);

  return instrument(db, 'core', (dbName, sql, ms) => recordSlowQuery(db, dbName, sql, ms));
}

// Best effort: never lets slow-query logging break the request path. Every
// 100th row also drops rows older than 30 days, so the log cannot grow forever.
export function recordSlowQuery(coreDb, dbName, sql, ms) {
  try {
    const { lastInsertRowid } = coreDb.prepare('INSERT INTO slow_queries (db, sql, duration_ms) VALUES (?, ?, ?)').run(dbName, sql, ms);
    if (Number(lastInsertRowid) % 100 === 0) coreDb.prepare("DELETE FROM slow_queries WHERE created_at < datetime('now', '-30 days')").run();
  } catch {}
}

// Grouped for the settings page, most total time first.
export function listSlowQueries(coreDb, limit = 20) {
  return coreDb
    .prepare(
      `SELECT db, sql, COUNT(*) AS n, avg(duration_ms) AS avg_ms, max(duration_ms) AS max_ms, max(created_at) AS last_at
       FROM slow_queries WHERE created_at >= datetime('now', '-30 days')
       GROUP BY db, sql ORDER BY sum(duration_ms) DESC LIMIT ?`,
    )
    .all(limit);
}

// Deletes and revision pruning leave free pages that SQLite never gives back.
// Rewrites the file once a quarter of it (and at least 8 MB) is empty.
// Blocking, so only called when a project has been idle.
export function compactIfBloated(db, minFreePages = 2048) {
  const free = db.prepare('PRAGMA freelist_count').get().freelist_count;
  const pages = db.prepare('PRAGMA page_count').get().page_count;
  if (free < minFreePages || free < pages / 4) return false;
  db.exec('VACUUM');
  return true;
}

function runMigrations(db, migrationsDir) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS migrations (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const applied = new Set(db.prepare('SELECT name FROM migrations').all().map((r) => r.name));

  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = readFileSync(path.join(migrationsDir, file), 'utf8');
    db.exec('BEGIN');
    try {
      db.exec(sql);
      db.prepare('INSERT INTO migrations (name) VALUES (?)').run(file);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw new Error(`Migration ${file} failed: ${err.message}`);
    }
  }
}

// ---- Per-project DB manager --------------------------------------------
//
// Lazily opens data/projects/<slug>.db on first use, keeps a handle per
// slug, and closes handles untouched for IDLE_MS.

export class ProjectDbManager {
  projectsDir: string;
  handles: Map<string, { db: any; lastUsed: number }>;
  onSlowQuery: any;
  migrationsDir: string | undefined;
  timer: any;
  // Runs before a handle closes (idle, delete, shutdown) so write-behind state can flush.
  beforeClose: ((slug: string) => void) | undefined;

  constructor(dataDir, { onSlowQuery, migrationsDir, beforeClose }: { onSlowQuery?: any; migrationsDir?: string; beforeClose?: (slug: string) => void } = {}) {
    this.beforeClose = beforeClose;
    this.projectsDir = path.join(dataDir, 'projects');
    mkdirSync(this.projectsDir, { recursive: true });
    this.handles = new Map(); // slug -> { db, lastUsed }
    this.onSlowQuery = onSlowQuery;
    this.migrationsDir = migrationsDir; // migrations/project/*.sql, applied on open
    this.timer = setInterval(() => this.closeIdle(), 60 * 1000);
    this.timer.unref?.();
  }

  dbPath(slug) {
    return path.join(this.projectsDir, `${slug}.db`);
  }

  get(slug) {
    let entry = this.handles.get(slug);
    if (!entry) {
      const db = new DatabaseSync(this.dbPath(slug));
      applyPragmas(db);
      if (this.migrationsDir) runMigrations(db, this.migrationsDir);
      // entry must exist before instrument() so onActivity can touch it.
      entry = { db, lastUsed: Date.now() };
      this.handles.set(slug, entry);
      instrument(db, `project:${slug}`, this.onSlowQuery, () => { entry!.lastUsed = Date.now(); });
    } else {
      entry.lastUsed = Date.now();
    }
    return entry.db;
  }

  closeIdle() {
    const now = Date.now();
    for (const [slug, entry] of this.handles) {
      if (now - entry.lastUsed > IDLE_MS) {
        this.beforeClose?.(slug);
        try {
          compactIfBloated(entry.db);
        } catch (err: any) {
          console.error(`compact ${slug} skipped: ${err.message}`); // disk full or a backup is reading
        }
        entry.db.close();
        this.handles.delete(slug);
      }
    }
  }

  // Closes the handle (if open) and deletes the DB file. Used by project delete.
  destroy(slug) {
    const entry = this.handles.get(slug);
    if (entry) {
      entry.db.close();
      this.handles.delete(slug);
    }
    const file = this.dbPath(slug);
    if (existsSync(file)) unlinkSync(file);
    for (const suffix of ['-wal', '-shm']) {
      const f = file + suffix;
      if (existsSync(f)) unlinkSync(f);
    }
  }

  closeAll() {
    clearInterval(this.timer);
    for (const [slug, entry] of this.handles) {
      this.beforeClose?.(slug);
      entry.db.close();
    }
    this.handles.clear();
  }

  get openCount() {
    return this.handles.size;
  }
}
