export type Track = {
  id: string
  from: 'deezer' | 'soundcloud' | 'text'
  title: string
  artist: string
  by: string[]
  year?: number
  uploaded?: boolean
  art?: string
  link?: string
}
export type Song = Track & { year: number; preview?: string; unsure?: 'upload' | 'reissue' }
export type Player = { id: string; name: string; tokens: number; line: Song[] }
export type Steal = { by: string; slot: number }
export type Game = {
  players: Player[]
  deck: Track[]
  target: number
  turn: number
  stage: 'deal' | 'listen' | 'steal' | 'reveal' | 'over'
  card?: Song
  slot?: number
  steal?: Steal
  named?: boolean
}

export const maxTokens = 5
const startTokens = 2

export type Move =
  | { type: 'dealt'; card?: Song; used: number }
  | { type: 'place'; slot: number }
  | { type: 'lock' }
  | { type: 'reveal'; steal?: Steal }
  | { type: 'named'; named: boolean }
  | { type: 'year'; year: number }
  | { type: 'skip'; free: boolean }
  | { type: 'next' }

const plain = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\(.*?\)|\[.*?\]| - .*/g, '')
    .replace(/[^\p{L}\p{N}]/gu, '')

export const sameTitle = (a: string, b: string) => plain(a) === plain(b)

function shuffle<T>(items: T[], random: () => number) {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[out[i], out[j]] = [out[j]!, out[i]!]
  }
  return out
}

/** Takes one song from each player in turn, so a long playlist cannot crowd out a short one. */
export function buildDeck(lists: { player: string; tracks: Track[] }[], random = Math.random) {
  const piles = lists.map(({ player, tracks }) => ({ player, tracks: shuffle(tracks, random) }))
  const deck = new Map<string, Track>()
  const longest = Math.max(0, ...piles.map(({ tracks }) => tracks.length))
  for (let i = 0; i < longest; i++) {
    for (const { player, tracks } of shuffle(piles, random)) {
      const track = tracks[i]
      if (!track) continue
      const key = plain(track.artist) + '|' + (plain(track.title) || track.id)
      const seen = deck.get(key)
      if (!seen) deck.set(key, { ...track, by: [player] })
      else if (!seen.by.includes(player)) seen.by.push(player)
    }
  }
  return [...deck.values()]
}

export function startGame(
  names: { id: string; name: string }[],
  first: Song[],
  deck: Track[],
  target: number,
): Game {
  return {
    players: names.map((player, i) => ({ ...player, tokens: startTokens, line: [first[i]!] })),
    deck,
    target,
    turn: 0,
    stage: 'deal',
  }
}

export function fits(line: Song[], slot: number, year: number) {
  const before = line[slot - 1]
  const after = line[slot]
  return (!before || before.year <= year) && (!after || year <= after.year)
}

export function outcome(game: Game): 'right' | 'stolen' | 'wrong' {
  const { card, slot, steal } = game
  const line = current(game).line
  if (!card || slot === undefined) return 'wrong'
  if (fits(line, slot, card.year)) return 'right'
  return steal && fits(line, steal.slot, card.year) ? 'stolen' : 'wrong'
}

export const current = (game: Game) => game.players[game.turn % game.players.length]!

export const canSteal = (game: Game) =>
  game.players.filter((player) => player !== current(game) && player.tokens > 0)

function settle(game: Game): Game {
  const result = outcome(game)
  const active = current(game)
  const winner = result === 'right' ? active.id : result === 'stolen' ? game.steal?.by : undefined
  const players = game.players.map((player) => {
    const paid = game.steal?.by === player.id ? 1 : 0
    const earned = game.named && player.id === active.id ? 1 : 0
    return {
      ...player,
      tokens: Math.min(maxTokens, player.tokens - paid + earned),
      line: player.id === winner ? [...player.line, game.card!].sort((a, b) => a.year - b.year) : player.line,
    }
  })
  const done = players.some((player) => player.line.length >= game.target)
  return clear({ ...game, players, turn: done ? game.turn : game.turn + 1, stage: done ? 'over' : 'deal' })
}

const clear = (game: Game): Game => ({
  ...game,
  card: undefined,
  slot: undefined,
  steal: undefined,
  named: undefined,
})

export function play(game: Game, move: Move): Game {
  switch (move.type) {
    case 'dealt':
      if (game.stage !== 'deal') return game
      return {
        ...game,
        deck: game.deck.slice(move.used),
        card: move.card,
        stage: move.card ? 'listen' : 'over',
      }
    case 'place':
      return game.stage === 'listen' ? { ...game, slot: move.slot } : game
    case 'lock':
      if (game.stage !== 'listen' || game.slot === undefined) return game
      return { ...game, stage: canSteal(game).length ? 'steal' : 'reveal' }
    case 'reveal':
      return game.stage === 'steal' ? { ...game, steal: move.steal, stage: 'reveal' } : game
    case 'named':
      return game.stage === 'reveal' ? { ...game, named: move.named } : game
    case 'year':
      if (game.stage !== 'reveal' || !game.card) return game
      return { ...game, card: { ...game.card, year: move.year } }
    case 'skip': {
      const active = current(game)
      if (game.stage !== 'listen' || (!move.free && active.tokens < 1)) return game
      const players = game.players.map((player) =>
        player === active && !move.free ? { ...player, tokens: player.tokens - 1 } : player,
      )
      return clear({ ...game, players, stage: 'deal' })
    }
    case 'next':
      return game.stage === 'reveal' ? settle(game) : game
  }
}
