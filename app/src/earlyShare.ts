import { ConvexHttpClient } from 'convex/browser'
import type { FunctionReturnType } from 'convex/server'
import { api } from '../convex/_generated/api'
import { readHash, type LinkRef } from './shareHash'

type Row = FunctionReturnType<typeof api.shares.read>
declare global {
  interface Window {
    // Null once the app has looked, so a late request is never kept for a later visit.
    earlyShare?: { id: string; row: Promise<Row | undefined> } | null
  }
}

const read = async (url: string, id: LinkRef['id']) =>
  new ConvexHttpClient(url, { logger: false }).query(api.shares.read, { id })

// Asks for the encrypted row while the app is still downloading. Only the public id is sent, never the key.
export function requestShare(hash: string, url: string | undefined) {
  const link = readHash(hash)
  if (!link || !url || window.earlyShare === null) return
  window.earlyShare = { id: link.id, row: read(url, link.id).catch(() => undefined) }
}

// Undefined means wait for the subscription. Only the subscription may call a link unavailable.
export async function takeEarlyShare(id: string) {
  const early = window.earlyShare
  window.earlyShare = null
  if (early?.id !== id) return
  const row = await early.row
  if (row && row.expiresAt > Date.now()) return row
}

// The early row only fills the wait. Once the subscription answers, it alone decides, including null.
export function currentShare(live: Row | undefined, early: Row | undefined) {
  return live === undefined ? early : live
}
