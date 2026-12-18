import { expect, it } from 'vitest'
import { planSelection, searchPlaylists, choiceKey, type Choice } from './selection'
import { demo } from './sample'

const names = (...titles: string[]) => titles.map((name, i) => ({ name, id: String(i) }))
const apple = names('Night', 'Day', 'Dinner', 'Moon', 'Solo', 'Road', 'Off')
const spotify = names('Night', 'Day (transfer)', 'Dinner', 'Moon', 'Solo', 'Road', 'Other', 'Off')

it('uses both selected halves first, searches outside the seven picks and leaves the rest alone', () => {
  const keys = ['apple:0', 'spotify:0', 'apple:1', 'spotify:2', 'apple:3', 'spotify:4', 'spotify:6']
  for (const input of [keys, [...keys].reverse()]) {
    const { pairs, remaining } = planSelection(apple, spotify, input)
    expect(pairs[0]?.apple.name).toBe('Night')
    expect(pairs.map((p) => p.apple.id).sort()).toEqual(['0', '1', '2', '3', '4'])
    expect(remaining).toEqual([{ side: 'spotify', id: '6', name: 'Other' }])
  }
})
it('makes a single pick bidirectional and scopes ids to the service', () => {
  expect(planSelection(apple, spotify, ['spotify:1']).pairs).toEqual([
    { apple: apple[1], spotify: spotify[1], exact: false },
  ])
  expect(planSelection(apple, spotify, ['apple:6']).pairs[0]?.spotify.id).toBe('7')
})
it('lets an explicit second selection clarify duplicates and never forces an unrelated pair', () => {
  const copies = names('Day', 'DAY', 'Other')
  expect(planSelection(apple, copies, ['apple:1']).pairs).toEqual([])
  expect(planSelection(apple, copies, ['apple:1', 'spotify:1']).pairs[0]?.spotify.id).toBe('1')
  expect(planSelection(apple, copies, ['apple:1', 'spotify:1', 'spotify:0']).pairs).toEqual([])
  expect(planSelection(apple, copies, ['apple:2', 'spotify:2']).remaining).toHaveLength(2)
})
it('respects recording evidence over a selected name and never assigns the same list twice', () => {
  const tracks = demo().source.slice(0, 4)
  const a = [{ name: 'A', id: 'a', tracks }]
  const s = [
    { name: 'B', id: 'b', tracks },
    { name: 'A', id: 'a' },
  ]
  const plan = planSelection(a, s, ['apple:a', 'spotify:a'])
  expect(plan.pairs.map((p) => p.spotify.id)).toEqual(['b'])
  expect(plan.remaining[0]?.id).toBe('a')
})
it('resolves only exact connected links including public Apple ids and localized Spotify links', () => {
  const lists: Choice[] = [
    { side: 'apple', name: 'Café de Nuit', id: 'p.test', sharedId: 'pl.u-abc' },
    { side: 'spotify', name: 'CAFE', id: '1234567890abcdefghijkl' },
  ]
  const find = (q: string) => searchPlaylists(lists, q).map((l) => choiceKey(l, l.side))
  expect(find('cafe')).toHaveLength(2)
  expect(find('nuit cafe')).toEqual(['apple:p.test'])
  for (const link of [
    'https://music.apple.com/us/playlist/a/pl.u-abc?x=y',
    'music.apple.com/library/playlist/p.test',
  ])
    expect(find(link)).toEqual(['apple:p.test'])
  for (const prefix of [
    'spotify:playlist:',
    'https://open.spotify.com/intl-es/playlist/',
    'open.spotify.com/playlist/',
  ])
    expect(find(prefix + lists[1]!.id)).toEqual(['spotify:' + lists[1]!.id])
  for (const link of [
    'https://music.apple.com.evil/playlist/a/pl.u-abc',
    'https://music.apple.com/us/playlist/a/pl.u-xyz',
    'https://open.spotify.com/track/' + lists[1]!.id,
    'https://music.apple.com/playlist/',
  ])
    expect(find(link)).toEqual([])
})
it('does not propose a name when a track match is ambiguous outside the selection', () => {
  const tracks = demo().source.slice(0, 4)
  const a = [{ name: 'A', id: 'a', tracks }]
  const s = [
    { name: 'B', id: 'b', tracks },
    { name: 'C', id: 'c', tracks },
    { name: 'A', id: 'a' },
  ]
  expect(planSelection(a, s, ['apple:a', 'spotify:a']).pairs).toHaveLength(0)
})
it('resolves a duplicate only on the picked side', () => {
  const copies = names('Night', 'Night'),
    single = names('Night')
  expect(planSelection(copies, single, ['apple:1']).pairs[0]?.apple.id).toBe('1')
  expect(planSelection(single, copies, ['spotify:1']).pairs[0]?.spotify.id).toBe('1')
  expect(planSelection(copies, single, ['apple:0', 'apple:1']).pairs).toEqual([])
  expect(planSelection(copies, single, ['spotify:0']).pairs).toEqual([])
})
