import { expect, it } from 'vitest'
import { assess, planChecks, type State } from '../engine/setEvidence'
import { estimatedRecognitionUsd } from './djCosts'
import sets from './djSets.json'

type Case = [string, string, string, State | undefined]
const cases: Case[] = [
  ['open', 'ID - ID', 'B - Two', 'candidate'],
  ['wrong artist', 'A - ID', 'B - Two', 'unresolved'],
  ['anonymous remix', 'B - Two (ID Remix)', 'B - Two', 'unresolved'],
  ['unreleased', 'B - Two (Unreleased)', 'B - Two', 'unresolved'],
  ['unknown overlay', 'A - One w/ ID', 'A - One', 'unresolved'],
  ['different edit', 'B - Two (Club Mix)', 'B - Two', 'conflict'],
  ['different performer', 'B - Two', 'C - Two', 'conflict'],
  ['punctuation', 'B - Two!', 'B - two', 'corroborated'],
  ['missing source', 'A - One', 'ID - ID', undefined],
  ['wrong performance', 'ID - ID', 'ID - ID', 'unresolved'],
  ['known remix', 'B - Two (Blue Remix)', 'B - Two (Red Remix)', 'conflict'],
  ['layered listing', 'ID - ID', 'A - One w/ B - Two', 'unresolved'],
]
for (const [name, base, hit, state] of cases) {
  for (const delta of [-6, -5, 0, 5, 6]) {
    it(name + ' at offset ' + delta, () => {
      const source = {
        url: 'example',
        title: 'set',
        text: '00:' + String(30 + delta) + ' ' + hit + '\n01:30 X - Y',
      }
      const analysis = assess('00:30 ' + base, [source], 120)
      const result = planChecks(analysis, 1, [], []).verdicts[0]
      const expected =
        Math.abs(delta) <= 5 ? state : /\bID\b|Unreleased/.test(base) ? 'unresolved' : undefined
      expect(result?.state).toBe(expected)
      expect(result?.state).not.toBe('supported')
    })
  }
}
it('holds competing names and same-time ambiguity for review', () => {
  const sources = ['A - One', 'B - Two'].map((text) => ({ text: '01:00 ' + text, url: text, title: 'set' }))
  expect(assess('01:00 ID - ID', sources, 180).sections[0]!.state).toBe('conflict')
  expect(assess('01:00 ID - ID\n01:03 C - Three', sources, 180).sections[0]!.state).toBe('unresolved')
})
it('separates text recovery from audio proof and abstains on two alternatives', () => {
  const sheet = '00:00 D - Day\n01:00 S - Same\n02:00 G - Gap\n03:00 ID - ID'
  const list = (text: string) => ({ title: 'Example', url: 'first', text })
  const data = assess(sheet, [list('00:00 D - Day\n01:00 S - Other')], 240)
  expect(data.recovery).toEqual({ tested: 3, exact: 1, different: 1, abstained: 1 })
  expect(assess(sheet, [list(sheet)], 240).recovery.abstained).toBe(3)
  expect(assess(sheet, [list('01:00 S - Song'), list('01:00 S - Other')], 240).recovery.abstained).toBe(3)
})

it.each([
  ['A - Title – STMPD', 'B - Title', 'conflict'],
  ['A - Title – STMPD', 'A - Title', 'corroborated'],
  ['A - "Title" (First Records)', 'A - Title', 'corroborated'],
  ['A - "Title (VIP)" (First Recordings)', 'A - Title', 'conflict'],
  ['A - "Title" (Club Mix)', 'A - Title', 'conflict'],
  ['A - "Title" (Something Else)', 'A - Title', 'conflict'],
  ['A & B - Title', 'B, A - Title', 'corroborated'],
  ['A & B - Title', 'B - Title', 'conflict'],
  ['A - Title – Live', 'A - Title', 'conflict'],
])('handles label and artist formatting in %s vs %s', (base, other, state) => {
  const s = assess(
    '00:00 ' + base,
    [{ url: 'example', title: 'Set', text: '00:00 ' + other + '\n01:00 X - Y' }],
    120,
  )
  expect(s.sections[0]?.state).toBe(state)
  expect(planChecks(s, 1, [], []).checks.length).toBe(state === 'conflict' ? 1 : 0)
})

