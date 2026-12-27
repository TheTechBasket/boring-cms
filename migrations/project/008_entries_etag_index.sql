-- Covers the ETag's max(updated_at) over live rows, so it stops reading whole
-- entry bodies. updated_at sits after published_at, which breaks the id
-- tiebreak of list paging: idx_entries_published stays for that.
CREATE INDEX idx_entries_etag
  ON entries (collection_id, status, published_at, updated_at);
