// Optional read-only adapter. The browser app never receives account tokens.
const fs = require('node:fs/promises')
const { parseTracks, decodeFile } = require('./src/import')
const { code } = require('./src/matcher')

async function pages(url, headers, key, request) {
  const first = new URL(url)
  const rows = [],
    visited = new Set()
  let page = first
  while (page) {
    if (page.origin !== first.origin || page.pathname !== first.pathname || visited.has(page.href)) {
      throw Error('Unexpected pagination link. No snapshot written.')
    }
    visited.add(page.href)
    const response = await request(page, {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
    })
    if (!response.ok) throw Error(first.host + ' returned ' + response.status + ' on ' + first.pathname)
    const data = await response.json()
    if (!Array.isArray(data[key])) throw Error('Expected ' + key + ' on ' + first.host)
    rows.push(...data[key])
    page = data.next ? new URL(data.next, page) : null
  }
  return rows
}

function required(env, key) {
  if (!env[key]) throw Error('Missing ' + key)
  return env[key]
}
function validId(id) {
  if (!/^[a-zA-Z0-9._-]+$/.test(id || '') || id === '.' || id === '..')
    throw Error('Expected a playlist ID')
  return id
}

async function spotify(id, env, request = fetch) {
  const headers = { Authorization: 'Bearer ' + required(env, 'SPOTIFY_ACCESS_TOKEN') }
  const url = 'https://api.spotify.com/v1/playlists/' + validId(id) + '/items?limit=50'
  const rows = await pages(url, headers, 'items', request)
  if (rows.some((r) => r.is_local || (r.item ?? r.track)?.type !== 'track')) {
    throw Error('Source contains unavailable tracks, local files or episodes. Use a music-only export.')
  }
  return parseTracks(JSON.stringify(rows))
}

async function apple(source, playlistId, env, request = fetch) {
  const auth = { Authorization: 'Bearer ' + required(env, 'APPLE_MUSIC_DEVELOPER_TOKEN') }
  const headers = { ...auth, 'Music-User-Token': required(env, 'APPLE_MUSIC_USER_TOKEN') }
  const api = 'https://api.music.apple.com/v1/'
  const personal = (path) => pages(api + 'me/' + path, headers, 'data', request)
  const market = (await personal('storefront'))[0]?.id
  if (!/^[a-z]{2}$/.test(market)) throw Error('Could not confirm Apple Music storefront')
  const library = await personal('library/songs?limit=100')
  const playlist = playlistId
    ? await personal('library/playlists/' + validId(playlistId) + '/tracks?limit=100')
    : []
  const map = new Map()
  function merge(item, inPlaylist) {
    if (item.type !== 'library-songs') throw Error('Expected only songs in Apple library and playlist')
    const [row] = parseTracks(JSON.stringify([item]), 'library')
    const id = String(item.attributes?.playParams?.catalogId || row.id)
    map.set(id, { ...row, id, libraryId: row.id, inPlaylist })
  }
  for (const item of library) merge(item, false)
  for (const item of playlist) merge(item, true)
  const codes = [...new Set(source.map(code).filter(Boolean))]
  for (let i = 0; i < codes.length; i += 25) {
    const params = new URLSearchParams({ 'filter[isrc]': codes.slice(i, i + 25).join(',') })
    const songs = await pages(api + 'catalog/' + market + '/songs?' + params, auth, 'data', request)
    for (const item of songs) {
      const [row] = parseTracks(JSON.stringify([item]), 'catalog')
      const existing = map.get(row.id)
      map.set(row.id, {
        ...row,
        library: !!existing?.library,
        libraryId: existing?.libraryId,
        inPlaylist: !!existing?.inPlaylist,
        available: !!item.attributes?.playParams,
      })
    }
  }
  return { market, tracks: [...map.values()] }
}

async function run() {
  const [mode, input, out, playlistId] = process.argv.slice(2)
  if (!input || !out || !['spotify', 'apple'].includes(mode)) {
    throw Error(
      'Usage: node snapshot.js spotify PLAYLIST_ID OUTPUT.json | apple SOURCE_FILE OUTPUT.json [APPLE_PLAYLIST_ID]',
    )
  }
  let rows
  if (mode === 'spotify') rows = await spotify(input, process.env)
  else {
    const source = parseTracks(await decodeFile(new Blob([await fs.readFile(input)])))
    const result = await apple(source, playlistId, process.env)
    rows = result.tracks
    console.log(
      'Storefront',
      result.market.toUpperCase(),
      '— uncheck the all-in-library box when importing.',
    )
  }
  await fs.writeFile(out, JSON.stringify(rows, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  console.log('Wrote', rows.length, 'tracks to', out)
}
if (require.main === module)
  run().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
module.exports = { apple, spotify }
