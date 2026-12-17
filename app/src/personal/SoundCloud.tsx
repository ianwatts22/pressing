import { useEffect, useState } from 'react'
import { siSoundcloud } from 'simple-icons'
import { soundCloudRedirect, type SoundCloudConfig, type SoundCloudResult } from '../../engine/soundcloud'
import { base64url, encryptGrant } from './auth'

async function send<T>(command: string, grant?: string, urn?: string): Promise<T> {
  const response = await fetch('/soundcloud', {
    method: 'POST',
    headers: { 'X-Audit': 'local', 'Content-Type': 'application/json' },
    body: JSON.stringify({ command, grant, urn }),
    signal: AbortSignal.timeout(46000),
  })
  if (!response.ok) throw Error()
  return response.json()
}

async function authorize({ clientId, key }: SoundCloudConfig) {
  const popup = window.open('about:blank', '_blank', 'popup,width=570,height=720')
  if (!popup) throw Error()
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)))
  const state = base64url(crypto.getRandomValues(new Uint8Array(32)))
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: soundCloudRedirect,
    response_type: 'code',
    state,
    code_challenge_method: 'S256',
    code_challenge: base64url(new Uint8Array(digest)),
  })
  const code = await new Promise<string>((resolve, reject) => {
    const deadline = Date.now() + 600000
    function finish(code?: string) {
      clearInterval(timer)
      window.removeEventListener('message', receive)
      if (code) resolve(code)
      else reject(Error())
    }
    function receive(event: MessageEvent) {
      if (event.origin !== location.origin || event.source !== popup || event.data?.state !== state) return
      finish(typeof event.data.code === 'string' ? event.data.code : undefined)
    }
    const timer = setInterval(() => {
      if (popup.closed || Date.now() >= deadline) finish()
    }, 1000)
    window.addEventListener('message', receive)
    popup.location.replace('https://secure.soundcloud.com/authorize?' + query)
  })
  return send<SoundCloudResult>('connect', await encryptGrant(key, { code, verifier }))
}

export function SoundCloud() {
  const [config, configure] = useState<SoundCloudConfig>()
  const [grant, connect] = useState('')
  const [expires, setExpires] = useState(0)
  const [directory, list] = useState<SoundCloudResult>()
  const [details, show] = useState<SoundCloudResult>()
  const [selected, select] = useState('')
  const [busy, status] = useState('')
  const [error, fail] = useState('')
  const [retryAt, pause] = useState(0)
  useEffect(() => {
    if (document.querySelector('meta[name="soundcloud-preview"]'))
      void send<SoundCloudConfig>('config')
        .then(configure)
        .catch(() => {})
  }, [])
  useEffect(() => {
    if (!retryAt) return
    const id = setTimeout(() => pause(0), Math.max(0, retryAt - Date.now()))
    return () => clearTimeout(id)
  }, [retryAt])

  useEffect(() => {
    if (!expires) return
    const expire = () => {
      if (Date.now() < expires) return
      reset()
      fail('SoundCloud session expired. Reconnect to continue.')
    }
    const id = setTimeout(expire, Math.max(0, expires - Date.now()))
    document.addEventListener('visibilitychange', expire)
    return () => {
      clearTimeout(id)
      document.removeEventListener('visibilitychange', expire)
    }
  }, [expires])

  if (!config) return null
  const disabled = !!busy || !!retryAt
  function reset() {
    setExpires(0)
    connect('')
    list(undefined)
    show(undefined)
    select('')
  }
  async function run(command: 'read' | 'connect' | 'disconnect', urn?: string) {
    if (!config || disabled) return
    fail('')
    status(command === 'connect' ? 'Waiting for SoundCloud…' : 'Contacting SoundCloud…')
    if (urn) {
      select(urn)
      show(undefined)
    }
    try {
      let data =
        command === 'connect' ? await authorize(config) : await send<SoundCloudResult>(command, grant, urn)
      const deadline = data.expires ?? expires
      if (data.grant) {
        if (!deadline || Date.now() >= deadline) throw Error()
        setExpires(deadline)
        connect(data.grant)
        status('Reading playlist names…')
        data = await send<SoundCloudResult>('read', data.grant)
      }
      if (deadline && Date.now() >= deadline) return
      if (data.error) {
        if (data.retryAt) pause(data.retryAt)
        if (data.reconnect) reset()
        fail(data.error)
      } else if (command === 'disconnect') reset()
      else if (urn) show(data)
      else list(data)
    } catch {
      fail(
        command === 'connect'
          ? 'Couldn’t connect. Allow the sign-in window and try again.'
          : 'Couldn’t reach SoundCloud. Try again later.',
      )
    } finally {
      status('')
    }
  }
  const active = directory?.rows?.find((row) => row.urn === selected)
  return (
    <section className="suggestions">
      <h2>
        <svg width="26" height="20" viewBox="0 0 24 24" fill="#f50" aria-hidden>
          <path d={siSoundcloud.path} />
        </svg>{' '}
        SoundCloud
      </h2>
      <div className="pairStart">
        <p>
          {grant
            ? 'Choose a playlist to see its tracks.'
            : 'Preview playlists in this tab. SoundCloud may grant editing access. This app only reads your music.'}
        </p>
        {grant ? (
          <button className="light" disabled={disabled} onClick={() => void run('disconnect')}>
            Disconnect SoundCloud
          </button>
        ) : (
          <button disabled={disabled} onClick={() => void run('connect')}>
            Connect SoundCloud
          </button>
        )}
      </div>
      {grant && !directory && !busy && (
        <button disabled={disabled} onClick={() => void run('read')}>
          Retry playlists
        </button>
      )}
      {busy && <p role="status">{busy}</p>}
      {error && (
        <p role="alert">
          {error} {retryAt ? 'Try again after ' + new Date(retryAt).toLocaleString() + '.' : ''}
        </p>
      )}
      {directory?.partial && <p>Some playlists could not be checked.</p>}
      {directory?.rows?.length === 0 && !directory.partial && <p>No playlists found.</p>}
      {!!directory?.rows?.length && (
        <select
          aria-label="SoundCloud playlist"
          disabled={disabled}
          value={selected}
          onChange={(e) => void run('read', e.target.value)}
        >
          <option value="" disabled>
            Choose a playlist
          </option>
          {directory.rows.map((row) => (
            <option key={row.urn} value={row.urn}>
              {row.title}
              {row.count != null ? ' · ' + row.count : ''}
            </option>
          ))}
        </select>
      )}
      {selected && !details && !busy && (
        <button disabled={disabled} onClick={() => void run('read', selected)}>
          Retry tracks
        </button>
      )}
      {details?.rows && (
        <>
          <p>
            {details.rows.length} tracks shown
            {details.partial || (active?.count != null && active.count !== details.rows.length)
              ? ' · Some tracks could not be checked.'
              : ''}
          </p>
          <ol>
            {details.rows.map((row, i) => (
              <li key={i}>
                {row.title}
                {row.artist && ' · ' + row.artist}
                {row.uploader && row.uploader !== row.artist && ' · Uploaded by ' + row.uploader}
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  )
}
