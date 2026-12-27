# Plan

No active topic. Next work is at the top of `todo.md`.

## Notes

- Build time: 2026-12-27, `pnpm verify:pack`, not timed (19 s on 2026-11-05). Bench: `bash bench/run.sh node 1`, 11 s.

## Decisions

- Stay on Node and TypeScript. A Go or Rust rewrite would break `npx boring-cms` and existing installs, and the live load does not need it (measured 2026-12-27).
- Backup never holds SECRET_KEY, only a fingerprint. Restore takes the old key in `BACKUP_SECRET_KEY`.
- API filters use `filter[field]`, so parameters existing clients already send keep being ignored.
- Single binary: skipped, `npx` covers install. `deno compile` and `bun build --compile` both work if it is ever needed.

## Do not redo

- Pocketbase per project: process management eats the savings, and its admin UI is not a CMS editor.
- MySQL or Mongo: SQLite covers CMS workloads. Add an adapter only for a real need.
- GraphQL: add when a consumer needs it.
- WordPress WXR import: export/import covers it, with a one-off script for WXR to JSON.
- MCP registries: our MCP server is per project and private, so there is no public URL to register.
