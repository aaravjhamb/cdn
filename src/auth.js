import { randomUUID } from 'node:crypto'

// --- Hack Club Auth (OAuth 2.0 / OIDC authorization-code flow) ---
const AUTH_BASE = process.env.HACKCLUB_AUTH_BASE || 'https://auth.hackclub.com'
const AUTHORIZE_URL = `${AUTH_BASE}/oauth/authorize`
const TOKEN_URL = `${AUTH_BASE}/oauth/token`
const IDENTITY_URL = `${AUTH_BASE}/api/v1/me`

const CLIENT_ID = process.env.HACKCLUB_CLIENT_ID
const CLIENT_SECRET = process.env.HACKCLUB_CLIENT_SECRET
// Scopes are community-accessible; tweak via env if your app has more grants.
const SCOPES = process.env.HACKCLUB_SCOPES || 'openid profile email name verification_status'

const SESSION_COOKIE = 'hc_session'
const STATE_COOKIE = 'hc_oauth_state'
const SESSION_TTL_DAYS = 7

export function assertAuthConfigured() {
  if (!CLIENT_ID || !CLIENT_SECRET) {
    throw new Error('HACKCLUB_CLIENT_ID and HACKCLUB_CLIENT_SECRET are required.')
  }
}

// Public base URL, used to construct the OAuth redirect_uri.
function baseUrl(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '')
  if (process.env.CDN_HOST) return `https://${process.env.CDN_HOST}`
  return `${req.protocol}://${req.hostname}`
}

function redirectUri(req) {
  return process.env.HACKCLUB_REDIRECT_URI || `${baseUrl(req)}/auth/callback`
}

const cookieOpts = {
  path: '/',
  httpOnly: true,
  sameSite: 'lax',
  secure: process.env.NODE_ENV === 'production',
  signed: true,
}

function encode(obj) {
  return Buffer.from(JSON.stringify(obj)).toString('base64url')
}
function decode(str) {
  try {
    return JSON.parse(Buffer.from(str, 'base64url').toString('utf8'))
  } catch {
    return null
  }
}

// --- Session helpers ---
export function readSession(req) {
  const raw = req.cookies?.[SESSION_COOKIE]
  if (!raw) return null
  const unsigned = req.unsignCookie(raw)
  if (!unsigned.valid || !unsigned.value) return null
  const session = decode(unsigned.value)
  if (!session || !session.exp || session.exp < Date.now()) return null
  return session
}

function setSession(reply, user) {
  const session = {
    ...user,
    exp: Date.now() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000,
  }
  reply.setCookie(SESSION_COOKIE, encode(session), {
    ...cookieOpts,
    maxAge: SESSION_TTL_DAYS * 24 * 60 * 60,
  })
}

function clearSession(reply) {
  reply.clearCookie(SESSION_COOKIE, { path: '/' })
}

// preHandler that gates the admin GUI + admin API on a valid session.
export function requireSession(req, reply, done) {
  const session = readSession(req)
  if (!session) {
    if (req.headers.accept?.includes('text/html')) {
      reply.redirect('/auth/login')
    } else {
      reply.code(401).send({ error: 'Not authenticated. Log in via Hack Club.' })
    }
    return
  }
  req.session = session
  done()
}

// --- OAuth routes ---
export function registerAuthRoutes(app) {
  // Kick off the OAuth flow.
  app.get('/auth/login', async (req, reply) => {
    const state = randomUUID()
    reply.setCookie(STATE_COOKIE, state, { ...cookieOpts, maxAge: 600 })
    const params = new URLSearchParams({
      client_id: CLIENT_ID,
      redirect_uri: redirectUri(req),
      response_type: 'code',
      scope: SCOPES,
      state,
    })
    reply.redirect(`${AUTHORIZE_URL}?${params.toString()}`)
  })

  // OAuth redirect target: validate state, exchange code, load identity.
  app.get('/auth/callback', async (req, reply) => {
    const { code, state, error: oauthError } = req.query || {}
    if (oauthError) return reply.code(400).send({ error: `Authorization failed: ${oauthError}` })
    if (!code) return reply.code(400).send({ error: 'Missing authorization code.' })

    const stateCookie = req.cookies?.[STATE_COOKIE]
    const unsigned = stateCookie ? req.unsignCookie(stateCookie) : { valid: false }
    if (!unsigned.valid || unsigned.value !== state) {
      return reply.code(400).send({ error: 'Invalid OAuth state.' })
    }
    reply.clearCookie(STATE_COOKIE, { path: '/' })

    let token
    try {
      const res = await fetch(TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri(req),
          client_id: CLIENT_ID,
          client_secret: CLIENT_SECRET,
        }),
      })
      if (!res.ok) throw new Error(`token endpoint returned ${res.status}`)
      token = await res.json()
    } catch (err) {
      req.log.error(err)
      return reply.code(502).send({ error: 'Failed to exchange authorization code.' })
    }

    let identity
    try {
      const res = await fetch(IDENTITY_URL, {
        headers: { Authorization: `Bearer ${token.access_token}` },
      })
      if (!res.ok) throw new Error(`identity endpoint returned ${res.status}`)
      const body = await res.json()
      identity = body.identity || body
    } catch (err) {
      req.log.error(err)
      return reply.code(502).send({ error: 'Failed to load Hack Club identity.' })
    }

    // Any authenticated Hack Club user is allowed in.
    setSession(reply, {
      id: identity.id,
      name: [identity.first_name, identity.last_name].filter(Boolean).join(' ') || identity.primary_email,
      email: identity.primary_email,
      slack_id: identity.slack_id,
      verification_status: identity.verification_status,
    })
    reply.redirect('/')
  })

  app.get('/auth/logout', async (req, reply) => {
    clearSession(reply)
    reply.redirect('/auth/login')
  })

  // Lightweight endpoint the GUI polls to learn who is logged in.
  app.get('/auth/me', async (req, reply) => {
    const session = readSession(req)
    if (!session) return reply.code(401).send({ error: 'Not authenticated.' })
    return { id: session.id, name: session.name, email: session.email }
  })
}
