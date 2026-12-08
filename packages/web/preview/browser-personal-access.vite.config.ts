// Personal-browser access states, rendered from the production component for visual QA.
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
export default defineConfig({
  cacheDir: '/tmp/browser-personal-vite',
  root: fileURLToPath(new URL('./browser-personal-access', import.meta.url)),
  define: { __BRAND_TAGS__: '{}', __APP_VERSION__: '"preview"' },
  plugins: [react()],
  server: { host: '0.0.0.0', port: Number(process.env.WEB_PORT), strictPort: true, fs: { allow: [fileURLToPath(new URL('../../..', import.meta.url))] } },
})
