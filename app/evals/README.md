# Pressing release evaluation

Use [the 48 synthetic examples](releases.v1.jsonl) to catch regressions in release selection, detect duplicate adds and measure how many useful suggestions a model might recover. All examples and labels are invented, including artist names and recording codes. They are **unreviewed**. Passing these cases says nothing about performance on personal libraries or live catalog data.

## Run locally

From `app/` with Node 24, run these commands separately.

```sh
node evals/run.ts
pnpm exec vitest run evals/
node evals/run.ts --plant-error
```

The last command should exit 1. It replaces the album ID in `pr1-01-2` with the ID of a bar mitzvah compilation without changing the action. The scorer must report the wrong target even though the number of proposed additions stays the same. Tests also check every case with candidate order reversed.

Use `node evals/run.ts --predictions path/to/results.jsonl` to score an existing set of recommendations. Supply all 48 IDs once each in any order. Use these line formats for a choice and an abstention.

```jsonl
{"id":"pr1-01-2","recommendationId":"d0122"}
{"id":"pr1-02-1","recommendationId":null}
```

The runner has no network path. It does not change the Decisions adapter’s allowlist. Missing or duplicated cases invalidate a run. Out-of-list IDs count as errors. The command reports model metrics without imposing a graduation threshold. A deterministic regression exits 1.

## Two independent judgments

| Field | Meaning |
| --- | --- |
| `input.source` | The source track to score |
| `input.prior` | Earlier source rows, replayed first to reproduce duplicate suppression |
| `input.candidates` | All destination evidence, including unplayable releases and plausible distractors |
| `expected.state` | Add a new copy, reuse a library copy, recognize an existing entry, or request review |
| `expected.targetId` | Destination ID chosen by the engine, or null when unresolved |
| `expected.append` | Whether this row should contribute a playlist entry |
| `expected.recommendationId` | The release worth suggesting to a person, or null when no choice is justified |
| `metadata` | Dataset version, recording family, split, category, rationale and review status |

A source song can already be on the playlist through a compilation. The right sync action is to leave that entry alone. The right editorial suggestion may still be the original album. For a track without a credible recording code, a strong album match can be worth suggesting while automatic addition stays blocked. The model never authorizes writes.

For a dataset import, map `input` to input, `expected` to expected output, and preserve `id` as a stable case identifier in metadata. Only the input belongs in a model prompt. Keep rationale, labels, category and case ID private to the scorer.

## Interpret the numbers

- The 30 development and 18 holdout cases have disjoint recording families. The holdout is a small, visible regression check. Freeze it when tuning on development examples.
- Engine exactness requires state, ID and append agreement. Append precision counts correct additions divided by proposed additions. Recall uses intended additions as the denominator. Review rate measures the fraction held for a person.
- The deterministic shortlist baseline reuses an engine selection only when it passes the shared eligibility rules. Compare model suggestions against this baseline. Count wrong release choices separately from missed suggestions and justified abstentions. Precision is null when a run never suggests a release.
- The nine categories cover straightforward matches, editions, compilations, duplicates, versions, credits, ratings, incomplete or conflicting evidence, and adversarial text. Include order sensitivity and failure cases in any real model comparison.

## Change a label

[gold.ts](gold.ts) stores hand-authored expectations independent of the production matcher. Choose one-based candidate positions and document the decision. Rebuild with `node evals/run.ts --write`, inspect the JSONL diff and rerun tests. Assign new stable IDs instead of reusing an old ID for a different scenario. Keep accepted human labels and real data in separately versioned sets.
