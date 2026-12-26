import { expect, it } from 'vitest'
import { seatAll } from './room'

const seat = (id: string, name = id) => ({ id, name, sources: [] })

it('seats new players, updates seated ones, and stops at a full table', () => {
  const seats = seatAll([seat('a'), seat('b')], [seat('b', 'Bo'), seat('c'), seat('d')], 3)
  expect(seats.map(({ name }) => name)).toEqual(['a', 'Bo', 'c'])
})
