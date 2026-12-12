const el = (id) => document.getElementById(id)
const escapeText = (s) =>
  String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const labels = { reuse: 'Reuse', add: 'New', review: 'Review', present: 'In list', skip: 'Skipped' }
const colorways = [
  ['#5c285b', '#f7973e', '#ffd470'],
  ['#ff6818', '#ff9d39', '#fff4d7'],
  ['#28407d', '#ed7554', '#9bd5da'],
  ['#663920', '#bf875a', '#f6d4ac'],
  ['#cadaaa', '#396146', '#8e9c82'],
  ['#71b2b7', '#375571', '#f3f2b8'],
  ['#692426', '#cf4938', '#ffc16f'],
  ['#1d3561', '#557ac4', '#ecbfc4'],
  ['#3c2e2b', '#cab2a7', '#ed6350'],
]
function cover(track, size = 40) {
  const n = [...(track.album || track.title)].reduce((sum, c) => sum + c.charCodeAt(0), 0)
  const [a, b, c] = colorways[n % colorways.length]
  const pattern = [
    '<circle cx="34" cy="28" r="36"/><circle cx="10" cy="33" r="24" fill="' + c + '"/>',
    '<path d="M0 8L60 43V56L0 21ZM0 31L60 66V80L0 44Z"/><circle cx="44" cy="12" r="8" fill="' +
      c +
      '"/>',
    '<circle cx="30" cy="30" r="23"/><path d="M0 27h60v6H0zM0 37h60v3H0z" fill="' + a + '"/>',
    '<path d="M-10 60L31 -6L47 60Z"/><path d="M10 60L60 6L60 60Z" fill="' + c + '"/>',
    '<path d="M0 31Q33 0 60 16V60H0Z"/><path d="M0 51Q22 30 60 43V60H0Z" fill="' + c + '"/>',
  ][n % 5]
  return `<svg class="cover" width="${size}" height="${size}" viewBox="0 0 60 60" aria-hidden="true"><rect width="60" height="60" fill="${a}"/><g fill="${b}">${pattern}</g></svg>`
}
let batch,
  rows,
  selected,
  filter,
  limit,
  choices = {},
  timer
