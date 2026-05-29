import Fastify from 'fastify'
import fastifyMultipart from '@fastify/multipart'
import fastifyStatic from '@fastify/static'
import { pipeline } from 'node:stream/promises'
import { createWriteStream, existsSync, mkdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dirname } from 'node:path'
import fetch from 'node-fetch'

const __dirname = dirname(fileURLToPath(import.meta.url))
const UPLOADS_DIR = join(__dirname, '..', 'uploads')
const MAX_FILE_SIZE = parseInt(process.env.MAX_FILE_SIZE_MB || '100') * 1024 * 1024

if (!existsSync(UPLOADS_DIR)) mkdirSync(UPLOADS_DIR, { recursive: true })

const app = Fastify({ logger: true })

// --- Auth ---
const API_KEYS = new Set(
  (process.env.API_KEYS || '').split(',').map(k => k.trim()).filter(Boolean)
)

function authenticate(req, reply, done) {
  const auth = req.headers['authorization'] || ''
  const token = auth.replace(/^Bearer\s+/i, '').trim()
  if (!token || !API_KEYS.has(token)) {
    reply.code(401).send({ error: 'Unauthorized. Provide a valid Bearer token.' })
    return
  }
  done()
}

// --- Plugins ---
await app.register(fastifyMultipart, { limits: { fileSize: MAX_FILE_SIZE } })
await app.register(fastifyStatic, {
  root: UPLOADS_DIR,
  prefix: '/files/',
  decorateReply: false,
})

// --- Helpers ---
function buildPublicUrl(req, uuid, filename) {
  const base = process.env.CDN_HOST
    ? `https://${process.env.CDN_HOST}`
    : `${req.protocol}://${req.hostname}`
  return `${base}/files/${uuid}/${encodeURIComponent(filename)}`
}

// Preserve original filename but strip dangerous characters
function safeName(name) {
  return (name || 'file')
    .replace(/\//g, '_')   // no slashes
    .replace(/\.\./g, '_') // no traversal
    .trim() || 'file'
}

function generateFilePath(originalName) {
  const uuid = randomUUID()
  const name = safeName(originalName)
  return { uuid, name }
}

// --- Routes ---

// Health check
app.get('/health', async () => ({ status: 'ok', uptime: process.uptime() }))

// Upload file (multipart)
app.post('/api/upload', { preHandler: authenticate }, async (req, reply) => {
  const data = await req.file()
  if (!data) return reply.code(400).send({ error: 'No file provided.' })

  const { uuid, name } = generateFilePath(data.filename)
  const dir = join(UPLOADS_DIR, uuid)
  mkdirSync(dir, { recursive: true })

  try {
    await pipeline(data.file, createWriteStream(join(dir, name)))
  } catch (err) {
    app.log.error(err)
    return reply.code(500).send({ error: 'Failed to save file.' })
  }

  if (data.file.truncated) {
    return reply.code(413).send({ error: `File exceeds max size of ${process.env.MAX_FILE_SIZE_MB || 100}MB.` })
  }

  return reply.code(201).send({
    url: buildPublicUrl(req, uuid, name),
    uuid,
    filename: name,
    mimetype: data.mimetype,
  })
})

// Upload from URL
app.post('/api/upload_from_url', { preHandler: authenticate }, async (req, reply) => {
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

  try {
    await pipeline(response.body, createWriteStream(join(dir, name)))
  } catch (err) {
    return reply.code(500).send({ error: 'Failed to save file.' })
  }

  return reply.code(201).send({
    url: buildPublicUrl(req, uuid, name),
    uuid,
    filename: name,
    source_url: url,
    mimetype: contentType,
  })
})

// Delete a file (by uuid)
app.delete('/api/files/:uuid', { preHandler: authenticate }, async (req, reply) => {
  const { uuid } = req.params
  if (uuid.includes('/') || uuid.includes('..')) {
    return reply.code(400).send({ error: 'Invalid id.' })
  }
  const dirPath = join(UPLOADS_DIR, uuid)
  try {
    const { rm } = await import('node:fs/promises')
    await rm(dirPath, { recursive: true, force: true })
    return { deleted: uuid }
  } catch {
    return reply.code(404).send({ error: 'Not found.' })
  }
})

// Start
const port = parseInt(process.env.PORT || '3000')
await app.listen({ port, host: '0.0.0.0' })
