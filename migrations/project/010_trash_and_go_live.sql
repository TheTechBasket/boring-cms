-- Deleted entries wait here for 30 days, so no query on entries has to know
-- about them. deleted_at sits before the bodies to keep the age check cheap.
CREATE TABLE trash (
  id INTEGER PRIMARY KEY,
  collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  deleted_at TEXT NOT NULL DEFAULT (datetime('now')),
  entry TEXT NOT NULL,     -- JSON: the entries row
  revisions TEXT NOT NULL, -- JSON: its revisions rows
  counters TEXT NOT NULL   -- JSON: its counters rows
);
CREATE INDEX idx_trash_collection ON trash (collection_id, deleted_at);

-- 1 while a scheduled entry still has to announce that it went live.
ALTER TABLE entries ADD COLUMN go_live INTEGER NOT NULL DEFAULT 0;
UPDATE entries SET go_live = 1 WHERE status = 'published' AND published_at > datetime('now');
CREATE INDEX idx_entries_go_live ON entries (published_at) WHERE go_live = 1;
