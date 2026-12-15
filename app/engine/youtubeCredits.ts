import { normalizeLayer, previewDjSet } from './djTracklist'

export type VideoCredits = {
  status:
    'description' | 'comment' | 'empty' | 'discovery' | 'unavailable' | 'commentsUnavailable' | 'notPublic'
  duration?: number
  evidence?: import('./setEvidence').Evidence
  title?: string
  text?: string
  commentId?: string
}

// Keep a list from a single author. Never merge conflicting timestamps or treat an ID request as a credit.
export function timestampedCredits(raw: string) {
  const lines: string[] = []
  let known = 0
  let previous = -1
  const rows = raw.slice(0, 18000).split(/\r?\n/)
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!
    const line = row.trim().replace(/^(?:[-•*]\s*|\d+[.)]\s*)/, '')
    const parts = line.match(/^\[?(\d{1,3}:\d\d(?::\d\d)?)\]?\s*(?:[-–—|:]\s*|\s+)(.+)$/)
    if (!parts) continue
    let label = stripStoreLink(parts[2]!)
    while (i + 1 < rows.length && /^w\/\s+/i.test(rows[i + 1]!.trim())) {
      const continuation = stripStoreLink(rows[++i]!)
      if (continuation.length <= 400 && !/https?:\/\/|www\.|@/i.test(continuation))
        label += ' ' + continuation
    }
    if (label.length > 400 || /https?:\/\/|www\.|@/i.test(label)) continue
    const candidate =
      parts[1] +
      ' ' +
      label
        .split(/\s+w\/\s+/i)
        .map(normalizeLayer)
        .join(' w/ ')
    const cue = previewDjSet(candidate).cues[0]
    if (!cue || cue.startSeconds === null || cue.startSeconds <= previous || cue.startSeconds >= 86400)
      continue
    if (cue.layers.some((l) => !l.artist || !l.title)) continue
    if (!cue.issues.includes('unknown')) known++
    previous = cue.startSeconds
    lines.push(candidate)
  }
  if (known < 2 || lines.length < 3) return null
  return { text: lines.join('\n'), known, total: lines.length }
}

// Publishers often append a store URL after each credit. Never return or follow it.
function stripStoreLink(value: string) {
  return value
    .trim()
    .replace(/\s+(?:[-–—|]\s+)?https?:\/\/\S+$/i, '')
    .trim()
}
