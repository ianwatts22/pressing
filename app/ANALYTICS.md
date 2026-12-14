# Product analytics

Pass the Set sends explicit, anonymous product events to PostHog project 815298. Configure `VITE_POSTHOG_KEY` (the project public token) and `VITE_POSTHOG_HOST` (the project's HTTPS client API host) in the Vercel **Production** environment. Leave both unset in Preview and Development. With either value absent, tracking does nothing. The token is public and is not a personal API key or a project secret API key.

The client uses PostHog's [supported legacy capture endpoint](https://posthog.com/docs/api/capture). It does not load the browser SDK, so autocapture, session recording, automatic pageviews, and automatic URL and device properties are absent. Each browser tab gets a random session ID in `sessionStorage`; no login identity or person profile is created. The app never sends playlist names, track metadata, service IDs, search terms, share link IDs or keys, full URLs, URL fragments, file contents, or error messages. Requests use `Referrer-Policy: no-referrer` and `$geoip_disable: true`. Project 815298 is configured to discard client IP addresses. The only properties are fixed enum values, booleans, and count buckets. Review `safeProperties` before adding any event field.

## Events

| Event | Trigger | Useful properties |
| --- | --- | --- |
| `landing_viewed`, `brand_preview_viewed`, `studio_opened` | Enter a public page | `origin` on studio only |
| `playlist_imported`, `playlist_import_failed` | Import or comparison input succeeds or fails | `origin`, `kind`, bucketed `size`, or fixed `result` reason |
| `comparison_completed` | A destination library is compared | `kind`, allowlisted `from` and `to`, bucketed `size`, `add`, `reuse`, `present`, `review` |
| `match_reviewed` | User selects, skips, or clears a track match | `action`, `kind` |
| `plan_exported`, `tracklist_exported` | User downloads a file | `kind`, bucketed `size` |
| `share_started`, `share_published`, `share_failed` | Share dialog opens or a publish attempt finishes | `mode`, `kind`, bucketed `size`, or fixed `result` reason |
| `share_opened`, `share_open_failed` | Shared link decrypts or fails to open | `mode`, `kind`, bucketed `size`, `existing` (revision later than first), or fixed `result` reason |
| `share_followed`, `share_revoked`, `share_revoke_failed` | Link is saved or revoked | `mode`, `kind`, `existing`, or fixed `result` reason |
| `share_link_copied`, `share_native_handoff` | Link is copied or native share handoff completes | `mode` |
| `service_search_opened`, `demo_switched` | Search handoff or demo switch | allowlisted `service` or `kind` |

Use `share_published` with `mode=update` to count published revisions. `share_opened` with `existing=true` counts views of a revised sync. `comparison_completed` fires again when a shared revision changes, while track choice edits stay separate. Failure reasons are fixed categories; `rejected` means Convex rejected a mutation and `network` means another mutation failure. Public site events describe the current preview. Private sync monitoring is separate. The evaluation dataset and model traces are separate from product analytics.

## Private sync diagnostics

The localhost audit keeps its 20 latest health messages in memory. To opt into remote monitoring, configure the dedicated public PostHog host and project token as above in the ignored `src/personal/.env.local`, set `VITE_PRIVATE_MONITORING=1`, then rebuild the audit. Leave these unset to keep diagnostics local. See [Pass the Set monitoring](https://us.posthog.com/project/815298/dashboard/2501551).

- `monitoring_ready` checks the private client connection. `provider_incident` reports fixed service, operation, failure class, retry decision and backoff bucket. `provider_recovered` records successful reads after retries. `sync_verified` requires destination readback. The same event signature is coalesced for 30 seconds per tab, so counts describe incidents rather than request volume.
- `$exception` groups runtime errors, unresolved writes, quota stops and exhausted network/server failures by fixed labels. No stack, raw exception, response, URL, user identity or music metadata is included. Session replay and automatic capture stay off.
- A short HTTP 429 cooldown blocks that provider in the tab. GET requests retry at most twice. A long wait or quota response stops the run. Never replay an unverified write. Check the destination, then preview again. A pending marker prevents repeating a write when the app cannot verify the intended state.

### Background sync in Convex

The internal `daily:status` query returns up to ten completed runs in `recentRuns`, newest first. Each includes request counts by provider and operation (including retry attempts) and up to twelve recent incidents. An incident records the HTTP status, normalized reason, timestamp, provider wait in milliseconds (`retryAfterMs`, null if absent or invalid), actual backoff (`delayMs`) and whether the request will retry inside this run. Only an explicit `QUOTA_EXCEEDED` response yields `quota`. A long delay alone cannot establish the quota type.

The private launcher shows the latest counts and active cooldown. Earlier runs have no retroactive attribution. Disconnecting removes the history with the sync. No request paths, query strings, playlist or recording identifiers, headers, response bodies or credentials are saved in diagnostics. Background diagnostics stay in Convex. The browser events above are independent.
