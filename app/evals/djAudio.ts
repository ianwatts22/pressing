import { assess, matcherVersion, planChecks, type Analysis, type Observation } from '../engine/setEvidence.ts'
import { estimatedRecognitionUsd } from './djCosts.ts'

type Fixture = { id: string; name: string; setSeconds: number; starts: number[]; gaps: number[] }
type Window = { videoId: string; start: number; offset: number; group: string; expected?: string }
type Saved = { id: string; analysis: Analysis; observations: Observation[] }

function scoreSet(fixture: Fixture, pilot: Window[], saved: Saved) {
  const { id, name, starts, gaps, setSeconds } = fixture
  const { analysis, observations } = saved
  const sections = analysis.sections.filter((c) => c.end - c.start >= 30 && c.end <= analysis.duration)
  // Provider runtimes can differ from the local media duration by a rounded second.
  if (
    analysis.matcherVersion !== matcherVersion ||
    Math.abs(analysis.duration - setSeconds) > 1 ||
    sections.length !== starts.length ||
    sections.some((s, i) => s.start !== starts[i] || s.gap !== gaps.includes(s.start))
  )
    throw Error('Cached timeline or matcher changed for ' + name)

  const windows = pilot.filter((w) => w.videoId === id)
  const scores = {
    sets: 1,
    eligible: starts.length,
    gaps: gaps.length,
    setSeconds,
    windows: windows.length,
    checks: 0,
    hits: 0,
    controls: 0,
    agreements: 0,
    controlMiss: 0,
    conflicts: 0,
    primary: 0,
    alternate: 0,
    conflictMiss: 0,
    unknown: 0,
    newLeads: 0,
    confirmedSuggestions: 0,
    partial: 0,
    artistMismatch: 0,
    unknownMiss: 0,
    remaining: 0,
  }
  const samples: Observation[] = []
  for (const w of windows) {
    const cue = sections.find((s) => s.start === w.start)
    if (
      !cue ||
      w.offset < w.start + 5 ||
      w.offset + 15 > cue.end ||
      (w.group === 'unknown'
        ? !cue.gap
        : w.group === 'conflict'
          ? cue.state !== 'conflict'
          : w.group !== 'control' || !w.expected)
    )
      throw Error('Invalid or changed pilot cue for ' + name)
    const found = observations.filter(
      (o) => o.provider === 'audd' && o.start === w.start && o.offset === w.offset,
    )
    if (found.length > 1) throw Error('Duplicate AudD observation for ' + name)
    const sample = found[0]
    if (!sample) continue
    samples.push(sample)
    scores.checks++
    if (sample.artist && sample.title) scores.hits++
    const [verdict] = planChecks({ ...analysis, sections: [cue] }, 1, [], [sample]).verdicts
    if (w.group === 'control') {
      scores.controls++
      if (!sample.title) scores.controlMiss++
      // Compare with the preselected expected label, never the current discovery result.
      const expected = assess('00:00 ' + w.expected, [], 60)
      if (planChecks(expected, 1, [], [{ ...sample, start: 0 }]).verdicts[0]?.state === 'supported')
        scores.agreements++
    } else if (w.group === 'conflict') {
      scores.conflicts++
      if (!sample.title) scores.conflictMiss++
      if (verdict?.state === 'supported') scores.primary++
      if (verdict?.audioCheck === 'alternate') scores.alternate++
    } else {
      scores.unknown++
      if (verdict?.audioCheck === 'partial') scores.partial++
      else if (verdict?.audioCheck === 'artistMismatch') scores.artistMismatch++
      else if (verdict?.audioCheck === 'miss') scores.unknownMiss++
      else if (verdict?.state === 'supported') scores.confirmedSuggestions++
      else if (verdict?.state === 'candidate' && cue.state !== 'candidate') scores.newLeads++
    }
  }
  // Fixed cold popularity, no user reports. Other scans cannot affect this comparison.
  scores.remaining = planChecks({ ...analysis, sections }, 1, [], samples).checks.length
  return scores
}

type Counts = ReturnType<typeof scoreSet>
function costs(counts: Counts) {
  const { checks, remaining } = counts
  return {
    ...counts,
    estimatedPilotUsd: estimatedRecognitionUsd(counts).audD,
    estimatedRemainingUsd: estimatedRecognitionUsd({ ...counts, checks: remaining }).audD,
    estimatedCombinedUsd: estimatedRecognitionUsd({ ...counts, checks: checks + remaining }).audD,
  }
}

export function benchmark(fixtures: Fixture[], pilot: Window[], cache: Saved[]) {
  if (
    !fixtures.length ||
    new Set(fixtures.map((f) => f.id)).size !== fixtures.length ||
    new Set(pilot.map((w) => w.videoId + ':' + w.start)).size !== pilot.length ||
    pilot.some((w) => !fixtures.some((f) => f.id === w.videoId))
  )
    throw Error('Invalid DJ benchmark fixtures')
  const sets = fixtures.map((f) => {
    const saved = cache.find((row) => row.id === f.id)
    if (!saved) throw Error('Missing or expired cache for ' + f.name)
    return { name: f.name, counts: scoreSet(f, pilot, saved) }
  })
  const totals = { ...sets[0]!.counts }
  for (const { counts } of sets.slice(1))
    for (const key of Object.keys(totals) as (keyof Counts)[]) totals[key] += counts[key]
  return {
    complete: totals.windows === totals.checks,
    sets: sets.map((s) => ({ name: s.name, ...costs(s.counts) })),
    totals: costs(totals),
  }
}
