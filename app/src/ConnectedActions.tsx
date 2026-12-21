import { ArrowRightLeft, Disc3, Share2 } from 'lucide-react'
import type { Panel } from './accountLinks'
export function ConnectedActions({ open }: { open: (panel: Panel) => void }) {
  return (
    <div className="connectedActions">
      <button className="primary" onClick={() => open('sync')}>
        <ArrowRightLeft />
        New sync
      </button>
      <button onClick={() => open('scan')}>
        <Disc3 />
        Find duplicates
      </button>
      <button onClick={() => open('share')}>
        <Share2 />
        Share a playlist
      </button>
    </div>
  )
}
