export type Track = {
  id: string
  libraryId?: string
  title: string
  artist: string
  album: string
  albumArtist: string
  isrc: string
  version: string
  seconds: number | null
  explicit: boolean | null
  compilation: boolean
  isSingle?: boolean
  releaseSlot?: string
  barcode?: string
  barcodeSlot?: string
  available: boolean
  library: boolean
  inPlaylist: boolean
  playlists: string[]
  time: string
}

export type Scope = [profile: string, from: string, to: string, storefront: string]
export type Batch = {
  destinationRole?: 'library' | 'catalog' | 'playlist'
  name: string
  scope: Scope
  source: Track[]
  destination: Track[]
}
export type Candidate = {
  track: Track
  reasons: string[]
  rank: number
  safe: boolean
  compatible: boolean
}
export type State = 'review' | 'skip' | 'add' | 'reuse' | 'present'
export type Row = {
  song: Track
  candidates: Candidate[]
  key: string
  remembered: boolean
  state: State
  reason: string
  track?: Track
}
