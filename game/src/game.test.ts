import { expect, it } from 'vitest'
import { buildDeck, current, fits, outcome, play, startGame, type Game, type Song, type Track } from './game'

const track = (title: string, artist = 'A'): Track => ({
  id: title + artist,
  from: 'text',
  title,
  artist,
  by: [],
})
const song = (year: number): Song => ({ ...track('Song ' + year), year })
const names = [
  { id: 'a', name: 'Ana' },
  { id: 'b', name: 'Bo' },
]
const listening = (year: number, target = 10): Game =>
  play(startGame(names, [song(1990), song(2000)], [track('x')], target), {
    type: 'dealt',
    card: song(year),
    used: 1,
  })

it('deals evenly from long and short playlists', () => {
  const long = Array.from({ length: 50 }, (_, i) => track('Long ' + i, 'L'))
  const short = Array.from({ length: 5 }, (_, i) => track('Short ' + i, 'S'))
  const deck = buildDeck([
    { player: 'a', tracks: long },
    { player: 'b', tracks: short },
  ])
  expect(deck).toHaveLength(55)
  expect(deck.slice(0, 10).filter((t) => t.by[0] === 'b')).toHaveLength(5)
})

it('keeps one copy of a song two players share and credits both', () => {
  const deck = buildDeck([
    { player: 'a', tracks: [track('Africa', 'Toto')] },
    { player: 'b', tracks: [track('Africa (Remastered)', 'TOTO')] },
  ])
  expect(deck).toHaveLength(1)
  expect(deck[0]!.by.sort()).toEqual(['a', 'b'])
})

it('accepts either side of a card from the same year', () => {
  const line = [song(1980), song(1990)]
  expect([0, 1, 2].map((slot) => fits(line, slot, 1980))).toEqual([true, true, false])
})

it('adds a correctly placed card and passes the turn', () => {
  let game = play(listening(1985), { type: 'place', slot: 0 })
  game = play(play(game, { type: 'lock' }), { type: 'reveal' })
  expect(outcome(game)).toBe('right')
  game = play(play(game, { type: 'named', named: true }), { type: 'next' })
  expect(game.players[0]!.line.map((s) => s.year)).toEqual([1985, 1990])
  expect(game.players[0]!.tokens).toBe(3)
  expect(current(game).id).toBe('b')
})

it('gives a wrongly placed card to a correct stealer, in their own order', () => {
  let game = play(play(listening(1985), { type: 'place', slot: 1 }), { type: 'lock' })
  game = play(game, { type: 'reveal', steal: { by: 'b', slot: 0 } })
  expect(outcome(game)).toBe('stolen')
  game = play(game, { type: 'next' })
  expect(game.players.map((p) => p.line.map((s) => s.year))).toEqual([[1990], [1985, 2000]])
  expect(game.players[1]!.tokens).toBe(1)
})

it('charges a stealer even when the first answer was right', () => {
  let game = play(play(listening(1985), { type: 'place', slot: 0 }), { type: 'lock' })
  game = play(play(game, { type: 'reveal', steal: { by: 'b', slot: 1 } }), { type: 'next' })
  expect(game.players.map((p) => [p.line.length, p.tokens])).toEqual([
    [2, 2],
    [1, 1],
  ])
})

it('judges by the corrected year', () => {
  let game = play(play(listening(2011), { type: 'place', slot: 0 }), { type: 'lock' })
  game = play(game, { type: 'reveal' })
  expect(outcome(game)).toBe('wrong')
  expect(outcome(play(game, { type: 'year', year: 1989 }))).toBe('right')
})

it('charges for a skip unless the song would not play', () => {
  expect(play(listening(1985), { type: 'skip', free: false }).players[0]!.tokens).toBe(1)
  expect(play(listening(1985), { type: 'skip', free: true }).players[0]!.tokens).toBe(2)
})

it('ends when someone reaches the target or the deck runs out', () => {
  let game = play(play(listening(1985, 2), { type: 'place', slot: 0 }), { type: 'lock' })
  game = play(play(game, { type: 'reveal' }), { type: 'next' })
  expect([game.stage, current(game).id]).toEqual(['over', 'a'])
  const empty = startGame(names, [song(1990), song(2000)], [], 10)
  expect(play(empty, { type: 'dealt', used: 0 }).stage).toBe('over')
})
