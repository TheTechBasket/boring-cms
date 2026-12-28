-- API and MCP requests per half hour, project and kind (lib/stats.ts).
-- hist: 32 little-endian uint32 response-time buckets, so p95 can be merged.
CREATE TABLE request_stats (
  slot INTEGER NOT NULL, -- unix time / 1800
  project TEXT NOT NULL,
  kind TEXT NOT NULL, -- 'api' | 'mcp'
  n INTEGER NOT NULL,
  errors INTEGER NOT NULL, -- 5xx
  not_modified INTEGER NOT NULL, -- 304
  ms REAL NOT NULL, -- summed response time
  hist BLOB NOT NULL,
  PRIMARY KEY (slot, project, kind)
) WITHOUT ROWID;
