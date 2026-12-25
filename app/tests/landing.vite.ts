import { defineConfig, mergeConfig } from 'vite'
import app from '../vite.config'

// A separate build for landing.test.ts. Prerendering reads the config file again, so the folder has to be
// set here: with --outDir it would render the pages from whatever is in dist.
export default defineConfig((env) => mergeConfig(app(env), { build: { outDir: 'dist/landing-test' } }))
