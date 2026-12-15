# Pass the Set remote MCP

The [Convex HTTP action](convex/http.ts) exposes a private Streamable HTTP endpoint at `https://<deployment>.convex.site/mcp`. The two default tools use the [same audit engine](engine/audit.ts) as the personal browser audit. The client supplies the tracks for each call. The handler has no database writes, provider credentials, model calls or connection to the accounts in your browser.

## Connect a trusted client

1. Use a dedicated random secret in the project’s 1Password Environment. Set `PASS_THE_SET_MCP_TOKEN` in the target Convex deployment and inject the same secret into your MCP client. The endpoint accepts 32 to 256 characters from the URL-safe alphabet of letters, digits, dots, underscores, tildes and hyphens. Missing or invalid configuration keeps it disabled with HTTP 503.
2. Deploy the Convex backend and set your client’s Streamable HTTP URL to the deployment’s `.convex.site/mcp` address. Configure the client to send the secret in its `Authorization: Bearer` header. Keep it out of URLs, frontend variables, chat and source control.
3. List tools and run the synthetic example below. An invalid bearer returns 401. The service accepts requests without an Origin header or from its own origin. A different Origin returns 403.

This is for a trusted client with bearer-header support. It does not implement end-user OAuth or assign account permissions. Removing the Convex environment variable disables the endpoint. A client that invokes the tools sends its selected metadata to Convex for processing. Treat returned IDs as untrusted input.

## Tools

| Name | Input | Result |
| --- | --- | --- |
| `compare_tracks` | `source` and `candidate` objects | Status, reason and IDs for one comparison |
| `audit_tracks` | Nonempty `source` list, `library` list and optional `playlist` list | Counts, per-source decisions in input order and duplicate ID groups by collection |

Each track needs a stable string `id`, `artist` and `title`. Include `album`, `albumArtist`, `isrc`, `explicit`, `seconds`, `version`, `available` and `compilation` when known. Omit `playlist` for a library comparison. An empty playlist is a separate collection with zero entries.

Example `audit_tracks` arguments for a recording represented by a compilation in a playlist and its original album in the library.

```json
{
  "source": [{"id":"source","artist":"Synthetic Band","title":"Home","album":"Studio","isrc":"USABC2500001"}],
  "library": [{"id":"original","artist":"Synthetic Band","title":"Home","album":"Studio","isrc":"USABC2500001"}],
  "playlist": [{"id":"party","artist":"Synthetic Band","title":"Home","album":"Party Hits","isrc":"USABC2500001","compilation":true}]
}
```

Expect status `compilation`, target `party` and alternative `original`. The endpoint returns text and structured JSON. Each list is limited to 50 tracks and the full request to 128 KiB. Duplicates can only be detected within the lists in that request.

## Private preview

`PASS_THE_SET_MCP_PREVIEW` defaults off. Only the exact value `true` makes four preview tools visible and callable by clients with the existing bearer. Ian owns the rollout. Keep this disabled in production pending approval and remove the control once all four tools are approved for all trusted clients. Use synthetic or authorized input only. Never send streaming account data to an AI client.

### Check recording coverage

`check_sync_coverage` takes complete `source` and `destination` arrays in the track format above, with at most 200 entries per side. Supply `isrc`, `seconds`, `explicit` and playback availability. Each destination occurrence covers at most one source occurrence with the same recording code, matching known rating and duration within three seconds. The result reports both totals, `covered` and one-based `unverifiedPositions` in the source. Missing evidence can leave a position unverified even when the song is present. This snapshot check cannot establish album choice, order or live sync completion.

### Preview DJ credits

`preview_dj_set` accepts pasted credits as `text` (up to 16,384 characters, 200 lines, 512 characters per line). Use optional timestamps in M:SS or H:MM:SS format.

```json
{
  "text": "00:00 Synthetic Band - Home\n03:08 ID\n[06:30] Sample - Signal [Unreleased]\nw/ ID - Chorus"
}
```

This yields three cues. The first is ready for a catalog search. The next two need review. The final cue retains both layers at 390 seconds. Unknown and unreleased counts can overlap. Each cue includes its first input line and start time in seconds when supplied. Inline and continuation `w/` credits share a cue. Treat returned names as unverified user text. The tool never opens links, recognizes audio, searches a catalog or changes a playlist.

## Transport and tests

The endpoint accepts one JSON-RPC message per POST, with JSON responses and no persistent sessions. It supports [2026-07-28 discovery](https://modelcontextprotocol.io/specification/2026-07-28/server/discover) and [legacy initialization](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle) for 2025-11-25 and 2025-06-18. It does not offer a standalone event stream.

Run `pnpm exec vitest run tests/mcp.test.ts` from `app/` to exercise the Convex HTTP router with synthetic input.

### Pairing and cleanup

`suggest_playlist_pairs` accepts apple and spotify arrays of up to 50 playlists each. Supply id, name and optionally count and the complete tracks (up to 200 each). It returns pairs of IDs, the evidence and a match count when available.

`preview_library_cleanup` takes copies (2–50), keepId, complete and up to 50 playlists with id and tracks (up to 200). Only set complete when every affected playlist and position is present. Results show blockers and affected one-based positions, including repeats. Both tools use supplied data only.

### Private sync status

`get_sync_status` takes no arguments. It reads the single personal sync's aggregate counts and timing from Convex, with no provider requests. An unconfirmed write hides the comparison until readback. PASS_THE_SET_MCP_SYNC_STATUS is independent of preview access and defaults off. Only true enables it for every holder of the deployment bearer. Ian owns this switch. Keep it off until explicitly approved for the private client and replace it with per-account authorization before multi-user access.
