// Checks for filter/sort/include, database compaction, and backup/restore
// across schema changes, versions and SECRET_KEYs. Exit 0 on success.

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createApp } from '../server.ts';
import { createBackup, restoreBackup } from '../lib/backup.ts';
import { applySchema } from '../lib/transfer.ts';
import { compactIfBloated } from '../lib/db.ts';
import { getProjectBySlug, getSettingValue, setSetting } from '../lib/store.ts';
import { createStats, emptyTotals, addTotals, percentile, summarize } from '../lib/stats.ts';
import { entryEditorPage } from '../lib/views.ts';
import { addCollectionField, countEntries, createApiKey, createCollection, createEntry, getCollection, getEntry, listEntries, shiftScheduled, updateEntry, datedEntries, patternRows, postDate, publishEntry, removeCollectionField } from '../lib/content.ts';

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

  // Admin status filter: scheduled is its own state, never counted as published.
  {
    const db = app.projectDbs.get('site');
    createCollection(db, 'Sched');
    addCollectionField(db, 'sched', { name: 'title', label: 'Title', type: 'text' });
    const col = getCollection(db, 'sched');
    const add = (slug, at?) => { const e = createEntry(db, col, { slug, data: { title: slug } }); if (at !== undefined) publishEntry(db, e.id, { at }); };
    add('s-draft'); add('s-live', ''); add('s-late', '2099-02-01T00:00:00Z'); add('s-soon', '2099-01-01T00:00:00Z');
    const slugs = (status) => listEntries(db, col.id, { status }).map((e) => e.slug);
    assert.deepEqual(slugs('draft'), ['s-draft']);
    assert.deepEqual(slugs('published'), ['s-live']);
    assert.deepEqual(slugs('scheduled'), ['s-soon', 's-late'], 'scheduled lists soonest first');
    assert.equal(countEntries(db, col.id, { status: 'scheduled' }), 2);

    // Moving changes the date only, keeps unpublished edits off the API, and is all or nothing.
    const soon = getEntry(db, col.id, 's-soon');
    updateEntry(db, soon, { data: { title: 'edited' } });
    assert.equal(shiftScheduled(db, col.id, ['s-soon', 's-live', 'nope'], 7), 1, 'only scheduled entries move');
    const moved = getEntry(db, col.id, 's-soon');
    assert.equal(moved.published_at, '2099-01-08 00:00:00');
    assert.equal(moved.published_data.title, 's-soon', 'edits stay unpublished');
    assert.equal(listEntries(db, col.id, { status: 'scheduled', edited: true }).find((e) => e.slug === 's-soon').edited, true);
    assert.throws(() => shiftScheduled(db, col.id, ['s-soon', 's-late'], -36500), /past/);
    assert.equal(getEntry(db, col.id, 's-late').published_at, '2099-02-01 00:00:00', 'a refused move changes nothing');
  }

  // Calendar and patterns use an article's own date before the publish moment.
  {
    const db = new DatabaseSync(':memory:') as any;
    for (const f of readdirSync(new URL('../migrations/project/', import.meta.url)).sort()) db.exec(readFileSync(new URL(`../migrations/project/${f}`, import.meta.url), 'utf8'));
    const col = createCollection(db, 'Posts');
    for (const [name, type] of [['title', 'text'], ['author', 'text'], ['published_at', 'datetime']]) addCollectionField(db, 'posts', { name, label: name, type });
    const posts = getCollection(db, 'posts');
    const add = (slug, data, at = '') => publishEntry(db, createEntry(db, posts, { slug, data }).id, { at });
    add('old', { title: 'Old', author: 'a', published_at: '2020-05-04T10:00:00Z' });
    add('old2', { title: 'Old 2', author: 'a', published_at: '2020-05-05T10:00:00Z' });
    add('none', { title: 'None', author: 'b' });
    add('later', { title: 'Later', author: 'b', published_at: '2020-05-06T10:00:00Z' }, '2099-05-04T10:00:00Z');
    assert.deepEqual(datedEntries(db, posts, '2020-05-01', '2020-06-01').map((e) => e.label), ['Old', 'Old 2'], 'live entries sit on their own date');
    assert.deepEqual(datedEntries(db, posts, '2099-05-01', '2099-06-01').map((e) => e.slug), ['later'], 'scheduled entries sit on the go-live time');
    assert.equal(postDate({ data: {}, published_at: 'x' }), 'x');
    assert.ok(db.prepare("EXPLAIN QUERY PLAN SELECT slug FROM entries WHERE collection_id = 1 AND status = 'published' AND COALESCE(NULLIF(json_extract(data, '$.published_at'), ''), NULLIF(json_extract(data, '$.published'), ''), NULLIF(json_extract(data, '$.date'), ''), published_at) >= '2020'").all().some((r) => r.detail.includes('idx_entries_post_date')), 'a month is read from the index');
    assert.equal(patternRows(db, posts).rows.length, 3);
  }

  // Request stats: merge across flushes, percentile, live minutes, project delete.
  {
    let now = Date.UTC(2099, 0, 1, 12, 0, 5);
    const core = new DatabaseSync(':memory:');
    core.exec(readFileSync(new URL('../migrations/002_request_stats.sql', import.meta.url), 'utf8'));
    const stats = createStats(core, () => now);
    for (let i = 0; i < 95; i++) stats.record('site', 'api', i % 5 ? 200 : 304, 2);
    stats.flush();
    for (let i = 0; i < 5; i++) stats.record('site', 'api', 500, 400);
    const sum = () => stats.since(now - 864e5).filter((r) => r.project === 'site').reduce(addTotals, emptyTotals());
    assert.deepEqual([sum().n, sum().errors, sum().notModified], [100, 5, 19], 'saved and unsaved rows add up');
    stats.flush();
    assert.equal(sum().n, 100, 'flush neither loses nor doubles');
    assert.ok(percentile(sum(), 0.5)! < 3 && percentile(sum(), 0.99)! > 250, 'percentiles follow the slow tail');
    assert.equal(stats.lastHour().at(-1), 100);
    now += 5 * 60000;
    assert.equal(stats.lastHour().at(-1), 0);
    assert.equal(stats.lastHour().at(-6), 100);
    now += 3 * 3600000;
    assert.equal(stats.lastHour().reduce((a, b) => a + b, 0), 0, 'old minutes are cleared');
    // Days follow the reader's timezone: 12:00 UTC is still 1 January in New York, 2 January in Auckland.
    assert.equal(summarize(stats, 'America/New_York', now).today.n, 100);
    assert.equal(summarize(stats, 'America/New_York', now).hours[7].n, 100);
    assert.equal(summarize(stats, 'Pacific/Auckland', now).today.n, 100);
    assert.equal(summarize(stats, 'Bad/Zone', now).days.at(-1)!.n, 100, 'an unknown timezone falls back to UTC');
    now += 3 * 864e5;
    stats.record('site', 'api', 200, 1);
    assert.deepEqual([4, 1].map((back) => summarize(stats, 'UTC', now).days.at(-back)!.n), [100, 1], 'finished days and today add up');
    assert.equal(summarize(stats, 'UTC', now).month.n, 101);
    // Old rows fold together and the all-time total survives.
    now += 200 * 864e5;
    stats.record('site', 'api', 200, 1);
    stats.flush();
    stats.record('site', 'api', 200, 1);
    stats.flush();
    assert.deepEqual(stats.allTime(), { n: 103, from: null });
    assert.equal(summarize(stats, 'UTC', now).month.n, 2);
    stats.forget('site');
    assert.equal(stats.allTime().n, 0);
    stats.stop();
  }

  // A linked entry outside the relation option list must survive a save.
  {
    const collection = { slug: 'c', name: 'C', fields: [{ name: 'author', label: 'Author', type: 'relation', collection: 'authors' }] };
    const page = entryEditorPage({ user: { email: 'a@b.c' }, projects: [], project: { slug: 'site', name: 'Site' }, collection, entry: { id: 1, slug: 'x', status: 'draft', data: { author: 'old-one' }, updated_at: '2026-01-01 00:00:00' }, relationOptions: { author: [{ slug: 'new-one', label: 'New' }] } });
    assert.match(page, /<option value="old-one" selected>/);
  }

  console.log('smoke-content: all assertions passed');
} finally {
  rmSync(root, { recursive: true, force: true });
}
