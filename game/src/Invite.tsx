import { useMemo, useState } from 'react'
import { encode } from 'uqr'
import { joinLink, type Room } from './room'

export function Invite({ room, names, close }: { room: Room; names: string[]; close: () => void }) {
  const [copied, setCopied] = useState(false)
  const link = joinLink(room)

  async function share() {
    if (navigator.share) return navigator.share({ title: 'Needledrop', url: link }).catch(() => {})
    await navigator.clipboard.writeText(link)
    setCopied(true)
  }

  return (
    <div className="invite">
      <h2>Scan to add your songs</h2>
      <Code text={link} />
      <button className="quiet" onClick={share}>
        {copied ? 'Link copied' : 'Send the link instead'}
      </button>
      <p aria-live="polite">{names.length ? 'In: ' + names.join(', ') : 'No one is in yet.'}</p>
      <button className="primary" onClick={close}>
        Everyone’s in
      </button>
    </div>
  )
}

function Code({ text }: { text: string }) {
  const { size, data } = useMemo(() => encode(text, { border: 3 }), [text])
  const path = data.flatMap((row, y) => row.flatMap((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : []))).join('')
  return (
    <svg className="code" viewBox={`0 0 ${size} ${size}`} role="img" aria-label="QR code to join this game">
      <path d={path} shapeRendering="crispEdges" />
    </svg>
  )
}
