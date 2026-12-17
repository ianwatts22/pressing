# SoundCloud private preview

This connector is dormant. The private dashboard can show the signed-in person’s own playlists, then read one selected playlist. It cannot play audio, transfer tracks, edit playlists or run in the background.

## Try a sync offline

Run `pnpm demo:soundcloud` from `app/` and open `dist/soundcloud-demo.html` in a browser. The self-contained file uses synthetic tracks and blocks network requests. It has no OAuth, account writes, scheduler or analytics. Refresh to reset the demo. The public and personal builds have no link to this file.

Choose a sample playlist and Spotify or Apple Music. The center button reverses the direction for one additions-only simulation. **Simulate sync** appends eligible tracks in source order. Expand the destination playlist to inspect the result. **Check again** should add nothing. Use **+ Sample track** to try an incremental update. Switching direction is manual.

- **Night drive** starts with an existing track, a library copy, a labeled remix, an unverified recording, a compilation, a different dub, a catalog match and a repeat. Three additions are ready. Review the unverified recording and compilation separately.
- **Deep cuts** includes a preview-only upload and an uploader without an artist credit.
- **Morning radio** is a simpler playlist with one existing track.

The demo injects paginated responses into the same reader as the private Convex action, then normalizes the songs with the import engine. A matching recording code, credits, version and length within one second can resolve a unique playable candidate when SoundCloud omits album or rating. Known rating conflicts block selection. Compilations and missing codes require review. These rules are experimental and confined to the simulation. The tiny preloaded catalogs do not measure live search coverage.

Run `pnpm exec vitest run tests/soundcloud.test.ts tests/soundcloudSync.test.ts` and, after building the demo, `pnpm exec playwright test tests/soundcloud-demo.spec.ts`.

## Before activation

Ian owns the rollout. Keep `PASS_THE_SET_SOUNDCLOUD_APPROVED` unset until SoundCloud explicitly approves the intended playlist and DJ application use and Ian approves the private preview. Artist Pro and registered app credentials alone do not establish that approval. Keep this control for as long as the integration depends on provider approval.

1. Register the exact callback `http://127.0.0.1:4357/auth/soundcloud/callback` with the approved app and confirm SoundCloud accepts the loopback URL.
2. Inject the dedicated `SOUNDCLOUD_CLIENT_ID` and `SOUNDCLOUD_CLIENT_SECRET` into Convex from the project’s 1Password Environment. The backend reuses the existing `DIAL_ENCRYPTION_KEY` envelope format. Never put the secret in a frontend variable.
3. Once approved, set `PASS_THE_SET_SOUNDCLOUD_APPROVED=true` on both Convex and the private launcher. Rebuild and run the [personal dashboard](README.md). Missing credentials keep the section hidden. No public route or MCP tool serves these actions.

## What the connection does

[SoundCloud OAuth](https://developers.soundcloud.com/docs/api/guide) grants broader account access than this preview uses. The popup checks the response state, source window and origin. Convex exchanges the encrypted authorization code and PKCE verifier. The tab holds an encrypted, short-lived grant in memory for up to one hour. No refresh token is retained. Closing the tab clears the local session. **Disconnect SoundCloud** revokes this app’s authorization with SoundCloud.

The [API specification](https://developers.soundcloud.com/docs/api/explorer/api.json) documents the playlist endpoints. The first read requests `/me/playlists` with `show_tracks=false`. Selecting a playlist requests `/playlists/{playlist_urn}/tracks`. Each read stops at five pages, preserves repeated tracks and flags unreadable rows or incomplete results. No automatic retries follow a rate limit. The app keeps returned metadata in component state only.

Run `pnpm exec vitest run tests/soundcloud.test.ts tests/daily.test.ts` in this directory. The fixtures simulate every provider call. Real OAuth, playlist access and callback acceptance still need verification after approval.
