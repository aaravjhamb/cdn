# self-hosted-cdn

A minimal, self-hosted file CDN built with Fastify. Upload files via API, serve them publicly, and manage everything from a web GUI secured with **Hack Club Auth**.

## Features

- **Admin GUI** at `/` — log in with Hack Club, create/revoke API keys, upload and delete files
- **Hack Club Auth** (OAuth 2.0 / OIDC) — any Hack Club account can sign in
- API key authentication (Bearer token) for the public write API
- API keys + file metadata stored in **Postgres**
- Upload files via multipart form data or from a remote URL
- Files served statically at `/files/<uuid>/<filename>`
- Docker-ready, Dokploy-compatible

## Architecture

```
src/
  index.js        Fastify server, public API + admin API, GUI serving
  db.js           Postgres pool, schema, API-key + file-metadata queries
  auth.js         Hack Club OAuth flow + signed-cookie sessions
  public/
    admin.html    Single-file admin GUI (HTML + CSS + JS)
uploads/          File storage (mount as a persistent volume)
```

## Quick Start (local)

```bash
cp .env.example .env
# Fill in DATABASE_URL, SESSION_SECRET, and Hack Club OAuth credentials

npm install
npm run dev
```

Then open <http://localhost:3000> and log in with Hack Club.

## Hack Club Auth setup

1. Register an OAuth application with [Hack Club Auth](https://auth.hackclub.com/docs/welcome).
2. Set the redirect URI to `https://<your-domain>/auth/callback` (or `http://localhost:3000/auth/callback` for local dev).
3. Put the client ID/secret in `HACKCLUB_CLIENT_ID` / `HACKCLUB_CLIENT_SECRET`.

Requested scopes default to `openid profile email name verification_status` (all community-accessible). The OAuth flow:

```
/auth/login  → redirect to auth.hackclub.com/oauth/authorize
/auth/callback → exchange code at /oauth/token, load identity from /api/v1/me, set session cookie
/auth/logout → clear session
```

> **Note:** any authenticated Hack Club user can access the admin GUI. To restrict access, add an allowlist check in `src/auth.js` (in the `setSession` step of `/auth/callback`).

## Deploy on Dokploy

1. Push this repo to GitHub/GitLab
2. In Dokploy: **New Application → Git → Dockerfile**
3. Set port to `3000`
4. Add environment variables (see below)
5. Add a persistent **volume**: container path `/app/uploads`
6. Provision a Postgres database and set `DATABASE_URL`
7. Deploy

### Environment Variables

| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | ✅ | Postgres connection string (API keys + file metadata) |
| `SESSION_SECRET` | ✅ | Secret used to sign session cookies |
| `HACKCLUB_CLIENT_ID` | ✅ | Hack Club OAuth client ID |
| `HACKCLUB_CLIENT_SECRET` | ✅ | Hack Club OAuth client secret |
| `CDN_HOST` | ✅ | Your public domain e.g. `cdn.yourdomain.com` |
| `DATABASE_SSL` | ❌ | Set `false` for a local Postgres without TLS (default: on) |
| `HACKCLUB_REDIRECT_URI` | ❌ | Override the OAuth redirect (default: `https://<CDN_HOST>/auth/callback`) |
| `HACKCLUB_SCOPES` | ❌ | Override requested OAuth scopes |
| `MAX_FILE_SIZE_MB` | ❌ | Max upload size in MB (default: 100) |
| `API_KEYS` | ❌ | Comma-separated keys imported into the DB once on startup |
| `PORT` | ❌ | Port (default: 3000) |

### Generate a session secret

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

---

## API

All write endpoints require `Authorization: Bearer <key>`. Manage keys in the GUI.

### Upload a file

```bash
curl -X POST https://cdn.yourdomain.com/api/upload \
  -H "Authorization: Bearer YOUR_KEY" \
  -F "file=@photo.png"
```

Response:
```json
{
  "url": "https://cdn.yourdomain.com/files/<uuid>/photo.png",
  "uuid": "<uuid>",
  "filename": "photo.png",
  "mimetype": "image/png"
}
```

### Upload from URL

```bash
curl -X POST https://cdn.yourdomain.com/api/upload_from_url \
  -H "Authorization: Bearer YOUR_KEY" \
  -H "Content-Type: application/json" \
  -d '{"url": "https://example.com/image.png"}'
```

### Delete a file

```bash
curl -X DELETE https://cdn.yourdomain.com/api/files/<uuid> \
  -H "Authorization: Bearer YOUR_KEY"
```

### Health check

```bash
curl https://cdn.yourdomain.com/health
```

### Serve a file (public, no auth)

```
GET https://cdn.yourdomain.com/files/<uuid>/<filename>
```

## Admin API (session-protected, used by the GUI)

These require a valid Hack Club session cookie (set by logging in via the GUI):

| Method & path | Purpose |
|---|---|
| `GET /api/admin/keys` | List API keys |
| `POST /api/admin/keys` | Create a key (`{ "label": "…" }`) |
| `POST /api/admin/keys/:id/revoke` | Revoke a key |
| `DELETE /api/admin/keys/:id` | Delete a key record |
| `GET /api/admin/files` | List files |
| `POST /api/admin/upload` | Upload a file (multipart) |
| `POST /api/admin/upload_from_url` | Store a file from a URL |
| `DELETE /api/admin/files/:uuid` | Delete a file |
