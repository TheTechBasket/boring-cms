// Query layer over a project database: collections, entries, publish
// materialization, field-delta revisions with atomic revert, API keys.

import { createHash, createHmac, randomUUID } from 'node:crypto';
import { randomToken } from './crypto.ts';

// Single source of truth for the type system. FIELD_TYPES, FIELD_OPTIONS and
// the API's field-type introspection (describeFieldTypes) all derive from this
// registry, so a new type added here shows up everywhere at once.
// Options are stored inside the collection's fields JSON; only set values are
// stored, absence means "no constraint".
export const UNIVERSAL_FIELD_OPTIONS = {
  required: 'Reject empty values on save.',
  unique: 'Value must be unique across entries in the collection.',
  help: 'Help text shown under the input in the editor.',
  placeholder: 'Input placeholder in the editor.',
  default: 'Default value pre-filled for new entries.',
};

const LENGTH_OPTIONS = {
  minlength: 'Minimum length in characters.',
  maxlength: 'Maximum length in characters.',
  pattern: 'Regex the whole value must match (anchored).',
};

export const FIELD_TYPE_DEFS = {
  text: { value: 'string', options: { ...LENGTH_OPTIONS } },
  markdown: { value: 'string (Markdown source)', options: { ...LENGTH_OPTIONS } },
  number: { value: 'number', options: { min: 'Minimum value.', max: 'Maximum value.', step: 'Editor input step (not validated server-side).' } },
  boolean: { value: 'boolean', options: {} },
  date: { value: 'string "YYYY-MM-DD"', options: { min: 'Earliest date (YYYY-MM-DD).', max: 'Latest date (YYYY-MM-DD).' } },
  datetime: { value: 'string ISO 8601 UTC "YYYY-MM-DDTHH:MM:SSZ"', options: { min: 'Earliest datetime (same format).', max: 'Latest datetime (same format).' } },
  json: { value: 'any JSON value', options: {} },
  image: { value: 'string (media path or URL)', options: { ...LENGTH_OPTIONS, accept: 'Accept list for the editor file picker, e.g. "image/*".' } },
  counter: { value: 'object {up, down} (server-managed, never stored in entry data; bump via the counter endpoint)', options: { access: '"public" (default, anyone may vote, one vote per visitor) or "key" (a write API key is required to bump).' } },
  countermap: { value: 'object {key: count} (server-managed, never stored in entry data; bump via the counters endpoint)', options: { access: '"public" (default, anyone may vote, one vote per visitor per key or "group:" prefix) or "key" (a write API key is required to bump).', maxKeys: 'Most distinct keys per entry (default 64, max 1024). A vote for a new key past it gets 409.' } },
  relation: { value: 'string entry slug, or array of slugs when multiple', options: { collection: 'Target collection slug (required for relations).', multiple: 'Allow multiple related entries (value becomes an array).' } },
};

export const FIELD_TYPES = Object.keys(FIELD_TYPE_DEFS);

// Types whose values live in the counters table, never in entry data.
export function isCounterType(type) {
  return type === 'counter' || type === 'countermap';
}

// Effective key limit of a countermap field: invalid or absent means 64,
// anything above 1024 clamps to 1024.
export const MAP_KEYS_DEFAULT = 64;
export const MAP_KEYS_MAX = 1024;
export function mapMaxKeys(field) {
  const n = Math.floor(Number(field?.maxKeys));
  return n >= 1 ? Math.min(MAP_KEYS_MAX, n) : MAP_KEYS_DEFAULT;
}

export const FIELD_OPTIONS = [
  ...new Set([
    ...Object.keys(UNIVERSAL_FIELD_OPTIONS),
    ...FIELD_TYPES.flatMap((t) => Object.keys(FIELD_TYPE_DEFS[t].options)),
  ]),
];

// Option names that apply to a given type (universal + type-specific).
export function validOptionsFor(type) {
  return new Set([...Object.keys(UNIVERSAL_FIELD_OPTIONS), ...Object.keys(FIELD_TYPE_DEFS[type]?.options ?? {})]);
}

// Introspection payload for the API/MCP surface: every type with its value
// shape and the full option set (universal + type-specific) it accepts.
export function describeFieldTypes() {
  return {
    types: Object.fromEntries(
      FIELD_TYPES.map((t) => [t, { value: FIELD_TYPE_DEFS[t].value, options: { ...UNIVERSAL_FIELD_OPTIONS, ...FIELD_TYPE_DEFS[t].options } }]),
    ),
    reserved_field_names: [...RESERVED_FIELD_NAMES],
  };
}

// Default retention; a collection can override keep via revisions_keep
// (NULL = default, 0 = revisions off for frequently rewritten collections).
export const REVISIONS_KEEP = 2;
const REVISIONS_MAX_AGE_DAYS = 15;

// ---- Slugs ---------------------------------------------------------------

export function slugify(name) {
  return String(name)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/, '') || 'untitled';
}

// Appends -2, -3, ... until `exists(candidate)` is false.
export function uniqueSlug(base, exists) {
  let candidate = base;
  for (let n = 2; exists(candidate); n++) candidate = `${base}-${n}`;
  return candidate;
}

// ---- Content version (ETag source) --------------------------------------

// Read once per write generation instead of once per request: every API hit
// needs the version, and meta writes bump db.gen (see instrument in db.ts).
// Uninstrumented handles (db.gen undefined) skip the cache.
const verCache = new WeakMap<object, { gen: number; ver: string }>();
export function contentVersion(db) {
  if (db.gen === undefined) return db.prepare("SELECT value FROM meta WHERE key = 'content_version'").get()?.value ?? '0';
  let e = verCache.get(db);
  if (!e || e.gen !== db.gen) {
    const ver = db.prepare("SELECT value FROM meta WHERE key = 'content_version'").get()?.value ?? '0';
    verCache.set(db, (e = { gen: db.gen, ver }));
  }
  return e.ver;
}

// collectionId scopes the change for the per-collection ETags (cv:<id>);
// without one the change can touch any collection (ref rewrite, import,
// collection delete), so the shared cv:* epoch moves every collection's tag.
export function bumpContentVersion(db, collectionId = null) {
  // One statement, so one commit: a second autocommit cost ~20% on publish.
  db.prepare("INSERT INTO meta (key, value) VALUES ('content_version', '1'), (?, '1') ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1").run(collectionId == null ? 'cv:*' : `cv:${collectionId}`);
}

// "<epoch>.<own>" for one collection, from one meta scan per write generation.
const cvCache = new WeakMap<object, { gen: number; m: Map<string, string> }>();
export function collectionVersion(db, collectionId) {
  let e = cvCache.get(db);
  if (!e || db.gen === undefined || e.gen !== db.gen) {
    const m = new Map<string, string>(db.prepare("SELECT key, value FROM meta WHERE key LIKE 'cv:%'").all().map((r: any) => [r.key, r.value] as [string, string]));
    cvCache.set(db, (e = { gen: db.gen, m }));
  }
  return `${e.m.get('cv:*') ?? '0'}.${e.m.get(`cv:${collectionId}`) ?? '0'}`;
}

// ---- Bulk cosmetic ref rewrite -------------------------------------------

