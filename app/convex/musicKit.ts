'use node'

import { accountOrigin } from '../engine/connections'
import { sign } from 'node:crypto'
import { v } from 'convex/values'
import { internalAction } from './_generated/server'

export function signDeveloperToken(local: boolean | 'web') {
  const { APPLE_MUSIC_KEY_ID: kid, APPLE_MUSIC_TEAM_ID: iss, APPLE_MUSIC_PRIVATE_KEY: key } = process.env
  if (!kid || !iss || !key) throw Error('Missing MusicKit signing configuration')
  const iat = Math.floor(Date.now() / 1000)
  const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString('base64url')
  const head = encode({ alg: 'ES256', kid })
  const origin = local === 'web' ? [accountOrigin] : local ? ['http://127.0.0.1:4357'] : undefined
  const payload = encode({ iss, iat, exp: iat + (local === 'web' ? 600 : 3600), origin })
  const input = head + '.' + payload
  const signature = sign('sha256', Buffer.from(input), {
    key: key.replaceAll('\\n', '\n'),
    dsaEncoding: 'ieee-p1363',
  })
  return input + '.' + signature.toString('base64url')
}
export const localDeveloperToken = internalAction({
  args: {},
  returns: v.string(),
  handler: async () => signDeveloperToken(true),
})
