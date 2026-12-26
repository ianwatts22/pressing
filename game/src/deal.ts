import type { Song, Track } from './game'

export type Load = (track: Track) => Promise<Song | undefined>

/** Draws from the top of the deck, passing over songs that no longer play. Rejects if a service is unreachable. */
export async function draw(deck: Track[], load: Load): Promise<{ card?: Song; used: number }> {
  for (const [i, track] of deck.entries()) {
    const card = await load(track)
    if (card) return { card, used: i + 1 }
  }
  return { used: deck.length }
}

/** Starting cards show their year, so prefer reliable dates and settle for the others if few turn up. */
export async function dealFirst(deck: Track[], count: number, load: Load) {
  const sure: Song[] = []
  const unsure: Song[] = []
  let rest = deck
  while (rest.length && sure.length < count && sure.length + unsure.length < count * 3) {
    const { card, used } = await draw(rest, load)
    if (card) (card.unsure ? unsure : sure).push(card)
    rest = rest.slice(used)
  }
  const ranked = [...sure, ...unsure]
  return { first: ranked.slice(0, count), deck: [...ranked.slice(count), ...rest] }
}
