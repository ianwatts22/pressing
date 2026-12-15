import { expect, it } from 'vitest'
import { assess, planChecks, type State } from '../engine/setEvidence'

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
