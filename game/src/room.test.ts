import { expect, it } from 'vitest'
import { seatAll } from './room'

const seat = (id: string, name = id) => ({ id, name, sources: [] })

it('seats new players, and updates seated ones', () => {
  const seats = seatAll([seat('a'), seat('b')], [seat('b', 'Bo'), seat('c')])
  expect(seats.map(({ name }) => name)).toEqual(['a', 'Bo', 'c'])
})
