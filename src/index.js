import Fastify from 'fastify'
import fastifyMultipart from '@fastify/multipart'
import fastifyStatic from '@fastify/static'
import fastifyCookie from '@fastify/cookie'
import { pipeline } from 'node:stream/promises'
import { createWriteStream, existsSync, mkdirSync, statSync, readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { randomUUID, randomBytes } from 'node:crypto'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import fetch from 'node-fetch'

import {
  initDb, importEnvKeys, getActiveKey, usedBytes,
  listKeys, createKey, revokeKey, deleteKey,
  recordFile, listFiles, getFile, deleteFileRecord,
} from './db.js'
import {
  assertAuthConfigured, registerAuthRoutes, requireSession,
} from './auth.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const UPLOADS_DIR = join(__dirname, '..', 'uploads')
const PUBLIC_DIR = join(__dirname, 'public')
const MAX_FILE_SIZE = parseInt(process.env.MAX_FILE_SIZE_MB || '100') * 1024 * 1024
const QUOTA_BYTES = Math.round(parseFloat(process.env.USER_QUOTA_GB || '20') * 1024 ** 3)
const QUOTA_LABEL = `${process.env.USER_QUOTA_GB || 20}GB`

if (!existsSync(UPLOADS_DIR)) mkdirSync(UPLOADS_DIR, { recursive: true })

assertAuthConfigured()

const app = Fastify({ logger: true })

async function authenticate(req, reply) {
  const auth = req.headers['authorization'] || ''
  const token = auth.replace(/^Bearer\s+/i, '').trim()
  const key = await getActiveKey(token)
  if (!key) {
    return reply.code(401).send({ error: 'Unauthorized. Provide a valid Bearer token.' })
  }
  req.uploader = key.created_by || `key:${key.id}`
}

await app.register(fastifyCookie, {
  secret: process.env.SESSION_SECRET || randomBytes(32).toString('hex'),
})
await app.register(fastifyMultipart, { limits: { fileSize: MAX_FILE_SIZE } })
await app.register(fastifyStatic, {
  root: UPLOADS_DIR,
  prefix: '/files/',
  decorateReply: false,
})

function buildPublicUrl(req, uuid, filename) {
  const base = process.env.CDN_HOST
    ? `https://${process.env.CDN_HOST}`
    : `${req.protocol}://${req.hostname}`
  return `${base}/files/${uuid}/${encodeURIComponent(filename)}`
}

function safeName(name) {
  return (name || 'file')
    .replace(/\//g, '_')
    .replace(/\.\./g, '_')
    .trim() || 'file'
}

function generateFilePath(originalName) {
  return { uuid: randomUUID(), name: safeName(originalName) }
}

function isValidUuid(uuid) {
  return typeof uuid === 'string' && !uuid.includes('/') && !uuid.includes('..')
}

registerAuthRoutes(app)

const adminHtml = readFileSync(join(PUBLIC_DIR, 'admin.html'), 'utf8')
app.get('/', { preHandler: requireSession }, async (req, reply) => {
  reply.type('text/html').send(adminHtml)
})

app.get('/health', async () => ({ status: 'ok', uptime: process.uptime() }))

app.post('/api/upload', { preHandler: authenticate }, (req, reply) => saveMultipart(req, reply, req.uploader))

app.post('/api/upload_from_url', { preHandler: authenticate }, (req, reply) => saveFromUrl(req, reply, req.uploader))

app.delete('/api/files/:uuid', { preHandler: authenticate }, async (req, reply) => {
  return removeFile(req.params.uuid, req.uploader, reply)
})

app.get('/api/admin/keys', { preHandler: requireSession }, async () => {
  return { keys: await listKeys() }
})

app.post('/api/admin/keys', { preHandler: requireSession }, async (req, reply) => {
  const { label } = req.body || {}
  const key = `cdn_${randomBytes(32).toString('hex')}`
  const created = await createKey({ label, key, createdBy: req.session.email || req.session.id })
  return reply.code(201).send({ key: created })
})

app.post('/api/admin/keys/:id/revoke', { preHandler: requireSession }, async (req, reply) => {
  const ok = await revokeKey(req.params.id)
  if (!ok) return reply.code(404).send({ error: 'Key not found or already revoked.' })
  return { revoked: req.params.id }
})

app.delete('/api/admin/keys/:id', { preHandler: requireSession }, async (req, reply) => {
  const ok = await deleteKey(req.params.id)
  if (!ok) return reply.code(404).send({ error: 'Key not found.' })
  return { deleted: req.params.id }
})

app.get('/api/admin/files', { preHandler: requireSession }, async (req) => {
  const files = await listFiles(sessionUploader(req))
  return {
    quota: { usedBytes: await usedBytes(sessionUploader(req)), limitBytes: QUOTA_BYTES },
    files: files.map(f => ({ ...f, url: buildPublicUrl(req, f.uuid, f.filename) })),
  }
})

app.post('/api/admin/upload', { preHandler: requireSession }, (req, reply) => saveMultipart(req, reply, sessionUploader(req)))

app.post('/api/admin/upload_from_url', { preHandler: requireSession }, (req, reply) => saveFromUrl(req, reply, sessionUploader(req)))

app.delete('/api/admin/files/:uuid', { preHandler: requireSession }, async (req, reply) => {
  return removeFile(req.params.uuid, sessionUploader(req), reply)
})

function sessionUploader(req) {
  return req.session.email || req.session.id
}

function safeSize(path) {
  try { return statSync(path).size } catch { return null }
}

async function atQuota(uploader, reply) {
  if (await usedBytes(uploader) >= QUOTA_BYTES) {
    reply.code(507).send({ error: `Storage quota of ${QUOTA_LABEL} reached.` })
    return true
  }
  return false
}

async function wouldExceedQuota(uploader, size, dir, reply) {
  if ((await usedBytes(uploader)) + (size || 0) > QUOTA_BYTES) {
    await rm(dir, { recursive: true, force: true })
    reply.code(507).send({ error: `Upload would exceed your ${QUOTA_LABEL} storage quota.` })
    return true
  }
  return false
}

async function saveMultipart(req, reply, uploader) {
  if (await atQuota(uploader, reply)) return
  const data = await req.file()
  if (!data) return reply.code(400).send({ error: 'No file provided.' })

  const { uuid, name } = generateFilePath(data.filename)
  const dir = join(UPLOADS_DIR, uuid)
  mkdirSync(dir, { recursive: true })
  const dest = join(dir, name)

  try {
    await pipeline(data.file, createWriteStream(dest))
  } catch (err) {
    app.log.error(err)
    await rm(dir, { recursive: true, force: true })
    return reply.code(500).send({ error: 'Failed to save file.' })
  }

  if (data.file.truncated) {
    await rm(dir, { recursive: true, force: true })
    return reply.code(413).send({ error: `File exceeds max size of ${process.env.MAX_FILE_SIZE_MB || 100}MB.` })
  }

  const size = safeSize(dest)
  if (await wouldExceedQuota(uploader, size, dir, reply)) return

  await recordFile({ uuid, filename: name, mimetype: data.mimetype, size, uploadedBy: uploader })

  return reply.code(201).send({
    url: buildPublicUrl(req, uuid, name),
    uuid, filename: name, mimetype: data.mimetype,
  })
}

async function saveFromUrl(req, reply, uploader) {
  if (await atQuota(uploader, reply)) return
  const { url } = req.body || {}
  if (!url) return reply.code(400).send({ error: 'Missing "url" in request body.' })

  let response
  try {
    response = await fetch(url, { size: MAX_FILE_SIZE })
    if (!response.ok) throw new Error(`Remote returned ${response.status}`)
  } catch (err) {
    return reply.code(422).send({ error: `Could not fetch URL: ${err.message}` })
  }

  const contentType = response.headers.get('content-type') || ''
  const guessedExt = contentType.split('/')[1]?.split(';')[0] || 'bin'
  const urlFileName = new URL(url).pathname.split('/').pop() || `file.${guessedExt}`
  const { uuid, name } = generateFilePath(urlFileName)
  const dir = join(UPLOADS_DIR, uuid)
  mkdirSync(dir, { recursive: true })
  const dest = join(dir, name)

  try {
    await pipeline(response.body, createWriteStream(dest))
  } catch (err) {
    await rm(dir, { recursive: true, force: true })
    return reply.code(500).send({ error: 'Failed to save file.' })
  }

  const size = safeSize(dest)
  if (await wouldExceedQuota(uploader, size, dir, reply)) return

  await recordFile({ uuid, filename: name, mimetype: contentType, size, sourceUrl: url, uploadedBy: uploader })

  return reply.code(201).send({
    url: buildPublicUrl(req, uuid, name),
    uuid, filename: name, source_url: url, mimetype: contentType,
  })
}

async function removeFile(uuid, uploader, reply) {
  if (!isValidUuid(uuid)) return reply.code(400).send({ error: 'Invalid id.' })

  const file = await getFile(uuid)
  if (!file || file.uploaded_by !== uploader) {
    return reply.code(404).send({ error: 'Not found.' })
  }

  const dirPath = join(UPLOADS_DIR, uuid)
  try {
    await rm(dirPath, { recursive: true, force: true })
    await deleteFileRecord(uuid)
    return { deleted: uuid }
  } catch {
    return reply.code(404).send({ error: 'Not found.' })
  }
}

await initDb()
await importEnvKeys()

const port = parseInt(process.env.PORT || '3000')
await app.listen({ port, host: '0.0.0.0' })