const memoryKey = 'pressing.choices.v1'
function notify(message) {
  el('notice').textContent = message
  clearTimeout(timer)
  timer = setTimeout(() => (el('notice').textContent = ''), 4000)
}
try {
  choices = JSON.parse(localStorage.getItem(memoryKey)) || {}
} catch {
  notify('Storage unavailable. Choices will last for this tab.')
}
function start(data) {
  batch = data
  selected = 0
  filter = 'all'
  limit = 100
  el('name').textContent = data.name
  const [, from, to, market] = batch.scope
  el('route').innerHTML =
    `<strong>${escapeText(from)}</strong><svg viewBox="0 0 24 24" class="icon"><path d="M3 12h18m-6-6 6 6-6 6"/></svg><strong>${escapeText(to)}</strong> · ${escapeText(market)}`
  el('sample').hidden = data.scope[0] === 'sample'
  render()
}
function visible(row) {
  return (
    filter === 'all' ||
    row.state === filter ||
    (filter === 'ready' && ['reuse', 'add'].includes(row.state))
  )
}
function render() {
  rows = matcher.plan(batch, choices)
  const counts = { all: rows.length, ready: 0, review: 0, present: 0, skip: 0, reuse: 0, add: 0 }
  for (const r of rows) counts[r.state]++
  counts.ready = counts.add + counts.reuse
  el('summary').textContent =
    (el('sample').hidden ? 'Sample data · ' : '') +
    rows.length +
    ' tracks · ' +
    counts.reuse +
    ' from library · ' +
    counts.add +
    ' new'
  const tabs = {
    all: 'All tracks',
    review: 'Review',
    ready: 'Ready',
    present: 'In list',
    skip: 'Skipped',
  }
  el('filters').innerHTML = Object.keys(tabs)
    .filter((k) => counts[k] || k === filter || k === 'review')
    .map(
      (k) =>
        `<button data-filter="${k}" aria-pressed="${filter === k}">${tabs[k]} <span>${counts[k]}</span></button>`,
    )
    .join('')
  renderList()
}
function renderList() {
  const list = rows.map((r, i) => i).filter((i) => visible(rows[i]))
  if (!list.includes(selected)) selected = list[0]
  el('tracks').innerHTML =
    list
      .slice(0, limit)
      .map((i) => {
        const { song, state } = rows[i]
        return `<button class="track" data-index="${i}" aria-pressed="${i === selected}">
      <span class="index">${escapeText(song.time || String(i + 1).padStart(2, '0'))}</span>${cover(song)}
      <span class="info"><b>${escapeText(song.title)}</b><small>${escapeText(song.artist)}</small></span>
      <span class="status ${state}">${labels[state]}</span>
      <svg viewBox="0 0 24 24" class="icon"><path d="m9 6 6 6-6 6"/></svg></button>`
      })
      .join('') || '<p>No tracks here. Choose All tracks to see the full playlist.</p>'
  el('more').hidden = list.length <= limit
  detail()
}
function describe(t) {
  const length = Math.round(t.seconds)
  return [
    t.album || 'Unknown album',
    length && Math.floor(length / 60) + ':' + String(length % 60).padStart(2, '0'),
    t.explicit === true ? 'Explicit' : t.explicit === false ? 'Non-explicit' : '',
  ]
    .filter(Boolean)
    .map(escapeText)
    .join(' · ')
}
function detail() {
  const row = rows[selected]
  el('detail').hidden = !row
  if (!row) return
  const { song, reason, candidates, track, state, remembered } = row
  const suggestion = batch.scope[1] === 'DJ set' && matcher.suggest(rows, selected)
  el('detail').innerHTML =
    `<div class="line"><h2>Release match</h2><span class="status ${state}">${labels[state]}</span></div>
  <div class="source">${cover(song, 60)}<div><b>${escapeText(song.title)}</b><small>${escapeText(song.artist)}</small><small>${describe(song)}</small></div></div>
  <p class="reason">${escapeText(reason)}.</p>
  ${suggestion ? `<p class="reason">Suggested playlist <b>${escapeText(suggestion.playlist)}</b>Nearby tracks already there include ${suggestion.neighbors.slice(0, 2).map(escapeText).join(' and ')}.</p>` : ''}
  <h3>${escapeText(batch.scope[2])} releases</h3>
  ${
    candidates
      .map(({ track: t, reasons }, i) => {
        const active = track?.id === t.id
        const different = song.title !== t.title || song.artist !== t.artist
        return `<button class="option" aria-pressed="${active}" data-choice="${i}" ${t.available === false ? 'disabled' : ''}>
    <span class="radio"></span><span><b>${escapeText(t.album || 'Unknown album')}</b>
    ${different ? '<small>' + escapeText(t.artist + ' · ' + t.title) + '</small>' : ''}
    <small>${describe(t).split(' · ').slice(1).join(' · ')}${t.library ? ' · In library' : ''}</small>
    <small class="${reasons.length ? 'warn' : 'ok'}">${reasons.length ? reasons.join(' · ') : 'Same recording code'}</small>
    </span></button>`
      })
      .join('') || '<p>Try an export with more destination tracks.</p>'
  }
  <div class="line controls">${remembered ? '<button data-choice="reset">Reset choice</button>' : ''}${state !== 'skip' ? '<button data-choice="skip">Skip track</button>' : ''}</div>
  <details><summary>Track IDs and recording codes</summary>
  ${[song, ...candidates.map((c) => c.track)].map((t) => `<p>${escapeText(t.album)}<br>${escapeText(t.id)} · ${escapeText(t.isrc || 'No ISRC')}</p>`).join('')}</details>`
}
el('filters').onclick = (event) => {
  const button = event.target.closest('button')
  if (!button) return
  filter = button.dataset.filter
  limit = 100
  selected = undefined
  render()
  el('filters').querySelector('[aria-pressed=true]').focus({ preventScroll: true })
}
el('tracks').onclick = (event) => {
  const button = event.target.closest('button')
  if (!button) return
  selected = Number(button.dataset.index)
  el('tracks').querySelector('[aria-pressed=true]')?.setAttribute('aria-pressed', 'false')
  button.setAttribute('aria-pressed', 'true')
  detail()
  if (matchMedia('(max-width: 800px)').matches) el('detail').scrollIntoView({ block: 'start' })
}
el('more').onclick = () => {
  limit += 100
  renderList()
}
el('detail').onclick = (event) => {
  const button = event.target.closest('button')
  if (!button) return
  const action = button.dataset.choice
  const row = rows[selected]
  if (action === 'reset') delete choices[row.key]
  else if (action === 'skip') choices[row.key] = 'skip'
  else {
    const { track, reasons } = row.candidates[Number(action)]
    if (
      reasons.length &&
      !confirm(reasons.join('. ') + '. Use “' + track.album + '” for this track anyway?')
    )
      return
    choices[row.key] = matcher.identity(track)
  }
  try {
    localStorage.setItem(memoryKey, JSON.stringify(choices))
    notify(action === 'reset' ? 'Choice cleared' : 'Choice saved in this browser')
  } catch {
    notify('Choice applies only in this tab. Storage unavailable.')
  }
  render()
}
el('import').onclick = () => {
  el('error').textContent = ''
  el('load').showModal()
}
el('clear').onclick = () => {
  if (!confirm('Forget all saved matches and skips in this browser, including all local profiles?'))
    return
  choices = {}
  try {
    localStorage.removeItem(memoryKey)
  } catch {
    notify('Browser storage unavailable.')
  }
  render()
  el('load').close()
}
el('close').onclick = () => el('load').close()
el('sample').onclick = () => start(demo())
el('files').onsubmit = async (event) => {
  event.preventDefault()
  const f = new FormData(event.target)
  el('error').textContent = ''
  try {
    if (f.get('from') === f.get('to')) throw Error('Choose two different services.')
    if (f.get('source').size && f.get('set').trim())
      throw Error('Choose either a source file or a pasted tracklist.')
    const source = parseTracks(f.get('source').size ? await decodeFile(f.get('source')) : f.get('set'))
    const destination = parseTracks(
      await decodeFile(f.get('destination')),
      f.has('library') ? 'library' : 'catalog',
    )
    start({
      source,
      destination,
      name: f.get('name').trim() || 'My playlist',
      scope: [
        'local/' + f.get('profile').trim(),
        f.get('from'),
        f.get('to'),
        f.get('market').toUpperCase(),
      ],
    })
    el('load').close()
    event.target.reset()
  } catch (error) {
    el('error').textContent = error.message
  }
}
el('export').onclick = () => {
  const plan = matcher.manifest(rows, batch.scope)
  const link = document.createElement('a')
  link.download = 'pressing-plan.json'
  link.href = URL.createObjectURL(
    new Blob([JSON.stringify({ name: batch.name, ...plan }, null, 2)], { type: 'application/json' }),
  )
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 10000)
  notify(plan.append.length + ' playlist additions in plan. Unresolved tracks excluded.')
}
start(demo())
