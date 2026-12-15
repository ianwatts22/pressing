import { execFile } from 'node:child_process'
import { promisify, parseArgs } from 'node:util'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { clipAt } from './scan.mjs'

const app = fileURLToPath(new URL('../app/', import.meta.url))
export async function convex(name, args) {
  try {
    const { stdout } = await promisify(execFile)(
      app + 'node_modules/.bin/convex',
      ['run', '--prod', name, JSON.stringify(args)],
      { cwd: app, timeout: 55000, maxBuffer: 2 ** 21 },
    )
    return stdout.trim() ? JSON.parse(stdout) : null
  } catch (error) {
    // Never include the audio argument or raw provider body in a CLI diagnostic.
    const reason =
      error.code === 'E2BIG'
        ? 'OS argument limit'
        : error.killed
          ? 'timeout'
          : 'check deployment and plan revision'
    throw Error(name + ' failed (' + reason + '). Stopped without retry.')
  }
}

export async function run(args, invoke = convex, extract = clipAt, emit = console.log) {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      send: { type: 'boolean' },
      budget: { type: 'string' },
      group: { type: 'string' },
    },
  })
  if (positionals.length !== 2)
    throw Error(
      'Usage: node audd.mjs DIRECTORY PILOT_OR_PREVIEW.json [--group control|conflict|unknown] [--send --budget N]',
    )
  const data = JSON.parse(await readFile(positionals[1], 'utf8'))
  const pilot = Array.isArray(data)
  if (pilot && !['control', 'conflict', 'unknown'].includes(values.group))
    throw Error('Select one pilot group.')
  if (!pilot && (data?.mode !== 'preview' || !Array.isArray(data.windows) || values.group))
    throw Error('Choose a verify.mjs preview or a pilot group.')
  const rows = pilot
    ? data.filter((c) => c.group === values.group)
    : data.windows.map((w) => ({ ...w, videoId: data.videoId, group: 'plan' }))
  const budget = Number(values.budget)
  if (
    !rows.length ||
    rows.length > 100 ||
    (values.send && (!Number.isSafeInteger(budget) || budget < rows.length))
  )
    throw Error('Choose 1–100 checks and supply enough budget before sending.')
  const seen = new Set()
  const clips = []
  for (const { group, videoId, start, offset, expected } of rows) {
    const key = videoId + ':' + start
    if (
      typeof videoId !== 'string' ||
      !/^[\w-]{11}$/.test(videoId) ||
      !Number.isSafeInteger(start) ||
      start < 0 ||
      !Number.isSafeInteger(offset) ||
      offset < start + 5 ||
      seen.has(key)
    )
      throw Error('Invalid or duplicate cue')
    seen.add(key)
    const bytes = await extract(resolve(positionals[0], videoId + '.webm'), offset)
    if (bytes.length !== 320044 || !bytes.subarray(44).some((x) => x !== 0))
      throw Error('Malformed or silent audio')
    clips.push({ videoId, start, offset, group, expected, bytes })
  }
  if (!values.send) {
    emit(JSON.stringify({ mode: 'preview', checks: clips.length, seconds: clips.length * 10 }))
    return
  }
  if (!pilot && (!Number.isSafeInteger(data.expiresAt) || data.expiresAt <= Date.now()))
    throw Error('Refresh the set and preview before scanning.')
  const revisions = new Map()
  for (const videoId of new Set(clips.map((c) => c.videoId))) {
    const cues = clips
      .filter((c) => c.videoId === videoId)
      .map(({ start, offset, group }) => ({ start, offset, control: group === 'control' }))
    const revision = await invoke('djData:previewAudio', { videoId, cues })
    if (!revision || (!pilot && revision !== data.revision))
      throw Error('Refresh the set and preview before scanning.')
    revisions.set(videoId, revision)
  }
  for (const { videoId, start, offset, group, expected, bytes } of clips) {
    const revision = revisions.get(videoId)
    const response = await invoke('audd:identify', {
      videoId,
      revision,
      start,
      offset,
      control: group === 'control',
      wav: bytes.toString('base64'),
    })
    emit(JSON.stringify({ group, videoId, start, offset, expected, ...response }))
    if (response.status !== 'checked') throw Error('AudD failed. Stopped without retry.')
  }
}
if (import.meta.main)
  run(process.argv.slice(2)).catch((err) => {
    console.error(err.message)
    process.exitCode = 1
  })
