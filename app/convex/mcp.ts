import { z } from 'zod'
import { callTool, listTools, type ReadStatus } from './mcpTools'

const modern = '2026-07-28'
const legacy = ['2025-11-25', '2025-06-18']
const supported = [modern, ...legacy]
const info = { name: 'pass-the-set', version: '1.0.0' }
const capabilities = { tools: {} }
const maxBytes = 128 * 1024
const metadata = 'io.modelcontextprotocol/'
const record = z.record(z.string(), z.unknown())
const rpcMessage = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string().max(256), z.number().int()]).optional(),
  method: z.string().min(1).max(128),
  params: record.optional(),
})

function empty(status: number, headers: Record<string, string> = {}) {
  return new Response(null, { status, headers: { 'Cache-Control': 'no-store', ...headers } })
}
function reply(body: object, status = 200) {
  return new Response(JSON.stringify({ jsonrpc: '2.0', ...body }), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}

async function readMessage(request: Request) {
  const reader = request.body?.getReader()
  if (!reader) return null
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let text = ''
  let bytes = 0
  while (true) {
    const chunk = await reader.read()
    if (chunk.done) return JSON.parse(text + decoder.decode())
    bytes += chunk.value.byteLength
    if (bytes > maxBytes) {
      await reader.cancel()
      return empty(413)
    }
    text += decoder.decode(chunk.value, { stream: true })
  }
}

function authenticated(value: string | null, expected: string) {
  const supplied = value?.match(/^Bearer +([A-Za-z0-9._~-]+)$/i)?.[1]
  if (!supplied || supplied.length !== expected.length) return false
  let diff = 0
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ supplied.charCodeAt(i)
  return diff === 0
}

export async function handleMcp(request: Request, readStatus: ReadStatus): Promise<Response> {
  const h = request.headers
  const origin = h.get('origin')
  if (origin !== null && origin !== new URL(request.url).origin) return empty(403)
  const token = process.env.PASS_THE_SET_MCP_TOKEN
  if (!token || !/^[A-Za-z0-9._~-]{32,256}$/.test(token)) return empty(503)
  if (!authenticated(h.get('authorization'), token))
    return empty(401, { 'WWW-Authenticate': 'Bearer realm="Pass the Set"' })
  if (request.method !== 'POST') return empty(405, { Allow: 'POST' })
  if (!/^application\/json(?:\s*;|$)/i.test(h.get('content-type') ?? '')) return empty(415)
  if (Number(h.get('content-length')) > maxBytes) return empty(413)

  const raw: unknown = await readMessage(request).catch(() => undefined)
  if (raw instanceof Response) return raw
  if (raw === undefined) return reply({ id: null, error: { code: -32700, message: 'Parse error' } }, 400)
  const parsed = rpcMessage.safeParse(raw)
  if (!parsed.success) return reply({ id: null, error: { code: -32600, message: 'Invalid request' } }, 400)
  const { id, method, params = {} } = parsed.data
  function failure(code: number, message: string, status = 200, data?: object) {
    return reply({ id, error: { code, message, data } }, status)
  }
  const version = h.get('mcp-protocol-version')
  if (version !== null && !supported.includes(version))
    return failure(-32022, 'Unsupported protocol version', 400, { requested: version, supported })
  if (id === undefined) return empty(202)

  const meta = record.safeParse(params._meta).data
  const bodyVersion = meta?.[metadata + 'protocolVersion']
  if (version === modern || bodyVersion !== undefined) {
    if (
      version !== modern ||
      bodyVersion !== modern ||
      h.get('mcp-method') !== method ||
      (method === 'tools/call' && h.get('mcp-name') !== params.name)
    )
      return failure(-32020, 'Header mismatch', 400)
    if (
      !record.safeParse(meta?.[metadata + 'clientCapabilities']).success ||
      !record.safeParse(meta?.[metadata + 'clientInfo']).success
    )
      return failure(-32602, 'Missing client metadata', 400)
  }

  if (method === 'server/discover')
    return reply({
      id,
      result: { supportedVersions: supported, capabilities, _meta: { [metadata + 'serverInfo']: info } },
    })
  if (method === 'initialize' && version !== modern) {
    if (typeof params.protocolVersion !== 'string') return failure(-32602, 'Missing protocolVersion')
    const protocolVersion = legacy.includes(params.protocolVersion) ? params.protocolVersion : legacy[0]
    return reply({ id, result: { protocolVersion, capabilities, serverInfo: info } })
  }
  if (method === 'ping') return reply({ id, result: {} })
  if (method === 'tools/list') return reply({ id, result: { tools: listTools() } })
  if (method === 'tools/call') {
    if (typeof params.name !== 'string') return failure(-32602, 'Missing tool name')
    try {
      const result = await callTool(params.name, params.arguments, readStatus)
      return result ? reply({ id, result }) : failure(-32602, 'Unknown tool')
    } catch {
      return failure(-32603, 'Could not compare the supplied tracks')
    }
  }
  return failure(-32601, 'Method not found', version === modern ? 404 : 200)
}
