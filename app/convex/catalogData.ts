import { v, type Infer } from 'convex/values'
import { z } from 'zod'

const text = v.string()
const number = v.number()
const nullable = v.union(text, v.null())
export const release = v.object({
  mbid: text,
  groupId: text,
  title: text,
  artist: text,
  type: nullable,
  secondaryTypes: v.array(text),
  status: nullable,
  country: nullable,
  date: nullable,
  barcode: nullable,
  edition: text,
})
export const track = v.object({
  mbid: text,
  releaseId: text,
  disc: number,
  position: number,
  title: text,
})
export const recording = v.object({
  mbid: text,
  title: text,
  artist: text,
  lead: v.optional(v.object({ mbid: text, credited: text, canonical: text })),
  durationMs: v.union(number, v.null()),
  isrcs: v.array(text),
  version: text,
  video: v.boolean(),
  tracks: v.array(track),
  possiblyTruncated: v.boolean(),
})
export const entry = v.object({ recording, releases: v.array(release) })
export type Entry = Infer<typeof entry>

const uuid = z.uuid()
const label = z.string().min(1).max(1024)
const optional = z
  .string()
  .max(1024)
  .nullish()
  .transform((s) => s || null)
const note = z
  .string()
  .max(1024)
  .nullish()
  .transform((s) => s ?? '')
const credits = z
  .array(z.object({ name: label, joinphrase: note, artist: z.object({ id: uuid, name: label }).optional() }))
  .min(1)
  .max(100)
const credit = credits
  .transform((parts) =>
    parts
      .map((p) => p.name + p.joinphrase)
      .join('')
      .trim(),
  )
  .pipe(label)
const code = z.string().regex(/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/)
export function normalize(value: string) {
  return code.parse(value.trim().replaceAll('-', '').toUpperCase())
}

export const maxRecordings = 4
export function recordingIds(raw: unknown, isrc: string) {
  const result = z.object({ isrc: z.literal(isrc), recordings: z.array(z.object({ id: uuid })) }).parse(raw)
  return [...new Set(result.recordings.map((r) => r.id))]
}

const response = z.object({
  id: uuid,
  title: label,
  'artist-credit': credits,
  length: z.number().int().nonnegative().nullable(),
  disambiguation: note,
  video: z.boolean(),
  isrcs: z.array(code).max(100),
  releases: z
    .array(
      z.object({
        id: uuid,
        title: label,
        'artist-credit': credit,
        status: optional,
        date: optional,
        country: optional,
        barcode: z.string().max(100).nullish(),
        disambiguation: note,
        'release-group': z.object({
          id: uuid,
          'primary-type': optional,
          'secondary-types': z.array(label).max(20),
        }),
        media: z.array(
          z.object({
            position: z.number().int().positive(),
            tracks: z.array(z.object({ id: uuid, title: label, position: z.number().int().positive() })),
          }),
        ),
      }),
    )
    .max(25),
})

// Recording lookups include just the matching tracks on each medium.
export function parseRecording(raw: unknown, mbid: string, isrc: string): Entry {
  const r = response.parse(raw)
  if (r.id !== mbid || !r.isrcs.includes(isrc)) throw Error('MusicBrainz identity mismatch')
  const lead = r['artist-credit'][0]!
  const tracks: Entry['recording']['tracks'] = []
  const releases = r.releases.map((a) => {
    const group = a['release-group']
    const appearances = a.media.flatMap((d) =>
      d.tracks.map((t) => ({
        mbid: t.id,
        releaseId: a.id,
        disc: d.position,
        position: t.position,
        title: t.title,
      })),
    )
    if (!appearances.length) throw Error('Missing release track')
    tracks.push(...appearances)
    return {
      mbid: a.id,
      groupId: group.id,
      title: a.title,
      artist: a['artist-credit'],
      type: group['primary-type'],
      secondaryTypes: group['secondary-types'],
      status: a.status,
      country: a.country,
      date: a.date,
      barcode: a.barcode ?? null,
      edition: a.disambiguation,
    }
  })
  if (tracks.length > 100 || new Set(tracks.map((t) => t.mbid)).size !== tracks.length)
    throw Error('Invalid release tracks')
  return {
    recording: {
      mbid: r.id,
      title: r.title,
      artist: credit.parse(r['artist-credit']),
      ...(lead.artist && lead.artist.name !== lead.name
        ? { lead: { mbid: lead.artist.id, credited: lead.name, canonical: lead.artist.name } }
        : {}),
      durationMs: r.length,
      isrcs: r.isrcs,
      version: r.disambiguation,
      video: r.video,
      tracks,
      possiblyTruncated: releases.length >= 25,
    },
    releases,
  }
}
