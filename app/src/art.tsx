import recordDark from './art/record-dark.webp'
import recordLight from './art/record-light.webp'
import './art.css'

// The disc is exported from the Paper board, where its refraction is drawn per theme.
export function GlassRecord() {
  return (
    <picture className="glassRecord" aria-hidden="true">
      <source media="(prefers-color-scheme: dark)" srcSet={recordDark} />
      <img src={recordLight} width="1120" height="1120" alt="" />
    </picture>
  )
}

const rings = Array.from({ length: 110 }, (_, i) => {
  const t = i / 109
  const s = 1 - (1 - t) ** 1.6
  const x = 40 + s * 1050
  const y = 800 - Math.sin(s * Math.PI * 0.56) * 510 + s * 70
  const r = 60 + s * s * 190
  return {
    cx: x.toFixed(1),
    cy: y.toFixed(1),
    rx: (r * (0.3 + 0.7 * s)).toFixed(1),
    ry: r.toFixed(1),
    transform: `rotate(${(38 * (1 - s)).toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)})`,
    opacity: (0.3 + 0.28 * t).toFixed(2),
    strokeWidth: (0.9 + 0.8 * t).toFixed(2),
  }
})

export function PassedRecord() {
  return (
    <div className="passedRecord" aria-hidden="true">
      <svg viewBox="0 0 1440 900">
        <defs>
          <linearGradient id="trail" gradientUnits="userSpaceOnUse" x1="40" x2="1090" y1="0" y2="0">
            <stop offset="0" stopColor="var(--trail-1)" />
            <stop offset=".35" stopColor="var(--trail-2)" />
            <stop offset=".7" stopColor="var(--trail-3)" />
            <stop offset="1" stopColor="var(--trail-4)" />
          </linearGradient>
        </defs>
        <g fill="none" stroke="url(#trail)">
          {rings.map((ring) => (
            <ellipse key={ring.cx} {...ring} />
          ))}
        </g>
      </svg>
      <div className="blackRecord" />
    </div>
  )
}

const grooves = Array.from({ length: 7 }, (_, i) => 28 + i * 6.5)

function Disc({ cx, r = 70, lit }: { cx: number; r?: number; lit?: boolean }) {
  return (
    <g className={lit ? 'lit' : undefined}>
      <circle cx={cx} cy="100" r={r} />
      {grooves.map((groove) => (
        <circle key={groove} cx={cx} cy="100" r={(groove * r) / 74} />
      ))}
      <circle className="hole" cx={cx} cy="100" r="3" />
    </g>
  )
}

export function ToolArt({ tool }: { tool: 'sync' | 'scan' | 'share' }) {
  return (
    <svg className="toolArt" viewBox="0 0 300 200" aria-hidden="true">
      {tool === 'sync' && (
        <>
          <Disc cx={104} />
          <Disc cx={196} lit />
        </>
      )}
      {tool === 'scan' &&
        Array.from({ length: 14 }, (_, i) => (
          <ellipse
            key={i}
            className={i === 9 ? 'lit' : undefined}
            cx={72 + i * 12}
            cy={i === 9 ? 88 : 104}
            rx="26"
            ry="70"
          />
        ))}
      {tool === 'share' && (
        <>
          {Array.from({ length: 20 }, (_, i) => {
            const t = i / 20
            return (
              <ellipse
                key={i}
                cx={34 + t * 176}
                cy={168 - Math.sin(t * 1.75) * 76}
                rx={8 + t * 48}
                ry={16 + t * 50}
                opacity={0.25 + t * 0.6}
              />
            )
          })}
          <Disc cx={212} r={66} lit />
        </>
      )}
    </svg>
  )
}
