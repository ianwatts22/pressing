import { useEffect, useRef, useState } from 'react'
import type { Song } from './game'
import { freshPreview, soundcloudApi, widgetUrl } from './sources'

type Props = { song: Song; revealed: boolean; onFail: () => void }

export function Needle({ song, revealed, onFail }: Props) {
  const [playing, setPlaying] = useState(false)
  const Player = song.from === 'soundcloud' ? SoundcloudLabel : PreviewLabel
  return (
    <div className="record" data-playing={playing}>
      <div
        className="disc"
        style={revealed && song.art ? { backgroundImage: `url("${song.art}")` } : undefined}
      />
      <Player song={song} playing={playing} setPlaying={setPlaying} onFail={onFail} />
    </div>
  )
}

type LabelProps = { song: Song; playing: boolean; setPlaying: (on: boolean) => void; onFail: () => void }

function PreviewLabel({ song, playing, setPlaying, onFail }: LabelProps) {
  const audio = useRef<HTMLAudioElement>(null)
  const refreshed = useRef(false)

  async function toggle() {
    const player = audio.current!
    if (!player.paused) return player.pause()
    try {
      await player.play()
    } catch {
      if (refreshed.current) return onFail()
      refreshed.current = true
      const preview = await freshPreview(song).catch(() => undefined)
      if (!preview) return onFail()
      player.src = preview
      // The wait can outlive the tap's permission to play. If so, the next tap works.
      await player.play().catch(() => {})
    }
  }

  return (
    <>
      <audio
        ref={audio}
        src={song.preview}
        preload="auto"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
      />
      <button className="label" onClick={toggle} aria-label={playing ? 'Pause' : 'Play the song'}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d={playing ? 'M7 5h3.5v14H7zM13.5 5H17v14h-3.5z' : 'M8 4.5v15l12-7.5z'} />
        </svg>
      </button>
    </>
  )
}

/**
 * Phones only start audio when the tap lands inside SoundCloud's own player, so the record's label
 * is a window onto its play button. The rest of the player would give the song away.
 */
function SoundcloudLabel({ song, setPlaying, onFail }: LabelProps) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    let live = true
    let started = false
    const timer = setTimeout(() => live && onFail(), 15_000)
    soundcloudApi()
      .then((api) => {
        if (!live || !frame.current) return
        const widget = api.Widget(frame.current)
        widget.bind('ready', () => {
          clearTimeout(timer)
          if (live) setReady(true)
        })
        widget.bind('error', () => live && onFail())
        widget.bind('pause', () => live && setPlaying(false))
        widget.bind('finish', () => live && setPlaying(false))
        widget.bind('play', () => {
          if (!live) return
          setPlaying(true)
          if (started) return
          started = true
          // Skip the intro. Preview-only tracks are already cut to the hook.
          widget.getDuration((ms) => ms > 90_000 && widget.seekTo(ms * 0.25))
        })
      })
      .catch(() => live && onFail())
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [song.id])

  return (
    <div className="label soundcloud" data-ready={ready}>
      <iframe
        ref={frame}
        title="SoundCloud play button"
        allow="autoplay"
        scrolling="no"
        src={widgetUrl('https://api.soundcloud.com/tracks/' + song.id.split(':')[1])}
      />
    </div>
  )
}
