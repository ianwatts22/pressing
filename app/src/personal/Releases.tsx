import { useEffect, useState } from 'react'
import { appleCandidates, createReadSession } from '../../engine/readers'
import { releaseKeys, type Collection } from '../../engine/releases'
import type { Track } from '../../engine/types'
import { reviewOrder } from '../../engine/consolidatePreferences'
import { useEditionSettings } from './EditionSettings'
import { code, identity } from '../../engine/matcher'
import { recordingEvidence, relatedCodes, rankForReview, type Evidence } from '../../engine/catalogEvidence'

export function catalogForReport(user: string, developer: string, collection: Collection) {
  const controller = new AbortController()
  const session = createReadSession(controller.signal)
  async function lookup(source: Track) {
    let evidence: ReturnType<typeof recordingEvidence>
    let offline = false
    const { tracks, market, incomplete } = await appleCandidates(
      source,
      developer,
      user,
      session,
      true,
      async () => {
        try {
          const response = await fetch('/catalog', {
            method: 'POST',
            headers: { 'X-Audit': 'local' },
            body: code(source),
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
          })
          if (!response.ok) throw Error('Catalog unavailable')
          evidence = recordingEvidence(source, (await response.json()) as Evidence | null)
          return relatedCodes(source, evidence)
        } catch {
          controller.signal.throwIfAborted()
          offline = true
          return []
        }
      },
    )
    return { market, incomplete, offline, items: rankForReview(source, tracks, collection, evidence) }
  }
  const cache = new Map<string, ReturnType<typeof lookup>>()
  return {
    changes: new EventTarget(),
    stop: () => controller.abort(),
    find(source: Track) {
      const key = JSON.stringify([identity(source), source.available])
      if (!cache.has(key))
        cache.set(
          key,
          lookup(source)
            .then((result) => {
              if (result.incomplete || result.offline) cache.delete(key)
              return result
            })
            .catch((e) => {
              cache.delete(key)
              throw e
            }),
        )
      return cache.get(key)!
    },
  }
}
type Catalog = ReturnType<typeof catalogForReport>
type Result = Awaited<ReturnType<Catalog['find']>>
type Keys = NonNullable<Awaited<ReturnType<typeof releaseKeys>>>

async function preference(key: string, change?: { choice: string | null; expected: string | null }) {
  const res = await fetch('/preference', {
    method: 'POST',
    headers: { 'X-Audit': 'local', 'Content-Type': 'application/json' },
    body: JSON.stringify({ key, ...change }),
  })
  if (!res.ok) throw Error()
  const { result } = await res.json()
  if (
    change
      ? result !== true
      : result !== null && (typeof result !== 'string' || !/^[a-f0-9]{64}$/.test(result))
  )
    throw Error()
  return change ? change.choice : (result as string | null)
}

