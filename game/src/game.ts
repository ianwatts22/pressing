export type Track = {
  id: string
  from: 'deezer' | 'soundcloud' | 'text'
  title: string
  artist: string
  by: string[]
  year?: number
  uploaded?: boolean
  plays?: number
  art?: string
  link?: string
}
/** A mix is a stock playlist, so its songs belong to no one. */
export type Source = { name: string; mix?: boolean; tracks: Track[] }
export type Song = Track & { year: number; preview?: string; unsure?: 'upload' | 'reissue' }
export type Player = { id: string; name: string; tokens: number; line: Song[] }
export type Steal = { by: string; slot: number }
export type Game = {
  players: Player[]
  deck: Track[]
  target: number
  turn: number
  stage: 'deal' | 'listen' | 'whose' | 'steal' | 'reveal' | 'over'
  card?: Song
  slot?: number
  /** The active player's guess at whose playlist the song is from. */
  whose?: string
  steal?: Steal
  named?: boolean
}

export const maxTokens = 5
const startTokens = 2

export type Move =
  | { type: 'dealt'; card?: Song; used: number }
  | { type: 'place'; slot: number }
  | { type: 'lock' }
  | { type: 'whose'; player?: string }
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

/**
 * Orders one player's songs so every other one is likely to be known at the table: songs someone else
 * also has, then their more played half. The rest are deep cuts.
 */
function balance(tracks: Track[], isShared: (track: Track) => boolean, random: () => number) {
  const mixed = shuffle(tracks, random)
  const shared = mixed.filter(isShared)
  const own = mixed.filter((track) => !isShared(track))
  // Play counts only compare within one service.
  const services = [...new Set(own.map((track) => track.from))].map((from) =>
    own.filter((track) => track.from === from).sort((a, b) => (b.plays ?? 0) - (a.plays ?? 0)),
  )
  const half = (list: Track[]) => Math.ceil(list.length / 2)
  const known = [
    ...shared,
    ...shuffle(
      services.flatMap((list) => list.slice(0, half(list))),
      random,
    ),
  ]
  const deep = shuffle(
    services.flatMap((list) => list.slice(half(list))),
    random,
  )
  const out: Track[] = []
  while (known.length || deep.length) out.push(...known.splice(0, 1), ...deep.splice(0, 1))
  return out
}

/** Takes one new song from each player in turn, so a long playlist cannot crowd out a short one. */
export function buildDeck(lists: { player: string; sources: Source[] }[], random = Math.random) {
  const key = (track: Track) => plain(track.artist) + '|' + (plain(track.title) || track.id)
  const owners = new Map<string, Set<string>>()
  for (const { player, sources } of lists) {
    for (const track of sources.filter(({ mix }) => !mix).flatMap(({ tracks }) => tracks)) {
      owners.set(key(track), (owners.get(key(track)) ?? new Set()).add(player))
    }
  }
  const isShared = (track: Track) => (owners.get(key(track))?.size ?? 0) > 1
  const piles = lists.map(({ sources }) =>
    balance(
      sources.flatMap(({ tracks }) => tracks),
      isShared,
      random,
    )[Symbol.iterator](),
  )
  const deck = new Map<string, Track>()
  let left = piles
  while (left.length) {
    left = shuffle(left, random).filter((pile) => {
      for (const track of pile) {
        if (deck.has(key(track))) continue
        deck.set(key(track), { ...track, by: [...(owners.get(key(track)) ?? [])] })
        return true
      }
      return false
    })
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

/** With two players the answer would be a coin toss they both already know. */
const asksWhose = (game: Game) => game.players.length > 2 && Boolean(game.card?.by.length)

/**
 * Everyone who has the song is a right answer. The active player can always guess, because skipping
 * the question would tell the table the song is theirs, but their own songs earn nothing.
 */
export function whoseResult(game: Game): 'right' | 'wrong' | 'own' | undefined {
  if (!game.whose || !game.card) return
  if (game.card.by.includes(current(game).id)) return 'own'
  return game.card.by.includes(game.whose) ? 'right' : 'wrong'
}

const toSteal = (game: Game): Game => ({ ...game, stage: canSteal(game).length ? 'steal' : 'reveal' })

function settle(game: Game): Game {
  const result = outcome(game)
  const active = current(game)
  const winner = result === 'right' ? active.id : result === 'stolen' ? game.steal?.by : undefined
  const players = game.players.map((player) => {
    const paid = game.steal?.by === player.id ? 1 : 0
    const earned =
      player.id === active.id ? Number(Boolean(game.named)) + Number(whoseResult(game) === 'right') : 0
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
  whose: undefined,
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
      return asksWhose(game) ? { ...game, stage: 'whose' } : toSteal(game)
    case 'whose':
      return game.stage === 'whose' ? toSteal({ ...game, whose: move.player }) : game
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
