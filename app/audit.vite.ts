import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
export default defineConfig({
  root: 'src/personal',
  plugins: [react()],
  build: { outDir: '../../dist/personal', emptyOutDir: true },
})
