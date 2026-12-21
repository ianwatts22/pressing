import { useState, type FormEvent } from 'react'
import { parseTracks, decodeFile, type Batch } from '../engine'
import { services } from './library'
import { Modal } from './parts'
import { capture } from './analytics'
import { hasAccounts } from './accountLinks'

export function Import({
  intent,
  current,
  close,
  open,
  reset,
}: {
  intent?: 'share' | 'compare'
  current?: Batch
  close: () => void
  open: (b: Batch) => void
  reset: () => void
}) {
  const [error, setError] = useState('')
  const [hasDestination, setHasDestination] = useState(false)
  const comparing = intent === 'compare'
  const defaultRole = current?.destinationRole ?? (comparing ? 'playlist' : 'library')
  const [paste, setPaste] = useState(!comparing)
  const [busy, setBusy] = useState(false)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setBusy(true)
    const data = new FormData(event.currentTarget)
    const str = (k: string) => String(data.get(k) ?? '').trim()
    const file = hasAccounts ? null : (data.get('source') as File | null)
    const target = hasAccounts ? null : (data.get('destination') as File | null)
    let failure: 'validation' | 'decode' | 'too_large' = 'validation'
    try {
      if (!current && !file?.size && !str('set'))
        throw Error(hasAccounts ? 'Paste your tracks first.' : 'Choose a file or paste your tracks first.')
      if (!hasAccounts && (comparing || current) && !target?.size)
        throw Error('Choose a nonempty file to compare against.')
      let source: Batch['source']
      if (current) source = current.source
      else if (file?.size) {
        failure = 'decode'
        const decoded = await decodeFile(file)
        failure = 'validation'
        source = parseTracks(decoded)
      } else source = parseTracks(str('set'))
      if (source.length > 10000) {
        failure = 'too_large'
        throw Error('Use at most 10,000 tracks per playlist.')
      }
      let destination: Batch['destination'] = []
      const mode = str('role')
      const destinationRole = mode === 'playlist' || mode === 'catalog' ? mode : 'library'
      if (target?.size) {
        failure = 'decode'
        const decoded = await decodeFile(target)
        failure = 'validation'
        destination = parseTracks(decoded, destinationRole === 'catalog' ? 'catalog' : 'library')
        if (destinationRole === 'playlist')
          destination = destination.map((track) => ({ ...track, inPlaylist: true }))
      }
      const name =
        current?.name ??
        (str('name') ||
          file?.name.replace(/\.[^.]+$/, '').slice(0, 90) ||
          (hasAccounts ? 'My DJ set' : 'My playlist'))
      open({
        name,
        source,
        destination,
        destinationRole,
        scope: [
          current?.scope[0].startsWith('received/')
            ? current.scope[0]
            : 'local/' + (str('profile') || 'Personal'),
          current?.scope[1] ?? str('from'),
          str('to') || 'Apple Music',
          str('market').toUpperCase() || 'US',
        ],
      })
      capture('playlist_imported', {
        origin: current ? 'library' : 'new',
        kind: (current?.scope[1] ?? str('from')) === 'DJ set' ? 'set' : 'playlist',
        size: source.length,
      })
      close()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t read your tracks. Check the format.')
      capture('playlist_import_failed', {
        origin: current ? 'library' : 'new',
        result: failure,
      })
    } finally {
      setBusy(false)
    }
  }
  if (hasAccounts) {
    return (
      <Modal title="Share a tracklist" close={close}>
        <form onSubmit={submit}>
          <input type="hidden" name="from" value="DJ set" />
          <label>
            Tracks
            <textarea
              required
              name="set"
              rows={6}
              placeholder={'00:00 Air - All I Need\n04:12 Solange - Losing You\n08:30 Masego - Tadow'}
            />
          </label>
          <p>One artist and title per line. Timestamps are optional.</p>
          <label>
            Set name (optional)
            <input name="name" placeholder="My DJ set" maxLength={90} />
          </label>
          {error && <p role="alert">{error}</p>}
          <button disabled={busy} className="primary">
            {busy ? 'Reading…' : 'Review tracklist'}
          </button>
        </form>
      </Modal>
    )
  }
  return (
    <Modal
      title={
        current
          ? current.destination.length
            ? 'Change destination'
            : 'Compare with my library'
          : intent === 'share'
            ? 'Share a tracklist'
            : intent === 'compare'
              ? 'Compare playlists'
              : 'New playlist'
      }
      close={close}
    >
      <form onSubmit={submit}>
        {comparing && <p>Find tracks missing from the second playlist.</p>}
        {intent === 'share' && <p>Review the list before sharing.</p>}
        {current ? (
          <p>
            {current.name} · {current.source.length} tracks
          </p>
        ) : (
          <>
            {paste ? (
              <label>
                {comparing ? 'First playlist' : 'Tracks'}
                <textarea
                  name="set"
                  rows={4}
                  placeholder={'Air - All I Need\nSolange - Losing You\nMasego - Tadow'}
                />
              </label>
            ) : (
              <label>
                {comparing ? 'First playlist' : 'Playlist file'}
                <input type="file" name="source" accept=".json,.csv,.tsv,.txt" />
              </label>
            )}
            <button
              type="button"
              className="text inputSwitch"
              onClick={() => {
                setPaste(!paste)
                setError('')
              }}
            >
              {paste ? 'Use a file instead' : 'Paste tracks instead'}
            </button>
          </>
        )}
        {intent !== 'share' && (
          <label>
            {comparing
              ? 'Second playlist'
              : current
                ? 'Destination file'
                : 'Compare with a library (optional)'}
            <input
              type="file"
              onChange={(e) => setHasDestination(!!e.target.files?.length)}
              name="destination"
              required={!!current || comparing}
              accept=".json,.csv,.tsv,.txt"
            />
          </label>
        )}
        <p>
          {paste && intent === 'share'
            ? 'One artist and title per line. Timestamps are optional.'
            : 'Accepts CSV, TSV, JSON and text files.'}
        </p>
        {comparing && (
          <div className="pair">
            <label>
              From
              <select name="from" defaultValue="Spotify">
                {services.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            <label>
              To
              <select name="to" defaultValue="Apple Music">
                {services.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
          </div>
        )}
        <details>
          <summary>Options and file formats</summary>
          <p>
            Include title and artist. Album, duration, ISRC and rating help identify the right version. DJ
            sets can include timestamps.
          </p>
          {!current && (
            <label>
              Playlist name
              <input name="name" placeholder="My playlist" maxLength={90} />
            </label>
          )}
          {!current && !comparing && (
            <label>
              From
              <select name="from" defaultValue={intent === 'share' ? 'Tracklist' : 'DJ set'}>
                {['DJ set', ...services, 'Tracklist'].map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
          )}
          {(comparing || current || hasDestination) && (
            <>
              {!comparing && (
                <label>
                  Match to
                  <select name="to" defaultValue={current?.scope[2] ?? 'Apple Music'}>
                    {services.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                Compare against
                <select name="role" defaultValue={defaultRole}>
                  <option value="playlist">One playlist</option>
                  <option value="library">All saved songs</option>
                  <option value="catalog">Catalog with library and inPlaylist fields</option>
                </select>
              </label>
              <label>
                Storefront
                <input
                  name="market"
                  pattern="[a-zA-Z]{2}"
                  defaultValue={current?.scope[3] || 'US'}
                  maxLength={2}
                />
              </label>
            </>
          )}
          <label>
            Local profile
            <input
              name="profile"
              maxLength={60}
              defaultValue={current?.scope[0].startsWith('local/') ? current.scope[0].slice(6) : 'Personal'}
            />
          </label>
          <button type="button" className="text" onClick={reset}>
            Forget all match choices
          </button>
        </details>

        {error && <p role="alert">{error}</p>}
        <button disabled={busy} className="primary">
          {busy
            ? 'Reading…'
            : comparing || current || hasDestination
              ? 'Compare tracks'
              : intent === 'share'
                ? 'Review tracklist'
                : 'Open playlist'}
        </button>
      </form>
    </Modal>
  )
}
