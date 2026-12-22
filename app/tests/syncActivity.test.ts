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
        history: [
          {
            at: 1,
            trigger: 'matcher',
            addedApple: 0,
            addedSpotify: 0,
            held: 2,
            deferred: 0,
            outcome: 'verified',
            requests: [],
            incidents: [],
          },
        ],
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
        history: [
          {
            at: 1,
            trigger: 'inspect',
            outcome: 'restored',
            held: 0,
            deferred: 0,
            addedApple: 0,
            addedSpotify: 0,
            requests: [],
            incidents: [],
          },
        ],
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
          history: [
            {
              at: 1,
              trigger: 'inspect',
              outcome,
              held: 0,
              deferred: 0,
              addedApple: 0,
              addedSpotify: 0,
              requests: [],
              incidents: [],
            },
          ],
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
