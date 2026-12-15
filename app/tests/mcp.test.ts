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

test('requires the preview flag for discovery and direct calls', async () => {
  const args = { text: '00:00 ID' }
  vi.stubEnv('PASS_THE_SET_MCP_PREVIEW', 'false')
  expect((await call('preview_dj_set', args)).error.code).toBe(-32602)
  vi.stubEnv('PASS_THE_SET_MCP_PREVIEW', 'true')
  const list = await (await post(message('tools/list'))).json()
  expect(list.result.tools.at(-1)).toMatchObject({
    name: 'preview_dj_set',
    inputSchema: { required: ['text'] },
    annotations: { readOnlyHint: true, openWorldHint: false },
  })
  vi.stubEnv('PASS_THE_SET_MCP_PREVIEW', undefined)
  expect((await call('preview_dj_set', args)).error.code).toBe(-32602)
})

test('keeps unresolved IDs, overlay credits and repeated tracks in DJ set order', async () => {
  vi.stubEnv('PASS_THE_SET_MCP_PREVIEW', 'true')
  const text = `01. [00:00] Synthetic Band - Home
04:25 ID
06:30 Synthetic Band - ID (unreleased) w/ Clock - Signal
w/ ID - Chorus
[1:01:01] Sample — Awake [Forthcoming]
65:10 Synthetic Band – Home`
  const response = await call('preview_dj_set', { text })
  const data = response.result.structuredContent
  expect(JSON.parse(response.result.content[0].text)).toEqual(data)
  expect(data).toMatchObject({
    counts: { total: 5, lookup: 2, review: 3, unknown: 2, unreleased: 2 },
    cues: [
      { line: 1, startSeconds: 0, layers: [{ artist: 'Synthetic Band', title: 'Home' }], issues: [] },
      { line: 2, startSeconds: 265, layers: [{ artist: null, title: null }], issues: ['unknown'] },
      {
        startSeconds: 390,
        issues: ['layered', 'unknown', 'unreleased'],
        layers: [
          { artist: 'Synthetic Band', unknown: true, unreleased: true },
          { artist: 'Clock', title: 'Signal', unknown: false },
          { title: 'Chorus', unknown: true },
        ],
      },
      { line: 5, startSeconds: 3661, issues: ['unreleased'] },
      { line: 6, startSeconds: 3910, layers: [{ artist: 'Synthetic Band', title: 'Home' }], issues: [] },
    ],
  })
})

test('holds invalid DJ cues, orphan layers, links and out-of-order timestamps for review', async () => {
  vi.stubEnv('PASS_THE_SET_MCP_PREVIEW', 'true')
  const { result } = await call('preview_dj_set', {
    text: `w/ Test - Sample
10:00 Test - Sample
09:00 Test - Wrong order
09:60 Test - Invalid seconds
[1:60:03] Test - Invalid minutes
https://example.invalid/private
ID - ID
w/ Test - Sample`,
  })
  expect(result.structuredContent).toMatchObject({
    counts: { total: 7, lookup: 1, review: 6 },
    cues: [
      { issues: ['orphan_layer'] },
      { issues: [] },
      { issues: ['check_order'] },
      { startSeconds: null, issues: ['invalid_timestamp'] },
      { startSeconds: null, issues: ['invalid_timestamp'] },
      { layers: [], issues: ['link'] },
      { startSeconds: null, issues: ['layered', 'unknown'] },
    ],
  })
  expect(JSON.stringify(result)).not.toContain('example.invalid')
})

test('rejects oversized or empty credits and extra arguments', async () => {
  vi.stubEnv('PASS_THE_SET_MCP_PREVIEW', 'true')
  for (const text of ['   ', 'ID\n'.repeat(201), 'x'.repeat(513), ('x'.repeat(200) + '\n').repeat(100)]) {
    expect((await call('preview_dj_set', { text })).result.isError).toBe(true)
  }
  expect((await call('preview_dj_set', { text: 'ID', upload: true })).result.isError).toBe(true)
})

test('counts each supplied occurrence once without echoing snapshot metadata', async () => {
  const song = { ...track, seconds: 225 }
  const snapshots = { source: Array(109).fill(song), destination: Array(20).fill(song) }
  expect((await call('check_sync_coverage', snapshots)).error.code).toBe(-32602)
  vi.stubEnv('PASS_THE_SET_MCP_PREVIEW', 'true')
  const response = await call('check_sync_coverage', snapshots)
  expect(response.result.structuredContent).toEqual({
    source: 109,
    destination: 20,
    covered: 20,
    unverifiedPositions: Array.from({ length: 89 }, (_, index) => index + 21),
  })
  expect(JSON.stringify(response)).not.toContain(track.title)
})

