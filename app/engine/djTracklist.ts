// A cue describes a point in a mix. It is never evidence of a catalog match.
type Layer = {
  artist: string | null
  title: string | null
  unknown: boolean
  unreleased: boolean
}
type Cue = {
  line: number
  startSeconds: number | null
  layers: Layer[]
  issues: string[]
}

const unknownMarker = /\b(?:id\d*|unknown|unidentified|tba|tbd)\b|\?{2,}|^\?$/i
const unreleasedMarker = /\b(?:unreleased|forthcoming|unissued)\b/i
const continuation = /^w\/\s+/i

export function normalizeLayer(value: string) {
  return /^(?:id(?:\s*\d+)?|unknown|unidentified|tba|tbd|\?+)$/i.test(value.trim()) ? 'ID - ID' : value
}

function parseLayer(value: string): Layer {
  const parts = value.trim().match(/^(.+?)\s+[-–—]\s+(.+)$/)
  const artist = parts?.[1]?.trim() || null
  const title = parts?.[2]?.trim() || null
  return {
    artist,
    title,
    unknown: !artist || !title || unknownMarker.test(artist) || unknownMarker.test(title),
    unreleased: unreleasedMarker.test(value),
  }
}

function seconds(time: string) {
  if (!/^\d{1,3}:\d\d(?::\d\d)?$/.test(time)) return null
  const fields = time.split(':').map(Number)
  if (fields.slice(1).some((part) => part >= 60)) return null
  return fields.reduce((total, part) => total * 60 + part, 0)
}

export function previewDjSet(text: string, options: { normalizeMarkers?: boolean } = {}) {
  function splitLayers(label: string) {
    return label
      .split(/\s+w\/\s+/i)
      .map((value) => parseLayer(options.normalizeMarkers ? normalizeLayer(value) : value))
  }

  const cues: Cue[] = []
  let latest = -1
  let previous: Cue | undefined
  for (const [index, raw] of text.split(/\r\n?|\n/).entries()) {
    const line = raw.trim().replace(/^\d+[.)]\s+/, '')
    if (!line) continue
    if (continuation.test(line) && previous && !/https?:\/\//i.test(line)) {
      previous.layers.push(...splitLayers(line.replace(continuation, '')))
      continue
    }

    const cue: Cue = { line: index + 1, startSeconds: null, layers: [], issues: [] }
    cues.push(cue)
    const match = line.match(/^(?:\[([\d:]+:[\d:]+)\]|([\d:]+:[\d:]+)(?=\s|$|[-–—|]))\s*[-–—|]?\s*(.*)$/)
    const time = match?.[1] ?? match?.[2]
    const label = match?.[3] ?? line
    if (time) {
      cue.startSeconds = seconds(time)
      if (cue.startSeconds === null) cue.issues.push('invalid_timestamp')
      else if (cue.startSeconds <= latest) cue.issues.push('check_order')
      else latest = cue.startSeconds
    }
    if (continuation.test(label)) cue.issues.push('orphan_layer')
    if (/https?:\/\//i.test(label)) cue.issues.push('link')
    else cue.layers = splitLayers(label.replace(continuation, ''))
    previous = cue.issues.length ? undefined : cue
  }

  let unknown = 0
  let unreleased = 0
  let lookup = 0
  for (const cue of cues) {
    if (cue.layers.length > 1) cue.issues.push('layered')
    if (cue.layers.some((track) => track.unknown)) {
      cue.issues.push('unknown')
      unknown++
    }
    if (cue.layers.some((track) => track.unreleased)) {
      cue.issues.push('unreleased')
      unreleased++
    }
    if (!cue.issues.length) lookup++
  }
  return { counts: { total: cues.length, lookup, review: cues.length - lookup, unknown, unreleased }, cues }
}
