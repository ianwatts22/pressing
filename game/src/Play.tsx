import { useEffect, useRef, useState } from 'react'
import {
  canSteal,
  current,
  outcome,
  play,
  whoseResult,
  type Game,
  type Move,
  type Player,
  type Song,
} from './game'
import { Needle } from './Needle'
import { draw } from './deal'
import { loadSong } from './sources'

type Props = { game: Game; update: (change: (game: Game) => Game) => void; leave: () => void }

export function Play({ game, update, leave }: Props) {
  const [failed, setFailed] = useState('')
  const [offline, setOffline] = useState(false)
  const [thief, setThief] = useState<string>()
  const [stealSlot, setStealSlot] = useState<number>()
  const move = (next: Move) => update((now) => play(now, next))
  const active = current(game)
  const { card, stage, slot } = game

  useEffect(() => {
    if (stage !== 'deal' || offline) return
    let live = true
    setThief(undefined)
    setStealSlot(undefined)
    draw(game.deck, loadSong).then(
      ({ card, used }) => live && move({ type: 'dealt', card, used }),
      () => live && setOffline(true),
    )
    return () => {
      live = false
    }
  }, [stage, game.turn, offline])

  // Look up the next song while this one plays, so the next turn starts straight away.
  useEffect(() => {
    if (stage === 'listen' && game.deck[0]) loadSong(game.deck[0]).catch(() => {})
  }, [stage, game.turn])

  if (stage === 'over') return <Over game={game} leave={leave} />

  const stealing = stage === 'steal' && thief
  const revealed = stage === 'reveal'
  const pick = stealing ? setStealSlot : (at: number) => move({ type: 'place', slot: at })

  return (
    <main className="play" data-stage={stage}>
      <header className="score">
        <ul>
          {game.players.map((player) => (
            <li key={player.id} aria-current={player === active || undefined}>
              <span>{player.name}</span>
              <b>
                {player.line.length}/{game.target}
              </b>
            </li>
          ))}
        </ul>
        <button className="quiet" onClick={() => confirm('End this game?') && leave()}>
          End
        </button>
      </header>

      <section className="deck" aria-live="polite">
        {card ? (
          <Needle key={card.id} song={card} revealed={revealed} onFail={() => setFailed(card.id)} />
        ) : (
          <div className="record waiting" />
        )}
        {revealed && card ? (
          <Reveal game={game} card={card} move={move} />
        ) : (
          <div className="prompt">
            <h1>{stealing ? nameOf(game, thief) : active.name}</h1>
            <p>{promptFor(game, Boolean(stealing))}</p>
            <Tokens count={active.tokens} />
          </div>
        )}
      </section>

      <Timeline
        line={active.line}
        chosen={stealing ? stealSlot : slot}
        blocked={stage === 'steal' ? slot : undefined}
        pick={stage === 'listen' || stealing ? pick : undefined}
      />

      <footer className="bar">
        {stage === 'deal' && (
          <button className="primary" disabled={!offline} onClick={() => setOffline(false)}>
            {offline ? 'Could not load a song. Try again' : 'Finding a song…'}
          </button>
        )}
        {stage === 'listen' && card && (
          <>
            <button className="primary" disabled={slot === undefined} onClick={() => move({ type: 'lock' })}>
              {slot === undefined ? 'Tap a gap in the timeline' : 'Lock it in'}
            </button>
            {failed === card.id ? (
              <button className="quiet" onClick={() => move({ type: 'skip', free: true })}>
                This song won’t play. Get another
              </button>
            ) : (
              <button
                className="quiet"
                disabled={active.tokens < 1}
                onClick={() => move({ type: 'skip', free: false })}
              >
                Skip song for 1 token
              </button>
            )}
          </>
        )}
        {stage === 'whose' && (
          <>
            <div className="thieves">
              {game.players
                .filter((player) => player !== active)
                .map((player) => (
                  <button key={player.id} onClick={() => move({ type: 'whose', player: player.id })}>
                    {player.name}
                  </button>
                ))}
            </div>
            <button className="quiet" onClick={() => move({ type: 'whose' })}>
              No guess
            </button>
          </>
        )}
        {stage === 'steal' && !stealing && (
          <>
            <div className="thieves">
              {canSteal(game).map((player) => (
                <button key={player.id} onClick={() => setThief(player.id)}>
                  {player.name}
                </button>
              ))}
            </div>
            <button className="primary" onClick={() => move({ type: 'reveal' })}>
              No one. Show the song
            </button>
          </>
        )}
        {stealing && (
          <>
            <button
              className="primary"
              disabled={stealSlot === undefined}
              onClick={() => move({ type: 'reveal', steal: { by: thief, slot: stealSlot! } })}
            >
              {stealSlot === undefined ? 'Tap a different gap' : 'Steal for 1 token'}
            </button>
            <button
              className="quiet"
              onClick={() => {
                setThief(undefined)
                setStealSlot(undefined)
              }}
            >
              Back
            </button>
          </>
        )}
        {revealed && (
          <button className="primary" onClick={() => move({ type: 'next' })}>
            {game.players.length > 1
              ? `Pass to ${game.players[(game.turn + 1) % game.players.length]!.name}`
              : 'Next song'}
          </button>
        )}
      </footer>
    </main>
  )
}

