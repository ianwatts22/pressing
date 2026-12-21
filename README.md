# Pass the Set

[Open Pass the Set](https://passtheset.vercel.app/) · [Try the DJ set](https://passtheset.vercel.app/studio?demo=dj)

Sign in with a linked account to [sync playlists](https://passtheset.vercel.app/account?tool=sync), [find duplicates](https://passtheset.vercel.app/account?tool=scan) or [copy a public playlist link](https://passtheset.vercel.app/account?tool=share). Search by name or paste a Spotify or Apple Music playlist link. Only **Start daily sync** enables verified additions to the pair. Checks leave both playlists unchanged.

Music connections are in private beta. Anyone can [try the demo](https://passtheset.vercel.app/studio?demo=playlist) or share a DJ tracklist.

The [private dashboard](app/README.md) also has a [SoundCloud playlist preview](app/SOUNDCLOUD.md) that stays disabled pending provider approval.

## Send a set

1. Open [DJ tracklist](https://passtheset.vercel.app/studio?tracklist=1), paste lines such as `04:11 Solange - Losing You` and choose **Review tracklist**.
2. Select a track to look it up on Apple Music, Spotify, SoundCloud or YouTube Music. Use **Skip track** to omit it.
3. Choose **Share**. A **Snapshot** fixes the tracklist at that moment. A **Sync link** lets you replace it later. Copy the resulting link.
4. For a revision, open the updated playlist and use **Share → Update a sync link**. Confirm which link to replace. A listener with the link open sees the new version and a fresh comparison against their private library. A listener who uses **Follow** can reopen the link from **Links** in that browser.

A sync link follows published revisions. It does not watch a music account or change a playlist at Spotify or Apple. Comparisons, search links and exported plans are previews. The public examples use synthetic IDs and track times.

## Privacy

Convex reads linked accounts for playlist checks and syncing. When you match a shared set against your saved Apple Music songs, the browser compares them locally. Sharing a DJ tracklist encrypts the playlist name, track metadata, recording codes, timing and order in your browser. The destination library, provider IDs, profile and match decisions stay out of the shared data. Anyone with the full link can open it. Share only material you have permission to distribute.

Convex stores encrypted content and revision metadata. The URL fragment contains the reading key. Keep the link private. The separate editing key lives in this browser’s site data. If you clear that data, you lose control of the link. Revoke from **Links** or let it expire 30 days after creation. Revocation cannot recall a downloaded copy. Opening a search link sends the song and artist to the selected service.

## Project map

- [Web app and development guide](app/README.md) — TanStack Start, TypeScript and Convex.
- [Release engine](app/engine/matcher.ts) — ranking, existing library checks, duplicate handling and personal overrides.
- [Release evaluation](app/evals/README.md) — 160 synthetic examples, including 112 provider-shaped imports, a development and holdout split, and a scorer for release and duplicate decisions.
- [Decision adapters](app/decisions/README.md) — offline tests for OpenAI and Gemini. The public app sends no music metadata to models.
- [Recognition tools](recognition/README.md) — optional local audio sampling with a private Cloudflare Worker, R2 and ACRCloud. The public website accepts tracklists, not audio or set URLs.
- [Offline prototype](Pressing.html) — a standalone earlier build without online sharing.

## Offline edition

Open [Pressing.html](./Pressing.html) locally. No installation, network access or accounts are needed for the browser app. It produces an ordered proposal for playlist additions. It cannot write to a music service.

## Try it

1. Inspect T-Pain in the fictional sample. The library copy wins even though the compilation has the same recording code.
2. Choose **Review**. A clean alternative and an unverified recording need a decision. Click a release to confirm it or skip the song. **Export plan** downloads JSON. Incomplete plans have `complete: false`. Only resolved additions appear in `append`.
3. For the DJ set demo, choose **New preview**, select **DJ set**, then open [set.txt](examples/set.txt) as the source and [library.csv](examples/library.csv) as the destination. Confirm each track and select Losing You. Pass the Set suggests After dark because both neighboring songs appear there. Suggestions never change the plan.
4. For a playlist demo using files, load [source.json](examples/source.json) and [destination.json](examples/destination.json). Uncheck **All destination tracks are in my library** to respect individual flags.

## Bring a playlist

Use tracks you have permission to transfer. The app compares the two supplied snapshots only. Service names identify the direction and scope of a choice. They do not initiate a login.

- Use a CSV, Apple Music tab-separated text export, JSON array, or a complete Spotify playlist items response. For sets use one `[mm:ss] Artist - Title` per line. A URL alone does not contain a tracklist.
- Include `title` and `artist`. Add `id`, `album`, `isrc`, `seconds`, `explicit`, `version`, `compilation`, `albumArtist` and `available` when known. Common Spotify CSV headers like Track Name and Artist Name(s) also work. The parser expects English field names. IDs should be strings.
- Destination rows can include `library` and `inPlaylist` booleans. Without the latter, Pass the Set cannot tell what is already in the target playlist. For DJ set suggestions, supply your own playlist names in `playlists` as a JSON array or separated by vertical bars.
- Missing IDs produce local row references. These cannot be used as service IDs. Missing or conflicting evidence can require manual review. Tracks without a title and artist match or a shared recording code may have no candidate.
- Choices and skips include track metadata in browser storage for the local profile, direction and storefront. Use a distinct profile per account pair. Profiles are labels, not separate logins. Persistence for local files varies by browser. **New preview → Forget saved choices** clears them for this app. Files and exported JSON may contain private data.

## Optional personal API readers

These Node 24 commands require existing authorized access. They only issue GET requests. OAuth enrollment and token refresh are outside the prototype. Use a private directory and supply credentials through a secure process environment. Never paste tokens into the HTML or commit snapshots.

```sh
node snapshot.js spotify YOUR_OWN_PLAYLIST_ID /private/tmp/pressing-source.json
node snapshot.js apple /private/tmp/pressing-source.json /private/tmp/pressing-apple.json OPTIONAL_LIBRARY_PLAYLIST_ID
```

The first command uses SPOTIFY_ACCESS_TOKEN for [your playlist items](https://developer.spotify.com/personal/documentation/web-api/reference/get-playlists-items). The second uses APPLE_MUSIC_DEVELOPER_TOKEN and APPLE_MUSIC_USER_TOKEN. It reads the [storefront](https://developer.apple.com/documentation/applemusicapi/get-a-user%27s-storefront), [library](https://developer.apple.com/documentation/applemusicapi/get-all-library-songs) and optionally the target playlist, then asks the [Apple catalog](https://developer.apple.com/documentation/applemusicapi/get-multiple-catalog-songs-by-isrc) for the source recording codes in batches of 25. This sends those codes to Apple. No title search is attempted outside the destination library. Omit the last argument to preview a new playlist. Import both files with the reported storefront and the all-in-library box unchecked.

The readers have fixture tests only. They stop on unsupported items and failed pages. Re-export after a library change. The app does not fetch updates, mirror order, delete duplicates or repair previous imports.

## Design decisions

Treat recording identity and preferred release separately. An ISRC can lead to multiple releases. Keep a list of candidates and make the final choice specific to each listener and storefront. Prefer a compatible existing playlist entry, then a compatible library copy, then a matching album. A manual choice remains valid only while its identifying metadata and availability still agree. Unconfirmed compilations, conflicting ratings, version differences and ties are held for review. These rules are heuristics. Treat the plan as a checklist, especially with incomplete exports.

Before adding writes, test against real exports with known mistakes. Measure wrong automatic selections, duplicate proposals and review burden separately. Start with a new, disposable playlist, refresh membership just before each batch and read it back afterward. A failed or delayed response must never trigger a blind retry. Keep deletion, two-way reconciliation and background scheduling separate decisions.

The local engine needs no paid model or hosted database. Public hosting, a redistribution license and cross-user data retention are undecided. Check [Spotify policy](https://developer.spotify.com/policy) before productizing. Its playlist transfer exception is limited and it restricts AI ingestion. For set identification, [mix-id](https://github.com/skip5this/mix-id) is a possible separate tool for authorized local audio. [SoundCloud](https://developers.soundcloud.com/docs/api/terms-of-use) restricts fingerprinting and AI use of API content. [YouTube](https://developers.google.com/youtube/terms/developer-policies-guide) restricts isolating audio. This prototype uses text tracklists only.

## Development

Edit src, then run `node build.js` and `node --test test/engine.test.js`. With Playwright and Chromium installed, run `node test/browser.cjs` for desktop and mobile checks. The generated HTML is a single portable file.
