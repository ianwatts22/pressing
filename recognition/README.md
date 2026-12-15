# DJ set recognition

The CLI samples a local recording, the Worker signs individual [ACRCloud Identify requests](https://docs.acrcloud.com/reference/identification-api/identification-api), and Pressing can import the resulting JSON. The full file stays on the listener’s device. Only run recognition on material you have permission to submit. No URL downloads, streaming-service audio access, account writes or provider calls from the browser.

## Run locally

Use Node 24.2+ with FFmpeg and ffprobe on your PATH. From this directory, install the development dependencies and test with a generated tone.

```sh
npm ci
npm run check
npm test
```

Tests compile the actual Worker with [Cloudflare CLI](https://developers.cloudflare.com/cf/projects/), run it in Miniflare with local R2, and replace all Worker outbound requests with fixture responses. No account, paid lookup or cloud resource is needed. Type generation and Workers tests require loopback sockets. The development dependency pins a December 7 runtime for tests. The Worker configuration targets December 12.

To preview a local WAV, MP3, FLAC, AAC, Ogg, MP4/M4A, Matroska, or AIFF file, run the CLI directly. The default preview reads the duration with ffprobe and prints planned sample offsets. No npm packages, access tokens or network needed.

```sh
node scan.mjs ./private/set.wav --stride 45
```

Default stride is 45 seconds, giving at most 80 requests per hour at that cadence. Each window is ten seconds of mono 16-bit PCM at 16 kHz, with a fixed WAV header and no file metadata. A request may be billable even when ACRCloud finds nothing. The first sample starts at zero. The final partial window is omitted. Short drops between samples, heavily edited tracks and overlapping transitions can go undetected.

[ACRCloud File Scanning](https://docs.acrcloud.com/reference/console-api/file-scanning) also supports traversing a file. We chose short windows to avoid uploading the entire recording, keep a predictable upper bound on requests and let artists rescan selected material without a long-running provider job.

## Adaptive preview

```sh
node scan.mjs ./private/set.wav --adaptive --budget 24
node scan.mjs ./private/set.wav --adaptive --cues ./private/cues.txt --budget 24
```

With `--adaptive`, FFmpeg streams the full recording locally at 8 kHz. The planner keeps one second of samples at a time plus per-second energy summaries. It compares six frequency bands across neighboring eight-second spans, skips quiet sections and chooses stable ten-second windows away from fades. Tempo can stay constant. Starts are at least 15 seconds apart. Long sections get a check about every two minutes unless the budget, silence or cue boundaries leave wider gaps.

Adaptive scans use at most the default 45-second plan’s request count. A smaller `--budget` spreads checks across the mix. The preview reports `maxRequests`, `offsets` and `skippedForBudget`. Keep the same budget and options if you later add `--send`. Combining `--adaptive` with `--stride` is an error.

To target gaps, use the private app’s exported cue list or a UTF-8 file up to 1 MiB with increasing timestamps.

```text
0:00:00 Known - Track
0:02:32 ID - ID
0:06:02 Known - Track
```

The CLI reuses the app’s cue parser. Each cue lasts until the next cue or the recording ends. It skips the lead-in and fully named spans, and prioritizes one clip per unknown cue before repeats. `unsampledCues` counts unknown spans left unchecked. Invalid timestamps, empty lists, all-named lists and recordings with no eligible windows stop the scan before upload.

Run `node --test test/adaptive.test.mjs` for the offline benchmark. The synthetic hour contains 24 sections at 120 BPM, 16-second crossfades and an eight-second insert. The fixed plan put 65 of 80 windows inside clean sections. Adaptive put 48 of 48 there, and a 24-request cap still covered every main section. The insert was too short for a clean window. These numbers measure sampling coverage only. Similar-sounding tracks, longer blends or abrupt changes within a song can fool the detector.

## Verify a saved set plan

Pair the local recording with its matching Convex verification plan. Preview the exact offsets and maximum request count offline.

```sh
node verify.mjs ./private/set.wav ./private/plan.json
```

The JSON needs an 11-character YouTube `videoId`, a 64-digit hexadecimal `revision`, an `expiresAt` timestamp in milliseconds since the Unix epoch, and a `checks` array. Preview still works after expiry. Sending requires a current plan, checked before analysis and immediately before each upload.

Each check has `start` and `end` in seconds and a `reason` string. Optional `exclude` lists earlier clip offsets in seconds from the start of the recording. Each new clip must start at least ten seconds away from every listed offset. The runner skips checks with no fresh window. Overlapping checks and out-of-range times are rejected, allowing up to one second of rounding at the recording’s end. Confirm that the audio has the same timeline as the video. The runner cannot check this from the filename.

Each check lasting at least 30 seconds gets at most one audible ten-second window, with five seconds clear on both sides. The preview lists short or silent checks under `skipped`. For an authorized scan, configure the private Worker described below. Supply a budget covering every planned window. A smaller budget stops the run before any upload.

```sh
node verify.mjs ./private/set.wav ./private/plan.json --send --budget 4 > ./private/observations.json
```

Only the audio windows go to the Worker. The resulting JSON keeps `videoId` and `revision` alongside `observations` for separate review. Each observation has the check’s `start`, the clip’s `offset` in seconds from the start of the recording, `artist`, `title`, the best `score` from 0 to 100, and its `margin` over the runner-up. A single candidate gets its score as the margin. A miss returns blank names and zero scores. Skipped checks produce no observation. The CLI makes no Convex writes.

Run `node --test test/verify.test.mjs` with FFmpeg to exercise preview and mocked Worker responses offline.

## Private setup for a real scan

This project is **not deployed**. Public workers.dev and preview endpoints are disabled. Before a real scan, use a dedicated private Worker and R2 bucket for one trusted operator. A shared token does not isolate subscribers. Do not expose it in web bundles. The CLI budget limits its own requests only. Configure a provider-side spending limit and suitable request controls before granting other callers access.

The Worker uses [R2 bindings](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/) and a project-specific ACRCloud Audio & Video Recognition project. Supply secrets through secure environment injection. No credentials belong in the repository or command-line arguments.

| Where | Setting | Purpose |
|---|---|---|
| Worker | RESULTS | Private R2 binding for recognition metadata |
| Worker | ACR_HOST | Regional Identify hostname from the ACRCloud project, without scheme or path |
| Worker | ACR_ACCESS_KEY and ACR_ACCESS_SECRET | Project signing credentials |
| Worker and trusted CLI | PRESSING_SCAN_TOKEN | Private shared authorization token |
| CLI | PRESSING_SCAN_URL | Full HTTPS Worker URL ending in /identify. HTTP is allowed only for loopback tests |

A separate, explicit send command is necessary after previewing. For fixed-stride scans the budget must cover every planned request, even if some results may be cached. For example, for an authorized one-hour set and a budget of 80 requests, redirect the JSON to a **new** private file.

```sh
node scan.mjs ./private/set.wav --stride 45 --send --budget 80 > ./private/set-result.json
```

The Worker accepts a POST with content type audio/wav, the canonical window as the raw body, and Bearer authorization. It responds with a cached flag and an array of candidates. The Worker uses SHA-256 of the window to reserve one lookup through a conditional R2 write. Both successful matches and [no-result code 1001](https://docs.acrcloud.com/sdk-reference/error-codes) are reusable for 24 hours. No raw audio is written to R2. Configure an R2 lifecycle rule for the v1/ prefix, for example deletion after two days. The cache freshness check alone does not delete expired objects.

HTTP 409 means a clip is already claimed or its reservation changed. An unsuccessful lookup returns HTTP 502. An unfinished reservation can be reclaimed after one minute. Failures stop the scan without automatic retries. Earlier requests may already have been billed. Completed results will usually be cached when rerunning within a day, though a provider success followed by a storage failure may require another lookup.

## Import and review

Choose the result JSON as a DJ set source in Pressing. The `tracks` array includes ACRCloud ID, title, artist, album, ISRC when available, full song duration in seconds, time of the **first detected window**, score and number of detected windows. Times are estimates. Each hit uses the provider’s ID and duration, leaving exact destination releases to the matcher.

The provisional rule accepts the highest [music metadata](https://docs.acrcloud.com/reference/console-api/file-scanning/metadata/music) score when at least 85 and at least five points ahead of another candidate. This is a heuristic, not a calibrated probability. Consecutive accepted windows for the same ACRCloud ID collapse until a different track appears. The `pending` array flags ambiguous, weak and empty windows. The `windows` array preserves up to five candidates per sample for inspection. If no candidates qualify, review the pending entries before attempting to import an empty list.
