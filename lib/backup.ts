// Backup and restore of a whole instance or one project, run from the CLI:
//   boring-cms backup [dir]
//   boring-cms restore <dir> [--project <slug>] [--yes]
//
// A backup is a folder: core.db, projects/<slug>.db, media/, manifest.json.
// Schema and entries share one project file, so they always match each other.
// SECRET_KEY is never copied; the manifest holds only a one-way fingerprint.
//
// Backup is safe while the server runs. Restore needs it stopped, because the
// server keeps the database files open.

import { createHash, createHmac } from 'node:crypto';
import { createReadStream, cpSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { loadConfig } from './config.ts';
import { decryptSetting, encryptSetting } from './crypto.ts';

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));

const keyFingerprint = (key) => createHmac('sha256', key).update('boring-cms-backup-key').digest('hex').slice(0, 16);
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
const isSlug = (s) => /^[a-z0-9][a-z0-9-]*$/.test(s);

async function sha256(file) {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(file)) h.update(chunk);
  return h.digest('hex');
}

function dbFiles(root) {
  const dir = path.join(root, 'projects');
  const projects = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.db')).map((f) => `projects/${f}`) : [];
  return [...(existsSync(path.join(root, 'core.db')) ? ['core.db'] : []), ...projects];
}

function openRead(file) {
  return new DatabaseSync(file, { readOnly: true });
}

// ---- Backup --------------------------------------------------------------

export async function createBackup({ dataDir, masterKey, outDir }: { dataDir: string; masterKey: string; outDir?: string }) {
  if (!existsSync(path.join(dataDir, 'core.db'))) throw new Error(`No Boring CMS data in ${dataDir}`);
  const dir = path.resolve(outDir || path.join(dataDir, 'backups', stamp()));
  if (existsSync(dir) && readdirSync(dir).length) throw new Error(`Backup folder is not empty: ${dir}`);
  mkdirSync(path.join(dir, 'projects'), { recursive: true, mode: 0o700 });

  const files: Record<string, string> = {};
  for (const rel of dbFiles(dataDir)) {
    const db = openRead(path.join(dataDir, rel));
    try {
      // One consistent, compacted snapshot, without blocking the server.
      db.prepare('VACUUM INTO ?').run(path.join(dir, rel));
    } finally {
      db.close();
    }
    files[rel] = await sha256(path.join(dir, rel));
  }
  if (existsSync(path.join(dataDir, 'media'))) cpSync(path.join(dataDir, 'media'), path.join(dir, 'media'), { recursive: true });
  // Written last: a folder without a manifest is an unfinished backup.
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ created_at: new Date().toISOString(), key_fingerprint: keyFingerprint(masterKey), files }, null, 2), { mode: 0o600 });
  return { dir, files: Object.keys(files) };
}

// ---- Restore -------------------------------------------------------------

// Rejects a damaged file and one made by a newer version, whose migrations this
// version does not know. An older file is fine: the server migrates it on open.
function checkDb(file, rel) {
  const db = openRead(file);
  try {
    if (db.prepare('PRAGMA quick_check(1)').get()?.quick_check !== 'ok') throw new Error(`${rel} is damaged.`);
    const known = new Set(readdirSync(rel === 'core.db' ? MIGRATIONS : path.join(MIGRATIONS, 'project')));
    const unknown = db.prepare('SELECT name FROM migrations').all().map((r: any) => r.name).filter((n) => !known.has(n));
    if (unknown.length) throw new Error(`${rel} comes from a newer Boring CMS (${unknown.join(', ')}). Upgrade first, then restore.`);
  } finally {
    db.close();
  }
}

// slug -> { fields, entries } for the before/after summary.
function shape(file) {
  if (!existsSync(file)) return null;
  const db = openRead(file);
  try {
    return new Map<string, { fields: string[]; entries: number }>(
      db
        .prepare('SELECT slug, fields, (SELECT COUNT(*) FROM entries e WHERE e.collection_id = c.id) AS n FROM collections c ORDER BY slug')
        .all()
        .map((r: any) => [r.slug, { fields: JSON.parse(r.fields).map((f) => `${f.name}:${f.type}`), entries: r.n }]),
    );
  } catch {
    return null; // current file is damaged, which is a good reason to restore
  } finally {
    db.close();
  }
}

