import { useState, type FormEvent } from 'react'
import { parseTracks, decodeFile, type Batch } from '../engine'
import { services } from './library'
import { Modal } from './parts'
import { capture } from './analytics'

export function Import({
  current,
  close,
  open,
  reset,
}: {
  current?: Batch
  close: () => void
  open: (b: Batch) => void
  reset: () => void
}) {
  const [error, setError] = useState('')
  const [hasDestination, setHasDestination] = useState(false)
  const [busy, setBusy] = useState(false)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setBusy(true)
    const data = new FormData(event.currentTarget)
    const str = (k: string) => String(data.get(k) ?? '').trim()
    const file = data.get('source') as File | null
    const target = data.get('destination') as File
    let failure: 'validation' | 'decode' | 'too_large' = 'validation'
    try {
      if (file?.size && str('set')) throw Error('Choose a file or paste a tracklist, one at a time.')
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
      if (target.size) {
        failure = 'decode'
        const decoded = await decodeFile(target)
        failure = 'validation'
        destination = parseTracks(decoded, data.has('library') ? 'library' : 'catalog')
      }
      const name =
        current?.name ?? (str('name') || file?.name.replace(/\.[^.]+$/, '').slice(0, 90) || 'My playlist')
      open({
        name,
        source,
        destination,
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
      setError(e instanceof Error ? e.message : 'Import failed. Check the files.')
      capture('playlist_import_failed', {
        origin: current ? 'library' : 'new',
        result: failure,
      })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title={current ? 'Compare with my library' : 'New playlist'} close={close}>
      <form onSubmit={submit}>
        {current ? (
          <p>
            {current.name} · {current.source.length} tracks
          </p>
        ) : (
          <>
            <div className="pair">
              <label>
                Playlist name
                <input name="name" placeholder="After hours" maxLength={90} />
              </label>
              <label>
                From
                <select name="from" defaultValue="DJ set">
                  {['DJ set', 'Spotify', 'Apple Music', 'SoundCloud', 'YouTube Music', 'Tracklist'].map(
                    (s) => (
                      <option key={s}>{s}</option>
                    ),
                  )}
                </select>
              </label>
            </div>
            <label>
              Paste a tracklist
              <textarea
                name="set"
                rows={3}
                placeholder={'00:00 Air - All I Need\n04:11 Solange - Losing You\n08:20 Masego - Tadow'}
              />
            </label>
            <label>
              Or upload a playlist file
              <input type="file" name="source" accept=".json,.csv,.tsv,.txt" />
            </label>
            <p>CSV, TSV, JSON or text · Timestamps optional</p>
          </>
        )}
        <label>
          Compare with a library {current ? '' : '(optional)'}
          <input
            type="file"
            onChange={(e) => setHasDestination(!!e.target.files?.length)}
            name="destination"
            required={!!current}
            accept=".json,.csv,.tsv,.txt"
          />
        </label>
        {(current || hasDestination) && (
          <>
            <div className="pair">
              <label>
                Match to
                <select name="to" defaultValue={current?.scope[2] ?? 'Apple Music'}>
                  {services.map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </label>
              <label>
                Storefront
                <input
                  name="market"

                  pattern="[a-zA-Z]{2}"
                  defaultValue="US"
                  maxLength={2}
                  required
                />
              </label>
            </div>
            <label className="check">
              <input type="checkbox" name="library" defaultChecked />
              All tracks in this file are in my library
            </label>
          </>
        )}
        <details>
          <summary>File format & preferences</summary>
          <p>
            Include title and artist, plus album, ID, ISRC, duration and content rating where possible. For DJ
            suggestions add a playlists column with names separated by |. For mixed catalogs uncheck the box
            and include library and inPlaylist flags.
          </p>
          <label>
            Local profile
            <input name="profile" maxLength={60} defaultValue="Personal" />
          </label>
          <button type="button" className="text" onClick={reset}>
            Forget all match choices
          </button>
        </details>
        <p>Files and match choices stay in this browser.</p>
        {error && <p role="alert">{error}</p>}
        <button disabled={busy} className="primary">
          {busy ? 'Reading…' : current || hasDestination ? 'Compare tracks' : 'Open playlist'}
        </button>
      </form>
    </Modal>
  )
}
