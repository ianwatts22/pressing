function table(text) {
  const sep = text.split(/[\r\n]/)[0].includes('\t') ? '\t' : ','
  const rows = []
  let row = [],
    field = '',
    quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') {
        field += '"'
        i++
      } else if (quoted || !field) quoted = !quoted
      else field += ch
    } else if (!quoted && (ch === sep || ch === '\n' || ch === '\r')) {
      row.push(field)
      field = ''
      if (ch !== sep) {
        if (row.some(Boolean)) rows.push(row)
        row = []
      }
    } else field += ch
  }
  if (quoted) throw Error('An opening quote is missing its closing quote.')
  if (field || row.length) rows.push([...row, field])
  const headers = rows.shift()?.map((h) => h.trim()) ?? []
  return rows.map((values) => Object.fromEntries(headers.map((key, i) => [key, values[i]])))
}

function parseTracks(raw, role = 'source') {
  const text = raw.trim()
  if (!text) throw Error('Choose a nonempty file or paste tracks.')
  let data
  if (/^(?:\{|\[\s*(?:\{|\]))/.test(text)) {
    const body = JSON.parse(text)
    data = body.tracks?.items ?? body.tracks ?? body.items ?? body.data ?? body
  } else if (
    /\t|(?:^|,)"?(?:name|track name|artist|artist name\(s\)|title|id)"?,/im.test(text.split(/[\r\n]/)[0])
  ) {
    data = table(text)
  } else {
    data = text
      .split(/[\r\n]+/)
      .filter((s) => s.trim())
      .map((line) => {
        const match = line
          .trim()
          .replace(/^\d+\.\s+(?=\[?\d+:)/, '')
          .match(/^(?:\[?(\d{1,3}:\d\d(?::\d\d)?)\]?\s*[-–—]?\s*)?(.+?)\s+[-–—]\s+(.+)$/)
        if (!match) throw Error('Use one “Artist - Title” per line. Timestamps are optional.')
        return { artist: match[2], title: match[3], time: match[1] }
      })
  }
  if (!Array.isArray(data) || !data.length) throw Error('Expected a list of tracks.')
  const ids = new Set()
  return data.map((item, index) => {
    const t = item?.track ?? item?.item ?? item
    const a = t?.attributes ?? t
    if (!a || typeof a !== 'object') throw Error('Missing track at row ' + (index + 1))
    const clean = (value) => String(value ?? '').trim()
    const title = clean(a.title ?? a.name ?? a.Name ?? a['Track Name'] ?? a.trackName)
    const artist = clean(
      a.artist ??
        a.artistName ??
        a.ArtistName ??
        a.Artist ??
        a['Artist Name(s)'] ??
        a.artists?.map((x) => x.name).join(';'),
    )
    if (!title || !artist) throw Error('Missing title or artist at row ' + (index + 1))
    const album = clean(a.album?.name ?? a.album ?? a.albumName ?? a.Album ?? a['Album Name'])
    const id =
      clean(t.id ?? a.uri ?? a['Track URI'] ?? a.trackUri ?? a['Persistent ID']) ||
      'local-row-' + (index + 1)
    if (role !== 'source' && ids.has(id)) throw Error('Duplicate destination ID at row ' + (index + 1))
    ids.add(id)
    function flag(value) {
      if (value == null || value === '') return null
      if (/^(1|true|yes|explicit)$/i.test(value)) return true
      if (/^(0|false|no|clean)$/i.test(value)) return false
      throw Error('Expected true or false at row ' + (index + 1))
    }
    const seconds =
      Number(
        a.seconds || a.Time || (a.duration_ms ?? a.durationInMillis ?? a['Duration (ms)']) / 1000,
      ) || null
    const names = Array.isArray(a.playlists) ? a.playlists : clean(a.playlists).split('|')
    const playlists = [...new Set(names.map(clean).filter(Boolean))]
    return {
      id,
      title,
      artist,
      album,
      playlists,
      seconds,
      time: clean(a.time ?? a.timestamp),
      version: clean(a.version),
      albumArtist: clean(a.albumArtist ?? a['Album Artist']),
      isrc: clean(a.isrc ?? a.ISRC ?? a.external_ids?.isrc),
      explicit: flag(a.explicit ?? a.Explicit ?? a.contentRating),
      compilation: flag(a.compilation ?? a.Compilation ?? a.album?.album_type === 'compilation'),
      available: flag(a.available ?? a.is_playable) ?? true,
      library: role === 'library' || !!flag(a.library) || !!flag(a.inPlaylist),
      inPlaylist: !!flag(a.inPlaylist),
    }
  })
}

async function decodeFile(file) {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const encoding = bytes[0] === 255 ? 'utf-16le' : bytes[0] === 254 ? 'utf-16be' : 'utf-8'
  return new TextDecoder(encoding, { fatal: true }).decode(bytes)
}
if (typeof module !== 'undefined') module.exports = { parseTracks, decodeFile }
