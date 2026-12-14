import { code, identity, words, isCompilation } from './matcher'
import { applePlaylists, appleTracks, createReadSession } from './readers'
import { rankReleases } from './releases'
import { spotifySnapshot, spotifyMatches, appendPlaylistSync, type SpotifySnapshot } from './spotifySync'
import type { Track } from './types'

type Access = { name: string; developer: string; user: string; token: string }
type Origin = { id: string; tracks: Track[] }
type Change = { source: Track; pick?: Track; status: 'present' | 'review' | 'add' }
export type Plan = { apple: Origin; spotify: SpotifySnapshot; changes: Change[] }
export type Anchor = { appleId: string; spotifyId: string; ownerId: string; seen: Set<string> }

async function readSource({ developer, user, name }: Access, signal: AbortSignal): Promise<Origin> {
  const session = createReadSession(signal)
  const lists = await applePlaylists(developer, user, session, true)
  const sync = lists.filter((p) => p.name.trim().toLowerCase() === name.toLowerCase())
  if (sync.length !== 1)
    throw Error('Expected one Apple Music playlist with this name. Check the name and reconnect.')
  const id = sync[0]!.id
  const result = await appleTracks(developer, user, id, () => {}, session)
  if (result.skipped || result.degradedCatalog)
    throw Error('Apple Music returned an incomplete playlist. Retry before syncing.')
  return { id, tracks: result.tracks }
}

const titleKey = (track: Track) =>
  words(track.artist.split(';')[0]!) + '|' + words(track.title.split(/[(\[]feat\.?\s/i)[0]!)
export function choosePlaylistSync(source: Track, candidates: Track[]) {
  const ranked = rankReleases(source, candidates, { library: new Set(), playlist: new Set() }, true).filter(
    (r) => r.canChoose && r.sameCode && r.recording && !isCompilation(r.track),
  )
  const first = ranked[0]
  return first && ranked[1]?.tier !== first.tier ? first.track : undefined
}

export async function previewPlaylistSync(
  access: Access,
  signal: AbortSignal,
  progress: (n: number, total: number) => void,
  anchor?: Anchor,
): Promise<Plan> {
  const [apple, spotify] = await Promise.all([
    readSource(access, signal),
    spotifySnapshot(access.token, signal, access.name),
  ])
  if (spotify.skipped || !spotify.ownerId) throw Error('Could not verify the entire Spotify playlist.')
  if (
    anchor &&
    (apple.id !== anchor.appleId || spotify.id !== anchor.spotifyId || spotify.ownerId !== anchor.ownerId)
  )
    throw Error('The connected playlists changed. Preview again.')
  const seen = new Map(spotify.tracks.map((t) => [code(t), t]))
  const titles = new Set(spotify.tracks.map(titleKey))
  const pending = apple.tracks.filter((t) => !anchor?.seen.has(t.id))
  const changes: Change[] = []
  for (const source of pending) {
    signal.throwIfAborted()
    const key = code(source)
    const title = titleKey(source)
    progress(changes.length + 1, pending.length)
    if (key && seen.has(key)) {
      changes.push({ source, status: choosePlaylistSync(source, [seen.get(key)!]) ? 'present' : 'review' })
      continue
    }
    if (
      !key ||
      !source.available ||
      source.explicit === null ||
      !source.seconds ||
      titles.has(title) ||
      isCompilation(source)
    ) {
      changes.push({ source, status: 'review' })
      continue
    }
    const pick = choosePlaylistSync(source, await spotifyMatches(access.token, source, signal))
    if (pick) {
      seen.set(key, pick)
      titles.add(title)
    }
    changes.push({ source, pick, status: pick ? 'add' : 'review' })
  }
  return { apple, spotify, changes }
}

export async function applyPlaylistSync(access: Access, plan: Plan, signal: AbortSignal): Promise<Anchor> {
  const { apple, spotify, changes } = plan
  const current = await readSource(access, signal)
  if (
    spotify.name !== access.name ||
    !spotify.ownerId ||
    current.id !== apple.id ||
    current.tracks.length !== apple.tracks.length ||
    current.tracks.some(
      (t, i) => t.available !== apple.tracks[i]!.available || identity(t) !== identity(apple.tracks[i]!),
    )
  )
    throw Error('The Apple playlist changed. Preview again before syncing.')
  const additions = changes.flatMap((c) => (c.pick ? [c.pick] : []))
  const id = await appendPlaylistSync(access.token, spotify, additions, signal)
  return {
    appleId: apple.id,
    spotifyId: id,
    ownerId: spotify.ownerId,
    seen: new Set(apple.tracks.map((t) => t.id)),
  }
}
