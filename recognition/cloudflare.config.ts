import { bindings, defineConfig } from 'cf/config'
import * as entrypoint from './src/worker.ts' with { type: 'cf-worker' }

export default defineConfig({
  worker: {
    name: 'pressing-recognition',
    compatibilityDate: '2026-12-12',
    entrypoint,
    workersDev: false,
    previewUrls: false,
    observability: {
      enabled: true,
      redactQueryString: true,
      traces: { enabled: true, headSamplingRate: 0.05 },
    },
    env: {
      RESULTS: bindings.r2({ name: 'pressing-recognition-private' }),
      PRESSING_SCAN_TOKEN: bindings.secret(),
      ACR_HOST: bindings.secret(),
      ACR_ACCESS_KEY: bindings.secret(),
      ACR_ACCESS_SECRET: bindings.secret(),
    },
  },
})
