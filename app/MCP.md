# Pass the Set remote MCP

The [Convex HTTP action](convex/http.ts) exposes a private Streamable HTTP endpoint at `https://<deployment>.convex.site/mcp`. Both tools use the [same audit engine](engine/audit.ts) as the personal browser audit. The client supplies the tracks for each call. The handler has no database writes, provider credentials, model calls or connection to the accounts in your browser.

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

## Transport and tests

The endpoint accepts one JSON-RPC message per POST, with JSON responses and no persistent sessions. It supports [2026-07-28 discovery](https://modelcontextprotocol.io/specification/2026-07-28/server/discover) and [legacy initialization](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle) for 2025-11-25, 2025-06-18 and 2025-03-26. It does not offer a standalone event stream.

Run `pnpm exec vitest run tests/mcp.test.ts` from `app/` to exercise the Convex HTTP router with synthetic input.
