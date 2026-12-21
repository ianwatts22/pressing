import type { Binding } from '../engine/pairProviders'
export type Entry = {
  id: string
  name: string
  count?: number
  sharedId?: string
  linked?: boolean
  shareUrl?: string
}
export type Directory = { apple: Entry[]; spotify: Entry[]; spotifyAccess: 'private' | 'public' | 'both' }
export type Preview = {
  ticket: string
  appleCount: number
  spotifyCount: number
  shared: number
  toApple: number
  toSpotify: number
  held: number
  deferred: number
  appleVisibility: string
  public: boolean
}
export type PickerProps = {
  directory: () => Promise<Directory>
  preview: (binding: Binding) => Promise<Preview>
  confirm: (ticket: string) => Promise<void>
  close: () => void
}