test('keeps original source positions for missing evidence and conflicting cuts', async () => {
  vi.stubEnv('PASS_THE_SET_MCP_PREVIEW', 'true')
  const song = { ...track, seconds: 225 }
  const response = await call('check_sync_coverage', {
    source: [
      { ...song, available: false },
      { ...song, explicit: null },
      { ...song, explicit: true },
      song,
      { ...song, seconds: 229 },
      { ...song, isrc: undefined },
      { ...song, seconds: undefined },
      song,
    ],
    destination: [song, { ...song, available: false }],
  })
  expect(response.result.structuredContent).toEqual({
    source: 8,
    destination: 2,
    covered: 1,
    unverifiedPositions: [1, 2, 3, 5, 6, 7, 8],
  })
})

test('pairing and cleanup previews require opt-in and return only scoped results', async () => {
  for (const name of ['suggest_playlist_pairs', 'preview_library_cleanup', 'get_sync_status'])
    expect((await call(name, {})).error.code).toBe(-32602)
  vi.stubEnv('PASS_THE_SET_MCP_PREVIEW', 'true')
  expect((await call('get_sync_status', {})).error.code).toBe(-32602)
  const keep = { ...track, seconds: 180, albumArtist: track.artist }
  const other = { ...keep, id: 'b', album: 'Studio (Deluxe)' }
  const tracks = [1, 2, 3].map((i) => ({
    ...keep,
    id: String(i),
    isrc: 'USABC250000' + i,
    title: 'Synthetic ' + i,
  }))
  const apple = [{ id: 'old', name: 'Whatever', tracks }]
  const spotify = [{ id: 'new', name: 'Different', tracks }]
  const result = await call('suggest_playlist_pairs', { apple, spotify })
  expect(result.result.structuredContent.pairs).toEqual([
    { appleId: 'old', spotifyId: 'new', evidence: 'recordings', matched: 3 },
  ])
  expect(JSON.stringify(result)).not.toMatch(/Synthetic|Whatever/)
  expect((await call('suggest_playlist_pairs', { apple: apple.concat(apple), spotify })).result.isError).toBe(
    true,
  )
  const input = {
    copies: [keep, other],
    keepId: keep.id,
    playlists: [{ id: 'list', tracks: [other, keep, other] }],
  }
  const preview = async (complete: boolean) =>
    (await call('preview_library_cleanup', { ...input, complete })).result.structuredContent
  expect((await preview(false)).changes).toEqual([])
  expect(await preview(true)).toEqual({
    blockers: [],
    replaceIds: ['b'],
    changes: [{ id: 'list', positions: [1, 3] }],
  })
})

test('sync status is separately gated and hides stale coverage during unconfirmed writes', async () => {
  vi.stubEnv('PASS_THE_SET_MCP_SYNC_STATUS', 'true')
  expect((await call('get_sync_status', {})).result.structuredContent).toEqual({ connected: false })
  expect((await call('get_sync_status', { target: 'other' })).result.isError).toBe(true)
  expect((await call('suggest_playlist_pairs', {})).error.code).toBe(-32602)
  const t = convexTest(schema, modules)
  const id = await t.run((ctx) =>
    ctx.db.insert('dailySync', {
      owner: 'private',
      market: 'us',
      target: 'private',
      source: 'private',
      grant: 'private',
      name: 'dial',
      generation: 1,
      seen: [],
      enabled: true,
      runningUntil: 0,
      pending: false,
      retryAt: 0,
      checkedAt: 1,
      added: 0,
      held: 44,
      outcome: 'cooldown',
      recoveryAt: Date.now() + 100000,
      coverage: {
        apple: 109,
        spotify: 20,
        matched: 20,
        planned: 45,
        reasons: [],
        at: 1,
        appleSeconds: 38465,
        spotifySeconds: 6493,
      },
    }),
  )
  const read = async () =>
    (
      await (
        await t.fetch('/mcp', {
          method: 'POST',
          headers,
          body: JSON.stringify(message('tools/call', { name: 'get_sync_status', arguments: {} })),
        })
      ).json()
    ).result
  const status = await read()
  expect(status.structuredContent.lastComparison).toMatchObject({ missing: 89, queued: 45, review: 44 })
  expect(JSON.stringify(status)).not.toMatch(/private|dial|grant/)
  await t.run((ctx) => ctx.db.patch(id, { pending: true }))
  expect((await read()).structuredContent).toMatchObject({ phase: 'unconfirmed', lastComparison: null })
})