const nameOf = (game: Game, id?: string) => game.players.find((player) => player.id === id)?.name ?? ''

function promptFor(game: Game, stealing: boolean) {
  if (stealing) return 'Where does it really go?'
  if (game.stage === 'whose') return 'Whose playlist is it from? Get it right for a token.'
  if (game.stage === 'steal') return 'Locked in. Anyone think it’s wrong?'
  if (game.stage === 'deal') return 'You’re up next.'
  return 'When did this come out? Name it out loud for a token.'
}

function Tokens({ count }: { count: number }) {
  return (
    <p className="tokens" aria-label={`${count} tokens`}>
      {Array.from({ length: count }, (_, i) => (
        <i key={i} />
      ))}
      <span>{count === 1 ? '1 token' : `${count} tokens`}</span>
    </p>
  )
}

const decade = (year: number) => Math.min(2020, Math.max(1950, Math.floor(year / 10) * 10))

type TimelineProps = { line: Song[]; chosen?: number; blocked?: number; pick?: (slot: number) => void }

function Timeline({ line, chosen, blocked, pick }: TimelineProps) {
  const gap = (slot: number) => {
    const before = line[slot - 1]?.year
    const after = line[slot]?.year
    const place = !before ? `Before ${after}` : !after ? `After ${before}` : `${before} to ${after}`
    if (slot === blocked) return <div className="gap taken">Already guessed</div>
    if (!pick) return <div className="gap">{slot === chosen && 'Guessed here'}</div>
    return (
      <button className="gap" aria-pressed={slot === chosen} onClick={() => pick(slot)}>
        {place}
      </button>
    )
  }
  return (
    <ol className="timeline">
      {line.map((song, i) => (
        <li key={song.id}>
          {gap(i)}
          <article className="card" data-decade={decade(song.year)}>
            <b>
              {song.year}
              {song.unsure && '?'}
            </b>
            <span>
              <strong>{song.title}</strong>
              {song.artist}
            </span>
          </article>
        </li>
      ))}
      <li>{gap(line.length)}</li>
    </ol>
  )
}

function Reveal({ game, card, move }: { game: Game; card: Song; move: (move: Move) => void }) {
  const active = current(game)
  const result = outcome(game)
  const verdict = {
    right: `${active.name} got it`,
    stolen: `${nameOf(game, game.steal?.by)} stole it`,
    wrong: game.steal ? 'Both wrong' : 'Not quite',
  }[result]
  const whose = whoseResult(game)
  const guess =
    whose &&
    {
      right: `${active.name} guessed ${nameOf(game, game.whose)}. +1 token`,
      wrong: `${active.name} guessed ${nameOf(game, game.whose)}. No token`,
      own: `It was on ${active.name}’s own list, so no token for the guess`,
    }[whose]
  return (
    <div className="reveal" data-result={result}>
      <p className="verdict">{verdict}</p>
      <div className="year">
        <button aria-label="Earlier year" onClick={() => move({ type: 'year', year: card.year - 1 })}>
          −
        </button>
        <b>{card.year}</b>
        <button aria-label="Later year" onClick={() => move({ type: 'year', year: card.year + 1 })}>
          +
        </button>
      </div>
      <h1>
        <a href={card.link} target="_blank" rel="noreferrer">
          {card.title}
        </a>
      </h1>
      <p>
        {card.artist}. From{' '}
        {card.by.length ? card.by.map((id) => nameOf(game, id)).join(' and ') : 'the hits mix'}
        {card.unsure && `. Year may be ${card.unsure === 'upload' ? 'the upload' : 'a reissue'}`}
      </p>
      {guess && <p className="guess">{guess}</p>}
      <label className="named">
        <input
          type="checkbox"
          checked={Boolean(game.named)}
          onChange={(event) => move({ type: 'named', named: event.target.checked })}
        />
        {active.name} named it, +1 token
      </label>
    </div>
  )
}

function Over({ game, leave }: { game: Game; leave: () => void }) {
  const ranked = [...game.players].sort((a, b) => b.line.length - a.line.length || b.tokens - a.tokens)
  const best = ranked[0]!
  const top = ranked.filter(
    (player: Player) => player.line.length === best.line.length && player.tokens === best.tokens,
  )
  const [shown, setShown] = useState(best.id)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus(), [])
  return (
    <main className="play over">
      <header className="finish">
        <h1 ref={heading} tabIndex={-1}>
          {top.map((player) => player.name).join(' and ')} {top.length > 1 ? 'tie' : 'wins'}
        </h1>
        <div className="thieves">
          {ranked.map((player) => (
            <button key={player.id} aria-pressed={player.id === shown} onClick={() => setShown(player.id)}>
              {player.name} {player.line.length}
            </button>
          ))}
        </div>
      </header>
      <Timeline line={ranked.find((player) => player.id === shown)!.line} />
      <footer className="bar">
        <button className="primary" onClick={leave}>
          Play again
        </button>
      </footer>
    </main>
  )
}
