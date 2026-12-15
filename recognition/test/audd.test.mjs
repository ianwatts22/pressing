import { test } from 'node:test'
import assert from 'node:assert/strict'
import { run } from '../audd.mjs'
import { fileURLToPath } from 'node:url'
const fixture = fileURLToPath(new URL('../../app/evals/djPilot.json', import.meta.url))
const args = ['.', fixture, '--group', 'control']
const send = [...args, '--send', '--budget', '3']
const preview = () => Buffer.alloc(320044, 1)
const quiet = () => {}
const plan = ({ cues }) => {
  assert.equal(cues.length, 1)
  assert.equal(cues[0].control, true)
  return 'abc'
}
test('silent clips never reach Convex', async () => {
  await assert.rejects(
    run(
      send,
      () => assert.fail(),
      () => Buffer.alloc(320044),
    ),
    /silent/,
  )
})
test('preview stays offline, requires a group and enforces budget before calling Convex', async () => {
  const reject = () => assert.fail()
  await run(args, reject, preview, quiet)
  await assert.rejects(run(send.slice(0, -1).concat('2'), reject, reject), /budget/)
  await assert.rejects(run(args.slice(0, 2), reject, reject), /group/)
})
test('stops immediately on failed recognition and does not retry', async () => {
  let calls = 0
  await assert.rejects(
    run(
      send,
      (name, data) => {
        if (name === 'djData:previewAudio') return plan(data)
        calls++
        return { status: 'limited' }
      },
      preview,
      quiet,
    ),
    /without retry/,
  )
  assert.equal(calls, 1)
})
test('stale sets prevent all uploads', async () => {
  let checks = 0
  await assert.rejects(
    run(
      send,
      (name, data) => {
        assert.equal(name, 'djData:previewAudio')
        return ++checks === 2 ? null : plan(data)
      },
      preview,
      quiet,
    ),
    /Refresh/,
  )
})
test('three controls go to the internal action, never a public endpoint', async () => {
  let calls = 0
  await run(
    send,
    (name, data) => {
      if (name === 'djData:previewAudio') return plan(data)
      assert.equal(name, 'audd:identify')
      assert.equal(data.control, true)
      assert.equal(data.revision, 'abc')
      calls++
      return { status: 'checked', match: null }
    },
    preview,
    quiet,
  )
  assert.equal(calls, 3)
})
