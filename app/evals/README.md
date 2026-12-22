# Pass the Set release evaluation

Use [the 160 synthetic examples](releases.v2.jsonl) to catch regressions in release selection, detect duplicate adds and measure how many useful suggestions a model might recover. All examples and labels are invented, including artist names and recording codes. They are **unreviewed**. Passing these cases says nothing about performance on personal libraries or live catalog data.

## Run locally

From `app/` with Node 24, run these commands separately.

```sh
node evals/run.ts
pnpm exec vitest run evals/
node evals/run.ts --plant-error
```

The last command should exit 1. It replaces the album ID in `pr1-01-2` with the ID of a bar mitzvah compilation without changing the action. The scorer must report the wrong target even though the number of proposed additions stays the same. Tests also check every case with candidate order reversed.

Use `node evals/run.ts --predictions path/to/results.jsonl` to score an existing set of recommendations. Supply all 160 IDs once each in any order. Use these line formats for a choice and an abstention.

```jsonl
{"id":"pr1-01-2","recommendationId":"d0122"}
{"id":"pr1-02-1","recommendationId":null}
```

The runner has no network path. It does not change the Decisions adapter’s allowlist. Missing or duplicated cases invalidate a run. Out-of-list IDs count as errors. The command reports model metrics without imposing a graduation threshold. A deterministic regression exits 1.

Use `node evals/run.ts --v1` to reproduce the [original 48 cases](releases.v1.jsonl). Version 2 preserves their IDs and adds 112 synthetic comparisons across 19 storefronts. The report groups results by category and by both input formats.

## Provider fixtures

[Provider builders](providers.ts) construct minimal responses in memory. Each new row keeps the exact source and destination strings under `metadata.responses`. The production parser turns them into normalized `input` before the matcher runs. [Import tests](../engine/providers.test.ts) cover malformed pages, omitted fields, deleted videos and cursor handling separately. Pages with continuation markers, earlier pages or more results than supplied fail closed. The importer never follows a URL.

| Public format | Synthetic projection and local interpretation |
| --- | --- |
| [Spotify playlist items](https://developer.spotify.com/personal/documentation/web-api/reference/get-playlists-items) and [local files](https://developer.spotify.com/personal/documentation/web-api/concepts/playlists) | Current `items[].item`, legacy `tracks.items[].track`, nested credits, album type, ISRC, duration, explicit flag and market restrictions. Local files have no remote ID. `spotify-saved` simulates a user declaring a saved-tracks file as a library. A `track` wrapper alone does not prove membership. |
| [Apple catalog](https://developer.apple.com/documentation/applemusicapi/songs/attributes-data.dictionary) and [Apple library](https://developer.apple.com/documentation/applemusicapi/get-all-library-songs) | `data[].attributes` contains names, duration, optional rating and playback parameters. Catalog examples carry storefront-specific paths. Library resources keep the `i.` ID, distinct from `playParams.catalogId`. Missing playback parameters mark a typed Apple song unavailable for this preview. |
| [SoundCloud API guide](https://developers.soundcloud.com/docs/api/guide) and [track schema](https://github.com/soundcloud/api/blob/master/openapi/api.yaml) | Linked `collection`, track URN, duration in milliseconds, optional ISRC and `metadata_artist`. Only `playable` counts as available. If the artist is absent, use an explicit Artist – Title label or ask for better input. Uploader names do not establish artist identity. |
| [YouTube playlistItems.list](https://developers.google.com/youtube/v3/docs/playlistItems/list) and [item fields](https://developers.google.com/youtube/v3/docs/playlistItems) | Public video playlist response. Use the video ID, preserve the distinction from the playlist-entry ID, and split explicitly labeled video titles. There is no automatic channel-to-artist mapping. |
| [YouTube Music library export](https://developers.google.com/data-portability/schema-reference/youtube) | Portability CSV with Video ID, Song Title, Album Title and Artist Name. Membership follows from the export type. Leave duration, recording code and rating unknown. |
| Local export | `pressing-export` includes local `library`, `inPlaylist`, `available` and `compilation` flags. The `normalized` label and XZ storefront identify the 48 original fixtures. |

All IDs, songs, storefront scenarios, user choices, model targets and payloads are invented. A store code is scenario context, never evidence of live availability. The response builders omit irrelevant fields and deliberately omit some normally required fields to test degradation. Only synthetic material belongs in this dataset. [Spotify’s AI restrictions](https://developer.spotify.com/policy) and [SoundCloud’s user-content restrictions](https://developers.soundcloud.com/docs/api/terms-of-use) still apply to real API data. Do not upload personal exports or pass raw responses into an AI model.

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

- The 106 development and 54 holdout cases have disjoint recording families. The holdout is a small, visible regression check. Freeze it when tuning on development examples.
- Engine exactness requires state, ID and append agreement. Append precision counts correct additions divided by proposed additions. Recall uses intended additions as the denominator. Review rate measures the fraction held for a person.
- The deterministic shortlist baseline reuses an engine selection only when it passes the shared eligibility rules. Compare model suggestions against this baseline. Count wrong release choices separately from missed suggestions and justified abstentions. Precision is null when a run never suggests a release.
- The nine categories cover straightforward matches, editions, compilations, duplicates, versions, credits, ratings, incomplete or conflicting evidence, and adversarial text. Include order sensitivity and failure cases in any real model comparison.

## Change a label

[gold.ts](gold.ts) and [cases.ts](cases.ts) store hand-authored expectations independent of the production matcher. Choose one-based candidate positions and document the decision. Rebuild with `node evals/run.ts --write`, inspect the JSONL diff and rerun tests. Assign new stable IDs instead of reusing an old ID for a different scenario. Keep accepted human labels and real data in separately versioned sets.

## Connected playlist matching

Run `pnpm exec vitest run evals/pairReleases.test.ts engine/pairEvidence.test.ts engine/pairHolds.test.ts tests/pairs.test.ts` from the app directory. The connected matcher sees a single source and catalog results. The 81 applicable v2 rows use normalized or Spotify and Apple payloads with no prior results, library reuse or existing playlist entries. The test checks the chosen release in both candidate orders, fails any unwanted pick and tracks coverage independently.

On this synthetic subset, the baseline connected matcher selected 12 of 28 expected releases. The missing album artist fallback raised it to 22 of 28 and left all 53 review cases untouched. These cases informed development. They do not measure search recall, accuracy on a listener’s music, or write success. The separate credit suite also checks ambiguous guest and remix credits. Use the read-only pair diagnostics and verified post-write counts for live comparisons.