// Escape a literal string for safe use inside a RegExp alternation.
function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
// Swaps exact URL strings across every entry (published_data and the draft
// data), in one transaction. Deliberately does NOT write updated_at or
// published_at: this is a cosmetic swap of the same asset (e.g. .png ->
// .webp), so it must not move sitemap lastmod. Relies on there being no
// UPDATE trigger on entries (there is none) so updated_at stays put; a single
// content_version bump forces exactly one API refetch on the next build.
// Matching is exact literal: every old URL is escapeRegExp'd before going into
// the alternation, so a % or _ or . in a URL matches itself, never a wildcard.
// Draft data (published_data NULL) is rewritten too so a later publish carries
// the new URL; the NULL checks skip rows that have no published/draft blob.
export function bulkRewriteRefs(db, pairs, { dryRun = false } = {}) {
  if (!Array.isArray(pairs) || pairs.length === 0) {
    throw new Error('pairs must be a non-empty array of {old, new}.');
  }
  for (const p of pairs) {
    const oldUrl = p?.old;
    const newUrl = p?.new;
    if (typeof oldUrl !== 'string' || typeof newUrl !== 'string' || !oldUrl || !newUrl) {
      throw new Error('Each pair needs non-empty string old and new.');
    }
    if (!oldUrl.startsWith('https://') || !newUrl.startsWith('https://')) {
      throw new Error('Both old and new must be full https:// URLs (never a bare extension like ".png").');
    }
    if (oldUrl === newUrl) throw new Error(`Pair is a no-op: old === new (${oldUrl}).`);
  }

  // Single pass over entries, independent of pair count. The old code ran one
  // full-table instr() scan PER pair (no index can serve a substring match),
  // so a 2216-pair map meant 2216 scans and a gateway timeout. Here every
  // entry's text is scanned once by a combined literal matcher (alternation of
  // all old URLs), and live writes go by primary key, not another full scan.
  // Replacement is non-cascading by design: each matched URL is swapped exactly
  // once, so a pair whose new value equals another pair's old value does not
  // chain. That matches "swap exact full URLs" and is the original intent.
  const map = new Map(pairs.map((p) => [p.old, p.new]));
  // Longest-first so a URL that is a prefix of another can't shadow the longer.
  const olds = [...map.keys()].sort((a, b) => b.length - a.length);
  const rx = new RegExp(olds.map(escapeRegExp).join('|'), 'g');
  const matched = new Map(olds.map((o) => [o, 0])); // distinct entries per old URL

  let entriesTouched = 0;
  const changes = []; // {id, published_data, data} for the live write, changed rows only
  // ponytail: .iterate() streams so we never hold all entries in memory (small
  // hosts run tight); only changed rows are buffered for the write.
  for (const row of db.prepare('SELECT id, published_data, data FROM entries').iterate()) {
    const seen = new Set();
    const swap = (m) => { seen.add(m); return map.get(m); };
    const pub = row.published_data == null ? row.published_data : row.published_data.replace(rx, swap);
    const data = row.data == null ? row.data : row.data.replace(rx, swap);
    if (seen.size === 0) continue; // no match in either blob
    for (const m of seen) matched.set(m, matched.get(m) + 1);
    entriesTouched++;
    if (!dryRun) changes.push({ id: row.id, published_data: pub, data });
  }
  const per = pairs.map((p) => ({ old: p.old, new: p.new, matched: matched.get(p.old) }));

  if (dryRun) return { dry_run: true, entries_touched: entriesTouched, content_version_bumped: false, pairs: per };

  const upd = db.prepare('UPDATE entries SET published_data = ?, data = ? WHERE id = ?');
  db.exec('BEGIN');
  try {
    for (const c of changes) upd.run(c.published_data, c.data, c.id);
    if (entriesTouched > 0) bumpContentVersion(db);
    db.prepare('INSERT INTO ref_rewrites (pair_count, entries_touched, pairs) VALUES (?, ?, ?)')
      .run(pairs.length, entriesTouched, JSON.stringify(pairs));
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { dry_run: false, entries_touched: entriesTouched, content_version_bumped: entriesTouched > 0, pairs: per };
}

// ---- Project meta (plain key/value, no encryption) ------------------------

export function getMeta(db, key, fallback = null) {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function setMeta(db, key, value) {
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

// ---- Collections ---------------------------------------------------------

export function listCollections(db) {
  return db.prepare('SELECT * FROM collections ORDER BY name').all().map(parseCollection);
}

export function getCollection(db, slug) {
  const row = db.prepare('SELECT * FROM collections WHERE slug = ?').get(slug);
  return row ? parseCollection(row) : null;
}

function parseCollection(row) {
  return { ...row, fields: JSON.parse(row.fields), archived_fields: JSON.parse(row.archived_fields ?? '[]') };
}

// Thrown by addCollectionField/updateCollectionField when the change would
// break existing entry data and the caller did not pass force: true.
export class SchemaImpactError extends Error {
  entries_checked: number;
  entries_failing: number;
  issues: string[];
  constructor(result: { entries_checked: number; entries_failing: number; issues: string[] }) {
    super(`Would break ${result.entries_failing}/${result.entries_checked} existing entries: ${result.issues.join('; ')}`);
    this.entries_checked = result.entries_checked;
    this.entries_failing = result.entries_failing;
    this.issues = result.issues;
  }
}

// Validates one field definition against already-parsed entries (shared by
// previewFieldChange and checkSchemaHealth so an entry is only fetched and
// JSON.parse'd once per collection, not once per field). An entry counts as
// failing at most once even when it trips both a validation error and the
// uniqueness check.
function checkFieldAgainstEntries(field: Record<string, any>, entries: { slug: string; data: any }[]) {
  const issues: string[] = [];
  const failingSlugs = new Set<string>();
  for (const { slug, data } of entries) {
    const errs = validateEntryData({ fields: [field] }, data);
    if (errs.length) {
      failingSlugs.add(slug);
      if (issues.length < 5) issues.push(`${slug}: ${errs.join(' ')}`);
    }
  }
  if (field.unique) {
    const valueSlugs = new Map<any, string[]>();
    for (const { slug, data } of entries) {
      const v = data[field.name];
      if (v === undefined || v === null || v === '') continue;
      const key = Array.isArray(v) ? JSON.stringify(v) : v;
      const slugs = valueSlugs.get(key);
      if (slugs) slugs.push(slug);
      else valueSlugs.set(key, [slug]);
    }
    for (const [v, slugs] of valueSlugs) {
      if (slugs.length < 2) continue;
      for (const s of slugs) failingSlugs.add(s);
      if (issues.length < 5) issues.push(`duplicate value "${v}" used by ${slugs.length} entries`);
    }
  }
  return { ok: failingSlugs.size === 0, entries_failing: failingSlugs.size, issues: issues.slice(0, 5) };
}

function loadEntryData(db, collectionId): { slug: string; data: any }[] {
  return db.prepare('SELECT slug, data FROM entries WHERE collection_id = ?').all(collectionId)
    .map((row: any) => ({ slug: row.slug, data: JSON.parse(row.data) }));
}

// Checks whether existing entries' data would still be valid under a
// proposed field definition. Read-only. Used to gate a field write inline,
// and by checkSchemaHealth to scan the whole live schema on demand.
export function previewFieldChange(db, collection, nextField: Record<string, any>) {
  const entries = loadEntryData(db, collection.id);
  const result = checkFieldAgainstEntries(nextField, entries);
  return { ...result, entries_checked: entries.length };
}

// Scans every field in every collection against current live data. Finds
// drift after the fact (a forced change, or data imported around the
// schema), independent of when or how it happened.
export function checkSchemaHealth(db) {
  const collections = listCollections(db);
  const results: any[] = [];
  for (const collection of collections) {
    const fields = collection.fields.filter((f) => !isCounterType(f.type)); // counter data lives outside entries
    if (!fields.length) continue;
    const entries = loadEntryData(db, collection.id);
    for (const field of fields) {
      const result = checkFieldAgainstEntries(field, entries);
      if (!result.ok) results.push({ collection: collection.slug, field: field.name, entries_checked: entries.length, ...result });
    }
  }
  return { healthy: results.length === 0, problems: results };
}

export function createCollection(db, name) {
  const slug = uniqueSlug(slugify(name), (s) => !!db.prepare('SELECT 1 FROM collections WHERE slug = ?').get(s));
  db.prepare('INSERT INTO collections (slug, name) VALUES (?, ?)').run(slug, name);
  return getCollection(db, slug);
}

// Field names the system writes itself in API output. A user field with one
// of these names either gets shadowed (slug, updated_at) or shadows a system
// value, so the builder never mints them; imports may still carry them and
// the read path defends per name.
export const RESERVED_FIELD_NAMES = new Set(['slug', 'updated_at', 'published_at']);

export function addCollectionField(db, collectionSlug, { label, type, name: requestedName = '', required = false, unique = false, access = '', force = false }: any) {
  const collection = getCollection(db, collectionSlug);
  if (!collection) return null;
  if (!FIELD_TYPES.includes(type)) throw new Error(`Unknown field type: ${type}`);
  // Explicit field id wins over auto-slugified label; both still dodge
  // reserved names and duplicates by suffixing.
  const name = uniqueSlug(slugify(String(requestedName).trim() || label), (s) => RESERVED_FIELD_NAMES.has(s) || collection.fields.some((f) => f.name === s));
  const field: Record<string, any> = { name, label, type };
  if (required) field.required = true;
  if (unique) field.unique = true;
  if (isCounterType(type) && access === 'key') field.access = 'key';
  // A brand-new field can only conflict with existing entries via `required`
  // (every existing entry is currently "missing" it); anything else about a
  // new field can't clash with data that predates it.
  if (required) {
    const result = previewFieldChange(db, collection, field);
    if (!result.ok && !force) throw new SchemaImpactError(result);
    if (!result.ok && force) logForcedSchemaChange(collection.slug, field.name, result);
  }
  const fields = [...collection.fields, field];
  db.prepare('UPDATE collections SET fields = ? WHERE id = ?').run(JSON.stringify(fields), collection.id);
  bumpContentVersion(db, collection.id);
  return getCollection(db, collectionSlug);
}

// ponytail: console.error is the whole audit trail for now, matched to the
// project having no audit-log table anywhere else. Upgrade to a real table
// if force-applies become common enough that scrollback isn't enough.
function logForcedSchemaChange(collectionSlug, fieldName, result: { entries_checked: number; entries_failing: number; issues: string[] }) {
  console.error(`[schema:force] ${collectionSlug}.${fieldName}: ${result.entries_failing}/${result.entries_checked} entries broken: ${result.issues.join('; ')}`);
}

// keep: null clears the override (use default), integer >= 0 sets it (0 = off).
export function setCollectionRevisions(db, collectionSlug, keep) {
  const collection = getCollection(db, collectionSlug);
  if (!collection) return null;
  db.prepare('UPDATE collections SET revisions_keep = ? WHERE id = ?').run(keep, collection.id);
  return getCollection(db, collectionSlug);
}

export function reorderCollectionFields(db, collectionSlug, orderedNames) {
  const collection = getCollection(db, collectionSlug);
  if (!collection) return null;
  const byName = new Map(collection.fields.map((f) => [f.name, f]));
  const fields = orderedNames.map((n) => byName.get(n)).filter(Boolean);
  if (fields.length !== collection.fields.length) return collection; // stale client order, ignore
  db.prepare('UPDATE collections SET fields = ? WHERE id = ?').run(JSON.stringify(fields), collection.id);
  bumpContentVersion(db, collection.id);
  return getCollection(db, collectionSlug);
}

// Updates a field's label, type and options. The name (data key) is
// immutable so existing entry data keeps pointing at the same key.
// force: true applies the change even if it would break existing entry
// data (see previewFieldChange); the break is still logged.
export function updateCollectionField(db, collectionSlug, fieldName, props) {
  const collection = getCollection(db, collectionSlug);
  if (!collection) return null;
  const existing = collection.fields.find((f) => f.name === fieldName);
  if (!existing) return collection;
  const next: Record<string, any> = {
    name: existing.name,
    label: (props.label || '').trim() || existing.label,
    type: FIELD_TYPES.includes(props.type) ? props.type : existing.type,
  };
  for (const k of FIELD_OPTIONS) {
    const v = props[k];
    if (v === undefined || v === null || v === '' || v === false) continue;
    if (k === 'access' && (v === 'public' || !isCounterType(next.type))) continue;
    if (k === 'maxKeys') {
      // Stored normalized; dropped (default applies) when not a positive number.
      if (next.type === 'countermap' && Math.floor(Number(v)) >= 1) next[k] = mapMaxKeys({ maxKeys: v });
      continue;
    }
    next[k] = v;
  }
  if (!isCounterType(next.type)) {
    const result = previewFieldChange(db, collection, next);
    if (!result.ok && !props.force) throw new SchemaImpactError(result);
    if (!result.ok && props.force) logForcedSchemaChange(collection.slug, next.name, result);
  }
  const fields = collection.fields.map((f) => (f.name === fieldName ? next : f));
  db.prepare('UPDATE collections SET fields = ? WHERE id = ?').run(JSON.stringify(fields), collection.id);
  bumpContentVersion(db, collection.id);
  return getCollection(db, collectionSlug);
}

// Server-side enforcement of field options. Returns human-readable error
// strings; empty array means the data is valid. Pass db (and excludeEntryId
// for edits/upserts) to also enforce unique fields; without db the unique
// check is skipped.
export function validateEntryData(collection, data, { db = null, excludeEntryId = 0 }: any = {}) {
  const errors: string[] = [];
  for (const f of collection.fields) {
    if (isCounterType(f.type)) continue;
    const v = data[f.name];
    const empty = v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
    if (f.required && (empty || v === false)) {
      errors.push(`${f.label} is required.`);
      continue;
    }
    if (empty) continue;
    if (f.unique && db && (typeof v === 'string' || typeof v === 'number')) {
      const dup = db
        .prepare('SELECT slug FROM entries WHERE collection_id = ? AND id != ? AND json_extract(data, ?) = ? LIMIT 1')
        .get(collection.id, excludeEntryId, `$.${f.name}`, v);
      if (dup) errors.push(`${f.label} must be unique; "${v}" is already used by entry ${dup.slug}.`);
    }
    if (f.type === 'number') {
      if (typeof v !== 'number' || Number.isNaN(v)) errors.push(`${f.label} must be a number.`);
      else {
        if (f.min !== undefined && v < Number(f.min)) errors.push(`${f.label} must be at least ${f.min}.`);
        if (f.max !== undefined && v > Number(f.max)) errors.push(`${f.label} must be at most ${f.max}.`);
      }
    } else if (f.type === 'text' || f.type === 'markdown' || f.type === 'image') {
      const s = String(v);
      if (f.minlength && s.length < Number(f.minlength)) errors.push(`${f.label} must be at least ${f.minlength} characters.`);
      if (f.maxlength && s.length > Number(f.maxlength)) errors.push(`${f.label} must be at most ${f.maxlength} characters.`);
      if (f.pattern) {
        try {
          if (!new RegExp(`^(?:${f.pattern})$`).test(s)) errors.push(`${f.label} does not match the required pattern.`);
        } catch {
          // invalid stored pattern never blocks saving
        }
      }
    } else if (f.type === 'date') {
      const s = String(v);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) errors.push(`${f.label} must be a date (YYYY-MM-DD).`);
      else {
        if (f.min && s < f.min) errors.push(`${f.label} must be on or after ${f.min}.`);
        if (f.max && s > f.max) errors.push(`${f.label} must be on or before ${f.max}.`);
      }
    } else if (f.type === 'datetime') {
      const s = String(v);
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(s)) {
        errors.push(`${f.label} must be an ISO 8601 UTC datetime (YYYY-MM-DDTHH:MM:SSZ).`);
      } else {
        if (f.min && s < f.min) errors.push(`${f.label} must be on or after ${f.min}.`);
        if (f.max && s > f.max) errors.push(`${f.label} must be on or before ${f.max}.`);
      }
    }
  }
  return errors;
}

// Archives the field instead of deleting it outright: its exact definition
// (type, constraints) moves to archived_fields, so restoreCollectionField
// can bring it back without retyping anything. Entry data for the field was
// already untouched either way (stays in the entry's JSON blob regardless).
export function removeCollectionField(db, collectionSlug, fieldName) {
  const collection = getCollection(db, collectionSlug);
  if (!collection) return null;
  const removed = collection.fields.find((f) => f.name === fieldName);
  if (!removed) return collection;
  const fields = collection.fields.filter((f) => f.name !== fieldName);
  const archived = [...collection.archived_fields, { ...removed, removed_at: new Date().toISOString() }];
  db.prepare('UPDATE collections SET fields = ?, archived_fields = ? WHERE id = ?').run(JSON.stringify(fields), JSON.stringify(archived), collection.id);
  bumpContentVersion(db, collection.id);
  return getCollection(db, collectionSlug);
}

// Restores an archived field to its exact prior definition. Errors if a
// live field with the same name already exists (re-add manually instead;
// picking which one wins isn't this function's call to make). Entries
// created while the field was archived may not satisfy its old constraints
// (required/unique/etc); same impact-check gate as add/update, force: true
// overrides it.
export function restoreCollectionField(db, collectionSlug, fieldName, force = false) {
  const collection = getCollection(db, collectionSlug);
  if (!collection) return null;
  const restored = collection.archived_fields.find((f) => f.name === fieldName);
  if (!restored) return collection;
  if (collection.fields.some((f) => f.name === fieldName)) {
    throw new Error(`A field named "${fieldName}" already exists; remove or rename it before restoring the archived one.`);
  }
  const { removed_at, ...field } = restored;
  if (!isCounterType(field.type)) {
    const result = previewFieldChange(db, collection, field);
    if (!result.ok && !force) throw new SchemaImpactError(result);
    if (!result.ok && force) logForcedSchemaChange(collection.slug, field.name, result);
  }
  const fields = [...collection.fields, field];
  const archived = collection.archived_fields.filter((f) => f.name !== fieldName);
  db.prepare('UPDATE collections SET fields = ?, archived_fields = ? WHERE id = ?').run(JSON.stringify(fields), JSON.stringify(archived), collection.id);
  bumpContentVersion(db, collection.id);
  return getCollection(db, collectionSlug);
}

// How many entries carry a real value per field, and how unique those values
// are. Shown before a field delete so its impact is visible. One table scan
// for every field: per-field queries cost 2 scans each (930ms on prod articles).
export function fieldUsage(db, collectionId, fieldNames) {
  if (!fieldNames.length) return {};
  const cols = fieldNames.map((_, i) => `COUNT(NULLIF(json_extract(data, ?${i + 2}), '')) AS f${i}, COUNT(DISTINCT NULLIF(json_extract(data, ?${i + 2}), '')) AS d${i}`).join(', ');
  const row = db.prepare(`SELECT COUNT(*) AS total, ${cols} FROM entries WHERE collection_id = ?1`).get(collectionId, ...fieldNames.map((n) => `$.${n}`));
  return Object.fromEntries(fieldNames.map((n, i) => [n, { total: row.total, filled: row[`f${i}`], distinct: row[`d${i}`] }]));
}

export function deleteCollection(db, slug) {
  db.prepare('DELETE FROM collections WHERE slug = ?').run(slug);
  bumpContentVersion(db);
}

// ---- Entries -------------------------------------------------------------

function parseEntry(row) {
  if (!row) return null;
  return {
    ...row,
    data: JSON.parse(row.data),
    published_data: row.published_data ? JSON.parse(row.published_data) : null,
  };
}

// q: matched against the entry's raw JSON data and slug (substring, case-insensitive).
// status: display state, same split as entryState(). 'published' is live now,
// 'scheduled' is published with a future date (listed soonest first).
const STATE_SQL: Record<string, string> = {
  draft: "status = 'draft'",
  published: "status = 'published' AND published_at <= datetime('now')",
  scheduled: "status = 'published' AND published_at > datetime('now')",
};

// The date an entry shows readers: its own date field when it has one, else
// when it went live here. Keep in step with migrations/project/009.
const POST_DATE_SQL = "COALESCE(NULLIF(json_extract(data, '$.published_at'), ''), NULLIF(json_extract(data, '$.published'), ''), NULLIF(json_extract(data, '$.date'), ''), published_at)";

export function postDate(e): string {
  return String(e.data?.published_at || e.data?.published || e.data?.date || e.published_at || '');
}

// Entries for the calendar, without reading bodies into JS. Published ones sit
// on their post date, scheduled ones on their go-live time.
export function datedEntries(db, collection, from: string, to: string) {
  const label = collection.fields.find((f) => f.type === 'text')?.name ?? '';
  const pick = (when: string, state: string) => db
    .prepare(`SELECT slug, status, published_at, ${when} AS day, json_extract(data, '$."' || ? || '"') AS label FROM entries WHERE collection_id = ? AND ${STATE_SQL[state]} AND ${when} >= ? AND ${when} < ? ORDER BY ${when} LIMIT 1000`)
    .all(label.replaceAll('"', ''), collection.id, from, to);
  return [...pick(POST_DATE_SQL, 'published'), ...pick('published_at', 'scheduled')];
}

// Post dates of the live entries plus the values they can be filtered by.
// Reads every entry once, then answers from memory until content changes.
let patternCache: any = null;
export function patternRows(db, collection) {
  if (patternCache?.db !== db || patternCache.gen !== db.gen || patternCache.id !== collection.id) {
    const fields = collection.fields.filter((f) => ['text', 'relation', 'boolean', 'number'].includes(f.type) && !f.multiple).slice(0, 12);
    const columns = fields.map((f, i) => `, json_extract(data, '$."${f.name.replace(/["'\\]/g, '')}"') AS v${i}`).join('');
    const rows = db.prepare(`SELECT ${POST_DATE_SQL} AS day${columns} FROM entries WHERE collection_id = ? AND ${STATE_SQL.published}`).all(collection.id);
    // Worth filtering by: a few values that repeat, not titles or ids.
    const filters = fields.map((f, i) => {
      const n = new Map<string, number>();
      for (const r of rows) if (r[`v${i}`] !== null && r[`v${i}`] !== '') n.set(String(r[`v${i}`]), (n.get(String(r[`v${i}`])) || 0) + 1);
      return { name: f.name, label: f.label || f.name, column: `v${i}`, values: [...n].sort((a, b) => b[1] - a[1]) };
    }).filter((f) => f.values.length > 1 && f.values.length <= 200 && f.values.length < rows.length / 2);
    patternCache = { db, gen: db.gen, id: collection.id, rows, filters };
  }
  return patternCache;
}

// edited: also report whether a published entry has saved changes not live yet.
// between: [from, to] UTC go-live range, inclusive (one day of the calendar).
export function listEntries(db, collectionId, { limit = 50, offset = 0, q = '', status = '', between = null, edited = false }: any = {}) {
  const where = ['collection_id = ?'];
  const args: any[] = [collectionId];
  if (q) { where.push('(data LIKE ? ESCAPE \'\\\' OR slug LIKE ? ESCAPE \'\\\')'); const like = `%${likeEscape(q)}%`; args.push(like, like); }
  if (Object.hasOwn(STATE_SQL, status)) where.push(STATE_SQL[status]);
  if (between) { where.push('published_at BETWEEN ? AND ?'); args.push(...between); }
  const order = status === 'scheduled' ? 'published_at, id' : 'updated_at DESC, id';
  return db
    .prepare(`SELECT id, slug, status, data, updated_at, published_at${edited ? ', published_data' : ''} FROM entries WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .all(...args, limit, offset)
    .map((r) => {
      if (!edited) return { ...r, data: JSON.parse(r.data) };
      const { published_data, ...e } = parseEntry(r);
      return { ...e, edited: hasUnpublishedChanges({ ...e, published_data }) };
    });
}

export function countEntries(db, collectionId, { q = '', status = '' }: any = {}) {
  const where = ['collection_id = ?'];
  const args: any[] = [collectionId];
  if (q) { where.push('(data LIKE ? ESCAPE \'\\\' OR slug LIKE ? ESCAPE \'\\\')'); const like = `%${likeEscape(q)}%`; args.push(like, like); }
  if (Object.hasOwn(STATE_SQL, status)) where.push(STATE_SQL[status]);
  return db.prepare(`SELECT COUNT(*) AS n FROM entries WHERE ${where.join(' AND ')}`).get(...args).n;
}

// Entries per display state and collection, answered from the covering index
// (no entry body is read). Map: collection id -> counts plus next go-live.
export function entryCounts(db): Map<number, { draft: number; published: number; scheduled: number; total: number }> {
  const rows = db.prepare(`SELECT collection_id AS id, COUNT(*) AS total, SUM(status = 'draft') AS draft,
      SUM(status = 'published' AND published_at > datetime('now')) AS scheduled
    FROM entries GROUP BY collection_id`).all();
  return new Map(rows.map((r) => [r.id, { draft: r.draft, scheduled: r.scheduled ?? 0, published: r.total - r.draft - (r.scheduled ?? 0), total: r.total }]));
}

// Go-live times still ahead, soonest first, for the publishing calendar.
export function scheduledTimes(db, collectionId): string[] {
  return db.prepare(`SELECT published_at FROM entries WHERE collection_id = ? AND ${STATE_SQL.scheduled} ORDER BY published_at`).all(collectionId).map((r) => r.published_at);
}

function likeEscape(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

// Row label: trimmed value of the collection's first field with content,
// else the entry's UUID. Entries have no built-in title on purpose: the CMS
// also stores things (wallpapers, stats, arbitrary JSON) that have none.
export function entryLabel(entry, collection) {
  for (const f of collection.fields) {
    const v = entry.data?.[f.name];
    if (v === undefined || v === null || v === '' || typeof v === 'boolean') continue;
    const text = (typeof v === 'object' ? JSON.stringify(v) : String(v)).replace(/\s+/g, ' ').trim();
    if (text) return text.length > 80 ? `${text.slice(0, 80)}\u2026` : text;
  }
  return entry.slug;
}

export function getEntry(db, collectionId, slug) {
  return parseEntry(db.prepare('SELECT * FROM entries WHERE collection_id = ? AND slug = ?').get(collectionId, slug));
}

export function getEntryById(db, id) {
  return parseEntry(db.prepare('SELECT * FROM entries WHERE id = ?').get(id));
}

// Counter totals live in the counters table. A counter-named key in written
// data would otherwise persist and leak into the public snapshot.
function stripCounters(fields, data) {
  const out = { ...data };
  for (const f of fields) if (isCounterType(f.type)) delete out[f.name];
  return out;
}

export function createEntry(db, collection, { data, slug: requestedSlug = undefined }: { data: any; slug?: string }) {
  data = stripCounters(collection.fields, data);
  const exists = (s) => !!getEntry(db, collection.id, s);
  const slug = requestedSlug ? uniqueSlug(slugify(requestedSlug), exists) : randomUUID();
  const info = db
    .prepare('INSERT INTO entries (collection_id, slug, data) VALUES (?, ?, ?)')
    .run(collection.id, slug, JSON.stringify(data));
  return getEntryById(db, info.lastInsertRowid);
}

// Updates an entry, recording a backward field-level delta as a revision:
// only fields whose value changed are stored, holding the PREVIOUS value.
export function updateEntry(db, entry, { data, preserveTimestamps = false }: { data: any; preserveTimestamps?: boolean }) {
  const col = db.prepare('SELECT fields, revisions_keep FROM collections WHERE id = ?').get(entry.collection_id);
  data = stripCounters(JSON.parse(col.fields), data);
  const delta: Record<string, any> = {};
  const fieldNames = new Set([...Object.keys(entry.data), ...Object.keys(data)]);
  for (const name of fieldNames) {
    const before = entry.data[name];
    const after = data[name];
    if (JSON.stringify(before) !== JSON.stringify(after)) delta[name] = before ?? null;
  }
  if (Object.keys(delta).length === 0) return getEntryById(db, entry.id);

  const keep = col.revisions_keep ?? REVISIONS_KEEP;

  // Savepoint instead of BEGIN so batch callers can hold an outer transaction.
  db.exec('SAVEPOINT update_entry');
  try {
    if (keep > 0) db.prepare('INSERT INTO revisions (entry_id, changed) VALUES (?, ?)').run(entry.id, JSON.stringify(delta));
    db.prepare(preserveTimestamps ? 'UPDATE entries SET data = ? WHERE id = ?' : "UPDATE entries SET data = ?, updated_at = datetime('now') WHERE id = ?").run(
      JSON.stringify(data),
      entry.id,
    );
    pruneRevisions(db, entry.id, keep);
    db.exec('RELEASE update_entry');
  } catch (err) {
    db.exec('ROLLBACK TO update_entry');
    db.exec('RELEASE update_entry');
    throw err;
  }
  return getEntryById(db, entry.id);
}

// Renames an entry's native slug (the public id in API URLs). Returns the
// slug actually applied (collision-suffixed). The published snapshot's slug
// follows along unless a user schema field deliberately set a different one.
export function renameEntry(db, entry, requestedSlug) {
  const wanted = slugify(String(requestedSlug));
  if (!wanted || wanted === entry.slug) return entry.slug;
  const slug = uniqueSlug(wanted, (s) => !!db.prepare('SELECT 1 FROM entries WHERE collection_id = ? AND slug = ? AND id != ?').get(entry.collection_id, s, entry.id));
  db.prepare('UPDATE entries SET slug = ? WHERE id = ?').run(slug, entry.id);
  if (entry.published_data && entry.published_data.slug === entry.slug) {
    db.prepare("UPDATE entries SET published_data = json_set(published_data, '$.slug', ?) WHERE id = ?").run(slug, entry.id);
  }
  if (entry.status === 'published') bumpContentVersion(db, entry.collection_id); // API URL changed
  return slug;
}

// at: optional go-live time (ISO 8601 or "YYYY-MM-DD HH:MM:SS", UTC). A future
// value keeps the entry status 'published' but hidden from the API until then;
// the read path gates on published_at <= now, so no timer or extra status.
export function publishEntry(db, entryId, { preserveTimestamps = false, at = '' }: { preserveTimestamps?: boolean; at?: string } = {}) {
  const entry = getEntryById(db, entryId);
  if (!entry) return null;
  if (at && Number.isNaN(new Date(at).getTime())) throw new Error('Invalid publish date.');
  const snapshot = { slug: entry.slug, ...entry.data };
  // A user schema field named "slug" left empty must not wipe the native
  // slug out of the API snapshot; a filled one wins on purpose.
  if (snapshot.slug === '' || snapshot.slug === null || snapshot.slug === undefined) snapshot.slug = entry.slug;
  // ponytail: first-time publish always stamps; preserve only re-publishes
  // A republish must not pull a still-scheduled entry live early.
  const keepTimestamp = !at && entry.published_at && (preserveTimestamps || entryState('published', entry.published_at) === 'scheduled');
  if (at) {
    db.prepare("UPDATE entries SET status = 'published', published_data = ?, published_at = ?, go_live = ? > datetime('now') WHERE id = ?").run(JSON.stringify(snapshot), sqlUtc(at), sqlUtc(at), entryId);
  } else {
    db.prepare(
      keepTimestamp
        ? "UPDATE entries SET status = 'published', published_data = ? WHERE id = ?"
        : "UPDATE entries SET status = 'published', published_data = ?, published_at = datetime('now'), go_live = 0 WHERE id = ?",
    ).run(JSON.stringify(snapshot), entryId);
  }
  bumpContentVersion(db, entry.collection_id);
  return getEntryById(db, entryId);
}

// True when a published entry's draft data differs from what the API is
// currently serving, i.e. a republish is pending. Draft-only entries return
// false: they are simply unpublished, not "changed since publish".
export function hasUnpublishedChanges(entry) {
  if (!entry || entry.status !== 'published' || !entry.published_data) return false;
  const snapshot: Record<string, any> = { slug: entry.slug, ...entry.data };
  if (!snapshot.slug) snapshot.slug = entry.slug;
  return JSON.stringify(snapshot) !== JSON.stringify(entry.published_data);
}

// Moves scheduled entries by whole days. Only the go-live time changes, so
// saved edits that are not live stay unpublished. All or nothing: an entry that
// would land in the past fails the move. Returns the number moved.
// ponytail: a day is 24 hours, so a move across a clock change shifts the local
// time by an hour in zones that have one.
export function shiftScheduled(db, collectionId, slugs: string[], days: number): number {
  const find = db.prepare(`SELECT id, slug, published_at FROM entries WHERE collection_id = ? AND slug = ? AND ${STATE_SQL.scheduled}`);
  const rows = slugs.map((s) => find.get(collectionId, s)).filter(Boolean)
    .map((r) => ({ ...r, at: new Date(new Date(isoUtc(r.published_at)).getTime() + days * 864e5) }));
  const past = rows.filter((r) => r.at.getTime() <= Date.now());
  if (past.length) throw new Error(`${past.length} of ${rows.length} entries would move into the past. Nothing was moved.`);
  if (!rows.length) return 0;
  const set = db.prepare('UPDATE entries SET published_at = ? WHERE id = ?');
  db.exec('BEGIN');
  try {
    for (const r of rows) set.run(sqlUtc(r.at.toISOString()), r.id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  bumpContentVersion(db, collectionId);
  return rows.length;
}

export function unpublishEntry(db, entryId) {
  const r = db.prepare("UPDATE entries SET status = 'draft', published_data = NULL, published_at = NULL, go_live = 0 WHERE id = ? RETURNING collection_id").get(entryId);
  if (r) bumpContentVersion(db, r.collection_id);
}

// Webhook event for a publish, or null when nothing changed for readers yet:
// a scheduled entry announces itself when it goes live (takeLive).
export function publishEvent(before, after): 'entry.publish' | 'entry.unpublish' | null {
  if (entryState(after.status, after.published_at) !== 'scheduled') return 'entry.publish';
  return before && entryState(before.status, before.published_at) === 'published' ? 'entry.unpublish' : null;
}

// Scheduled entries that went live since the last call. Each comes back once,
// also after a restart.
export function takeLive(db): { slug: string; collection: string; published_at: string }[] {
  return db.prepare(`UPDATE entries SET go_live = 0 WHERE go_live = 1 AND published_at <= datetime('now')
    RETURNING slug, published_at, (SELECT slug FROM collections WHERE id = collection_id) AS collection`).all();
}

export function nextGoLive(db): number {
  const at = db.prepare('SELECT min(published_at) AS at FROM entries WHERE go_live = 1').get().at;
  return at ? Date.parse(isoUtc(at)) : Infinity;
}

// Changes whenever the saved content does. Lets a writer say which text it read.
export function entryVersion(entry): string {
  return createHash('sha256').update(JSON.stringify(entry.data)).digest('hex').slice(0, 16);
}

export const TRASH_DAYS = 30;

// ponytail: old rows go when someone deletes or opens the trash, no timer.
function purgeTrash(db) {
  db.prepare("DELETE FROM trash WHERE deleted_at < datetime('now', ?)").run(`-${TRASH_DAYS} days`);
}

// Moves the entry with its revisions and counters to the trash.
export function deleteEntry(db, entryId) {
  const row = db.prepare('SELECT * FROM entries WHERE id = ?').get(entryId);
  if (!row) return;
  const rows = (table) => JSON.stringify(db.prepare(`SELECT * FROM ${table} WHERE entry_id = ?`).all(entryId));
  db.exec('SAVEPOINT delete_entry');
  try {
    purgeTrash(db);
    db.prepare('INSERT INTO trash (collection_id, slug, entry, revisions, counters) VALUES (?, ?, ?, ?, ?)')
      .run(row.collection_id, row.slug, JSON.stringify(row), rows('revisions'), rows('counters'));
    db.prepare('DELETE FROM entries WHERE id = ?').run(entryId);
    db.exec('RELEASE delete_entry');
  } catch (err) {
    db.exec('ROLLBACK TO delete_entry');
    db.exec('RELEASE delete_entry');
    throw err;
  }
  bumpContentVersion(db, row.collection_id);
}

export function trashCount(db, collectionId): number {
  return db.prepare("SELECT COUNT(*) AS n FROM trash WHERE collection_id = ? AND deleted_at >= datetime('now', ?)").get(collectionId, `-${TRASH_DAYS} days`).n;
}

export function listTrash(db, collection, { limit = 100 }: { limit?: number } = {}) {
  purgeTrash(db);
  return db.prepare('SELECT id, slug, deleted_at, entry FROM trash WHERE collection_id = ? ORDER BY deleted_at DESC, id DESC LIMIT ?').all(collection.id, clampLimit(limit))
    .map(({ entry, ...r }) => ({ ...r, label: entryLabel({ slug: r.slug, data: JSON.parse(JSON.parse(entry).data) }, collection) }));
}

// Puts an entry back as it was. It gets a new slug when the old one is taken,
// and comes back as a draft when its go-live time passed in the trash or its
// content no longer fits the collection.
export function restoreEntry(db, collection, trashId) {
  const t = db.prepare('SELECT * FROM trash WHERE id = ? AND collection_id = ?').get(trashId, collection.id);
  if (!t) return null;
  const { id: _, ...row } = JSON.parse(t.entry);
  const now = sqlUtc(new Date().toISOString());
  const missed = row.published_at > t.deleted_at && row.published_at <= now;
  if (row.status === 'published' && (missed || validateEntryData(collection, JSON.parse(row.data), { db }).length)) {
    Object.assign(row, { status: 'draft', published_data: null, published_at: null, go_live: 0 });
  }
  row.slug = uniqueSlug(t.slug, (s) => !!getEntry(db, collection.id, s));
  if (row.published_data && row.slug !== t.slug) {
    const live = JSON.parse(row.published_data);
    if (live.slug === t.slug) row.published_data = JSON.stringify({ ...live, slug: row.slug });
  }
  const insert = (table, r) => db.prepare(`INSERT INTO ${table} (${Object.keys(r).join(', ')}) VALUES (${Object.keys(r).map(() => '?').join(', ')})`).run(...Object.values(r));
  db.exec('SAVEPOINT restore_entry');
  let entryId;
  try {
    entryId = insert('entries', row).lastInsertRowid;
    for (const { id: _id, ...r } of JSON.parse(t.revisions)) insert('revisions', { ...r, entry_id: entryId });
    for (const r of JSON.parse(t.counters)) insert('counters', { ...r, entry_id: entryId });
    db.prepare('DELETE FROM trash WHERE id = ?').run(t.id);
    db.exec('RELEASE restore_entry');
  } catch (err) {
    db.exec('ROLLBACK TO restore_entry');
    db.exec('RELEASE restore_entry');
    throw err;
  }
  bumpContentVersion(db, collection.id);
  return getEntryById(db, entryId);
}

// ---- Revisions -----------------------------------------------------------

export function listRevisions(db, entryId) {
  return db
    .prepare('SELECT id, changed, created_at FROM revisions WHERE entry_id = ? ORDER BY id DESC')
    .all(entryId)
    .map((r) => ({ ...r, changed: JSON.parse(r.changed) }));
}

// Keep the newest `keep` and drop anything older than the age cap.
// keep = 0 means "revisions off": existing history is left to age out
// rather than wiped retroactively.
function pruneRevisions(db, entryId, keep = REVISIONS_KEEP) {
  if (keep > 0) db.prepare(
    `DELETE FROM revisions WHERE entry_id = ? AND id NOT IN (
       SELECT id FROM revisions WHERE entry_id = ? ORDER BY id DESC LIMIT ?
     )`,
  ).run(entryId, entryId, keep);
  db.prepare("DELETE FROM revisions WHERE entry_id = ? AND created_at < datetime('now', ?)").run(
    entryId,
    `-${REVISIONS_MAX_AGE_DAYS} days`,
  );
}

// Atomic revert: reconstruct the entry state as it was BEFORE the given
// revision by applying backward deltas from newest down to (and including)
// that revision, inside one transaction. The revert itself is saved as a
// normal revision, so it can be reverted too.
export function revertToRevision(db, entry, revisionId) {
  const revisions = db
    .prepare('SELECT id, changed FROM revisions WHERE entry_id = ? AND id >= ? ORDER BY id DESC')
    .all(entry.id, revisionId);
  if (revisions.length === 0 || revisions[revisions.length - 1].id !== revisionId) {
    throw new Error('Revision not found for this entry.');
  }
  const data = { ...entry.data };
  for (const rev of revisions) {
    const changed = JSON.parse(rev.changed);
    for (const [field, previous] of Object.entries(changed)) {
      if (field === '__title') continue; // legacy key from before titles were removed
      if (previous === null) delete data[field];
      else data[field] = previous;
    }
  }
  return updateEntry(db, entry, { data });
}

// ---- API keys ------------------------------------------------------------

function hashKey(key) {
  return createHash('sha256').update(key).digest('hex');
}

// Returns the plaintext key exactly once; only the hash is stored.
export function createApiKey(db, name, scope = 'read', mcp = false) {
  const key = `yn_${randomToken(24)}`;
  db.prepare('INSERT INTO api_keys (name, key_hash, scope, mcp) VALUES (?, ?, ?, ?)').run(name, hashKey(key), scope === 'write' ? 'write' : 'read', mcp ? 1 : 0);
  return key;
}

export function listApiKeys(db) {
  return db.prepare('SELECT id, name, scope, mcp, created_at, last_used_at FROM api_keys ORDER BY id').all();
}

export function revokeApiKey(db, id) {
  db.prepare('DELETE FROM api_keys WHERE id = ?').run(id);
}

export function setApiKeyMcp(db, id, mcp) {
  db.prepare('UPDATE api_keys SET mcp = ? WHERE id = ?').run(mcp ? 1 : 0, id);
}

// Truthy result carries { id, scope, mcp } for scope/MCP checks and rate limiting.
// Verified keys are cached per write generation: api_keys writes (create,
// revoke, last_used_at) bump db.gen, so a revoked key drops out immediately.
// Only valid keys are cached; misses pay the hash+SELECT like before, so an
// attacker probing random tokens cannot fill the map.
const keyCache = new WeakMap<object, { gen: number; map: Map<string, any> }>();
// The staleness cutoff string only needs second precision: rebuild it at most
// once a second instead of Date+toISOString on every request.
let cutoffAt = 0;
let cutoffStr = '';
function lastUsedCutoff() {
  const now = Date.now();
  if (now - cutoffAt >= 1000) {
    cutoffAt = now;
    cutoffStr = new Date(now - Number(process.env.LAST_USED_MS ?? 60000)).toISOString().slice(0, 19).replace('T', ' ');
  }
  return cutoffStr;
}
export function verifyApiKey(db, key) {
  if (!key) return null;
  let row;
  let e;
  if (db.gen !== undefined) {
    e = keyCache.get(db);
    if (!e || e.gen !== db.gen) keyCache.set(db, (e = { gen: db.gen, map: new Map() }));
    row = e.map.get(key);
  }
  if (row === undefined) {
    row = db.prepare('SELECT id, scope, mcp, last_used_at FROM api_keys WHERE key_hash = ?').get(hashKey(key));
    if (!row) return null;
    if (e && e.map.size < 256) e.map.set(key, row);
  }
  // last_used_at is informational: write it at most once a minute instead of
  // a WAL write on every API read.
  if (!row.last_used_at || row.last_used_at < lastUsedCutoff()) {
    db.prepare("UPDATE api_keys SET last_used_at = datetime('now') WHERE id = ?").run(row.id);
    // Keep the cached row's clock current so the hit path does not retrigger
    // the UPDATE on every request until the next generation refresh.
    row.last_used_at = new Date().toISOString().slice(0, 19).replace('T', ' ');
  }
  return row;
}

// ---- Published read path (API) -------------------------------------------

// LIMIT/OFFSET come off the wire as strings, and callers pass raw query
// params: coerce, floor, and clamp so a negative/NaN/huge value cannot
// become "LIMIT -5" or an unbounded scan.
function clampLimit(limit) {
  const n = Math.floor(Number(limit));
  return Number.isFinite(n) ? Math.min(100, Math.max(1, n)) : 50;
}

// ISO 8601 with Z so JS Date never misparses them as local time.
export function isoUtc(ts) {
  return typeof ts === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(ts) ? ts.replace(' ', 'T') + 'Z' : ts;
}

// Incoming timestamps (updated_since) normalize to the stored SQL format.
// Bare "YYYY-MM-DD HH:MM:SS" is taken as UTC as-is; anything else (ISO with
// Z, fractional seconds, or an offset) goes through Date so the comparison
// is a real timestamp comparison, not a string accident.
function sqlUtc(ts) {
  const s = String(ts);
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) return s;
  // Bare ISO without zone (2026-01-02T03:04:05) would parse as local time
  // and shift the cursor; treat as UTC like the SQL-form branch above.
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s)) return new Date(s.replace(' ', 'T') + 'Z').toISOString().slice(0, 19).replace('T', ' ');
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s.replace('T', ' ').replace(/Z$/, '') : d.toISOString().slice(0, 19).replace('T', ' ');
}

// updatedSince: ISO/SQLite timestamp; only entries touched after it (draft
// edits count, so incremental pulls see upcoming changes after republish).
// Entries published with a future go-live time, soonest first. Admin/write-key
// view: the public read path never returns these.
export function listScheduled(db, collectionId, { limit = 50 }: any = {}) {
  return db
    .prepare(
      `SELECT slug, published_at, updated_at FROM entries
       WHERE collection_id = ? AND status = 'published' AND published_at > datetime('now')
       ORDER BY published_at ASC LIMIT ?`,
    )
    .all(collectionId, clampLimit(limit))
    .map((r) => ({ slug: r.slug, publish_at: isoUtc(r.published_at), updated_at: isoUtc(r.updated_at) }));
}

// ---- Filter, sort, include (public list) ---------------------------------

// Bad filter/sort/include from the caller: 400 on REST, a tool error on MCP.
export class QueryError extends Error {}

const NOT_FILTERABLE = new Set(['markdown', 'json', 'image', 'counter', 'countermap']);
const jsonPath = (name) => `$."${name}"`;

// filters: [[field, value], ...], ANDed. sort: "field" or "-field". Returns SQL
// fragments with every name and value bound. An unknown field is an error, so a
// typo cannot silently return the whole collection.
// ponytail: json_extract scan per uncached request, expression indexes if a big collection needs it.
export function listQuery(fields, { filters = [], sort = '', q = '' }: { filters?: [string, any][]; sort?: string; q?: string } = {}) {
  const where: string[] = [];
  const args: any[] = [];
  if (q) { where.push("(published_data LIKE ? ESCAPE '\\' OR slug LIKE ? ESCAPE '\\')"); const like = `%${likeEscape(q)}%`; args.push(like, like); }
  for (const [name, raw] of filters) {
    const f = fields.find((x) => x.name === name);
    if (!f || NOT_FILTERABLE.has(f.type)) throw new QueryError(`Cannot filter by "${name}". Filterable fields: ${fields.filter((x) => !NOT_FILTERABLE.has(x.type)).map((x) => x.name).join(', ') || 'none'}.`);
    let value: any = String(raw);
    if (f.type === 'number') {
      value = Number(raw);
      if (value === 0 && String(raw).trim() === '' || !Number.isFinite(value)) throw new QueryError(`"${name}" needs a number.`);
    }
    if (f.type === 'boolean') {
      if (value !== 'true' && value !== 'false') throw new QueryError(`"${name}" needs true or false.`);
      // Entries saved without the field count as false.
      where.push('coalesce(json_extract(published_data, ?), 0) = ?');
      args.push(jsonPath(name), value === 'true' ? 1 : 0);
    } else if (f.type === 'relation') {
      // json_each reads a single slug and an array of slugs the same way.
      where.push('EXISTS (SELECT 1 FROM json_each(published_data, ?) AS j WHERE j.value = ?)');
      args.push(jsonPath(name), value);
    } else {
      where.push('json_extract(published_data, ?) = ?');
      args.push(jsonPath(name), value);
    }
  }
  let order = 'published_at DESC, id';
  const orderArgs: any[] = [];
  if (sort) {
    const desc = sort.startsWith('-');
    const name = desc ? sort.slice(1) : sort;
    const dir = desc ? 'DESC' : 'ASC';
    // Same precedence as the response: updated_at is always the row clock, a
    // user field named published_at wins over the row's.
    const f = name === 'updated_at' ? null : fields.find((x) => x.name === name);
    if (f && !NOT_FILTERABLE.has(f.type)) {
      order = `json_extract(published_data, ?) COLLATE NOCASE ${dir}, id`;
      orderArgs.push(jsonPath(name));
    } else if (!f && (name === 'updated_at' || name === 'published_at')) {
      order = `${name} ${dir}, id`;
    } else {
      throw new QueryError(`Cannot sort by "${name}".`);
    }
  }
  return { where, args, order, orderArgs };
}

// "author,tags" -> the relation fields to expand.
export function includeFields(fields, include) {
  return [...new Set(String(include).split(',').map((s) => s.trim()).filter(Boolean))].map((name) => {
    const f = fields.find((x) => x.name === name && x.type === 'relation' && x.collection);
    if (!f) throw new QueryError(`Cannot include "${name}": not a relation field.`);
    return f;
  });
}

// Replaces related slugs with the published entry, one level deep and one query
// per field. A target that is missing or not live stays a plain slug.
export function expandRelations(db, items, relFields) {
  for (const f of relFields) {
    const slugs = new Set<string>();
    for (const it of items) for (const s of [it[f.name]].flat()) if (typeof s === 'string' && s) slugs.add(s);
    const target = slugs.size ? db.prepare('SELECT id FROM collections WHERE slug = ?').get(f.collection) : null;
    if (!target) continue;
    const bySlug = new Map(
      db
        .prepare("SELECT slug, published_data, published_at, updated_at FROM entries WHERE collection_id = ? AND status = 'published' AND published_at <= datetime('now') AND slug IN (SELECT value FROM json_each(?))")
        .all(target.id, JSON.stringify([...slugs]))
        .map((r) => [r.slug, publicItem(r)]),
    );
    const swap = (s) => bySlug.get(s) ?? s;
    for (const it of items) if (it[f.name]) it[f.name] = Array.isArray(it[f.name]) ? it[f.name].map(swap) : swap(it[f.name]);
  }
  return items;
}

function publishedWhere(collectionId, updatedSince, query: any = null) {
  const where = ["collection_id = ? AND status = 'published' AND published_at <= datetime('now')"];
  const args: any[] = [collectionId];
  // published_at counts too: an entry that went live after the cursor was
  // taken (scheduled) has an old updated_at and would otherwise be skipped.
  if (updatedSince) { const c = sqlUtc(updatedSince); where.push('(updated_at > ? OR published_at > ?)'); args.push(c, c); }
  if (query) { where.push(...query.where); args.push(...query.args); }
  return { where, args };
}

// One row as the API shows it. published_at here is the entries table's
// publish-lifecycle clock, kept only as a fallback: a user-defined field of the
// same name (as ttb's articles schema has) is real entry data and must win, not
// be shadowed. updated_at is the opposite case: it is the cursor updated_since
// filters on, so the row's write clock always wins over a same-named data field
// (otherwise incremental pulls see stale values).
function publicItem(r) {
  const item = { published_at: isoUtc(r.published_at), ...JSON.parse(r.published_data), updated_at: isoUtc(r.updated_at) };
  if (!item.slug) item.slug = r.slug; // pre-fix snapshots missing the native slug
  return item;
}

// Live published rows matching the same filter as listPublished, so a sync
// client can tell a complete paged read from a short one.
export function countPublished(db, collectionId, updatedSince = '', query: any = null) {
  const { where, args } = publishedWhere(collectionId, updatedSince, query);
  return db.prepare(`SELECT COUNT(*) AS n FROM entries WHERE ${where.join(' AND ')}`).get(...args).n;
}

// query: the result of listQuery, or null for the default order.
export function listPublished(db, collectionId, { limit = 50, offset = 0, updatedSince = '', query = null }: any = {}) {
  const { where, args } = publishedWhere(collectionId, updatedSince, query);
  return db
    .prepare(
      `SELECT slug, published_data, published_at, updated_at FROM entries
       WHERE ${where.join(' AND ')}
       ORDER BY ${query?.order ?? 'published_at DESC, id'} LIMIT ? OFFSET ?`,
    )
    .all(...args, ...(query?.orderArgs ?? []), clampLimit(limit), Math.max(0, Math.floor(Number(offset) || 0)))
    .map(publicItem);
}

// Latest saved version of entries in any state (write scope only), with the
// same filters as the published list.
export function listSaved(db, collectionId, { status = 'all', limit = 50, offset = 0, updatedSince = '', query, sorted = false }: any) {
  const saved = (sql) => sql.replaceAll('published_data', 'data');
  const where = ['collection_id = ?', ...(STATE_SQL[status] ? [STATE_SQL[status]] : []), ...query.where.map(saved)];
  const args = [collectionId, ...query.args];
  if (updatedSince) { where.push('updated_at > ?'); args.push(sqlUtc(updatedSince)); }
  const order = sorted ? saved(query.order) : status === 'scheduled' ? 'published_at, id' : 'updated_at DESC, id';
  return db.prepare(`SELECT * FROM entries WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .all(...args, ...query.orderArgs, clampLimit(limit), Math.max(0, Math.floor(Number(offset) || 0)))
    .map(parseEntry);
}

// Entries published with a future date. Folded into the API ETag so a cached
// list refreshes the moment one goes live (time passing does not bump
// content_version). Index range scan over future rows only: near-free.
// slug -> id for the API hot path, valid for one content_version. Every path
// that adds/removes a collection or swaps its id bumps the version.
const collIdCache = new WeakMap<object, { v: string; ids: Map<string, number> }>();
export function collectionIdBySlug(db, slug, ver) {
  let e = collIdCache.get(db);
  if (!e || e.v !== ver) collIdCache.set(db, (e = { v: ver, ids: new Map() }));
  let id = e.ids.get(slug);
  if (id === undefined) {
    id = db.prepare('SELECT id FROM collections WHERE slug = ?').get(slug)?.id;
    if (id === undefined) return null;
    e.ids.set(slug, id);
  }
  return id;
}

const schedCache = new WeakMap<object, Map<number, { v: string; times: string[]; maxUpd: string; key: string; tag: string }>>();
// Opaque API ETag: HMAC of (content_version, still-scheduled count). Version
// bumps refresh the future timestamps; between bumps only time passing flips
// the count, so the tag flips exactly when a scheduled entry goes live. The
// HMAC keeps write frequency and the number of hidden scheduled entries from
// leaking to read-key holders through the tag. Memoized: per request cost is
// a compare unless (version, count) moved.
export function apiEtag(db, collectionId, secret) {
  const ver = collectionVersion(db, collectionId);
  let m = schedCache.get(db);
  if (!m) schedCache.set(db, (m = new Map()));
  let e = m.get(collectionId);
  if (!e || e.v !== ver) {
    const times = db.prepare("SELECT published_at FROM entries WHERE collection_id = ? AND status = 'published' AND published_at > datetime('now')").all(collectionId).map((r) => r.published_at);
    // Fold the write clock of live published rows into the tag so a republish
    // (same version, new content) still flips the ETag; version bumps alone
    // miss content_version-preserving writes like an updated_since cursor run.
    const maxUpd = db.prepare("SELECT max(updated_at) AS m FROM entries WHERE collection_id = ? AND status = 'published' AND published_at <= datetime('now')").get(collectionId)?.m ?? '';
    m.set(collectionId, (e = { v: ver, times, maxUpd, key: '', tag: '' }));
  }
  let n = 0;
  if (e.times.length) {
    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
    for (const t of e.times) if (t > now) n++;
  }
  const key = `${ver}.${n}.${e.maxUpd}`;
  if (e.key !== key) {
    e.key = key;
    e.tag = `"${createHmac('sha256', secret).update(`etag:${key}`).digest('base64url').slice(0, 16)}"`;
  }
  return e.tag;
}

// Publish date from an export dump, only when it is still in the future, so a
// restore or import keeps an entry scheduled instead of publishing it now.
export function futureAt(ts) {
  return ts && new Date(ts).getTime() > Date.now() ? String(ts) : '';
}

// Display state for admin: published with a future date is 'scheduled'.
export function entryState(status, publishedAt) {
  return status === 'published' && publishedAt && publishedAt > new Date().toISOString().slice(0, 19).replace('T', ' ') ? 'scheduled' : status;
}

export function getPublished(db, collectionId, slug) {
  const row = db
    .prepare("SELECT slug, published_data, published_at, updated_at FROM entries WHERE collection_id = ? AND slug = ? AND status = 'published' AND published_at <= datetime('now')")
    .get(collectionId, slug);
  if (!row) return null;
  return publicItem(row);
}
