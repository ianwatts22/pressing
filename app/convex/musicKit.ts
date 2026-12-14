'use node'

import { sign } from 'node:crypto'
import { v } from 'convex/values'
import { internalAction } from './_generated/server'

// Only the personal audit launcher can request a developer token via the Convex CLI.
export const localDeveloperToken = internalAction({
  args: {},
  returns: v.string(),
  handler: async () => {
    const { APPLE_MUSIC_KEY_ID: kid, APPLE_MUSIC_TEAM_ID: iss, APPLE_MUSIC_PRIVATE_KEY: key } = process.env
    if (!kid || !iss || !key) throw Error('Missing MusicKit signing configuration')
    const iat = Math.floor(Date.now() / 1000)
    const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString('base64url')
    const head = encode({ alg: 'ES256', kid })
    const payload = encode({ iss, iat, exp: iat + 3600, origin: ['http://127.0.0.1:4357'] })
    const input = head + '.' + payload
    const signature = sign('sha256', Buffer.from(input), {
      key: key.replaceAll('\\n', '\n'),
      dsaEncoding: 'ieee-p1363',
    })
    return input + '.' + signature.toString('base64url')
  },
})
