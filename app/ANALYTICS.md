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

Use `share_published` with `mode=update` to count published revisions. `share_opened` with `existing=true` counts views of a revised sync. `comparison_completed` fires again when a shared revision changes, while track choice edits stay separate. Failure reasons are fixed categories; `rejected` means Convex rejected a mutation and `network` means another mutation failure. Events describe the current preview; there are no account connection or automatic sync events yet. The evaluation dataset and model traces are separate from product analytics.
