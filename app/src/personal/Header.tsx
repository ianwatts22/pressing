import { siApplemusic, siSpotify } from 'simple-icons'
import { Disc3 } from 'lucide-react'
import type { ReactNode } from 'react'

export function Header({ children, home = false }: { children?: ReactNode; home?: boolean }) {
  const brand = (
    <strong>
      <Disc3 size={24} strokeWidth={2.3} />
      Pass the Set
    </strong>
  )
  return (
    <header>
      {home ? (
        brand
      ) : (
        <a href="/?home=1" aria-label="Your music">
          {brand}
        </a>
      )}
      <span>{children ?? 'Personal'}</span>
    </header>
  )
}

export function ServiceIcon({ apple = false }: { apple?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="19" height="19" fill={apple ? '#ff6078' : '#4ad782'} aria-hidden>
      <path d={apple ? siApplemusic.path : siSpotify.path} />
    </svg>
  )
}
