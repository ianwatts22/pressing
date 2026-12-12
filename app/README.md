# Pressing web app

The TypeScript engine runs locally in the browser so a listener never has to upload their whole library. TanStack Start prerenders the page shell. Convex provides transactional revisions, reactive updates and scheduled link expiry.

## Run

Use Node 24 and pnpm 11. From this directory run `pnpm install --frozen-lockfile`, then `pnpm exec convex dev` against a **new development project** or a local deployment. Confirm `.env.local` sets VITE_CONVEX_URL to that deployment. In a second terminal run `pnpm dev` and open [the local app](http://127.0.0.1:4349/).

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

The browser book of followed links and editing keys is local to the origin. Avoid shared devices for private sets. This preview has no account recovery or cross-device editor login. When the listener supplies an export for a live comparison, their file stays in tab memory and choices stay in browser storage. Reopening a link requires selecting that file again.

## Release

[Vercel](https://pressing-music.vercel.app/) builds `app/` on Node 24 with pnpm, runs `pnpm build` and serves `dist/client`. The landing page is prerendered at /, with /studio for private comparisons and links and /looks for the brand preview. Only / belongs in the sitemap. If you change the production domain update the canonical URL, social metadata, robots and sitemap. Keep VITE_CONVEX_URL scoped to the intended deployment in each environment. Never inject provider credentials or private deploy keys into the client build.

Check changes against development first. Publish backend changes separately through the project's Convex CLI before deploying dependent client code. After a release run `PRESSING_SITE=https://pressing-music.vercel.app/studio node tests/browser.mjs` to verify both profiles.

The repository's docs/ directory contains a frozen legacy Pages build. Its origin holds editing keys for earlier links. Preserve it for existing users. Do not copy the Vercel build into docs/. The offline build script at the repository root does not publish the site.
