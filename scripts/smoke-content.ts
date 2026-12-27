// Checks for filter/sort/include, database compaction, and backup/restore
// across schema changes, versions and SECRET_KEYs. Exit 0 on success.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createApp } from '../server.ts';
import { createBackup, restoreBackup } from '../lib/backup.ts';
import { applySchema } from '../lib/transfer.ts';
import { compactIfBloated } from '../lib/db.ts';
import { getProjectBySlug, getSettingValue, setSetting } from '../lib/store.ts';
import { addCollectionField, createApiKey, createEntry, getCollection, getEntry, listEntries, publishEntry, removeCollectionField } from '../lib/content.ts';

const root = mkdtempSync(path.join(tmpdir(), 'boring-cms-content-'));
const dataDir = path.join(root, 'data');
const keyA = 'a'.repeat(40);
const keyB = 'b'.repeat(40);
let app: any;
const boot = async (dir = dataDir, masterKey = keyA) => {
  app = createApp({ dataDir: dir, masterKey, port: 0 });
  await new Promise<void>((r) => app.listen(0, () => r()));
};
const stop = async () => { app.closeAll(); await new Promise((r) => { app.close(r); app.closeAllConnections(); }); };

try {
  await boot();
  app.coreDb.prepare("INSERT INTO users (email, password_hash) VALUES ('a@example.com', 'x')").run();
  app.coreDb.prepare("INSERT INTO projects (slug, name) VALUES ('site', 'Site')").run();
  setSetting(app.coreDb, keyA, { scope: 'global', key: 'TOKEN', value: 'secret-value' });
  let db = app.projectDbs.get('site');
  const add = (c, slug, data) => {
    createEntry(db, getCollection(db, c), { data, slug });
    publishEntry(db, getEntry(db, getCollection(db, c).id, slug).id);
  };
  applySchema(db, { collections: [{ name: 'Authors', slug: 'authors', fields: [{ name: 'name', label: 'Name', type: 'text' }] }, { name: 'Posts', slug: 'posts', fields: [
    { name: 'title', label: 'Title', type: 'text' }, { name: 'rank', label: 'Rank', type: 'number' }, { name: 'hot', label: 'Hot', type: 'boolean' },
    { name: 'body', label: 'Body', type: 'markdown' }, { name: 'author', label: 'Author', type: 'relation', collection: 'authors' },
    { name: 'editors', label: 'Editors', type: 'relation', collection: 'authors', multiple: true },
  ] }] });
  add('authors', 'ann', { name: 'Ann' });
  add('authors', 'bob', { name: 'Bob' });
  add('posts', 'p1', { title: 'beta', rank: 10, hot: true, author: 'ann', editors: ['ann', 'bob'] });
  add('posts', 'p2', { title: 'Alpha', rank: 9, hot: false, author: 'bob', editors: ['bob'] });
  add('posts', 'p3', { title: "o'c\"x", rank: 100, author: 'ghost', editors: [] });
  const key = createApiKey(db, 'k');

  // ---- Filter, sort, include
  const api = (q, headers = {}) => fetch(`http://127.0.0.1:${app.address().port}/api/v1/site/${q}`, { headers: { Authorization: `Bearer ${key}`, ...headers } });
  const slugs = async (q) => { const r = await api(q); assert.equal(r.status, 200, q); const b: any = await r.json(); assert.equal(b.total >= b.items.length, true); return b.items.map((i) => i.slug).join(); };
  assert.equal(await slugs('posts?filter[title]=beta'), 'p1');
  assert.equal(await slugs(`posts?filter[title]=${encodeURIComponent("o'c\"x")}`), 'p3');
  assert.equal(await slugs('posts?filter[rank]=9'), 'p2');
  assert.equal(await slugs('posts?filter[hot]=true'), 'p1');
  assert.equal(await slugs('posts?filter[hot]=false&sort=rank'), 'p2,p3', 'missing boolean counts as false');
  assert.equal(await slugs('posts?filter[author]=ann'), 'p1');
  assert.equal(await slugs('posts?filter[editors]=bob&sort=-rank'), 'p1,p2');
  assert.equal(await slugs('posts?filter[editors]=bob&filter[hot]=true'), 'p1');
  assert.equal(await slugs('posts?sort=rank'), 'p2,p1,p3', 'numbers sort as numbers');
  assert.equal(await slugs('posts?sort=title&limit=2'), 'p2,p1', 'text sort ignores case');
  assert.equal(await slugs('posts?category=x&v=1'), await slugs('posts'), 'stray parameters stay ignored');
  for (const bad of ['filter[nope]=1', 'filter[body]=x', 'filter[rank]=abc', 'filter[hot]=yes', 'sort=nope', 'include=title']) assert.equal((await api(`posts?${bad}`)).status, 400, bad);
  assert.equal(((await (await api('posts?filter[hot]=false&limit=1')).json()) as any).total, 2, 'total follows the filter');

  const inc = await api('posts?sort=rank&include=author,editors');
  const items = ((await inc.json()) as any).items;
  assert.equal(items[0].author.name, 'Bob');
  assert.deepEqual(items[1].editors.map((e) => e.name), ['Ann', 'Bob']);
  assert.equal(items[2].author, 'ghost', 'a missing target stays a slug');
  assert.equal(((await (await api('posts/p1?include=author')).json()) as any).author.name, 'Ann');
  assert.equal(((await (await api('posts/p1')).json()) as any).author, 'ann', 'no include, no change');
  const tag = (await api('posts?include=author')).headers.get('etag')!;
  const plain = (await api('posts')).headers.get('etag')!;
  assert.equal((await api('posts?include=author', { 'If-None-Match': tag })).status, 304);
  add('authors', 'cat', { name: 'Cat' });
  assert.equal((await api('posts?include=author', { 'If-None-Match': tag })).status, 200, 'target change must flip the include tag');
  assert.equal((await api('posts', { 'If-None-Match': plain })).status, 304, 'and leave the plain tag alone');

  // ---- Plans: the ETag query must not touch entry rows, paging must not sort
  const plan = (sql) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail).join('; ');
  const live = "FROM entries WHERE collection_id = 1 AND status = 'published' AND published_at <= datetime('now')";
  assert.match(plan(`SELECT max(updated_at) ${live}`), /COVERING INDEX idx_entries_etag/);
  assert.doesNotMatch(plan(`SELECT slug, published_data ${live} ORDER BY published_at DESC, id LIMIT 50`), /TEMP B-TREE/);

  // ---- Backup while the server runs, then change schema and content
  const { dir } = await createBackup({ dataDir, masterKey: keyA });
  removeCollectionField(db, 'posts', 'rank');
  addCollectionField(db, 'posts', { name: 'subtitle', label: 'Subtitle', type: 'text' });
  add('posts', 'p4', { title: 'after backup' });
  const preview = await restoreBackup({ dataDir, masterKey: keyA, from: dir });
  assert.equal(preview.applied, false);
  assert.match(preview.changes.join('\n'), /site\/posts: 4 entries now, 3 after; fields removed: subtitle:text; fields back: rank:number/);
  await assert.rejects(restoreBackup({ dataDir, masterKey: keyA, from: dir, apply: true }), /server is running/);
  const tagBefore = (await api('posts')).headers.get('etag');
  await stop();

  const done = await restoreBackup({ dataDir, masterKey: keyA, from: dir, apply: true });
  await boot();
  db = app.projectDbs.get('site');
  assert.ok(getCollection(db, 'posts').fields.some((f) => f.name === 'rank'), 'schema returns with the entries');
  assert.equal(await slugs('posts?sort=rank'), 'p2,p1,p3');
  assert.notEqual((await api('posts')).headers.get('etag'), tagBefore);
  assert.equal(getSettingValue(app.coreDb, keyA, { scope: 'global', key: 'TOKEN' }), 'secret-value');
  await stop();

  // Undo one project, after its row was deleted from core.db.
  const core = new DatabaseSync(path.join(dataDir, 'core.db'));
  core.exec("DELETE FROM projects WHERE slug = 'site'");
  core.close();
  await restoreBackup({ dataDir, masterKey: keyA, from: done.saved, project: 'site', apply: true });
  await boot();
  assert.ok(getProjectBySlug(app.coreDb, 'site'), 'project row comes back');
  assert.equal(listEntries(app.projectDbs.get('site'), getCollection(app.projectDbs.get('site'), 'posts').id).length, 4, 'undo restores later work');
  await stop();

  // ---- New machine with another SECRET_KEY
  const other = path.join(root, 'other');
  await assert.rejects(restoreBackup({ dataDir: other, masterKey: keyB, from: dir, apply: true }), /another SECRET_KEY/);
  await restoreBackup({ dataDir: other, masterKey: keyB, from: dir, apply: true, oldKey: keyA });
  await boot(other, keyB);
  assert.equal(getSettingValue(app.coreDb, keyB, { scope: 'global', key: 'TOKEN' }), 'secret-value', 'settings re-encrypted');
  await stop();

  // ---- Backup from an older version migrates, from a newer one is refused
  const tweak = (sql) => { const d = new DatabaseSync(path.join(dataDir, 'projects/site.db')); d.exec(sql); d.close(); };
  tweak("DROP INDEX idx_entries_etag; DELETE FROM migrations WHERE name LIKE '008%'");
  const older = await createBackup({ dataDir, masterKey: keyA, outDir: path.join(root, 'older') });
  await restoreBackup({ dataDir, masterKey: keyA, from: older.dir, apply: true });
  await boot();
  assert.ok(app.projectDbs.get('site').prepare("SELECT 1 FROM sqlite_master WHERE name = 'idx_entries_etag'").get(), 'old backup migrates on open');
  await stop();
  tweak("INSERT INTO migrations (name) VALUES ('999_future.sql')");
  const newer = await createBackup({ dataDir, masterKey: keyA, outDir: path.join(root, 'newer') });
  await assert.rejects(restoreBackup({ dataDir, masterKey: keyA, from: newer.dir }), /newer Boring CMS/);
  const damaged = new DatabaseSync(path.join(older.dir, 'projects/site.db'));
  damaged.exec("UPDATE entries SET data = '{}'");
  damaged.close();
  await assert.rejects(restoreBackup({ dataDir, masterKey: keyA, from: older.dir }), /changed since the backup/);

  // ---- Compaction
  const big = path.join(root, 'big.db');
  const b = new DatabaseSync(big);
  b.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, x); WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 3000) INSERT INTO t SELECT i, zeroblob(4000) FROM n; DELETE FROM t WHERE id > 100");
  const was = statSync(big).size;
  assert.equal(compactIfBloated(b), true);
  assert.equal(compactIfBloated(b), false);
  b.close();
  assert.ok(statSync(big).size < was / 4);

  console.log('smoke-content: all assertions passed');
} finally {
  rmSync(root, { recursive: true, force: true });
}
