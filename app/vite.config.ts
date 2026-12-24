import { defineConfig, loadEnv } from 'vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => {
  const {
    VITE_CLERK_PUBLISHABLE_KEY: key,
    VITE_ACCOUNT_ORIGIN: origin,
    VITE_CONVEX_URL: backend,
  } = loadEnv(mode, process.cwd(), 'VITE_')
  if (key && !backend) throw Error('Accounts require a Convex URL')
  if (key && process.env.VERCEL_ENV === 'production') {
    if (!key.startsWith('pk_live_') || !origin?.startsWith('https://') || new URL(origin).origin !== origin) {
      throw Error('Production accounts require a live Clerk key and canonical HTTPS origin')
    }
  }
  return {
    plugins: [
      tanstackStart({
        pages: [{ path: '/404', prerender: { outputPath: '/404.html' } }],
        prerender: {
          enabled: true,
          crawlLinks: false,
          filter: ({ path }) => Boolean(key) || path !== '/account',
        },
      }),
      react(),
    ],
  }
})
