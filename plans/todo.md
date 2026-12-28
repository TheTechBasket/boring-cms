# Todo

- [ ] Push v0.27.0 and publish to npm: needs Amit's OK. After deploy, check the new index exists and slow ETag queries stop. PUBLISHING.md has the npm steps.
- [ ] Choose where daily backups go: `boring-cms backup` is built, nothing runs it yet. Options: Pi pull over Tailscale, or Cloudflare R2.
- [ ] Run the overdue ops checks: open boxes in local docs/private/ops-2026-10.md (admin page time, 5xx and 304 share, memory after 10 days).
- [ ] Review F5Bot keywords: was due 2026-11-19, steps in local docs/private/promotion.md. Posting stays on hold until Amit reopens it.
- [ ] Clearer draft result in MCP update_entry: on a live entry it only saves a draft. Say so in the result and name publish_entry.
- [ ] Ideas from the 2026-12-28 competitor check, not started: preview a draft on the site, author on revisions, image alt text, redirects for changed slugs.
- [ ] Use `_version` in our site sync scripts: skip unchanged collections. thetechbasket, heyfriend and quotedtale do not call it yet.
- [ ] Verify by hand: sharp upload, S3 on live R2, browser passkey, live Google login, `.mcp.json` in Claude Code.
- [ ] Human entry URLs per collection: a chosen field gives `/blog-posts/my-post`. UUID stays canonical.
- [ ] API stats per key and day: in-memory counters flushed on a timer, never a write per request.
- [ ] Media extras: alt text, virtual folders, WebP toggle. Low priority, the live library is almost empty.
