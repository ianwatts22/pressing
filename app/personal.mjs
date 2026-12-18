import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
const origin = 'http://127.0.0.1:4357'
const clientId = process.env.VITE_SPOTIFY_CLIENT_ID
if (!clientId) throw Error('Set VITE_SPOTIFY_CLIENT_ID to your registered Spotify client ID')
async function runPrivate(name, args) {
  const { stdout } = await promisify(execFile)(
    'pnpm',
    ['exec', 'convex', 'run', '--prod', name, JSON.stringify(args)],
    {
      cwd: fileURLToPath(new URL('.', import.meta.url)),
      timeout: name === 'dialRunner:enroll' ? 110000 : 45000,
    },
  )
  return stdout.trim() ? JSON.parse(stdout) : null
}
async function preference(req, res) {
  const end = (status) => res.writeHead(status).end()
  if (req.method !== 'POST' || req.headers.origin !== origin || req.headers['x-audit'] !== 'local')
    return end(403)
  const hash = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
  const optional = (value) => value === null || hash(value)
  let body = ''
  req.setEncoding('utf8')
  for await (const part of req) {
    body += part
    if (body.length > 512) return end(413)
  }
  const { key, choice, expected } = JSON.parse(body)
  if (!hash(key)) return end(400)
  let result
  if (choice === undefined) result = (await runPrivate('preferences:lookup', { key })).choice
  else {
    if (!optional(choice) || !optional(expected)) return end(400)
    result = await runPrivate('preferences:update', { key, choice, expected })
    if (!result) return end(409)
  }
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ result }))
}
async function daily(req, res) {
  const end = (status) => res.writeHead(status).end()
  if (req.method !== 'POST' || req.headers.origin !== origin || req.headers['x-audit'] !== 'local')
    return end(403)
  let body = ''
  req.setEncoding('utf8')
  for await (const part of req) {
    body += part
    if (body.length > 24000) return end(413)
  }
  const {
    command,
    source,
    market,
    target,
    grant,
    fingerprint,
    lease,
    delay,
    cadence,
    anchor,
    id,
    operation,
  } = JSON.parse(body)
  let result
  switch (command) {
    case 'pairBudget':
      result = await runPrivate('searchBudget:status', {})
      break
    case 'pairs':
      result = await runPrivate('pairs:list', {})
      break
    case 'link':
      if (
        typeof grant !== 'string' ||
        !/^[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$/.test(grant) ||
        !/^p\.[\w-]{1,160}$/.test(source) ||
        !/^\w{22}$/.test(target) ||
        !['daily', 'weekly', 'manual'].includes(cadence) ||
        !/^[a-f0-9]{64}$/.test(anchor?.digest) ||
        ![anchor.apple, anchor.spotify].every((x) => Number.isSafeInteger(x) && x >= 0)
      )
        return end(400)
      result = await runPrivate('pairs:enroll', {
        grant,
        apple: source,
        spotify: target,
        cadence,
        anchor: { apple: anchor.apple, spotify: anchor.spotify, digest: anchor.digest },
      })
      break
    case 'pairControl':
      if (
        !/^[a-zA-Z0-9]{1,64}$/.test(id) ||
        !['daily', 'weekly', 'manual', 'sync', 'disconnect'].includes(operation)
      )
        return end(400)
      result = await runPrivate('pairs:control', { id, command: operation })
      break
    case 'search':
      result = await runPrivate('searchBudget:claim', {})
      break
    case 'searchPause': {
      const ms = Number(delay)
      if (!Number.isSafeInteger(ms) || ms <= 0 || ms > 7 * 86400000) return end(400)
      result = await runPrivate('searchBudget:block', { delayMs: ms })
      break
    }
    case 'status':
      result = await runPrivate('daily:status', {})
      break
    case 'key':
      result = await runPrivate('dialRunner:publicKey', {})
      break
    case 'enroll':
      if (
        typeof grant !== 'string' ||
        !/^[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$/.test(grant) ||
        !/^[a-z]{2}$/.test(market) ||
        !/^pl\.[\w-]{1,160}$/.test(source) ||
        !/^[a-zA-Z0-9]{22}$/.test(target) ||
        !/^[a-f0-9]{64}$/.test(fingerprint)
      )
        return end(400)
      result = await runPrivate('dialRunner:enroll', {
        source,
        market,
        target,
        grant,
        fingerprint,
      })
      break
    case 'reserve':
      if (!/^[a-zA-Z0-9]{22}$/.test(target)) return end(400)
      result = await runPrivate('daily:reserve', { target })
      break
    case 'release':
      if (!/^[a-zA-Z0-9]{1,64}$/.test(lease)) return end(400)
      result = await runPrivate('daily:release', { lease })
      break
    case 'sync':
      result = await runPrivate('daily:request', { manual: true })
      break
    case 'pause':
    case 'resume':
    case 'disconnect':
      result = await runPrivate('daily:control', { command })
      break
    default:
      return end(400)
  }
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ result }))
}

