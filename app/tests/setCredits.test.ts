import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { convexTest } from 'convex-test'
import schema from '../convex/schema'
import { internal } from '../convex/_generated/api'
import { findCredits, scanHints } from '../engine/setLinks'
import { timestampedCredits } from '../engine/youtubeCredits'
import { previewDjSet } from '../engine/djTracklist'

const modules = import.meta.glob('../convex/**/*.ts')
const request = vi.fn<typeof fetch>()
const videoId = 'abcdefghijk'
const list = '[00:00] A - One\n02:32 ID\n1:06:02 B – Two (Unreleased)'
const video = (description = '', privacyStatus = 'public') =>
  Response.json({ items: [{ snippet: { description, title: 'Set' }, status: { privacyStatus } }] })
const run = () => convexTest(schema, modules).action(internal.youtube.credits, { videoId })

it('keeps timestamped store-linked credits without following or passing through URLs', () => {
  const result = timestampedCredits(
    '00:00 Intro\n01:00 A – Song – https://example.org/buy\n03:15 ID – ID\n06:30 B - Remix https://example.org/buy\nw/ C - Chorus – https://example.org/c\n08:00 link - https://example.org\n09:00 A - https://example.org text',
  )
  expect(result).toEqual({
    text: '01:00 A – Song\n03:15 ID – ID\n06:30 B - Remix w/ C - Chorus',
    known: 2,
    total: 3,
  })
})
beforeEach(() => {
  vi.stubGlobal('fetch', request)
  vi.stubEnv('YOUTUBE_API_KEY', 'fixture')
})
afterEach(() => {
  request.mockReset()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('checks creator credits first and only returns timestamped rows', async () => {
  request.mockResolvedValueOnce(video('hello\n' + list + '\n06:05 @somebody - hello'))
  const result = await run()
  expect(request).toHaveBeenCalledTimes(1)
  expect(result.status).toBe('description')
  expect(result.text).toBe('00:00 A - One\n02:32 ID - ID\n1:06:02 B – Two (Unreleased)')
  expect(scanHints(previewDjSet(result.text!))).toBe(
    '0:00:00 Known - Track\n0:02:32 ID - ID\n1:06:02 Known - Track',
  )
  expect(timestampedCredits('1:00 song?\n1:10 artist - something\n7:69 name - artist')).toBeNull()
  expect(scanHints(previewDjSet('ID - ID'))).toBeUndefined()
})
it('chooses one coherent comment and ignores prose, links, malformed rows and duplicates', async () => {
  const comment = (id: string, textDisplay: string) => ({
    snippet: { topLevelComment: { id, snippet: { textDisplay } } },
  })
  request.mockResolvedValueOnce(video()).mockResolvedValueOnce(
    Response.json({
      items: [
        comment('other', list),
        comment(
          'winner',
          'hello\n' +
            list +
            '\n1:07:01 Someone - Three\n1:07:01 Duplicate - One\n1:08:00 link - https://example.com',
        ),
        comment('question', 'ID? 08:36'),
        {},
      ],
    }),
  )
  const result = await run()
  expect(request).toHaveBeenCalledTimes(2)
  expect(String(request.mock.calls[1]![0])).toContain('order=relevance')
  expect(result).toMatchObject({ commentId: 'winner', status: 'comment' })
  expect(result.text?.split('\n')).toHaveLength(4)
  expect(result.text).not.toMatch(/hello|example|Duplicate/)
})
it('never queries comments for an unlisted video and does not forward it to the directory', async () => {
  request.mockResolvedValueOnce(video('', 'unlisted'))
  const result = await run()
  expect(result.status).toBe('notPublic')
  request.mockResolvedValueOnce(Response.json(result))
  expect((await findCredits('https://youtu.be/' + videoId, new AbortController().signal)).result).toBeNull()
  expect(request).toHaveBeenCalledTimes(2)
})
it('falls back to the public directory if a public video has disabled comments', async () => {
  request.mockResolvedValueOnce(video()).mockResolvedValueOnce(new Response(null, { status: 403 }))
  const result = await run()
  expect(result.status).toBe('commentsUnavailable')
  request.mockResolvedValueOnce(Response.json(result)).mockResolvedValueOnce(Response.json({ found: false }))
  const fallback = await findCredits('https://youtu.be/' + videoId, new AbortController().signal)
  expect(fallback.search).toContain('1001tracklists')
  expect(fallback.notice).toContain('comments unavailable')
  expect(String(request.mock.calls[3]![0])).toContain('ryser.id')
})

it('keeps explicit unknown layers but does not export malformed rows as gaps', () => {
  const parsed = timestampedCredits('00:00 Artist - Song\n01:00 Artist - Track w/ ID\n02:00 Artist - Last')
  expect(parsed?.text).toContain('01:00 Artist - Track w/ ID - ID')
  expect(scanHints(previewDjSet(parsed!.text))).toContain('0:01:00 ID - ID')
  expect(scanHints(previewDjSet('00:00 Artist - Song\n01:00 credits here\n02:00 ID'))).toBeUndefined()
})
it('uses the verified video title for untitled directory entries', async () => {
  request.mockResolvedValueOnce(Response.json({ status: 'empty', title: 'My mix' })).mockResolvedValueOnce(
    Response.json({
      found: true,
      run_id: '64a2e138-4520-43f4-91e7-198b5c216ee9',
      title: null,
      tracks: [{ start: 5 }],
    }),
  )
  const found = await findCredits('https://youtu.be/' + videoId, new AbortController().signal)
  expect(found.result?.title).toBe('My mix')
  expect(found.search).toContain('My%20mix')
})
it('counts unknown continuation layers and bare placeholders as gaps', () => {
  const text =
    '00:00 A - One\nw/ ID - ID\n00:45 TBA\n01:30 TBD\n02:05 Unidentified\n03:00 B - Two\n04:00 C - Last'
  const result = timestampedCredits(text)!
  expect(result.known).toBe(2)
  expect(previewDjSet(result.text).counts.unknown).toBe(4)
  expect(timestampedCredits(text.split('\n04:00')[0]!)).toBeNull()
})
