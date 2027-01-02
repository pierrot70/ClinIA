// @vitest-environment node
import {afterAll, afterEach, beforeAll, beforeEach, expect, it, vi} from 'vitest'
import {request} from 'node:http'
import {once} from 'node:events'
import {createMobileProxy} from './mobile-proxy.mjs'

const origin = 'https://mobile.example.invalid:8443'
const ip = '192.0.2.1'
const upstream = vi.fn()
const proxy = createMobileProxy({
  origin, allowed: new Set([ip]),
  files: new Map([['/login', ['text/html', 'Test login']]]),
})

beforeAll(async () => {
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
})
afterAll(() => new Promise(resolve => proxy.close(resolve)))
beforeEach(() => {
  upstream.mockReset().mockImplementation(async () => Response.json({ok: true}))
  vi.stubGlobal('fetch', upstream)
})
afterEach(() => vi.unstubAllGlobals())

function call(method, path, {headers = {}, body = {}} = {}) {
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port: proxy.address().port, method, path,
      headers: {
        host: new URL(origin).host, origin, 'content-type': 'application/json; charset=UTF-8',
        'x-forwarded-for': ip, 'x-forwarded-proto': 'https', ...headers,
      },
    }, res => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { text += chunk })
      res.on('end', () => resolve({status: res.statusCode, headers: res.headers, text}))
    })
    req.on('error', reject)
    req.end(method === 'POST' ? JSON.stringify(body) : undefined)
  })
}

it.each([
  ['POST', 'login'], ['POST', 'login/sms'], ['POST', 'login/mfa'],
  ['POST', 'refresh'], ['POST', 'logout'], ['GET', 'session'], ['GET', 'app-status'],
])('uses the fixed backend for %s %s without following redirects', async (method, name) => {
  const path = '/api/auth/' + name
  expect((await call(method, path)).status).toBe(200)
  expect(upstream).toHaveBeenCalledTimes(1)
  const [url, options] = upstream.mock.calls[0]
  expect(url).toBe('http://clinia_mongo_rs-backend-1:4000' + path)
  expect(options).toMatchObject({method, redirect: 'error', headers: {origin}})
  expect(options.headers).not.toHaveProperty('x-forwarded-for')
})

it.each([
  ['GET', '/api/auth/login'], ['POST', '/api/auth/session'],
  ['GET', '/api/auth/session/'], ['GET', '/api/auth/session?test=1'],
  ['GET', '/api/other'], ['POST', '/api/auth/login/mfa/extra'],
  ['GET', 'https://other.example.invalid/api/auth/session'],
])('rejects unsupported %s %s locally', async (method, path) => {
  expect((await call(method, path)).status).toBe(404)
  expect(upstream).not.toHaveBeenCalled()
})

it.each([
  {host: 'other.example.invalid'}, {origin: 'https://other.example.invalid'},
  {'x-forwarded-proto': 'http'}, {'x-forwarded-for': '192.0.2.2'},
  {'x-forwarded-for': ip + ', 192.0.2.2'}, {'content-type': 'text/plain'},
])('keeps the mobile access checks for %j', async headers => {
  expect((await call('POST', '/api/auth/login', {headers})).status).toBe(403)
  expect(upstream).not.toHaveBeenCalled()
})

it('serves the local login page only to allowed devices', async () => {
  expect(await call('GET', '/login')).toMatchObject({status: 200, text: 'Test login', headers: {'cache-control': 'no-store'}})
  expect((await call('GET', '/login', {headers: {'x-forwarded-for': '192.0.2.2'}})).status).toBe(403)
  expect(upstream).not.toHaveBeenCalled()
})

it('blocks enrollment and oversized requests before forwarding', async () => {
  expect((await call('POST', '/api/auth/login/mfa', {body: {enroll: true}})).status).toBe(403)
  expect((await call('POST', '/api/auth/login', {body: {data: 'a'.repeat(8193)}})).status).toBe(413)
  expect(upstream).not.toHaveBeenCalled()
})

it('preserves the MFA challenge, secure cookies and the authenticated session', async () => {
  const challenge = {mfaRequired: true, mfaChallenge: 'fixture', smsTarget: '***', authenticator: true}
  upstream.mockResolvedValueOnce(Response.json({data: challenge}, {status: 202}))
    .mockResolvedValueOnce(Response.json({data: {user: {role: 'SUPERADMIN'}}}, {headers: {'set-cookie': 'test=fixture; HttpOnly'}}))
    .mockResolvedValueOnce(Response.json({data: {user: {role: 'SUPERADMIN'}}}))
  const login = await call('POST', '/api/auth/login', {body: {email: 'test@example.invalid', password: 'fixture'}})
  expect(login.status).toBe(202)
  expect(JSON.parse(login.text).data).toEqual(challenge)
  const body = {
    mfaChallenge: JSON.parse(login.text).data.mfaChallenge, code: '123456',
    method: 'totp', rememberDevice: false, enroll: false,
  }
  const mfa = await call('POST', '/api/auth/login/mfa', {body})
  expect(mfa.status).toBe(200)
  expect(JSON.parse(upstream.mock.calls[1][1].body)).toEqual(body)
  expect(mfa.headers['set-cookie']).toEqual(['test=fixture; HttpOnly; Secure'])
  const headers = {cookie: 'test=fixture', authorization: 'Bearer test'}
  const session = await call('GET', '/api/auth/session', {headers})
  expect(upstream.mock.calls[2][1].headers).toMatchObject(headers)
  expect(JSON.parse(session.text).data.user.role).toBe('SUPERADMIN')
})

it('preserves a secure refresh cookie and forwards only the expected client headers', async () => {
  const cookie = 'test=renewed; HttpOnly; Secure; SameSite=Lax'
  upstream.mockResolvedValueOnce(Response.json({data: {}}, {headers: {'set-cookie': cookie}}))
  const refresh = await call('POST', '/api/auth/refresh', {headers: {cookie: 'test=fixture', 'x-extra': 'ignored'}})
  expect(refresh.status).toBe(200)
  expect(refresh.headers['set-cookie']).toEqual([cookie])
  expect(upstream.mock.calls[0][1].headers).toEqual({cookie: 'test=fixture', origin, 'content-type': 'application/json'})
})

it('returns backend refusals and fails closed on a rejected redirect', async () => {
  upstream.mockResolvedValueOnce(Response.json({ok: false}, {status: 401}))
    .mockRejectedValueOnce(new TypeError('redirect rejected'))
  expect((await call('POST', '/api/auth/login/mfa')).status).toBe(401)
  const failed = await call('GET', '/api/auth/session')
  expect(failed).toMatchObject({status: 502, text: ''})
  expect(upstream).toHaveBeenCalledTimes(2)
})
