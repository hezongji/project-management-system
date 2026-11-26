/**
 * 主题视觉验收截图（macOS 主题）
 * 用法：node scripts/shot-theme.mjs <theme> [outDir]
 * 依赖：playwright-core + 本机 chromium（ms-playwright 缓存）
 */
import { chromium } from 'playwright-core'
import { mkdirSync } from 'node:fs'

const THEME = process.argv[2] || 'macos'
const OUT = process.argv[3] || 'shots'
const BASE = process.env.SHOT_BASE || 'https://pm.hezongji.cn'
const USER = process.env.SHOT_USER || 'chenmuzhi'
const PASS = process.env.SHOT_PASS || 'cmz@1234'
const EXE =
  process.env.CHROME_PATH ||
  `${process.env.LOCALAPPDATA}/ms-playwright/chromium-1234/chrome-win64/chrome.exe`

mkdirSync(OUT, { recursive: true })

const browser = await chromium.launch({ executablePath: EXE })
const ctx = await browser.newContext({
  viewport: { width: 1600, height: 1000 },
  deviceScaleFactor: 1,
  locale: 'zh-CN',
})
const page = await ctx.newPage()

// ① 登录拿 token（走 API，避免表单依赖）
const login = await page.request.post(`${BASE}/api/auth/login`, {
  data: { email: USER, password: PASS },
})
const lj = await login.json()
const token = lj?.data?.token ?? lj?.token
const user = lj?.data?.user
if (!token) {
  console.error('登录失败：', JSON.stringify(lj).slice(0, 300))
  process.exit(1)
}

// ② 注入鉴权（auth-token + zustand persist 'auth-storage' — AuthGuard 双条件）
await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' })
await page.evaluate(
  ([t, u, theme]) => {
    localStorage.setItem('auth-token', t)
    if (u) {
      localStorage.setItem('auth-user', JSON.stringify(u))
      localStorage.setItem(
        'auth-storage',
        JSON.stringify({
          state: { user: u, isAuthenticated: true },
          version: 0,
        })
      )
    }
    localStorage.setItem('theme', theme)
  },
  [token, user, THEME]
)

const shots = [
  ['dashboard', '/'],
  ['projects', '/projects'],
  ['tasks', '/tasks'],
  ['files', '/files'],
  ['purchase', '/purchase'],
]
for (const [name, path] of shots) {
  await page.goto(`${BASE}${path}`, {
    waitUntil: 'networkidle',
    timeout: 45000,
  })
  await page.evaluate(t => {
    document.documentElement.className = t
  }, THEME)
  await page.waitForTimeout(1200)
  await page.screenshot({
    path: `${OUT}/${THEME}-${name}.png`,
    fullPage: false,
  })
  console.log(`shot ${name}`)
}

// ③ 主题切换器所在的下拉也拍一张（验证选项已注册）
await page.goto(`${BASE}/`, { waitUntil: 'networkidle' })
await page.evaluate(t => {
  document.documentElement.className = t
}, THEME)
await page.waitForTimeout(800)
await page.screenshot({ path: `${OUT}/${THEME}-dashboard-final.png` })

await browser.close()
console.log('done →', OUT)
