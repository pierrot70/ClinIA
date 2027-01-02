import {createServer} from 'node:http'
import {readFileSync, readdirSync} from 'node:fs'

// Only constants enter the upstream URLs. The request selects a complete route.
const backend = 'http://clinia_mongo_rs-backend-1:4000'
const routes = new Map([
  ['POST', '/api/auth/login'],
  ['POST', '/api/auth/login/sms'],
  ['POST', '/api/auth/login/mfa'],
  ['POST', '/api/auth/refresh'],
  ['POST', '/api/auth/logout'],
  ['GET', '/api/auth/session'],
  ['GET', '/api/auth/app-status'],
].map(([method, path]) => [method + ' ' + path, {method, url: backend + path}]))

function loadFiles() {
  const files = new Map([['/login', ['text/html', readFileSync('mobile-dist/staging-mfa/phone.html')]]])
  for (const f of readdirSync('mobile-dist/assets')) {
    if (/^phone-[\w-]+\.(js|css)$/.test(f)) {
      files.set('/assets/' + f, [f.endsWith('.js') ? 'text/javascript' : 'text/css', readFileSync('mobile-dist/assets/' + f)])
    }
  }
  return files
}

export function createMobileProxy({origin, allowed, files = loadFiles()}) {
  const host = new URL(origin).host
  return createServer(async (req, res) => {
    const fail = status => { res.writeHead(status); res.end() }
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'")
    const ip = req.headers['x-forwarded-for']?.split(',').at(-1).trim()
    if (req.headers.host !== host || !allowed.has(ip) || req.headers['x-forwarded-proto'] !== 'https') return fail(403)

    if (req.method === 'GET' && files.has(req.url)) {
      const [mime, body] = files.get(req.url)
      res.writeHead(200, {'Content-Type': mime + '; charset=utf-8'})
      return res.end(body)
    }
    // Match the original method and path exactly, including any query string.
    const route = routes.get(req.method + ' ' + req.url)
    if (!route) return fail(404)
    if (route.method === 'POST' && (req.headers.origin !== origin || !req.headers['content-type']?.startsWith('application/json'))) return fail(403)
    try {
      const headers = {origin, 'content-type': 'application/json'}
      for (const h of ['authorization', 'cookie']) if (req.headers[h]) headers[h] = req.headers[h]
      let body
      if (route.method === 'POST') {
        body = ''
        for await (const data of req) { body += data; if (body.length > 8192) return fail(413) }
        const input = JSON.parse(body)
        if (input.enroll) return fail(403)
      }
      const r = await fetch(route.url, {
        method: route.method, headers, body, redirect: 'error', signal: AbortSignal.timeout(18000),
      })
      const cookies = r.headers.getSetCookie().map(c => /;\s*secure\b/i.test(c) ? c : c + '; Secure')
      if (cookies.length) res.setHeader('Set-Cookie', cookies)
      res.writeHead(r.status, {'Content-Type': 'application/json'})
      res.end(await r.text())
    } catch {
      fail(502)
    }
  })
}

if (import.meta.main) {
  createMobileProxy({
    origin: process.env.PHONE_ORIGIN,
    allowed: new Set(process.env.PHONE_IPS.split(',')),
  }).listen(5190)
}
