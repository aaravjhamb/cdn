# cdn

a minimal self hosted cdn! even the name is simple

## wanna make your own?

```bash
cp .env.example .env

npm install #or pnpm or bun if u fancy
npm run dev
```

Then open <http://localhost:3000> and log in with Hack Club - non hackclub support coming soon!

## how to setup hackclub auth

1. Register an OAuth application with [Hack Club Auth](https://auth.hackclub.com/docs/welcome).
2. Set the redirect URI to `https://<your-domain>/auth/callback` (or `http://localhost:3000/auth/callback` for local dev).
3. Put the client ID/secret in `HACKCLUB_CLIENT_ID` / `HACKCLUB_CLIENT_SECRET` in the env file.

scopes needed : `openid profile email name verification_status` (all community-accessible).

## Deploy on Dokploy - I use this so intructions!

1. In Dokploy: **New Application → Git → Dockerfile**
2. Set port to `3000`
3. Add environment variables
4. Add a persistent **volume**: container path `/app/uploads`
5. Provision a Postgres database and set `DATABASE_URL`
6. Deploy!

### Generate a session secret for env

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

---

## API docs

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

## ALL DONE!! 
hope ya enjoy this simple cdn - I hope i programmed it well and it has good uptime! (unlike SOME)