function describeChange(rel, before, after) {
  const name = path.basename(rel, '.db');
  if (!before) return [`${name}: will be created from the backup`];
  const out: string[] = [];
  for (const slug of new Set<string>([...before.keys(), ...after.keys()])) {
    const b = before.get(slug);
    const a = after.get(slug);
    if (!a) out.push(`${name}/${slug}: not in the backup, will be removed (${b.entries} entries)`);
    else if (!b) out.push(`${name}/${slug}: comes back (${a.entries} entries)`);
    else {
      const lost = b.fields.filter((f) => !a.fields.includes(f));
      const back = a.fields.filter((f) => !b.fields.includes(f));
      const schema = [lost.length ? `fields removed: ${lost.join(', ')}` : '', back.length ? `fields back: ${back.join(', ')}` : ''].filter(Boolean).join('; ');
      out.push(`${name}/${slug}: ${b.entries} entries now, ${a.entries} after${schema ? `; ${schema}` : ''}`);
    }
  }
  return out;
}

// Leaving WAL mode needs the only connection to the file, so this fails while a
// server has it open. It also folds the WAL into the file. A damaged file
// cannot be checked this way and passes.
function assertNotInUse(file) {
  if (!existsSync(file)) return;
  let db;
  try {
    db = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode = DELETE');
  } catch (err: any) {
    if (err?.errcode === 5) throw new Error('The server is running. Stop it, then restore.');
  } finally {
    db?.close();
  }
}

