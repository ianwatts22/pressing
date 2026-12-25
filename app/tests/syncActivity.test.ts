import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { ActivityDetails } from '../src/SyncActivity'

const base = {
  name: 'Dinner',
  checkingUntil: undefined,
  checked: 0,
  state: 'verified',
  cadence: 'daily',
  held: 2,
  twoWay: true,
}
it('labels the destination for each hold and distinguishes a retry from an addition', () => {
  const html = renderToStaticMarkup(
    createElement(ActivityDetails, {
      row: {
        ...base,
        holds: [
          { side: 'apple', count: 1, reason: 'Credits differ' },
          { side: 'spotify', count: 1, reason: 'Duration differs' },
        ],
        latest: {
          at: 1,
          trigger: 'matcher',
          addedApple: 0,
          addedSpotify: 0,
          held: 2,
          deferred: 0,
          outcome: 'verified',
        },
      },
    }),
  )
  expect(html).toMatch(/To Apple Music.*Credits differ.*To Spotify.*Duration differs/)
  expect(html).toContain('Updated matching')
  expect(html).toContain('No additions')
})
it('does not claim to know why a playlist is shorter', () => {
  const html = renderToStaticMarkup(
    createElement(ActivityDetails, {
      row: {
        ...base,
        state: 'changed',
        changes: [
          { side: 'apple', kind: 'shorter', before: 14, now: 12 },
          { side: 'spotify', kind: 'reordered', before: 9, now: 9 },
        ],
      },
    }),
  )
  expect(html).toContain('2 fewer entries')
  expect(html).toContain('Same entries in a different order')
  expect(html).toContain('No removals were copied')
})

it('explains a restored playlist without claiming the schedule has already resumed', () => {
  const html = renderToStaticMarkup(
    createElement(ActivityDetails, {
      row: {
        ...base,
        state: 'changed',
        checked: 1,
        latest: {
          at: 1,
          trigger: 'inspect',
          outcome: 'restored',
          held: 0,
          deferred: 0,
          addedApple: 0,
          addedSpotify: 0,
        },
      },
    }),
  )
  expect(html).toContain('Resume to use your previous schedule')
  expect(html).not.toContain('Sync resumed')
})

it.each(['failed', 'reconnect', 'cooldown'])(
  'does not recommend editing playlists after a %s inspection',
  (outcome) => {
    const html = renderToStaticMarkup(
      createElement(ActivityDetails, {
        row: {
          ...base,
          state: 'changed',
          latest: {
            at: 1,
            trigger: 'inspect',
            outcome,
            held: 0,
            deferred: 0,
            addedApple: 0,
            addedSpotify: 0,
          },
        },
      }),
    )
    expect(html).not.toContain('Restore the original')
  },
)
it('lets the listener review a reorder without first restoring the playlist', () => {
  const html = renderToStaticMarkup(
    createElement(ActivityDetails, {
      row: {
        ...base,
        checked: 1,
        state: 'changed',
        changes: [{ side: 'apple', before: 13, now: 13, kind: 'reordered' }],
      },
    }),
  )
  expect(html).toContain('Choose Check changes')
  expect(html).not.toContain('Restore the original')
})

it('counts held playlist entries separately from missing songs', () => {
  const html = renderToStaticMarkup(
    createElement(ActivityDetails, {
      row: {
        ...base,
        held: 61,
        holds: [
          { side: 'apple', count: 39, reason: 'Recording code matches, details differ' },
          { side: 'spotify', count: 16, reason: 'Similar title already present' },
          { side: 'spotify', count: 4, reason: 'Missing recording code' },
          { side: 'apple', count: 2, reason: 'No matching code' },
        ],
      },
    }),
  )
  expect(html).toContain('55 possible overlaps')
  expect(html).toContain('4 with incomplete track details')
  expect(html).toContain('2 without a verified catalog match')
  expect(html).not.toContain('61 missing')
})

const entry = (at: number, addedApple: number) => ({
  at,
  trigger: 'scheduled' as const,
  outcome: 'verified',
  addedApple,
  addedSpotify: 0,
  held: 0,
  deferred: 0,
})
it('shows the latest result and holds a place for each earlier check while history loads', () => {
  const row = { ...base, latest: entry(3, 7), recorded: 3 }
  const count = (html: string, text: string) => html.split(text).length - 1
  const loading = renderToStaticMarkup(createElement(ActivityDetails, { row }))
  expect(loading).toContain('+7 Apple Music')
  expect(loading).toContain('Loading earlier checks…')
  expect(count(loading, 'activityPending')).toBe(2)
  const history = [entry(3, 7), entry(2, 5), entry(1, 4)].map((saved) => ({
    ...saved,
    requests: [{ provider: 'Spotify' as const, endpoint: 'search' as const, count: 9 }],
    incidents: [],
  }))
  const loaded = renderToStaticMarkup(createElement(ActivityDetails, { row, history }))
  expect(loaded).toMatch(/\+7 Apple Music.*\+5 Apple Music.*\+4 Apple Music.*Spotify · search/)
  expect(loaded).not.toMatch(/Loading|activityPending/)
  expect(count(loaded, 'class="activityItem"')).toBe(count(loading, 'class="activityItem') + 1)
})
it('does not wait for history that was never recorded', () => {
  const html = renderToStaticMarkup(createElement(ActivityDetails, { row: base }))
  expect(html).toContain('History starts with the next check.')
  expect(html).not.toContain('Loading')
})
