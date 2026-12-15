import { it, expect } from 'vitest'
import { coveredPositions } from './coverage'
import { demo } from './sample'
const track = demo().source[0]!
const songs = (...lengths: number[]) => lengths.map((seconds) => ({ ...track, seconds }))
it('counts each occurrence once and handles overlapping duration windows in either order', () => {
  expect(coveredPositions(songs(200, 204), songs(201, 200))).toEqual([1, 2])
  expect(coveredPositions(songs(200, 204), songs(200, 201))).toEqual([1, 2])
  expect(coveredPositions(songs(200, 204), songs(201))).toEqual([1])
  expect(coveredPositions([{ ...track, available: false }, track], [track])).toEqual([2])
  expect(coveredPositions([track], [{ ...track, explicit: false }])).toEqual([])
})