it('uses all eligible sections and full set time, including sets with no paid checks', () => {
  const eligible = sets.reduce((n, s) => n + s.starts.length, 0)
  const setSeconds = sets.reduce((n, s) => n + s.setSeconds, 0)
  expect([eligible, setSeconds]).toEqual([185, 32670])
  const cost = estimatedRecognitionUsd({ checks: 56, eligible, setSeconds })
  expect(cost.audD).toEqual({ total: 0.28, perTrack: 0.00151351, perSetHour: 0.03085399, perRequest: 0.005 })
  expect(cost.acrCloudMusic.total).toBe(0.3024)
  expect(estimatedRecognitionUsd({ checks: 0, eligible: 19, setSeconds: 4269 }).audD.perSetHour).toBe(0)
  expect(estimatedRecognitionUsd({ checks: 0, eligible: 0, setSeconds: 0 }).audD).toMatchObject({
    perTrack: null,
    perSetHour: null,
  })
})

// Replay the decision boundaries observed in the pilot without contacting a provider.
it.each([
  ['Skytech - Flashback', 'Just_us - Flashback', 'Just_Us', 'Flashback', 'conflict', 'alternate'],
  [
    'Tierap - That Time Again (Original Mix)',
    'Tierap - That Time Again',
    'Tierap',
    'That Time Again (Original Mix)',
    'supported',
    undefined,
  ],
  ['Fred again.. - Kammy (like I do)', '', 'Fred again..', 'Kammy (like i do)', 'supported', undefined],
  [
    'Martin Garrix & Matisse & Sadko - ID',
    '',
    'Aman Mathur',
    'Berang Si Bhari Zindagi',
    'unresolved',
    'artistMismatch',
  ],
  ['Vengaboys - We Like To Party (ID Remix)', '', 'Vengaboys', 'We Like To Party', 'unresolved', 'partial'],
  ['A - One w/ B - Two', '', 'A', 'One', 'unresolved', 'partial'],
  ['A - One', 'A - One', '', '', 'corroborated', 'miss'],
  ['A - One', 'B - Two', '', '', 'conflict', 'miss'],
  ['ID - ID', '', '', '', 'unresolved', 'miss'],
  ['ID - ID', 'B - Two', '', '', 'candidate', 'miss'],
  ['A - One', 'B - Two (Remix)', 'B', 'Two', 'conflict', undefined],
] as const)('audio evidence for %s with alternate %s', (base, alternate, artist, title, state, signal) => {
  const a = assess(
    '00:00 ' + base,
    alternate
      ? [{ title: 'Other list', url: 'https://example.org', text: '00:00 ' + alternate + '\n01:30 X - Y' }]
      : [],
    120,
  )
  const { verdicts, checks } = planChecks(
    a,
    1,
    [],
    [{ provider: 'audd', start: 0, offset: 60, artist, title }],
  )
  expect(checks).toHaveLength(0)
  expect(verdicts[0]?.state).toBe(state)
  expect(verdicts[0]?.audioCheck).toBe(signal)
  expect(verdicts[0]?.audioLead).toBe(title ? artist + ' – ' + title : undefined)
})

it.each(['Unknown', 'ID2', 'TBA', 'Unidentified', 'TBD', '???'])(
  'treats %s as a missing artist',
  (artist) => {
    for (const title of ['Two', 'ID']) {
      const sheet = assess('00:00 ' + artist + ' - ' + title, [], 120)
      const [result] = planChecks(
        sheet,
        1,
        [],
        [{ provider: 'audd', start: 0, offset: 55, artist: 'B', title: 'Two' }],
      ).verdicts
      expect(result?.audioCheck).toBeUndefined()
      expect(result?.state).toBe(title === 'ID' ? 'candidate' : 'unresolved')
    }
  },
)
it('shows alternate support for scored audio only when it meets both thresholds', () => {
  const a = assess(
    '00:00 A - One',
    [{ title: 'Alternate', url: 'https://example.org', text: '00:00 B - Two' }],
    120,
  )
  for (const [score, margin] of [
    [90, 10],
    [89, 20],
    [98, 9],
  ] as const) {
    const [v] = planChecks(
      a,
      1,
      [],
      [{ start: 0, offset: 55, artist: 'B', title: 'Two', score, margin }],
    ).verdicts
    const supported = score >= 90 && margin >= 10
    expect(v?.state).toBe('conflict')
    expect(v?.audioCheck).toBe(supported ? 'alternate' : undefined)
    expect(v?.audioLead).toBe(supported ? 'B – Two' : undefined)
  }
})
