import { useState, useEffect, useRef, type ReactNode } from 'react'
import { useMutation, useQuery } from 'convex/react'
import { ConvexError } from 'convex/values'
import { Camera, RefreshCw, Link2, Copy, ArrowUpRight, Check } from 'lucide-react'
import { api } from '../convex/_generated/api'
import type { Batch } from '../engine'
import {
  hashOf,
  newKey,
  seal,
  unseal,
  shareData,
  shareUrl,
  fromShare,
  type SavedLink,
  type Mode,
  type LinkRef,
} from './sharing'
import { date } from './library'
import { PassedRecord } from './art'
import { Modal } from './parts'
import { capture } from './analytics'
import { currentShare, takeEarlyShare } from './earlyShare'

type Book = {
  links: SavedLink[]
  update: (link: SavedLink, remove?: boolean) => void
}
type Common = Book & { close: () => void }
function message(error: unknown) {
  return error instanceof ConvexError
    ? String(error.data)
    : 'Could not save this link. Check your connection and try again.'
}

function CopyLink({ link }: { link: SavedLink }) {
  const [copied, setCopied] = useState(false)
  const [manual, setManual] = useState(false)
  const url = shareUrl(link)
  async function nativeShare() {
    try {
      await navigator.share({ title: link.name, url })
      capture('share_native_handoff', { mode: link.mode })
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) setManual(true)
    }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      capture('share_link_copied', { mode: link.mode })
      setTimeout(() => setCopied(false), 2200)
    } catch {
      setManual(true)
    }
  }
  return (
    <>
      <button className="compact" onClick={copy}>
        {copied ? <Check /> : <Copy />}
        {copied ? 'Copied' : 'Copy link'}
      </button>
      {typeof navigator.share === 'function' && (
        <button className="compact" onClick={nativeShare}>
          Send
        </button>
      )}
      {manual && <input aria-label="Playlist link" value={url} readOnly onFocus={(e) => e.target.select()} />}
    </>
  )
}

