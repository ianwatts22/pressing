# Pass the Set web app

The TypeScript engine runs in Convex for connected playlist checks and in the browser for shared tracklist comparisons. TanStack Start prerenders the page shell. Convex provides transactional revisions, reactive updates and scheduled link expiry.

## Run

Use Node 24 and pnpm 11. From this directory run `pnpm install --frozen-lockfile`, then `pnpm exec convex dev` against a **new development project** or a local deployment. Confirm `.env.local` sets VITE_CONVEX_URL to that deployment. For a fresh deployment, set `pnpm exec convex env set CLERK_JWT_ISSUER_DOMAIN disabled` in a second terminal to run without accounts. Run `pnpm dev` and open [the local app](http://127.0.0.1:4349/).

## Check

```sh
pnpm check
pnpm eval
pnpm exec playwright install chromium
node tests/browser.mjs
```

The browser suite serves the built files, uses two isolated profiles and the deployment selected at build time, and creates and revokes synthetic links. Use CHROME_CHANNEL=chrome to use installed Chrome. Set PRESSING_SITE to the deployed /studio URL for live checks. For a new landing page social card set POSTER=1 on a local run, inspect public/social.png and rebuild. Failed tests may leave expiring synthetic links.

## Share lifecycle

A browser generates two independent 256-bit keys per share. AES-GCM encrypts a strictly validated projection of the source tracks with a fresh nonce per revision. The fragment after # carries the document ID and read key. The per-link edit key authorizes updates and revocation. The backend retains its SHA-256 digest. Revisions require the expected current version. Snapshots cannot be edited. The same link expires after 30 days regardless of updates. Readers cannot list links. The store limits encrypted payloads to 192 KiB. The preview accepts 100 publish or update operations per hour across the deployment. This shared cap can be exhausted, so add per-publisher controls before a larger rollout.

The browser book of followed links and editing keys is local to the origin. Avoid shared devices for private sets. This preview has no account recovery or cross-device editor login. On a linked account, **Match my library** reads Apple Music through Convex. Private destination tracks stay in memory for that comparison and clear on session change. Reopen the comparison to refresh it. Builds without Clerk keep the offline file tools.

## Personal library audit on this Mac

The audit uses a separate browser build on [127.0.0.1:4357](http://127.0.0.1:4357/). It is excluded from the Vercel build. Register `http://127.0.0.1:4357/auth/spotify/callback` for the Spotify app. Set `VITE_SPOTIFY_CLIENT_ID` in the launch environment and select the intended project's Convex deployment for the CLI. Its production backend needs the internal MusicKit signer with `APPLE_MUSIC_TEAM_ID`, `APPLE_MUSIC_KEY_ID` and `APPLE_MUSIC_PRIVATE_KEY` set in Convex.

From `app/`, build with `pnpm exec vite build --config audit.vite.ts` and run `node personal.mjs`. The local launcher uses the signed-in Convex CLI to request an origin-limited developer token valid for one hour. The browser obtains Spotify access via PKCE and Apple Music access via MusicKit. Only GET requests read the music collections. The comparison runs in the browser without product analytics, model requests or account writes. Apple controls its own MusicKit sign-in persistence. Start over discards the report and requests MusicKit sign-out. Reloading loses the report.

After consent, the audit compares Spotify Liked Songs against the Apple library and also checks the playlist named “liked (transfer)” when exactly one matches. Change either selection and run again to check other pairs. The results describe current membership. Skipped tracks and unmatched candidates need review. Repeated playlist entries and separate releases can be intentional. The audit cannot establish who added them or reconstruct a prior library state.

Before connecting Apple Music, choose **Check Spotify only** to count repeated IDs, recordings with different IDs, possible compilations and recording code coverage in the source collection.

Spotify and Apple read concurrently, capped at three Spotify and four Apple requests per audit. The Apple library and selected playlist share a queue and catalog lookups. Rate limits pause one provider at a time. Stop cancels outstanding requests. Partial collection reads cannot produce a report. Unavailable album details are flagged for review.

**Preview cleanup** compares copies in saved songs and shows positions that would change for a chosen release. The selected playlist is a starting point. **Check all Apple playlists** reads accessible playlists for a broader preview. Unreadable entries, missing coverage and conflicting versions block a complete plan. The preview preserves repeated slots and never edits playlists or deletes music.

**Private release preview** — open [the opt-in audit](http://127.0.0.1:4357/?releases=1) before sign-in. On any recording row, choose **Find releases** to look up the recording code in your Apple storefront. If needed, the browser searches Apple for the artist and title. The fallback covers up to 25 search results. Catalog candidates are reused in memory for this report. A fresh audit rechecks catalog evidence. Open [the standard audit](http://127.0.0.1:4357/?releases=0) to turn the preview off in this tab.

After Apple confirms a recording code, the private launcher checks that code alone against the existing Convex catalog. It never submits a library or a search to MusicBrainz. One fresh, unambiguous recording with matching artist, title and duration can suggest up to three additional codes to search on Apple. A different code stays review-only. This affects the opt-in comparison only. The automated sync and corrected-playlist writers remain unchanged.

**Remember release** records a preference for the Apple recording in this browser profile and storefront. Other listeners sharing this browser profile share its preferences. The private launcher sends two device-salted hashes to internal Convex functions. The browser keeps the salt. No Spotify IDs, song titles, library membership, or tokens enter the preference table. Clear a saved choice with **Forget choice**. Choices expire after 90 days, and clearing site data makes them inaccessible. Missing or conflicting candidates cannot inherit a preference. An audit always reports the actual tracks in your collections, even when you prefer a different release.

**Save review sample** downloads sensitive JSON to the user's device. It includes up to 50 evenly spaced cases per outcome and 25 per duplicate group type and collection. This is a stratified diagnostic sample. Use the full report counts for prevalence. Treat the predictions as unreviewed until a listener confirms them. Keep personal examples out of Git, PostHog and model inputs.

The [remote MCP endpoint](MCP.md) compares records supplied by an authenticated caller. It cannot read this tab or personal music accounts.

With the launcher running, `node tests/personal.mjs` exercises the mobile flow using simulated providers. It requires no personal sign-in.

## Release

[Vercel](https://passtheset.vercel.app/) builds `app/` on Node 24 with pnpm, runs `pnpm build` and serves `dist/client`. The landing page is prerendered at /, with /studio for private comparisons and links and /looks for the brand preview. Only / belongs in the sitemap. If you change the production domain update the canonical URL, social metadata, robots and sitemap. Keep VITE_CONVEX_URL scoped to the intended deployment in each environment. Never inject provider credentials or private deploy keys into the client build.

Check changes against development first. Publish backend changes separately through the project's Convex CLI before deploying dependent client code. After a release run `PRESSING_SITE=https://passtheset.vercel.app/studio node tests/browser.mjs` to verify both profiles.

The repository's docs/ directory contains a frozen legacy Pages build. Its origin holds editing keys for earlier links. Preserve it for existing users. Do not copy the Vercel build into docs/. The offline build script at the repository root does not publish the site.

### Two-way additions for existing playlists

In the private launcher at [Your music](http://127.0.0.1:4357/?home=1), compare a pair and preview the merge. Confirm Spotify visibility and edit access, reconnect Apple Music and choose Start two-way sync. That first run is immediate. Manual, daily and weekly pairs share a daily Convex dispatch at 18:10 UTC for due automatic runs. Sync now also rechecks held matches. The existing dial task remains separate.

A linked owner can also use [the account page](https://passtheset.vercel.app/account) without exporting files. An operator must separately enable `users:setConnectedTools` for the verified Clerk subject and linked parent pair. A status link alone gives no music access. New sync previews compare two existing playlists without catalog search. Confirming within ten minutes queues a daily additions-only sync. The worker checks both playlists again and verifies up to 40 candidates per run. **Find duplicates** scans one linked playlist or your Apple Music library. **Share a playlist** only lists public provider links. Both tools are read-only. Keep the page open during a scan. Results are not saved to the database.

Each enrollment stores playlist IDs, an ordered playlist digest, counts and scheduling state in Convex. Account-created pairs also store an Apple playlist label and a sealed approval. They share their parent’s encrypted connection and take turns using it. Disabling the account tools invalidates pending previews and blocks new requests. Existing schedules continue until paused or disconnected in the private launcher. Disconnect dependent pairs before disconnecting their parent.

The worker requires an editable Apple playlist and an owned, non-collaborative Spotify playlist. It appends verified recordings in source order, preserves existing repeats, covers and descriptions, and re-reads after each append. Neither side supports an atomic transaction across providers. An unconfirmed write stops automatic retries. A reorder or removal pauses the pair. Inspect both playlists before disconnecting and comparing again.

### Optional private playlist writes

The default audit stays read-only. Only the local launcher serves these opt-in flows.

- [Apple Music to Spotify](http://127.0.0.1:4357/?sync=1) requests separate access from the audit. Leave the public link blank to use private playlists. Enter a unique Apple playlist name. Preview first, then create a private copy or append to an owned, private, non-collaborative playlist with that name. For private playlists you can enable daily checks for new Apple entries while this tab runs, or choose **Sync now**. Sleep, browser throttling, account changes and connection errors can pause checks. Reopening requires a fresh preview. The sync never rewrites the old order or deletes entries.
- For an existing public Spotify playlist, enter its full link before connecting. Public mode requests public playlist edits and image uploads. It verifies the ID, owner, name and non-collaborative public state. It cannot create a playlist or change visibility. Optional Apple description updates skip empty text and literal null or undefined values and hold conflicting changes. Publish only a playlist cover you have permission to use. Subsequent cover changes require another preview. Spotify accepts the upload asynchronously.
- [Daily sync and Sync now](http://127.0.0.1:4357/?daily=1) manages one personal Apple → Spotify pair named dial. Pause any old tab timer first. Connect the owned public Spotify playlist by exact link. Setup checks the Apple shared playlist ID, length and order. At least 95% of catalog IDs must agree in position. Differences require a missing library recording code and the same base title. The server verifies the entire ordered shared ID list and treats every existing entry as already seen, without approving any track matches. It does not backfill or change visibility.
- Convex checks at 16:00 UTC with the tab closed. **Sync now** checks both playlists, even if Apple is unchanged. It shows the timestamp, item counts, durations and overlap by recording code with duration and rating checks. The Apple baseline alone says nothing about coverage. A recent check within 30 minutes skips the scheduled run. Both respect active jobs and provider cooldowns. New songs take priority. When Apple’s playlist is unchanged, the worker revisits up to 15 unresolved positions per run within the remaining Spotify search budget. It checks each hold once per matcher revision and skips explicit exclusions. A source reorder invalidates positional holds. With no eligible work, scheduled checks read only the shared Apple playlist. Neither full library is scanned. Public browser appends are blocked while that destination is enrolled. More than 25 new entries or an unconfirmed write pauses automation. Disconnect and review such batches manually before starting a fresh baseline. Review the destination before reconnecting. Description and artwork stay manual.
- The internal job stores playlist references, Spotify owner ID, an encrypted Spotify grant, hashed Apple catalog IDs and check results. Configure a dedicated base64 PKCS#8 RSA private key in Convex as `DIAL_ENCRYPTION_KEY`. The Apple user token remains on the device. **Disconnect** removes the pairing and baseline.
- [Spotify Liked Songs to Apple Music](http://127.0.0.1:4357/?releases=1) offers a 25-track preview or a full preview. A separate click creates a fresh private playlist. It prefers matching deluxe albums, then albums, then singles. It holds uncertain tracks and never automatically changes content ratings. Remembered choices in individual comparisons are separate from this batch tool. Cleanup only previews the positions each change would affect.

The shared Convex budget permits 50 Spotify searches per rolling 24 hours, paced at one per second. This is our own cap. Each request that reaches search uses a permit, including retries and title fallbacks. Within one comparison, identical queries reuse their results and each track still gets its own release and rating checks. The results expire with that run. A Spotify pause reported through the private sync blocks new scheduled and manual runs until it expires. The dashboard shows the next eligible time. A queued recovery rechecks capacity before it starts.

The internal repair preview uses the exact target, ordered Apple baseline and excluded Apple positions. A repair matches only missing recordings and verifies the full Spotify order after writing. A cooldown retry excludes held positions and stops if the previous comparison no longer applies. Pausing cancels scheduled recovery. No uncertain write is retried.

For browser-only previews, keep the tab open through verification. If a write is interrupted, inspect the destination before retrying. A local pending marker guards against replays. No playlist data goes to MCP or a decision model.

With the local launcher running, use `node tests/catalog-editions.mjs` from this directory to compare ten public US catalog album pairs in Chrome. The test pairs songs by title and duration and checks the top edition. It measures ranking given the candidates. It cannot establish retrieval coverage or listener preference.

When Apple omits a rating on the source playlist, a Spotify addition requires one non-explicit match with the same recording code, track and album credits, title, album and version, duration within one second and no explicit recording with that code in the returned candidates. Apple’s rating stays unknown. See [optional private monitoring](ANALYTICS.md#private-sync-diagnostics) for error handling.

## Independent recording catalog

Convex stores [MusicBrainz core metadata](https://musicbrainz.org/doc/MusicBrainz_Database) separately from private release preferences. The internal action accepts a public ISRC. No provider account, song URL or library export is required. From a configured development checkout run

```sh
pnpm exec convex run catalog:refresh '{"isrc":"USAT22221476"}'
pnpm exec convex run catalog:lookup '{"isrc":"USAT22221476"}'
```

Each ISRC lookup points to zero or more MusicBrainz recordings. Each recording links its track IDs, discs and positions to releases. Recordings and releases are keyed by MBID. Use the release group, type, secondary types, album credits, date and barcode to compare editions. Missing ratings remain unknown. The catalog provides evidence only. Keep existing library entries in place, including singles when an album is available. No playlist writes or account imports run here.

A positive lookup stays fresh for 30 days and a miss for one day. Use `force: true` for an explicit refresh. Validate freshness before use. Hold ambiguous results for review. More than four recordings returns `ambiguous`. A recording with 25 returned releases has `possiblyTruncated` set. Never infer that a missing edition is unavailable. Retry short throttles once and honor `retryAt` for longer waits. Transport and parse failures leave the previous snapshot intact.

The [hosted API](https://musicbrainz.org/doc/MusicBrainz_API) is for the personal pilot. Only run one importing deployment at a time. Before commercial use, arrange service access or load independently licensed data from a dump. Never send streaming-service library data to MusicBrainz.

### Catalog benchmark

With the personal launcher running, use `node tests/catalog-editions.mjs --catalog` to compare the original and assisted rankings. Twenty public US album pairs supply track candidates. The first three standard tracks on each of the original ten pairs and the first track on each additional pair form the evidence sample. A unique normalized title and duration within three seconds define a provisional expected edition. The test separates standard copies retained from other incorrect choices. This is a proxy for edition preference, not proof of audio identity.

`node tests/catalog-editions.mjs --recovery` checks the public Two Tens release with two recording codes. Rank zero means the target is absent. A linked album must remain review-only. Both commands read the configured production catalog without changing it. To populate only the independent metadata for the public album sample, run `node tests/populate-catalog.mjs --populate` and then repeat with `--holdout`. These two commands write to the configured production catalog. No listener connection is required.

### Private sync dashboard and set lookup

[Your music](http://127.0.0.1:4357/?home=1) shows the last verified coverage and next check. Connect both accounts to load the Apple Music and Spotify playlist directories in parallel. Search by name or paste a direct playlist link. Links resolve against the connected directories in this tab. Apple shared links require a global ID in the directory. Playlists in existing two-way syncs and the scheduled Spotify destination stay out of the picker.

Select one or more playlists. The picker prioritizes selected pairs and searches the other account for each remaining match. **Compare** checks a pair or a batch, reading both sides concurrently for each pair. For unclear names, **Find matches by tracks** reads just your selection and proposes unique overlaps with at least three distinct recordings covering 70% of the longer playlist. Choose a match manually if needed. These steps are read-only. Preview and confirm each two-way sync separately. Both covers and existing order stay intact.

The Convex rate limiter spaces Spotify search permits one second apart. The rolling ledger allows at most 50 permits per 24 hours across the personal launcher and daily worker. These are app settings. Retries and title fallbacks also need a permit. Search throttling is distinct from provider cooldowns. Effect handles interruptible waits for a permit. The scheduled daily mutation, leased action, explicit cooldown retry and readback already handle the single pair. A separate Workflow would duplicate those steps. A request with an unknown write result always stops.

The internal repair preview can hand off a sealed list of selected Spotify IDs, recording codes and availability to the apply step for up to ten minutes. A digest binds it to the selected Apple entries and the exact destination. It expires automatically and is cleared on completion, pause or disconnect. No global match database is populated. Previews can stop at the budget boundary and show the unchecked remainder. Rerun after the reset to check the rest.

[DJ sets](http://127.0.0.1:4357/?set=1) accepts pasted credits locally. The private launcher calls the internal Convex action `dj:lookup`. It checks YouTube's public status and description, then up to 100 top-level comments if needed. Only a confirmed public video ID goes to [Exa keyless MCP](https://exa.ai/mcp) for one search. Set `DJ_EXA_DISABLED=true` to disable discovery. No agent, model inference or paid search key is required. A directory result must match the exact video ID on a supported site. The app keeps source URLs and unverified suggestions separate from the original list. If no usable list turns up the app tries [ryser.id](https://ryser.id/guides/api-and-mcp). SoundCloud links go directly to that directory. Exa can surface a 1001Tracklists event for manual review if its excerpt links only the requested video. A manual site search is also available. Keep this experiment private under [ryser.id’s terms](https://ryser.id/terms).

Convex schedules the public cue sheet, reports and observations for deletion after 24 hours (five minutes on degraded discovery). A 60-second reservation prevents duplicate searches on simultaneous requests. Reports and popular-set counts are per cache lifetime. Ten lookups, including repeat visitors, flag a full check. Unknowns, conflicting credits and user reports qualify immediately for sections of at least 30 seconds. The app only prepares a plan. For recordings you may submit, [preview and opt in to a budgeted audio check](../recognition/README.md). Import the resulting observation JSON with `pnpm exec convex run --prod djData:observe "$(cat observations.json)"` from this directory. Only the current revision and eligible offsets are accepted. Review leads manually. No music account is modified.

Run `pnpm exec vitest run evals/djSets.test.ts tests/djEvidence.test.ts tests/exaCredits.test.ts` offline. For live comparisons run `node evals/djSets.mjs --verify-cache` with the private launcher running. The seven pinned public video IDs and cue times cover 185 intervals lasting 30 seconds or longer, including 37 unknowns. The recovery test compares a single unambiguous external answer within five seconds against an existing named cue, skipping overlays, unreleased tracks and unknowns. Exact means normalized artist and title agreement. Copies of the full sheet are excluded, but partial copies and shared origins remain possible. Different spellings can create conflicts. Never present this as audio accuracy. A live replay increments the counter and can consume provider quota on a cold cache.

The benchmark reports estimated marginal recognition cost per set, eligible track section and hour of recorded audio. The aggregate divides summed costs by total sections and total seconds, including sets needing no checks. Each planned check assumes one 10-second request at [AudD](https://audd.io/pricing/) ($5 per 1,000) or [ACRCloud](https://console.acrcloud.com/avr?region=us-west-2#/pricing) ($3 per 1,000 plus 80% for the Music bucket). These are scenarios, excluding subscriptions, extra metadata, retries and discounts. The benchmark itself sends no audio.

For gaps, export scan timestamps and use a time-aligned recording you have permission to analyze. From the repository's recognition directory, run `node scan.mjs ./private/set.wav --adaptive --budget 24 --cues ./private/scan-cues.txt` to [preview sample locations](../recognition/README.md). The page never downloads or uploads audio.

### AudD verification

Only the internal Convex action `audd:identify` reads `AUDD_API_TOKEN`. It accepts ten-second WAV clips from the private CLI. Only the offset and returned artist and title (or no-match) stay with the expiring set. A lead cannot publish or edit a playlist. The standard response supplies no confidence score. Compare against the existing credit and keep unidentified edits and overlays open.

With the private launcher, look up the set first. Use local audio you have permission to process, named VIDEO_ID.webm. From app/ run the following for the fixed pilot. Omit --send for an offline preview. Run each group once and inspect the controls before continuing.

```sh
node ../recognition/audd.mjs DIRECTORY evals/djPilot.json --group control
node ../recognition/audd.mjs DIRECTORY evals/djPilot.json --group control --send --budget 3
node ../recognition/audd.mjs DIRECTORY evals/djPilot.json --group conflict --send --budget 3
node ../recognition/audd.mjs DIRECTORY evals/djPilot.json --group unknown --send --budget 6
```

For a different set use the JSON preview from `verify.mjs` instead of the pilot file and omit --group. The CLI uses your Convex CLI login and targets production only with --send. Audio is a base64 argument to a local subprocess. Run on a trusted Mac. The budget limits one invocation. A provider failure stops the batch and may still consume a request. Refresh the plan after reporting a mismatch.

## Accounts

Clerk handles sign-up, sign-in and account management. Convex stores only the verified issuer and subject in the user’s token identifier. Signing in grants no access to the private launcher, existing provider grants or scheduled jobs.

1. In the matching Clerk instance, enable the Convex integration. Configure email verification and any social sign-in providers there.
2. Set `CLERK_JWT_ISSUER_DOMAIN` in the target Convex deployment to the exact Clerk Frontend API origin and deploy the backend. Use `disabled` for a deployment without accounts. Keep development issuers out of production.
3. Set `VITE_CLERK_PUBLISHABLE_KEY` and `VITE_CONVEX_URL` for the same environment. Production Vercel builds also require `VITE_ACCOUNT_ORIGIN`, the canonical HTTPS app origin without a trailing slash. A build without a public key omits the account page and links. Never add a Clerk secret to the client.
4. On the verified app domain, open `/account`, sign up, reload, sign out and sign back in. Confirm a single Convex user row for this identity. The studio remains available without signing in.

### Invite-only first connection

Use the production Spotify callback and the same public client ID as the app. After the friend signs in at `/account` and has Spotify app access, the operator can run internal `invitations:allow` with the exact Clerk `subject` and public Spotify `client` ID. No email lookup or linking to another user's account. Only invite approved testers. To withdraw an outstanding invitation use `invitations:revoke` with that subject. This does not disable an already confirmed sync.

Invitations last seven days. The friend connects Spotify and Apple Music and chooses two playlists they own. The encrypted setup session expires after 20 minutes and the preview after 10 minutes at most. Starting over discards setup credentials. Confirming creates a separate managed daily pair and enables connected tools using that person's grants. A fresh check must still pass before any additions.

### Vercel-hosted Clerk domain

For a production origin ending in `.vercel.app`, configure Clerk’s proxy URL as the exact app origin followed by `/__clerk`. Set `CLERK_SECRET_KEY` as a sensitive production variable on Vercel only. The server function forwards same-host requests with Clerk's SDK. Leave the secret out of all Vite variables and preview builds. Browsers may keep Clerk's public script files for as long as Clerk allows. Every other response is marked `private, no-store`.

After deployment, verify the proxy in Clerk and compare the issuer in the proxy’s `/.well-known/openid-configuration` to the Convex issuer. Test sign-in at [Account](https://passtheset.vercel.app/account). Configure OAuth credentials separately for each production social connection.

### Private Apple Music cleanup review

For an authorized personal audit, select the existing pair ID from `pairs:list` and run
`pnpm exec convex run --prod pairRunner:appleCleanup '{"id":"PAIR_ID","transferName":"liked (transfer)"}'`.
This internal action only reads Apple Music. It checks all saved songs and playlist positions, including repeated entries. It never runs on the daily schedule. No additional music data is written to Convex. Keep the optional `detailLimit` (0–1000) at zero unless the owner requested a private review.

The strict duplicate summary is unavailable if playlist coverage is incomplete. The separate compilation review looks for Various Artists album credits, prioritizes entries seen in the named transfer playlist and checks saved releases before looking up at most 500 missing recording codes. A matching code alone is insufficient. The Likely tab recommends a release when recording codes, versions, credits and timing agree. Two missing ratings can support a suggestion only with release context. Keep all preserves uncertain edits and repeats. Suggestions never qualify a track for automated changes. Membership in the transfer playlist does not prove origin. Neither list authorizes deletion. Apple Music library removal can remove entries from playlists on every synced device.

The linked account scan checks remaining candidates against the owner's Apple storefront. It groups equivalent search terms, asks for at most 450 searches with three workers and checks the album details of plausible results. It also consults fresh, unambiguous recording aliases already in the independent catalog. Title, timing or linked codes alone can surface an alternative under **Keep all**. These alternatives never enter the replacement plan. A partial search is marked in the report.

**Prepare cleanup** is optional on the linked account. A scan explains which verified duplicate groups qualify, with one primary reason for each exclusion. It shows catalog replacements separately. Compare covers, choose up to 25 recordings from a private preview of up to 250 across at most 25 affected playlists, then confirm. Where one copy of each edition is already present, a separate opt-in keeps the preferred copy in its existing position and shortens the playlist on manual removal. Repeats of the same edition stay protected. Two saved editions with unlisted ratings require individual selection and separate confirmation. Their code, title, credits and runtime must agree and each current catalog entry must confirm its own release and position. Preview size also depends on the encrypted plan and display limits. The preview expires for confirmation after one hour. Convex holds a display summary and an encrypted execution plan for up to a day, or seven days from a preparation attempt. Dismissing clears both without undoing any Apple additions.

After confirmation, the app checks the library, catalog and playlist positions again. It saves missing replacements and appends them in relative order to eligible private playlists. Existing positions cannot be restored automatically. Repeats, unresolved identities, uncertain ratings, linked syncs and inaccessible destinations stay out. A uniquely named **Delete These** playlist collects only the old copies. Each change requires readback. An uncertain write pauses preparation until its effect can be verified.

Only a fresh, verified batch shows [Mac removal instructions](https://support.apple.com/guide/music/keyboard-shortcuts-mus1019/1.7/mac/27) for 15 minutes. Check the selected songs and albums before removing anything. Keep the cleanup playlist until **Verify cleanup** confirms removal, saved replacements and surviving playlist order. Favorites and history may not follow the replacement. No code removes songs or playlists.

**Weekly Apple Music scan** is optional for linked accounts. The scheduled Convex action reads the Apple library and catalog metadata only. It skips playlist and Spotify requests and never prepares a batch. The account retains up to 20 scan and cleanup events with aggregate counts and a single baseline of hashed, account-scoped identifiers to detect new findings. A manual scan checks playlist safety before any preparation. Disconnecting clears the baseline and history.

The read-only plan records each affected playlist by ID, its ordered catalog and library IDs, unknown positions, and every proposed substitution by one-based position. Overlapping findings count once. Missing coverage or conflicting identities block replay. The offline replay check rejects changed snapshots, including edits to unrelated tracks. A partial plan is not a backup. The account view shows the impact without requiring an export.

Apple documents [creating a playlist](https://developer.apple.com/documentation/applemusicapi/create-a-new-library-playlist), [appending tracks](https://developer.apple.com/documentation/applemusicapi/add-tracks-to-a-library-playlist) and [adding library items](https://developer.apple.com/documentation/applemusicapi/add-a-resource-to-a-library). The public web API has no documented operation to remove saved songs, replace or reorder existing playlist items, or move history between releases. [Native MusicKit editing](https://developer.apple.com/documentation/musickit/musiclibrary/edit%28_%3Aname%3Adescription%3Aauthordisplayname%3Aitems%3A%29) is limited to playlists created by that app.

### Connected sync controls

The linked owner can use **Activity** and **Sync now** on two-way pairs. Other accounts and status-only links cannot start a job. A manual check still uses the shared credential lease, a five-minute per-pair interval and the existing provider limits. Reconnecting Apple Music or Spotify only replaces the credential for existing verified pairs. Dial remains separate. To enable Spotify reconnect, register `https://passtheset.vercel.app/auth/spotify/callback` on the same Spotify client and set `SPOTIFY_RECONNECT_URI` in Convex to that exact address.

The last ten checks store timestamps, aggregate request counts, sanitized incidents, additions and hold counts. The latest breakdown groups holds by destination. Scheduled checks skip matching on unchanged playlists unless there is a backlog, an incomplete result due for its weekly check, or a new `matcherRevision` in `convex/pairData.ts`. Increment the revision only after validating a matching change that can resolve existing holds. Each pass looks up at most 40 candidates.

**Activity** shows verified pairs, repeated entries and reasons for holding individual entries. Two entries can describe one potential overlap. **Show held tracks** requests fresh playlists and checks ownership, visibility, ordered entries and matching inputs. The response contains at most 100 entries, shown ten at a time. Neither a catalog search nor a saved track list is needed.

A completed check can attach an ordered list of up to 512 decision labels to the current snapshot. Weekly retries use these only to skip settled conflicts when the full evidence, aggregate counts and matcher revision still agree. Older snapshots without labels fall back to bounded catalog checks. Manual checks and matcher updates still look up held candidates. No saved label can authorize a write.

Ordered and sorted playlist digests distinguish reorders from membership changes without a track log. A changed prefix or uncertain write pauses sync. A shorter list alone cannot tell us why an entry disappeared. **Check changes** reads the current playlists. For a pure reorder, **Keep order & resume** requires the reviewed generation, matching membership with repeats, and two consistent fresh reads before accepting the new order. Neither step edits the playlists. Removals and other membership changes remain paused until the original entries are restored. Never propagate removals.

**Verify only** checks the saved pre-write state and a digest of ordered additions. A successful check records the confirmed count without resending the write. A legacy request without a receipt stays paused. When exactly one new entry verifies independently against the other playlist, an operator can use the internal reconcile command after readback. It confirms the current playlists twice and records zero new writes.

**Always keep the current copy** protects an Apple catalog edition for this account. Only the account-scoped digest is retained after the preview expires. Disabling connected tools clears these choices. Resetting kept copies applies to future scans.

For a managed personal root, the internal `pairRunner:diagnostics` action accepts its pair ID and scope `pair` or `cleanup`. It shares the normal lease and cooldowns and returns aggregate evidence without modifying an active plan. The pair check does no catalog searches on Spotify. The cleanup check runs a full Apple scan. Its counts describe all matches before personal keep choices. A match in these counts does not authorize any write.

### Disconnecting an invited account

Under **Music connections**, a newly invited owner can disconnect both services together. Confirmation covers the exact set of managed pairs shown at that time. If membership changes or a check is running, no partial disconnect occurs. A successful disconnect removes the stored grants, scheduled pairs and cleanup state in one transaction. It leaves the Clerk account, provider authorizations and existing music intact. A fresh invitation is required to set up another pair. Operator-linked accounts with separate personal jobs remain managed through their existing controls.
