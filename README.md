# Boring CMS

Headless CMS that runs as a single Node process with SQLite. One deploy serves
multiple projects, each with its own database, API keys, and content model.
No build step, no framework, zero runtime dependencies.

[![Boring CMS launch video, 22 seconds](https://cdn.thetechbasket.com/2026/09/projects/boring-cms-launch-poster.webp)](https://www.thetechbasket.com/boring-cms/)

Watch the 22 second launch video on thetechbasket.com.

**What you get:**

- Admin UI with collections, custom fields, draft/publish workflow, field-level revisions with revert
- REST API with ETag caching and Bearer auth (read and write scopes)
- MCP server per project (Streamable HTTP) so AI agents can manage content
- Media library with local disk or S3-compatible storage (R2, MinIO, S3)
- Webhooks on publish/unpublish/delete
- Full export/import (JSON and CSV) with dry-run preview
- Passkeys (WebAuthn), Google OAuth, and email/password auth
- Per-project schema-as-code for version-controlled content models

## Quick start

```bash
npx boring-cms
```

Opens on `http://localhost:3000`. Create the admin account at `/setup`,
then manage everything under `/admin`. Data lives in `~/.boring-cms`
(override with `BORING_CMS_HOME`). On first run a `.env` with a random
`SECRET_KEY` is generated automatically.

## Configuration

All configuration is in `.env` inside the data directory. Environment
variables override the file.

| Variable | Default | Description |
|---|---|---|
| `SECRET_KEY` | auto-generated | Encrypts stored settings and signs session cookies. Back it up: losing it makes encrypted settings unreadable and logs everyone out. |
| `PORT` | `3000` | HTTP listen port. |
| `BORING_CMS_HOME` | `~/.boring-cms` | Data directory: databases, media, `.env`. |
| `TRUST_PROXY` | `0` | Set to `1` behind a reverse proxy that terminates TLS. Honors `X-Forwarded-*`, marks cookies `Secure`. Required for passkeys in production. |
| `FORCE_PASSWORD_RESET` | `0` | Set to `1` to force every user to choose a new password at next login. |

Google OAuth and S3 storage are configured from the admin UI under
Global Settings (not env vars).

## Content model

Each project is its own SQLite database. You define collections with
custom fields:

- **Field types:** text, markdown, number, boolean, date, datetime, json, image, relation, counter, countermap
- **Options per field:** required, unique, default value, help text, placeholder, and limits per type
- **Revisions:** field-level diffs with configurable retention, atomic revert to any prior version
- **Trash:** deleted entries can be restored for 30 days
- **Draft/publish:** edits stay in draft until you publish; the API serves the published snapshot

See [GUIDE.md](GUIDE.md) for every field type, the counter field with drop-in scripts for likes, views, polls and quizzes, and API usage.

## Admin UI

The admin provides: project management, collection editor, entry list with
search and filtering, a markdown editor, media library with drag-and-drop
upload, revision history, import/export, API key management, webhook
configuration, and user/auth settings.

## Content API

Create an API key under your project, then fetch content:

```bash
# List entries (supports limit, offset, updated_since)
# Body: { "items": [...], "total": <count for the same filter> }
curl -H "Authorization: Bearer yn_..." \
  http://localhost:3000/api/v1/<project>/<collection>

# Which collections changed: { "collections": { "<slug>": "<etag>" } }
curl -H "Authorization: Bearer yn_..." \
  http://localhost:3000/api/v1/<project>/_version

# Single entry by slug
curl -H "Authorization: Bearer yn_..." \
  http://localhost:3000/api/v1/<project>/<collection>/<slug>

# Filter, sort, and expand a relation field into the related entry
curl -g -H "Authorization: Bearer yn_..." \
  "http://localhost:3000/api/v1/<project>/<collection>?filter[category]=news&sort=-date&include=author"
```

Several filters must all match. An unknown field in `filter`, `sort` or
`include` returns `400`. `include` also works on a single entry; a related
entry that is not live stays a slug.

Responses carry an `ETag` per collection. Send `If-None-Match` for cheap
`304` responses until the next change in that collection. `/_version`
returns every collection's tag in one call (with its own ETag and `304`),
so a client can poll once and refetch only the collections that moved.
`HEAD` works on every route.

Every MCP tool is also callable over REST:
`POST /api/v1/<project>/call/<tool>` with tool arguments as JSON body
(write tools need a write-scope key).

### Media upload

Multipart upload with a write-scope key:

```bash
curl -H "Authorization: Bearer yn_..." \
  -F file=@photo.jpg -F path=uploads/2026/09 \
  http://localhost:3000/api/v1/<project>/media
```

Optional resized variants (320px, 1024px) when `sharp` is installed.
50 MB limit per file.

### Back up the whole instance

```bash
npx boring-cms backup                      # to data/backups/<time>, or pass a folder
npx boring-cms restore <folder>            # shows what would change
npx boring-cms restore <folder> --yes      # stop the server first
npx boring-cms restore <folder> --project blog --yes
```

In a git checkout, use `node lib/backup.ts` in place of `npx boring-cms`.

- Backup works while the server runs. It holds every database and the local media.
- `SECRET_KEY` is not in the backup. Keep a copy of `.env` somewhere else.
- Restore brings back entries and their schema together, so later schema
  changes are undone too. The data from before goes to `data/backups/`.
- A backup from an older version is upgraded on start. One from a newer
  version is refused.
- On a server with another `SECRET_KEY`, set `BACKUP_SECRET_KEY` to the old one.
- API keys revoked after the backup work again. Sync clients need one full sync.

### Export and import one project

```bash
# Export (write-scope key: drafts are included)
curl -f -H "Authorization: Bearer yn_..." \
  http://localhost:3000/api/v1/<project>/export > backup.json

# Restore: idempotent upsert by slug (write-scope key)
curl -X POST -H "Authorization: Bearer yn_..." \
  -H "Content-Type: application/json" --data-binary @backup.json \
  http://localhost:3000/api/v1/<project>/import
```

Restore applies schema then creates or updates each entry, preserving
publish state. Entries absent from the dump are left alone;
`?delete_missing=1` drops collections absent from the dump.

## MCP

Each project is an MCP server at `POST /mcp/<project>` (Streamable HTTP),
authenticated with Bearer API keys.

- **Read scope:** `list_collections`, `list_entries`, `get_entry`
- **Write scope:** drafts and scheduled entries, and the full entry lifecycle (create, update, publish, unpublish, delete, restore)
- **Rate limit:** 60 requests/min per key (`429` with `Retry-After`)

Agent edits are normal revertable revisions. The API keys page shows a
ready-to-paste config:

```json
{
  "mcpServers": {
    "my-site": {
      "type": "http",
      "url": "https://cms.example.com/mcp/my-site",
      "headers": { "Authorization": "Bearer yn_..." }
    }
  }
}
```

## Webhooks

Per-project webhook URL and optional HMAC secret under Project settings.
Fires on `entry.publish`, `entry.unpublish`, `entry.delete` with a JSON
payload (`event`, `project`, `collection`, `slug`, `at`). A scheduled entry
fires `entry.publish` when it goes live, not when you schedule it. With a secret,
includes an `X-Boring-Signature: sha256=<hex>` header. 10s timeout,
2 retries, never blocks other requests.

## Media storage

Local disk by default (`data/media/<project>/`). For production, add
S3-compatible storage under Global Settings (R2, MinIO, S3). Each project
picks its storage backend independently.

Uploads go browser-to-bucket via presigned PUT (bucket needs a CORS PUT
rule; falls back to server-side upload). "Migrate media to current storage"
copies files and rewrites entry URLs. "Sync storage" reconciles the bucket
against the library.

## Auth

- **Email + password:** default, always available as fallback
- **Passkeys (WebAuthn):** added from Account settings, requires `TRUST_PROXY=1` behind a proxy
- **Google OAuth:** configure `google_client_id` and `google_client_secret` in Global Settings; redirect URI is `https://<host>/auth/google/callback`

Google OAuth and passkeys are alternative login methods for existing
accounts only. They never create new users. The first account is created
at `/setup`; no one else can sign in unless you create their account first.
Set up from anywhere but localhost and the page asks for the setup token the
server printed in its log, so a scanner cannot claim a new install first.

Once a passkey or Google is set up, password login can be turned off from
Account. It re-enables itself if both alternatives disappear.
`FORCE_PASSWORD_RESET=1` is the break-glass path.

## Production deployment

One Node process plus a SQLite file. Runs on any small always-on box.
Node 24+ is the only requirement.

1. Install a pinned version:

   ```bash
   npm i -g boring-cms
   ```

2. Set a persistent data directory (not the throwaway `npx` cache):

   ```bash
   export BORING_CMS_HOME=/home/boring/.boring-cms
   ```

3. Write `.env` inside that directory:

   ```ini
   SECRET_KEY=<generate once, keep forever>
   PORT=3000
   TRUST_PROXY=1
   ```

   Generate `SECRET_KEY`:
   ```bash
   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
   ```

4. Keep it running with pm2:

   ```bash
   pm2 start "$(which boring-cms)" --name cms
   pm2 save && pm2 startup
   ```

5. Put a TLS reverse proxy (nginx, Caddy) in front, routing your domain
   to `127.0.0.1:3000` and forwarding `X-Forwarded-*` headers.

6. Open `https://cms.example.com/setup` and create the admin account.

## License

MIT
