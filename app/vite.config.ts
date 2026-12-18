import { defineConfig, loadEnv } from 'vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => {
  const preview = loadEnv(mode, process.cwd(), 'VITE_').VITE_ACCOUNT_PREVIEW === 'true'
  return {
    plugins: [
      tanstackStart({
        prerender: {
          enabled: true,
          crawlLinks: false,
          filter: ({ path }) => preview || path !== '/account',
        },
      }),
      react(),
    ],
  }
})
