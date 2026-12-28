-- Calendar and publishing patterns: the date an article carries itself wins
-- over the moment it was published here (imports publish everything at once).
-- Same expression as POST_DATE_SQL in lib/content.ts.
CREATE INDEX idx_entries_post_date ON entries (
  collection_id,
  COALESCE(NULLIF(json_extract(data, '$.published_at'), ''), NULLIF(json_extract(data, '$.published'), ''), NULLIF(json_extract(data, '$.date'), ''), published_at)
) WHERE status = 'published';
