import { ArrowRightLeft, Disc3 } from 'lucide-react'
export type Panel = 'sync' | 'scan'
export function ConnectedActions({ open }: { open: (panel: Panel) => void }) {
  return (
    <div className="connectedActions">
      <button className="primary" onClick={() => open('sync')}>
        <ArrowRightLeft />
        New sync
      </button>
      <button onClick={() => open('scan')}>
        <Disc3 />
        Apple Music cleanup
      </button>
    </div>
  )
}
