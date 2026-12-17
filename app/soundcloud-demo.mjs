import { build } from 'vite'
import { mkdir, writeFile } from 'node:fs/promises'

const [result] = await build({
  configFile: false,
  publicDir: false,
  envDir: false,
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    write: false,
    lib: { entry: 'src/personal/cloudDemo/main.tsx', formats: ['iife'], name: 'SamplePlaylists' },
  },
})
const js = result.output.find((file) => file.type === 'chunk').code
const css = result.output.find((file) => file.fileName.endsWith('.css')).source
await mkdir('dist', { recursive: true })
await writeFile(
  'dist/soundcloud-demo.html',
  `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src data:">
<title>SoundCloud sync demo · Pass the Set</title>
<style>${css}</style></head><body><main id="sandbox"></main>
<script>${js.replaceAll('</script', '<\\/script')}</script></body></html>`,
)
