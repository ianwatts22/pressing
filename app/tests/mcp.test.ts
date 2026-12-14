import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { convexTest } from 'convex-test'
import schema from '../convex/schema'

const modules = import.meta.glob('../convex/**/*.ts')
const key = 'synthetic-fixture'.repeat(3)
const headers = {
  authorization: 'Bearer ' + key,
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
}
const post = (body: unknown, extra = {}) =>
  convexTest(schema, modules).fetch('/mcp', {
    method: 'POST',
    headers: { ...headers, ...extra },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
const message = (method: string, params: object = {}) => ({ jsonrpc: '2.0', id: 0, method, params })
const call = async (name: string, args: unknown) =>
  (await post(message('tools/call', { name, arguments: args }))).json()
const track = {
  id: 'a',
  artist: 'Synthetic Band',
  title: 'Test Track',
  album: 'Studio',
  isrc: 'USABC2500001',
  explicit: false,
}
const party = { ...track, id: 'b', album: 'Party Hits', compilation: true }

beforeEach(() => {
  vi.stubEnv('PASS_THE_SET_MCP_TOKEN', key)
})
afterEach(() => vi.unstubAllEnvs())

test('requires configured bearer and same or absent origin', async () => {
  expect((await post({}, { origin: 'https://elsewhere.invalid' })).status).toBe(403)
  expect((await post({}, { origin: 'null' })).status).toBe(403)
  expect((await post({}, { authorization: '' })).status).toBe(401)
  expect((await post({}, { authorization: 'Bearer ' + 'x'.repeat(key.length) })).status).toBe(401)
  vi.stubEnv('PASS_THE_SET_MCP_TOKEN', undefined)
  expect((await post({})).status).toBe(503)
})

test('negotiates legacy MCP, lists read-only tools, acknowledges notifications', async () => {
  const init = await post(message('initialize', { protocolVersion: '2025-06-18' }))
  expect((await init.json()).result.protocolVersion).toBe('2025-06-18')
  const notify = await post({ jsonrpc: '2.0', method: 'notifications/initialized' })
  expect(notify.status).toBe(202)
  expect(await notify.text()).toBe('')
  const list = await (await post(message('tools/list'))).json()
  expect(list.result.tools).toMatchObject(
    ['compare_tracks', 'audit_tracks'].map((name) => ({
      name,
      inputSchema: { type: 'object' },
      annotations: { readOnlyHint: true },
    })),
  )
  const get = await convexTest(schema, modules).fetch('/mcp', { headers })
  expect(get.status).toBe(405)
  expect(get.headers.get('allow')).toBe('POST')
})

test('supports modern discovery and enforces header consistency', async () => {
  const version = '2026-07-28'
  const meta = {
    'io.modelcontextprotocol/protocolVersion': version,
    'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
    'io.modelcontextprotocol/clientCapabilities': {},
  }
  const extra = { 'mcp-protocol-version': version, 'mcp-method': 'server/discover' }
  const req = message('server/discover', { _meta: meta })
  const versions = (await (await post(req, extra)).json()).result.supportedVersions
  expect(versions).toContain(version)
  expect(versions).not.toContain('2025-03-26')
  expect((await post(req, { ...extra, 'mcp-method': 'ping' })).status).toBe(400)
  const body = message('tools/call', {
    _meta: meta,
    name: 'compare_tracks',
    arguments: { source: track, candidate: party },
  })
  expect((await post(body, { ...extra, 'mcp-method': 'tools/call' })).status).toBe(400)
  const response = await post(body, { ...extra, 'mcp-method': 'tools/call', 'mcp-name': 'compare_tracks' })
  expect((await response.json()).result.structuredContent.status).toBe('compilation')
})

test('preserves occurrences and finds original editions without echoing private titles', async () => {
  const result = await call('audit_tracks', {
    source: [track, track],
    library: [track],
    playlist: [party, party],
  })
  expect(result.result.structuredContent).toMatchObject({
    counts: { compilation: 2 },
    rows: [0, 1].map(() => ({ sourceId: 'a', targetId: 'b', alternativeId: 'a' })),
    duplicates: [{ scope: 'playlist', kind: 'sameId', ids: ['b', 'b'] }],
  })
  expect(JSON.stringify(result)).not.toContain(track.title)
  expect(
    (await call('audit_tracks', { source: [track], library: [track], playlist: [] })).result.structuredContent
      .counts.libraryOnly,
  ).toBe(1)
})

test('bounds bodies and arrays, rejects unknown tools and arguments', async () => {
  expect((await post('x'.repeat(131073))).status).toBe(413)
  expect((await post('{')).status).toBe(400)
  expect((await post([])).status).toBe(400)
  expect((await post({}, { 'content-type': 'text/plain' })).status).toBe(415)
  expect((await call('write', {})).error.code).toBe(-32602)
  expect((await call('audit_tracks', { source: Array(51).fill(track), library: [] })).result.isError).toBe(
    true,
  )
  expect(
    (await call('compare_tracks', { source: track, candidate: party, private: true })).result.isError,
  ).toBe(true)
})
