# Release suggestions

Keep exact matching, saved choices and library deduplication in the [local matcher](../engine/matcher.ts). Use a decision model only when an authorized shortlist needs editorial judgment, such as an original edition against an anniversary reissue. This module can recommend a candidate or defer to a person. It cannot add songs or save preferences.

## Provider contracts

| API | Model | Wire shape |
| --- | --- | --- |
| [OpenAI Decisions](https://developers.openai.com/api/docs/guides/decisions) | `gpt-6-luna` | [POST /v1/decisions](https://developers.openai.com/api/reference/resources/decisions/methods/create). A named choice question in an array. Read its answer and probabilities from arrays. A refusal sends the case to review. |
| [Gemini Decisions](https://aistudio.google.com/docs/decisions-api) | `gemini-decision-2` | POST /v1beta/decisions. Questions and choices are keyed objects. Read the winner, confidence and probability map from `answers.release`. |
| [Vercel AI Gateway](https://vercel.com/i/what-is-gemini-decision-2) | `google/gemini-decision-2` | POST /v1/decisions. Use the array format with bearer authentication. Only the built-in synthetic examples can use this route. |

All routes support a fixed set of answers, which avoids generating arbitrary catalog IDs. An open-ended explanation is unnecessary here. The app can show the underlying album, rating, duration and availability directly.

## Server contract

Call [decideRelease](index.ts) inside a [Convex action](https://docs.convex.dev/functions/actions) with a server-owned API key. Inputs contain one source and one to six candidates. Passing the same metadata twice under different IDs will send the case to review before inference. A provider gets ephemeral labels such as `release_1` plus an explicit `review` option. Pressing checks the complete distribution and maps the selected label back to a local ID. The provisional floor is 0.95 for both the winner's probability and reported confidence. This is a starting hypothesis. Never authorize a library write from a score.

No browser request should set provenance or supply a license grant. The only accepted input without a grant is an exact case from [the invented fixtures](fixtures.ts). For other content, load the source and all candidates from verified server records. Each must be independently licensed and `allowsLicense(track, provider)` must check the exact record, fields, grant validity and intended recipient against a trusted source. Decline any case that lacks those rights, including for library membership. Unknown or provider origins stop the entire request, including when an ineligible candidate would later be filtered out.

This is a deliberate restriction. [Spotify's developer policy](https://developer.spotify.com/policy) separately addresses user playlist transfers and ingestion into AI models. [SoundCloud's API terms](https://developers.soundcloud.com/docs/api/terms-of-use) restrict using API content with AI and fingerprinting. Pressing also excludes Apple, YouTube and unverified imports by default. Loading a CSV does not grant inference rights.

After the provenance check, the shared matcher removes incompatible versions and compilations. Each provider receives just title, artist, album, duration, version, explicit flag and library status where known. IDs, recording codes, grant references, account names and playlist names stay local. A request has an eight-second deadline. Errors yield review, with no automatic retry or cross-provider fallback. Recheck membership and availability when a person confirms a suggestion.

## Evaluation

From `app/`, run `pnpm exec vitest run decisions/ --reporter=verbose`. Tests inject mock responses, exercise both request formats and check review behavior. Passing replays establish integration behavior only. They provide no evidence of real model accuracy.

[evaluateSynthetic](evaluate.ts) runs five cases, including reversed candidate order and conflicting releases. Calling it with an API key and no injected transport can incur up to three requests to the selected provider. Keep it internal. The two deterministic holds are counted separately from suggestions. Check case reasons to distinguish model abstention from configuration or transport failure.

For a meaningful comparison, assemble a separately licensed, human-labeled set with deliberately hard negatives. Keep every edition of a recording in one split. Compare both APIs against the deterministic baseline. Count wrong suggestions, correct suggestions, missed suggestions and warranted reviews. Track order sensitivity by rerunning each case with shuffled candidates. Tune thresholds on a development split and freeze them before the held-out test. Judge by wrong suggestions at a given review workload.

## Credit trial

Run from the matching deployed revision in `app/`. The internal Convex action accepts a start index, a batch size of 1–5 and an optional provider. The default `google` route uses `GEMINI_API_KEY` directly. The `gateway` route requires a dedicated `AI_GATEWAY_API_KEY` in the same Convex deployment. A failed route never falls back to another provider. The runner records the route and verifies the deployed model and fixtures. It never reads playlists, calls music services, schedules jobs or changes preferences.

- `node decisions/runTrials.mjs --run /tmp/credits.json` can incur 52 model calls. For Gateway, append `gateway` after the filename. Use a fresh file. The runner stops on failed batches and keeps earlier results.
- `node decisions/runTrials.mjs --render /tmp/credits.json` rebuilds the offline reviewer with zero calls. Open the resulting `.json.html` file. Export judgments before closing if browser storage is unavailable.

There are 26 invented examples with provisional labels. Each uses the same invented recording code within the comparison. The model sees both candidates, including intentional traps, once in each order. It gets no answer key or identifying codes. The existing matcher is the baseline. A model deferral is a decision. Transport errors and malformed answers are missing data. The viewer shows raw guesses and flags disagreements across orders. Treat these examples as development cases, never an estimate of playlist accuracy.

## Private dial fallback

The private worker grades recording identity and release fit separately on a 0–100 scale. These are evidence bands, not measured probabilities. Only unresolved matches use the additional selection rule. It requires at least 95 for the recording and 75 for the release. It excludes conflicting versions, ratings and compilations. Tied scores can use a Gemini suggestion for an independently confirmed release. Identical artist releases with small encoding differences can be resolved without inference.

The server looks up the Apple recording code in MusicBrainz, checks for one fresh corroborated recording, then builds a model request solely from [MusicBrainz core fields](https://musicbrainz.org/doc/About/Data_License). It sends no streaming service fields, links, codes, membership data or playlist positions. Direct Google access uses the existing deployment key. Missing catalog data, provider failures, ambiguous results or a model abstention convey no preference. The daily run is limited to five fallback attempts. Scores and evidence labels live on the private coverage record.

An internal review preview may set `repair.links` together with `repair.review` to check up to 20 existing holds via MusicBrainz release links with zero Spotify searches. It verifies the disc and track on Spotify, then runs the same recording gates and requires the preview digest to append. This does not consume a normal retry for the matcher revision.
