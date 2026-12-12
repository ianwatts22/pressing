# Pressing web app

The TypeScript engine runs locally in the browser so a listener never has to upload their whole library. TanStack Start prerenders the page shell. Convex provides transactional revisions, reactive updates and scheduled link expiry.

## Run

Use Node 24 and pnpm 11. From this directory run `pnpm install --frozen-lockfile`, then `pnpm exec convex dev` against a **new development project** or a local deployment. Confirm `.env.local` sets VITE_CONVEX_URL to that deployment. In a second terminal run `pnpm dev` and open [the local app](http://127.0.0.1:4349/pressing/).

## Check

```sh
pnpm check
pnpm exec playwright install chromium
node tests/browser.mjs
```

The browser suite serves the built files, uses two isolated profiles and the deployment selected at build time, and creates and revokes synthetic links. Use CHROME_CHANNEL=chrome to use installed Chrome. PRESSING_SITE can point the same checks at a deployed site. Failed tests may leave expiring synthetic links.

## Share lifecycle

A browser generates two independent 256-bit keys per share. AES-GCM encrypts a strictly validated projection of the source tracks with a fresh nonce per revision. The fragment after # carries the document ID and read key. The per-link edit key authorizes updates and revocation. The backend retains its SHA-256 digest. Revisions require the expected current version. Snapshots cannot be edited. The same link expires after 30 days regardless of updates. Readers cannot list links. The store limits encrypted payloads to 192 KiB. The preview accepts 100 publish or update operations per hour across the deployment. This shared cap can be exhausted, so add per-publisher controls before a larger rollout.

The browser book of followed links and editing keys is local to the origin. Avoid shared devices for private sets. This preview has no account recovery or cross-device editor login. When the listener supplies an export for a live comparison, their file stays in tab memory and choices stay in browser storage. Reopening a link requires selecting that file again.

## Release

Run checks against development first. For an authorized release use the target project's Convex CLI deployment with `--cmd 'pnpm build' --cmd-url-env-var-name VITE_CONVEX_URL` so the static build targets the matching production backend. Copy only `dist/client/` into the repository's `docs/` folder and preserve `.nojekyll`. Verify the generated HTML references `/pressing/assets/`. GitHub Pages serves that directory on main. Change the Vite base, router base and tests when changing the repository path. The offline build script in the repository root does not publish the site.
