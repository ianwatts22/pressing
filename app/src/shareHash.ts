import type { Id } from '../convex/_generated/dataModel'

export type LinkRef = { id: Id<'shares'>; key: string }

export function hashOf({ id, key }: LinkRef) {
  return '#listen=' + id + '.' + key
}
export function readHash(hash: string): LinkRef | null {
  const match = /^#listen=([a-z0-9]{15,60})\.([a-f0-9]{64})$/.exec(hash)
  return match ? { id: match[1] as Id<'shares'>, key: match[2]! } : null
}
