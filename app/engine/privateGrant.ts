import {
  createPrivateKey,
  createPublicKey,
  privateDecrypt,
  publicEncrypt,
  createDecipheriv,
  createCipheriv,
  randomBytes,
} from 'node:crypto'

function key() {
  return createPrivateKey({
    key: Buffer.from(process.env.DIAL_ENCRYPTION_KEY ?? '', 'base64'),
    type: 'pkcs8',
    format: 'der',
  })
}
export function publicGrantKey() {
  return createPublicKey(key()).export({ format: 'der', type: 'spki' }).toString('base64')
}
export function seal(grant: object) {
  const secret = randomBytes(32)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', secret, iv)
  const body = Buffer.concat([cipher.update(JSON.stringify(grant)), cipher.final(), cipher.getAuthTag()])
  const wrap = publicEncrypt({ key: createPublicKey(key()), oaepHash: 'sha256' }, secret)
  return [wrap, iv, body].map((b) => b.toString('base64')).join('.')
}
export function unseal(box: string): unknown {
  const [wrap, iv, body] = box.split('.').map((part) => Buffer.from(part, 'base64'))
  if (!wrap || !iv || !body) throw Error('Invalid connection')
  const secret = privateDecrypt({ key: key(), oaepHash: 'sha256' }, wrap)
  const decipher = createDecipheriv('aes-256-gcm', secret, iv)
  decipher.setAuthTag(body.subarray(-16))
  return JSON.parse(Buffer.concat([decipher.update(body.subarray(0, -16)), decipher.final()]).toString())
}
