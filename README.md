# self-hosted-cdn

A minimal, self-hosted file CDN built with Fastify. Upload files via API, serve them publicly.

## Features

- API key authentication (Bearer token)
- Upload files via multipart form data
- Upload files from a remote URL
- Delete files
- Files served statically at `/files/<filename>`
- Docker-ready, Dokoploy-compatible

## Quick Start (local)

```bash
cp .env.example .env
# Edit .env with your API key and domain

npm install
npm run dev
```

## Deploy on Dokoploy

1. Push this repo to GitHub/GitLab
2. In Dokoploy: **New Application → Git → Dockerfile**
3. Set port to `3000`
4. Add environment variables (see below)
5. Add a persistent **volume**: container path `/app/uploads`
6. Deploy

### Environment Variables

| Variable | Required | Description |
|---|---|---|
| `API_KEYS` | ✅ | Comma-separated API keys |
| `CDN_HOST` | ✅ | Your public domain e.g. `cdn.yourdomain.com` |
| `MAX_FILE_SIZE_MB` | ❌ | Max upload size in MB (default: 100) |
| `PORT` | ❌ | Port (default: 3000) |

### Generate an API key

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

---

## API

All write endpoints require `Authorization: Bearer <key>`.

### Upload a file

```bash
curl -X POST https://cdn.yourdomain.com/api/upload \
  -H "Authorization: Bearer YOUR_KEY" \
  -F "file=@photo.png"
```

Response:
```json
{
  "url": "https://cdn.yourdomain.com/files/uuid.png",
  "filename": "uuid.png",
  "original_name": "photo.png",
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
curl -X DELETE https://cdn.yourdomain.com/api/files/uuid.png \
  -H "Authorization: Bearer YOUR_KEY"
```

### Health check

```bash
curl https://cdn.yourdomain.com/health
```

### Serve a file (public, no auth)

```
GET https://cdn.yourdomain.com/files/<filename>
```
