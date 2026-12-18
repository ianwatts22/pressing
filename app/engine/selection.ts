import { suggestPairs, type PlaylistName } from './pairing'

type Side = 'apple' | 'spotify'
export type Choice = PlaylistName & { side: Side }
export type Match = Record<Side, PlaylistName>
export const choiceKey = (list: PlaylistName, side: Side) => side + ':' + list.id
export const matchKey = (pair: Match) => JSON.stringify([pair.apple.id, pair.spotify.id])

const fold = (name: string) => name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().trim()

// Only resolve links against the connected directories. Never fetch a pasted URL.
export function searchPlaylists(lists: Choice[], input: string) {
  const query = input.trim()
  const uri = /^spotify:playlist:([a-zA-Z0-9]{22})$/.exec(query)
  if (uri) return lists.filter((l) => l.side === 'spotify' && l.id === uri[1])
  if (/^(?:\w+:\/\/|spotify:|(?:open\.spotify|music\.apple)\.com\/)/i.test(query)) {
    try {
      const url = new URL(query.includes(':') ? query : 'https://' + query)
      if (url.protocol !== 'https:' || url.username || url.password || url.port) return []
      if (url.hostname === 'open.spotify.com') {
        const id = /^\/(?:intl-[a-z]+\/)?playlist\/([a-zA-Z0-9]{22})\/?$/.exec(url.pathname)?.[1]
        return lists.filter((l) => l.side === 'spotify' && l.id === id)
      }
      if (url.hostname === 'music.apple.com') {
        const id = /^\/(?:[a-z]{2}\/)?(?:library\/)?playlist\/(?:[^/]+\/)?(p(?:l)?\.[\w.-]+)\/?$/.exec(
          url.pathname,
        )?.[1]
        return lists.filter((l) => l.side === 'apple' && !!id && (l.id === id || l.sharedId === id))
      }
    } catch {
      return []
    }
    return []
  }
  const words = fold(query).split(/\s+/)
  return lists.filter((l) => words.every((word) => fold(l.name).includes(word)))
}

export function planSelection(apple: PlaylistName[], spotify: PlaylistName[], keys: string[]) {
  const selected = new Set(keys)
  const picked = (side: Side) => (l: PlaylistName) => selected.has(choiceKey(l, side))
  const a = apple.filter(picked('apple'))
  const s = spotify.filter(picked('spotify'))
  const selection = { apple: new Set(a.map((l) => l.id)), spotify: new Set(s.map((l) => l.id)) }
  const score = (p: Match) =>
    Number(selection.apple.has(p.apple.id)) + Number(selection.spotify.has(p.spotify.id))
  const pairs = suggestPairs(apple, spotify, selection)
    .filter((p) => !selected.size || score(p) > 0)
    .sort((p, q) => score(q) - score(p))
  const used = new Set(pairs.flatMap((p) => [choiceKey(p.apple, 'apple'), choiceKey(p.spotify, 'spotify')]))
  const remaining: Choice[] = []
  for (const side of ['apple', 'spotify'] as const) {
    for (const list of side === 'apple' ? a : s)
      if (!used.has(choiceKey(list, side))) remaining.push({ ...list, side })
  }
  return { pairs, remaining }
}
