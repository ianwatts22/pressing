export const soundCloudRedirect = 'http://127.0.0.1:4357/auth/soundcloud/callback'
export type SoundCloudConfig = { clientId: string; key: string }
export type SoundCloudRow = {
  urn: string
  title: string
  artist?: string
  count?: number
  uploader?: string
  duration?: number
  isrc?: string
  access?: string
}
export type SoundCloudResult = {
  grant?: string
  expires?: number
  rows?: SoundCloudRow[]
  partial?: boolean
  error?: string
  retryAt?: number
  reconnect?: boolean
}
