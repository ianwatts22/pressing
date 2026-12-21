import type { Advice } from '../engine/duplicateReview'

export const choices = ['Matched', 'Likely', 'Keep all'] as const
export type Choice = (typeof choices)[number]

export function choice(strict: boolean, advice?: Advice): Choice {
  if (strict) return 'Matched'
  return advice?.choice === 'prefer' ? 'Likely' : 'Keep all'
}
