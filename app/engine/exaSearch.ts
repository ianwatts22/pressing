import { parseExa } from './exaCredits'
import { z } from 'zod'

const message = z.object({
  result: z.object({
    isError: z.boolean().optional(),
    content: z.array(z.object({ type: z.literal('text'), text: z.string() })),
  }),
})
export function parseSearch(raw: string, videoId: string) {
  const data = raw.trimStart().startsWith('{')
    ? raw
    : raw
        .split(/\r?\n/)
        .find((line) => line.startsWith('data:'))
        ?.slice(5)
  if (!data) throw Error('Missing search response')
  const result = message.parse(JSON.parse(data)).result
  if (result.isError) throw Error('Search unavailable')
  const hits = result.content.flatMap((block) =>
    block.text
      .split(/^Title: /m)
      .slice(1)
      .flatMap((chunk) => {
        const info = chunk.match(/^([^\n]+)\nURL:\s*(https:\/\/[^\s]+)\n/)
        return info
          ? [
              {
                title: info[1]!.trim().slice(0, 240),
                url: info[2]!,
                text: chunk
                  .split(/(?:Highlights|Text):\s*\n/)
                  .at(-1)!
                  .slice(0, 24000),
              },
            ]
          : []
      }),
  )
  if (!hits.length && !result.content.some((c) => /^no results/i.test(c.text)))
    throw Error('Search format unavailable')
  return parseExa(videoId, hits.slice(0, 10))
}
export async function discover(videoId: string) {
  const response = await fetch('https://mcp.exa.ai/mcp', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'web_search_exa',
        arguments: {
          query:
            '"' +
            videoId +
            '" DJ set full timestamped tracklist site:traklista.com OR site:dancefloor.fm OR site:trackid.ninja OR site:setlist.id OR site:1001tracklists.com/tracklist/',
          objective:
            'Return timestamped tracklists for this exact YouTube video ID. Include credits, cue times, remixes and unknown IDs in the highlights. Exclude other performances.',
          numResults: 8,
        },
      },
    }),
  })
  if (!response.ok) throw Error('Search unavailable')
  const raw = await response.text()
  if (raw.length > 500000) throw Error('Search response too large')
  return parseSearch(raw, videoId)
}
