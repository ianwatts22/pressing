import { expect, it } from 'vitest'
import { requestedTool, accountUrl } from '../src/accountLinks'
it.each(['sync', 'scan', 'share'] as const)(
  'keeps %s through sign-in and discards unrelated query parameters',
  (tool) => {
    const target = accountUrl(requestedTool('?tool=' + tool + '&redirect=https://example.com'), true)
    expect(new URL(target, 'https://localhost').search).toEqual('?tool=' + tool + '&signup=1')
  },
)
it('discards unknown account destinations', () =>
  expect(requestedTool('?tool=https://example.com')).toBeUndefined())
