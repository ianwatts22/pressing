import { z } from 'zod'
import { audit, type AuditRow } from '../engine/audit'
import { parseTracks } from '../engine/import'

const label = z.string().trim().min(1).max(256)
const track = z.strictObject({
  id: label.max(96).describe('Stable track ID within the supplied service'),
  title: label,
  artist: label.describe('Use semicolons to separate artists'),
  album: label.optional(),
  albumArtist: label.optional(),
  isrc: label.max(24).optional(),
  version: label.optional(),
  seconds: z.number().positive().optional(),
  explicit: z.boolean().nullable().optional(),
  available: z.boolean().optional(),
  compilation: z.boolean().optional(),
})
const list = z.array(track).max(50)
const comparison = z.strictObject({ source: track, candidate: track })
const collection = z.strictObject({
  source: list.min(1),
  library: list,
  playlist: list.optional().describe('Omit to check only the library. [] means an empty playlist.'),
})

function definition(name: string, description: string, input: z.ZodObject) {
  return {
    name,
    description,
    inputSchema: z.toJSONSchema(input),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }
}

export const tools = [
  definition(
    'compare_tracks',
    'Compare a supplied recording and release against one candidate. Include ISRC and album for confirmation.',
    comparison,
  ),
  definition(
    'audit_tracks',
    'Check supplied source tracks against a library and optional playlist for release conflicts, missing songs and duplicates. Up to 50 tracks per list.',
    collection,
  ),
]

function normalize(input: z.infer<typeof list>, role: 'source' | 'library' | 'playlist') {
  // Parse as source to preserve repeated IDs, which are part of the evidence.
  return input.length
    ? parseTracks(JSON.stringify(input)).map((song) => ({
        ...song,
        library: role === 'library',
        inPlaylist: role === 'playlist',
      }))
    : []
}

function compact(row: AuditRow) {
  return {
    sourceId: row.source.id,
    status: row.status,
    reason: row.reason,
    targetId: row.target?.id ?? null,
    alternativeId: row.alternative?.id ?? null,
  }
}

function result(data: Record<string, unknown>) {
  return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data }
}

function invalid(error: z.ZodError) {
  const path = error.issues[0]?.path.join('.') || 'arguments'
  return {
    isError: true,
    content: [{ type: 'text', text: 'Invalid ' + path + '. Check the tool input schema.' }],
  }
}

export function callTool(name: string, args: unknown) {
  if (name === 'compare_tracks') {
    const parsed = comparison.safeParse(args)
    if (!parsed.success) return invalid(parsed.error)
    const { source, candidate } = parsed.data
    const report = audit(normalize([source], 'source'), normalize([candidate], 'library'))
    return result(compact(report.rows[0]!))
  }
  if (name === 'audit_tracks') {
    const parsed = collection.safeParse(args)
    if (!parsed.success) return invalid(parsed.error)
    const { source, library, playlist } = parsed.data
    const report = audit(
      normalize(source, 'source'),
      normalize(library, 'library'),
      playlist && normalize(playlist, 'playlist'),
    )
    return result({
      counts: report.counts,
      rows: report.rows.map(compact),
      duplicates: report.duplicates.map(({ scope, kind, tracks }) => ({
        scope,
        kind,
        ids: tracks.map((song) => song.id),
      })),
    })
  }
  return null
}