export function Share({
  batch,
  omitted,
  links,
  update,
  close,
}: Common & { batch: Batch; omitted: Set<number> }) {
  const [mode, choose] = useState<Mode | 'update'>('snapshot')
  const [created, setCreated] = useState<SavedLink>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [name, setName] = useState(batch.name)
  const syncs = links.filter((l) => l.mode === 'sync' && l.editKey && l.expiresAt > Date.now())
  const [target, setTarget] = useState(syncs[0]?.id as string | undefined)
  const publish = useMutation(api.shares.publish)
  const revise = useMutation(api.shares.revise)
  const count = batch.source.length - omitted.size
  async function send() {
    setError('')
    setPending(true)
    try {
      const previous = mode === 'update' ? syncs.find((s) => s.id === target) : undefined
      if (
        mode === 'update' &&
        (!previous?.editKey || !confirm('Replace “' + previous.name + '” for everyone with this sync link?'))
      )
        return
      const key = previous?.key ?? newKey(),
        editKey = previous?.editKey ?? newKey()
      let ciphertext
      try {
        ciphertext = await seal(shareData({ ...batch, name }, omitted), key)
      } catch {
        setError(
          'Use a name up to 90 characters and a smaller tracklist with up to 1,000 tracks and short metadata.',
        )
        capture('share_failed', {
          mode,
          kind: batch.scope[1] === 'DJ set' ? 'set' : 'playlist',
          result: 'validation',
        })
        return
      }
      const result = previous
        ? {
            id: previous.id,
            ...(await revise({
              id: previous.id,
              editKey,
              revision: previous.revision,
              ciphertext,
            })),
          }
        : await publish({
            mode: mode === 'snapshot' ? 'snapshot' : 'sync',
            editKey,
            ciphertext,
          })
      const link: SavedLink = {
        ...result,
        name: name.trim(),
        key,
        editKey,
        mode: mode === 'snapshot' ? 'snapshot' : 'sync',
      }
      update(link)
      setCreated(link)
      capture('share_published', {
        mode,
        kind: batch.scope[1] === 'DJ set' ? 'set' : 'playlist',
        size: count,
      })
    } catch (e) {
      setError(message(e))
      capture('share_failed', {
        mode,
        kind: batch.scope[1] === 'DJ set' ? 'set' : 'playlist',
        result: e instanceof ConvexError ? 'rejected' : 'network',
      })
    } finally {
      setPending(false)
    }
  }
  return (
    <Modal
      title={created ? 'Your link is ready' : 'Share playlist'}
      close={() => {
        if (!pending) close()
      }}
    >
      {created ? (
        <div className="linkReady">
          <PassedRecord />
          <p>
            <strong>{created.name}</strong> · {count} {count === 1 ? 'track' : 'tracks'} ·{' '}
            {created.mode === 'sync' ? 'Live revision ' + created.revision : 'Snapshot'}
          </p>
          <input
            aria-label="Share URL"
            readOnly
            value={shareUrl(created)}
            onFocus={(e) => e.target.select()}
          />
          <div className="buttonRow">
            <CopyLink link={created} />
            <a target="_blank" rel="noreferrer" href={hashOf(created)}>
              Open link <ArrowUpRight />
            </a>
          </div>
          <p>
            Expires {date(created.expiresAt)}. Manage it under Links. Clearing site data removes your edit
            access.
          </p>
        </div>
      ) : (
        <>
          <label>
            Playlist name
            <input maxLength={90} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <p>
            {count} {count === 1 ? 'track' : 'tracks'}
            {omitted.size ? ' · ' + omitted.size + ' skipped' : ''}. Only track details and timestamps are
            shared.
          </p>
          <button className="option" aria-pressed={mode === 'snapshot'} onClick={() => choose('snapshot')}>
            <Camera />
            <span>
              <b>Snapshot</b>
              <small>The list stays as it is now.</small>
            </span>
          </button>
          <button className="option" aria-pressed={mode === 'sync'} onClick={() => choose('sync')}>
            <RefreshCw />
            <span>
              <b>Sync link</b>
              <small>Publish new versions at the same link.</small>
            </span>
          </button>
          {syncs.length > 0 && (
            <>
              <button className="option" aria-pressed={mode === 'update'} onClick={() => choose('update')}>
                <Link2 />
                <span>
                  <b>Update a sync link</b>
                  <small>Replace a previously shared tracklist.</small>
                </span>
              </button>
              {mode === 'update' && (
                <label>
                  Link to update
                  <select value={target} onChange={(e) => setTarget(e.target.value)}>
                    {syncs.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} · v{s.revision}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </>
          )}
          <p>Anyone with the link can copy the list for 30 days. Share only with permission.</p>
          {error && <p role="alert">{error}</p>}
          <button disabled={!count || !name.trim() || pending} className="primary" onClick={send}>
            {pending ? 'Saving…' : mode === 'update' ? 'Publish revision' : 'Create link'}
          </button>
        </>
      )}
    </Modal>
  )
}

export function Links({ links, update, close }: Common) {
  const revoke = useMutation(api.shares.revoke)
  const [error, setError] = useState('')
  async function remove(link: SavedLink) {
    if (link.editKey && link.expiresAt > Date.now()) {
      if (
        !confirm(
          'Revoke “' +
            link.name +
            '”? Everyone with the link will lose access. Downloaded copies stay with their recipients.',
        )
      )
        return
      try {
        await revoke({ id: link.id, editKey: link.editKey })
        capture('share_revoked', { mode: link.mode })
      } catch (e) {
        setError(message(e))
        capture('share_revoke_failed', {
          mode: link.mode,
          result: e instanceof ConvexError ? 'rejected' : 'network',
        })
        return
      }
    }
    update(link, true)
  }
  return (
    <Modal title="Your links" close={close}>
      {links.length > 0 && <p>Saved in this browser</p>}
      {!links.length && <p>Share a playlist or save a friend’s link to find it here.</p>}
      {links.map((l) => (
        <div className="linkItem" key={l.id}>
          <b>{l.name}</b>
          <small>
            {l.editKey ? 'Created by you' : 'Following'} ·{' '}
            {l.mode === 'sync' ? 'Sync · v' + l.revision : 'Snapshot'} ·{' '}
            {l.expiresAt > Date.now() ? 'Expires' : 'Expired'} {date(l.expiresAt)}
          </small>
          <div className="buttonRow">
            {l.expiresAt > Date.now() && (
              <>
                <a href={hashOf(l)} onClick={close}>
                  Open <ArrowUpRight />
                </a>
                <CopyLink link={l} />
              </>
            )}
            <button className="text" onClick={() => remove(l)}>
              {l.editKey && l.expiresAt > Date.now() ? 'Revoke' : 'Remove'}
            </button>
          </div>
        </div>
      ))}
      {error && <p role="alert">{error}</p>}
    </Modal>
  )
}

export type InitialRevision = { revision: number; source: Batch['source'] }
export function Received({
  link,
  children,
}: {
  link: LinkRef
  children: (batch: Batch, info: SavedLink, initial: InitialRevision) => ReactNode
}) {
  const answer = useQuery(api.shares.read, { id: link.id })
  const [early, setEarly] = useState<typeof answer>()
  useEffect(() => {
    void takeEarlyShare(link.id).then((found) => found && setEarly(found))
  }, [link.id])
  const row = currentShare(answer, early)
  const [loaded, setLoaded] = useState<{ batch: Batch; info: SavedLink; initial: InitialRevision }>()
  const [error, setError] = useState(false)
  const lastOpened = useRef<number | null>(null)
  const failed = useRef(false)
  useEffect(() => {
    let live = true
    if (row === null && lastOpened.current === null && !failed.current) {
      capture('share_open_failed', { result: 'unavailable' })
      failed.current = true
    }
    if (row)
      unseal(row.ciphertext, link.key)
        .then((data) => {
          if (live) {
            const batch = fromShare(data, link.id)
            setLoaded((previous) => ({
              batch,
              initial: previous?.initial ?? { revision: row.revision, source: batch.source },
              info: {
                ...link,
                revision: row.revision,
                name: data.name,
                expiresAt: row.expiresAt,
                mode: row.mode,
              },
            }))
            if (lastOpened.current !== row.revision) {
              capture('share_opened', {
                mode: row.mode,
                kind: data.kind,
                size: data.tracks.length,
                existing: row.revision > 1,
              })
              lastOpened.current = row.revision
            }
          }
        })
        .catch(() => {
          // An early row that can't be read leaves the verdict to the subscription.
          if (live && row === answer) {
            setError(true)
            if (!failed.current) {
              capture('share_open_failed', { result: 'decrypt' })
              failed.current = true
            }
          }
        })
    return () => {
      live = false
    }
  }, [row, answer, link.id, link.key])
  if (row === null || error)
    return (
      <div className="empty">
        <h1>Link unavailable</h1>
        <p>This link may be incomplete, expired or revoked. Ask the sender for a fresh link.</p>
        <a href="/studio?demo=playlist">Try the demo</a>
      </div>
    )
  if (!loaded)
    return (
      <div className="empty" role="status">
        Opening playlist…
      </div>
    )
  return children(loaded.batch, loaded.info, loaded.initial)
}