export async function restoreBackup({ dataDir, masterKey, from, project = '', apply = false, oldKey = '' }: { dataDir: string; masterKey: string; from: string; project?: string; apply?: boolean; oldKey?: string }) {
  const src = path.resolve(from);
  const manifestPath = path.join(src, 'manifest.json');
  if (!existsSync(manifestPath)) throw new Error(`Not a finished backup (no manifest.json): ${src}`);
  if (project && !isSlug(project)) throw new Error(`Bad project slug: ${project}`);
  if (project && !existsSync(path.join(dataDir, 'core.db'))) throw new Error(`No Boring CMS data in ${dataDir}. Restore the whole backup instead.`);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const listed = Object.keys(manifest.files);
  // The manifest is a file someone could edit: only paths we write ourselves.
  for (const rel of listed) if (rel !== 'core.db' && !(rel.startsWith('projects/') && rel.endsWith('.db') && isSlug(rel.slice(9, -3)))) throw new Error(`Bad path in manifest: ${rel}`);
  const rels = project ? [`projects/${project}.db`] : listed;
  if (project && !listed.includes(rels[0])) throw new Error(`Project "${project}" is not in this backup.`);

  const changes: string[] = [];
  for (const rel of rels) {
    const file = path.join(src, rel);
    if (!existsSync(file) || (await sha256(file)) !== manifest.files[rel]) throw new Error(`${rel} is missing or changed since the backup.`);
    checkDb(file, rel);
    if (rel !== 'core.db') changes.push(...describeChange(rel, shape(path.join(dataDir, rel)), shape(file)));
  }
  if (!project) for (const rel of dbFiles(dataDir)) if (!listed.includes(rel)) changes.push(`${path.basename(rel, '.db')}: project not in the backup, will be removed`);

  // Settings are encrypted with SECRET_KEY. On another key they need the old
  // one, and are saved again under the current key.
  const keyMatches = manifest.key_fingerprint === keyFingerprint(masterKey);
  if (!project && !keyMatches && (!oldKey || keyFingerprint(oldKey) !== manifest.key_fingerprint)) {
    throw new Error('This backup was made with another SECRET_KEY. Run again with BACKUP_SECRET_KEY=<the old key>, or restore one project at a time with --project (content needs no key).');
  }
  if (!apply) return { applied: false, changes, saved: '' };

  mkdirSync(path.join(dataDir, 'projects'), { recursive: true });
  const current = project ? rels.filter((r) => existsSync(path.join(dataDir, r))) : dbFiles(dataDir);
  // core.db is always open in a running server, project files only when active.
  for (const rel of new Set(['core.db', ...current])) assertNotInUse(path.join(dataDir, rel));

  // Copy in first, under temporary names: a full disk fails here, with the
  // current data untouched.
  const incoming = (rel) => path.join(dataDir, `${rel}.restore`);
  try {
    for (const rel of rels) {
      copyFileSync(path.join(src, rel), incoming(rel));
      const db = new DatabaseSync(incoming(rel));
      try {
        if (rel === 'core.db') {
          // Old logins must not come back to life.
          db.exec('DELETE FROM sessions');
          if (!keyMatches) {
            for (const row of db.prepare('SELECT id, iv, ciphertext, tag FROM settings').all() as any[]) {
              const n = encryptSetting(masterKey, decryptSetting(oldKey, row));
              db.prepare('UPDATE settings SET iv = ?, ciphertext = ?, tag = ? WHERE id = ?').run(n.iv, n.ciphertext, n.tag, row.id);
            }
          }
        } else {
          // Move every ETag past any value a client may have cached.
          db.prepare("INSERT INTO meta (key, value) VALUES ('content_version', ?1), ('cv:*', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(Date.now()));
        }
      } finally {
        db.close();
      }
    }

    // Current files move aside as a normal backup folder, so undo is a restore.
    const saved = path.join(dataDir, 'backups', `before-restore-${stamp()}`);
    mkdirSync(path.join(saved, 'projects'), { recursive: true, mode: 0o700 });
    const files: Record<string, string> = {};
    for (const rel of current) files[rel] = await sha256(path.join(dataDir, rel));
    writeFileSync(path.join(saved, 'manifest.json'), JSON.stringify({ created_at: new Date().toISOString(), key_fingerprint: keyFingerprint(masterKey), files }, null, 2), { mode: 0o600 });
    for (const rel of current) for (const suffix of ['', '-wal', '-shm']) if (existsSync(path.join(dataDir, rel + suffix))) renameSync(path.join(dataDir, rel + suffix), path.join(saved, rel + suffix));
    for (const rel of rels) renameSync(incoming(rel), path.join(dataDir, rel));

    if (project) ensureProjectRow(dataDir, src, project);
    // Media names carry a content hash, so this only adds files.
    const media = path.join('media', project);
    if (existsSync(path.join(src, media))) cpSync(path.join(src, media), path.join(dataDir, media), { recursive: true });
    return { applied: true, changes, saved };
  } finally {
    for (const rel of rels) rmSync(incoming(rel), { force: true });
  }
}

// A project deleted after the backup has no row in core.db any more.
function ensureProjectRow(dataDir, src, slug) {
  const core = new DatabaseSync(path.join(dataDir, 'core.db'));
  try {
    if (core.prepare('SELECT 1 FROM projects WHERE slug = ?').get(slug)) return;
    let row: any = null;
    if (existsSync(path.join(src, 'core.db'))) {
      const old = openRead(path.join(src, 'core.db'));
      try { row = old.prepare('SELECT name, icon FROM projects WHERE slug = ?').get(slug); } finally { old.close(); }
    }
    core.prepare('INSERT INTO projects (slug, name, icon) VALUES (?, ?, ?)').run(slug, row?.name ?? slug, row?.icon ?? '');
  } finally {
    core.close();
  }
}

// ---- CLI -----------------------------------------------------------------

export async function runBackupCli(argv: string[], baseDir: string): Promise<number> {
  try {
    const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { project: { type: 'string' }, yes: { type: 'boolean' } } });
    const [command, target] = positionals;
    const { dataDir, masterKey } = loadConfig(baseDir);
    if (!masterKey) throw new Error('SECRET_KEY is not set.');
    if (command === 'backup') {
      const { dir, files } = await createBackup({ dataDir, masterKey, outDir: target });
      console.log(`Backed up ${files.length} databases and media to ${dir}`);
      console.log('SECRET_KEY is not in the backup. Keep a copy of .env somewhere else.');
      return 0;
    }
    if (command === 'restore' && target) {
      const r = await restoreBackup({ dataDir, masterKey, from: target, project: values.project, apply: values.yes, oldKey: process.env.BACKUP_SECRET_KEY });
      for (const line of r.changes) console.log(`  ${line}`);
      console.log(r.applied ? `Restored. The data from before is in ${r.saved}` : 'Nothing changed yet. Stop the server and add --yes to restore.');
      if (r.applied) console.log('API keys revoked after the backup work again: check them in the admin.');
      return 0;
    }
    console.error('Usage:\n  boring-cms backup [folder]\n  boring-cms restore <folder> [--project <slug>] [--yes]');
    return 1;
  } catch (err: any) {
    console.error(err.message);
    return 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await runBackupCli(process.argv.slice(2), path.join(import.meta.dirname, '..'));
}
