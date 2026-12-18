/**
 * CHAT.AUDIO-RASCUNHO — isolated real-component check of a draft audio whose sound is gone.
 * Run with: agentop run --rm -- bun packages/web/qa/voice-draft-missing.ts <outDir> <label>
 * Serves `preview/voice-draft` (the real VoiceBlocks + page controller + browser IndexedDB, seeded with
 * the owner's 17/12 record) and shoots it at 1280 and 390, before and after pressing Send.
 */
import { chromium } from 'playwright'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const web = resolve(import.meta.dir, '..')
const output = resolve(process.argv[2] ?? '.qa-voice-draft')
const label = process.argv[3] ?? 'after'
await mkdir(output, { recursive: true })
const server = await createServer({
  configFile: false,
  root: join(web, 'preview/voice-draft'),
  publicDir: join(web, 'public'),
  cacheDir: join(process.env.TMPDIR ?? '/tmp', 'vite-voice-draft-qa'),
  define: { __BRAND_TAGS__: '{}', __APP_VERSION__: '"preview"' },
  plugins: [react()],
  server: { host: '127.0.0.1', port: Number(process.env.WEB_PORT ?? 48103), strictPort: true, fs: { allow: [resolve(web, '../..')] } },
})
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
try {
  await server.listen()
  const url = `http://127.0.0.1:${server.config.server.port}/?lang=pt`
  browser = await chromium.launch({ headless: true, executablePath: process.env.QA_CHROMIUM })
  const report: unknown[] = []
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 720 } })
    const errors: string[] = []
    page.on('pageerror', e => errors.push(e.message))
    await page.goto(url)
    await page.waitForSelector('[data-voice-block]')
    await page.waitForTimeout(400)
    await page.screenshot({ path: join(output, `${label}-${width}-1-draft.png`) })
    await page.click('button[aria-label="Enviar"]')
    await page.waitForTimeout(600)
    await page.screenshot({ path: join(output, `${label}-${width}-2-send-pressed.png`) })
    const state = await page.evaluate(() => ({
      sendResult: (window as unknown as { __sendResult?: boolean }).__sendResult ?? null,
      notice: document.querySelector('[data-notice]')?.textContent ?? null,
      sent: document.querySelector('[data-sent]')?.textContent ?? null,
      blockText: document.querySelector('[data-voice-block]')?.textContent ?? null,
      overflow: document.documentElement.scrollWidth > window.innerWidth,
    }))
    const remove = await page.$('[data-voice-missing-remove]')
    let afterRemove: number | null = null
    if (remove) {
      await remove.click()
      await page.waitForTimeout(400)
      await page.screenshot({ path: join(output, `${label}-${width}-3-removed.png`) })
      afterRemove = await page.locator('[data-voice-block]').count()
    }
    report.push({ width, ...state, afterRemove, errors })
    await page.close()
  }
  await Bun.write(join(output, `${label}-report.json`), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
} finally {
  await browser?.close()
  await server.close()
}