const soundCloudApproved = process.env.PASS_THE_SET_SOUNDCLOUD_APPROVED === 'true'
async function soundCloud(req, res) {
  const end = (status) => res.writeHead(status).end()
  if (req.method !== 'POST' || req.headers.origin !== origin || req.headers['x-audit'] !== 'local')
    return end(403)
  let body = ''
  for await (const part of req) {
    body += part
    if (body.length > 24000) return end(413)
  }
  const { command, grant, urn } = JSON.parse(body)
  if (command !== 'config') {
    if (!['connect', 'read', 'disconnect'].includes(command)) return end(400)
    if (typeof grant !== 'string' || !/^[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$/.test(grant))
      return end(400)
    if (urn !== undefined && (typeof urn !== 'string' || !/^soundcloud:playlists:\d{1,25}$/.test(urn)))
      return end(400)
  }
  const result =
    command === 'config'
      ? await runPrivate('soundcloud:config', {})
      : await runPrivate('soundcloud:request', { command, grant, urn })
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result))
}

async function issue() {
  const token = await runPrivate('musicKit:localDeveloperToken', {})
  if (typeof token !== 'string' || token.split('.').length !== 3) throw Error('MusicKit unavailable')
  return token
}
let pending,
  expires = 0
function developer() {
  if (!pending || Date.now() >= expires) {
    expires = Date.now() + 45 * 60 * 1000
    pending = issue().catch(() => {
      pending = null
      throw Error('MusicKit unavailable')
    })
  }
  return pending
}
const types = {
  html: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  woff2: 'font/woff2',
}
createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  // Apple's consent popup needs the opener origin to return authorization.
  res.setHeader('Referrer-Policy', 'strict-origin')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  const end = (status) => res.writeHead(status).end()
  if (req.headers.host !== '127.0.0.1:4357' || !req.url?.startsWith('/')) return end(403)
  const path = req.url.split('?')[0]
  try {
    if (soundCloudApproved && path === '/soundcloud') return await soundCloud(req, res)
    if (soundCloudApproved && req.method === 'GET' && path === '/auth/soundcloud/callback') {
      res.setHeader('Referrer-Policy', 'no-referrer')
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; script-src 'unsafe-inline'; frame-ancestors 'none'",
      )
      return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html>
<title>SoundCloud</title>Return to your playlist dashboard.
<script>
  const query = new URLSearchParams(location.search)
  history.replaceState(null, '', location.pathname)
  const state = query.get('state')
  if (state && window.opener) {
    window.opener.postMessage({ state, code: query.get('code') }, location.origin)
    window.close()
  }
</script>`)
    }
    if (path === '/daily') return await daily(req, res)
    if (path === '/set-report') {
      if (req.method !== 'POST' || req.headers.origin !== origin || req.headers['x-audit'] !== 'local')
        return end(403)
      let body = ''
      for await (const chunk of req) {
        body += chunk
        if (body.length > 320) return end(413)
      }
      let data
      try {
        data = JSON.parse(body)
      } catch {
        return end(400)
      }
      if (
        typeof data?.videoId !== 'string' ||
        !/^[\w-]{11}$/.test(data.videoId) ||
        typeof data.revision !== 'string' ||
        !/^[a-f0-9]{64}$/.test(data.revision) ||
        !Number.isSafeInteger(data.start)
      )
        return end(400)
      const result = await runPrivate('djData:report', {
        videoId: data.videoId,
        revision: data.revision,
        start: data.start,
      })
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result))
    }
    if (path === '/video-credits') {
      if (req.method !== 'POST' || req.headers.origin !== origin || req.headers['x-audit'] !== 'local')
        return end(403)
      let videoId = ''
      for await (const chunk of req) {
        videoId += chunk
        if (videoId.length > 11) return end(413)
      }
      if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return end(400)
      const result = JSON.parse(await runPrivate('dj:lookup', { videoId }))
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result))
    }
    if (path === '/catalog') {
      if (req.method !== 'POST' || req.headers.origin !== origin || req.headers['x-audit'] !== 'local')
        return end(403)
      let body = ''
      for await (const part of req) {
        body += part
        if (body.length > 12) return end(413)
      }
      if (!/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(body)) return end(400)
      const result = await runPrivate('catalog:lookup', { isrc: body })
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result))
    }
    if (path === '/preference') return await preference(req, res)
    if (path === '/config') {
      if (req.method !== 'POST' || req.headers.origin !== origin || req.headers['x-audit'] !== 'local')
        return end(403)
      const token = await developer()
      return res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ clientId, developer: token }))
    }
    if (req.method !== 'GET') return end(405)
    const file = path === '/' || path === '/auth/spotify/callback' ? '/index.html' : path
    if (file !== '/index.html' && !/^\/assets\/[a-zA-Z0-9_.-]+\.(js|css|woff2)$/.test(file)) return end(404)
    const content = await readFile(new URL('./dist/personal' + file, import.meta.url))
    const payload =
      soundCloudApproved && file === '/index.html'
        ? content.toString().replace('<head>', '<head><meta name="soundcloud-preview" content="enabled">')
        : content
    res.writeHead(200, { 'Content-Type': types[file.split('.').pop()] }).end(payload)
  } catch {
    end(503)
  }
}).listen(4357, '127.0.0.1', () => console.log('Pass the Set personal audit at ' + origin))
