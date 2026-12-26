import { useState } from 'react'
import { Sheet } from './Sheet'

export function HowToPlay({ short }: { short?: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button className="quiet help" aria-label="How to play" onClick={() => setOpen(true)}>
        {short ? '?' : 'How to play'}
      </button>
      {open && (
        <Sheet label="How to play" close={() => setOpen(false)}>
          <div className="rules">
            <h2>How to play</h2>
            <ol>
              <li>On your turn, tap the record to hear a song.</li>
              <li>
                Decide when it came out. Tap that spot in your timeline, then tap it again to lock it in.
              </li>
              <li>Get it right and you keep the card. First to the target number of cards wins.</li>
            </ol>
            <h3>
              <i className="token" /> Earn a token
            </h3>
            <ul>
              <li>Say the artist and title out loud before the reveal.</li>
              <li>With three or more players, guess whose playlist the song is from.</li>
            </ul>
            <h3>
              <i className="token" /> Spend a token
            </h3>
            <ul>
              <li>Skip a song on your turn.</li>
              <li>Think someone’s wrong? Pick a different spot. If you’re right, you take the card.</li>
            </ul>
            <button className="primary" onClick={() => setOpen(false)}>
              Got it
            </button>
          </div>
        </Sheet>
      )}
    </>
  )
}