export function Releases({ source, catalog }: { source: Track; catalog: Catalog }) {
  const { priority, compareExplicit } = useEditionSettings()
  const [open, setOpen] = useState(false)
  const [result, show] = useState<Result>()
  const [keys, setKeys] = useState<Keys>()
  const [saved, select] = useState<string | null>(null)
  const [busy, status] = useState('')
  const [error, fail] = useState('')
  const [limit, more] = useState(3)
  useEffect(() => {
    if (!open) return
    let active = true
    let unsubscribe: (() => void) | undefined
    async function load() {
      status('Checking Apple Music…')
      fail('')
      setKeys(undefined)
      select(null)
      let found: Result
      try {
        found = await catalog.find(source)
      } catch {
        if (active) {
          fail('Catalog unavailable. Close and retry.')
          status('')
        }
        return
      }
      if (!active) return
      show(found)
      try {
        if (found.incomplete) return
        const name = 'pts.releaseProfile'
        const existing = localStorage.getItem(name)
        if (!existing && !found.items.some((t) => t.canChoose)) return
        const seed = existing || crypto.randomUUID()
        if (!existing) localStorage.setItem(name, seed)
        const next = await releaseKeys(found.market, found.items, seed)
        if (!next || !active) return
        status('Checking your preference…')
        let updated = false
        const receive = (event: Event) => {
          updated = true
          select((event as CustomEvent<string | null>).detail)
        }
        catalog.changes.addEventListener(next.key, receive)
        unsubscribe = () => catalog.changes.removeEventListener(next.key, receive)
        const value = existing ? await preference(next.key) : null
        if (active) {
          setKeys(next)
          if (!updated) select(value)
        }
      } catch {
        if (active) fail('Preferences unavailable. You can still compare releases.')
      } finally {
        if (active) status('')
      }
    }
    void load()
    return () => {
      active = false
      unsubscribe?.()
    }
  }, [open, catalog, source])
  async function remember(choice: string | null) {
    if (!keys || busy) return
    status('Saving…')
    fail('')
    try {
      const detail = await preference(keys.key, { choice, expected: saved })
      catalog.changes.dispatchEvent(new CustomEvent(keys.key, { detail }))
    } catch {
      fail('Could not confirm the saved preference. Close and reopen to check.')
      setKeys(undefined)
      select(null)
    } finally {
      status('')
    }
  }
  const chosen = saved && result?.items.find((r) => keys?.choices.get(r.track.id) === saved)
  const ranked = reviewOrder(result?.items ?? [], priority, compareExplicit)
  const ordered = chosen ? [chosen, ...ranked.filter((r) => r !== chosen)] : ranked
  return (
    <div className="releases">
      <button
        className="light"
        aria-expanded={open}
        disabled={busy === 'Saving…'}
        onClick={() => {
          setOpen(!open)
          show(undefined)
          more(3)
        }}
      >
        {open ? 'Close releases' : 'Find releases'}
      </button>
      {open && (
        <>
          {busy && <small role="status">{busy}</small>}
          {error && <small role="alert">{error}</small>}
          {result && (
            <>
              <small>
                {ordered.length} of {result.items.length} Apple Music results · {result.market.toUpperCase()}
              </small>
              {result.offline && (
                <small>MusicBrainz lookup unavailable. Showing Apple Music results only.</small>
              )}
              {result.incomplete ? (
                <small role="alert">Some catalog details are missing. Close and retry before choosing.</small>
              ) : !result.items.some((r) => r.canChoose) ? (
                <small>
                  No verified artist release. Review the differences before using another version.
                </small>
              ) : (
                keys && (
                  <small>
                    Remember one Apple edition per recording in this browser for 90 days. Convex checks a
                    recording code and saves only private preference fingerprints. Your playlists stay
                    unchanged.
                  </small>
                )
              )}
              {saved && !chosen && (
                <div>
                  <small>Your previous choice is missing or has changed.</small>
                  <button disabled={!!busy} onClick={() => remember(null)}>
                    Forget choice
                  </button>
                </div>
              )}
              {ordered.slice(0, limit).map((r) => {
                const t = r.track
                const value = keys?.choices.get(t.id)
                return (
                  <div className="edition" key={t.id}>
                    <div>
                      {r === chosen && <b>Remembered · </b>}
                      <a
                        target="_blank"
                        rel="noreferrer"
                        href={'https://music.apple.com/' + result.market + '/song/' + t.id}
                      >
                        {t.album || 'Unknown album'}
                      </a>
                      <small>
                        {t.artist} · {t.title} · {t.seconds ? Math.round(t.seconds) + ' s' : 'Length unknown'}{' '}
                        · {t.explicit === null ? 'Unrated' : t.explicit ? 'Explicit' : 'Non-explicit'}
                      </small>
                      <small>
                        {r.label}
                        {t.library ? ' · Already saved' : ''}
                        {t.inPlaylist ? ' · In playlist' : ''}
                      </small>
                    </div>
                    {value && (
                      <button
                        disabled={!!busy}
                        className={r === chosen ? 'light' : ''}
                        onClick={() => remember(r === chosen ? null : value)}
                      >
                        {r === chosen ? 'Forget choice' : 'Remember release'}
                      </button>
                    )}
                  </div>
                )
              })}
              {ordered.length > limit && (
                <button className="light" onClick={() => more(limit + 10)}>
                  Show more releases
                </button>
              )}
            </>
          )}
        </>
      )}
    </div>
  )
}
