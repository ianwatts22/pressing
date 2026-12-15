# Replay the AudD pilot

Run from `app/` in a checkout linked to the Pass the Set Convex project.

```sh
pnpm exec vitest run evals/djAudio.test.ts evals/djSets.test.ts
node evals/djAudio.mjs --prod-cache
```

The first command runs offline. The second reads the seven [fixed set timelines](djSets.json) from the production Convex cache in one read-only query. It does not refresh discovery, change popularity, submit audio or contact AudD. Raw observations stay in memory. The command fails for expired sets, matcher version drift or changed timelines. Missing samples produce an incomplete report and a nonzero exit code.

Only AudD observations at the exact video, cue and sample offset in the [pilot](djPilot.json) count. A different offset cannot stand in for a missing check. A control compares the result with its preselected artist and title. A conflict measures which proposed credit the result supports. Unknowns have no reference label. A partial match may identify a sample without identifying the edit.

## December 14, 2026 replay

The cache covered 185 sections of at least 30 seconds, including 37 gaps, across 9 hours 4 minutes 30 seconds. Five of seven sets had pilot samples. The two vinyl sets had no samples.

| Pilot group | Checks | Returned a credit | Outcome |
| --- | ---: | ---: | --- |
| Known controls | 3 | 1 | One agreed, two had no match |
| Disputed credits | 3 | 2 | One supported the primary, one the alternative, one had no match |
| Unknown IDs | 6 | 2 | One partial, one artist mismatch, four had no match |
| Total | 12 | 5 | No new supported IDs |

The sample is too small and deliberately skewed toward difficult cues to estimate overall accuracy. Check more known tracks at different offsets before spending on all remaining gaps.

## Cost model

[Scenario rates](djCosts.ts) use $0.005 per ten-second request. The denominator includes every eligible section and the full runtime of all seven sets. Remaining checks use the current planner with only the pinned observations, no reports and no popularity boost. A different live plan can select other checks.

| Scenario | Requests | Estimated USD | Per section | Per set hour |
| --- | ---: | ---: | ---: | ---: |
| Original pilot | 12 | 0.060 | 0.000324 | 0.00661 |
| Remaining priority checks | 47 | 0.235 | 0.001270 | 0.02590 |
| Combined | 59 | 0.295 | 0.001595 | 0.03251 |

The replay itself used zero recognition requests. These estimates exclude subscription fees, included credits, retries and ancillary services. A cost per newly resolved ID cannot be calculated when zero IDs were resolved.
