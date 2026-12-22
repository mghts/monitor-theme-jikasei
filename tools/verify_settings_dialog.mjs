// THEME_DIST=/path/to/theme/dist node tools/verify_settings_dialog.mjs /path/to/hub/web-admin/dist [theme.json]
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'

const dist = resolve(process.argv[2] || '.')
if (!existsSync(join(dist, 'index.html'))) throw new Error('请提供 Hub 后台已构建的 dist 路径')
const publicDist = process.env.THEME_DIST ? resolve(process.env.THEME_DIST) : null
if (publicDist && !existsSync(join(publicDist, 'index.html'))) throw new Error('THEME_DIST 缺少前台 index.html')
const manifest = JSON.parse(readFileSync(process.argv[3] || new URL('../theme.json', import.meta.url), 'utf8'))
const output = mkdtempSync(join(tmpdir(), 'monitor-settings-'))
const groups = []
for (const entry of manifest.config) {
  if (entry.type === 'title') groups.push({ label: entry.label, fields: [] })
  else groups.at(-1).fields.push(entry)
}
let saved = {}
const writes = []
const report = []
const fixture = { ...manifest, selected: true, builtin: false, preview: false }
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.svg': 'image/svg+xml', '.png': 'image/png' }
const address = '127.0.0.1'
const server = createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname
  if (pathname.startsWith('/api/')) {
    const isConfig = pathname === `/api/themes/${manifest.short}/config`
    if (isConfig && req.method === 'PUT') {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      saved = JSON.parse(Buffer.concat(chunks).toString())
      writes.push(saved)
      res.writeHead(204)
      return res.end()
    }
    const value = pathname === '/api/me' ? { authed: true, admin: true, site_name: 'Monitor M', public_page: true }
      : pathname === '/api/themes' ? { themes: [fixture] }
      : pathname === '/api/nodes' ? { nodes: [], admin: true } : isConfig ? saved : {}
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    return res.end(JSON.stringify(value))
  }
  const isAdmin = /^\/admin(?:\/|$)/.test(pathname)
  const assetRoot = isAdmin ? dist : publicDist ?? dist
  const file = resolve(assetRoot, '.' + (isAdmin ? pathname.replace(/^\/admin/, '') : pathname))
  const actual = file.startsWith(assetRoot + sep) && existsSync(file) && statSync(file).isFile() ? file : join(assetRoot, 'index.html')
  res.writeHead(200, { 'Content-Type': MIME[extname(actual)] || 'application/octet-stream' })
  res.end(readFileSync(actual))
})
await new Promise((ready, reject) => { server.on('error', reject); server.listen(0, address, ready) })
const base = `http://${address}:${server.address().port}`
const browser = process.env.CHROME_PATH || [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
].find(existsSync)
if (!browser) { server.close(); throw new Error('未找到 Chrome，可用 CHROME_PATH 指定') }
const profile = join(output, 'profile')
const chrome = spawn(browser, [
  '--headless=new', '--remote-debugging-port=0', '--remote-allow-origins=*', '--no-first-run', '--disable-gpu',
  '--no-proxy-server', '--disable-background-networking', '--force-prefers-reduced-motion',
  `--user-data-dir=${profile}`, 'about:blank',
], { stdio: 'ignore' })
let ws
let id = 0
const pending = new Map()
try {
  let target
  for (let retry = 0; retry < 100 && !target; retry++) {
    try {
      const port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]
      target = (await (await fetch(`http://${address}:${port}/json/list`)).json()).find((page) => page.type === 'page')
    } catch { await sleep(150) }
  }
  if (!target) throw new Error('Chrome did not start')
  ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((ready, reject) => { ws.onopen = ready; ws.onerror = reject })
  ws.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    const finish = pending.get(message.id)
    if (finish) { pending.delete(message.id); finish(message) }
  }
  const send = (method, params = {}) => new Promise((ready, reject) => {
    const call = ++id
    const timer = setTimeout(() => { pending.delete(call); reject(new Error(method + ' timed out')) }, 10000)
    pending.set(call, (message) => {
      clearTimeout(timer)
      if (message.error) reject(new Error(message.error.message))
      else ready(message.result)
    })
    ws.send(JSON.stringify({ id: call, method, params }))
  })
  const evaluate = async (fn, ...args) => {
    const result = await send('Runtime.evaluate', { expression: `(${fn})(${args.map(v => JSON.stringify(v)).join(',')})`, returnByValue: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text)
    return result.result.value
  }
  const waitFor = async (selector) => {
    for (let retry = 0; retry < 60; retry++) {
      if (await evaluate((selector) => !!document.querySelector(selector), selector)) return
      await sleep(100)
    }
    throw new Error('Missing ' + selector)
  }
  const click = (selector) => evaluate((selector) => document.querySelector(selector).click(), selector)
  const open = async () => {
    const selector = 'button[title="主题设置"]'
    await waitFor(selector)
    await click(selector)
    await waitFor('[data-theme-settings]')
    await sleep(250)
  }
  const navigate = async () => {
    await send('Page.navigate', { url: base + '/admin/themes' })
    await open()
  }
  const goTo = async (label) => {
    await evaluate((label) => [...document.querySelectorAll('.theme-settings-nav button')]
      .find((button) => button.textContent.trim() === label).click(), label)
    await waitFor('.theme-settings-nav button[aria-current="true"]')
  }
  const shot = async (name) => {
    const snapshot = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(output, name + '.png'), Buffer.from(snapshot.data, 'base64'))
  }
  async function key(value, code) {
    for (const type of ['keyDown', 'keyUp']) {
      await send('Input.dispatchKeyEvent', { type, key: value, code: value, windowsVirtualKeyCode: code })
    }
  }

  await send('Page.enable')
  await send('Runtime.enable')
  for (const [width, height, dark] of [[1440, 900, false], [390, 780, true], [320, 560, false]]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 500 })
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] })
    await navigate()
    const sizes = await evaluate(() => {
      const dialog = document.querySelector('[data-theme-settings]')
      const layout = dialog.getBoundingClientRect()
      const nav = dialog.querySelector('nav')
      const footer = dialog.querySelector('[data-slot="dialog-footer"]')
      const fields = dialog.querySelector('.theme-settings-fields')
      return {
        palette: dialog.dataset.settingsPalette,
        background: getComputedStyle(dialog).backgroundColor,
        foreground: getComputedStyle(dialog).color,
        nav: [...nav.querySelectorAll('button')].map((button) => button.textContent.trim()),
        navNoOverflow: nav.scrollWidth - nav.clientWidth < 2,
        dialogFits: layout.left >= 0 && layout.right <= innerWidth && layout.top >= 0 && layout.bottom <= innerHeight,
        footerFits: [...footer.querySelectorAll('button')].every((button) => {
          const box = button.getBoundingClientRect()
          return box.left >= layout.left && box.right <= layout.right && box.top >= layout.top && box.bottom <= layout.bottom
        }),
        footerLabel: footer.textContent.trim().replace(/\s+/g, ''),
        canSeeAllMapRows: fields.scrollHeight <= fields.clientHeight + 1,
      }
    })
    assert.equal(sizes.palette, 'neutral')
    assert.match(sizes.foreground, dark ? /0\.885 0\.012 85/ : /0\.18 0 0/)
    assert.deepEqual(sizes.nav, groups.map((group) => group.label))
    assert.ok(sizes.navNoOverflow && sizes.dialogFits && sizes.footerFits, JSON.stringify(sizes))
    assert.equal(sizes.footerLabel, '恢复默认取消保存')
    await shot(`settings-${width}-${dark ? 'dark' : 'light'}`)
    // 地图有七项设置，逐行验证能滚到可见范围，且保存按钮始终可用。
    assert.ok(await evaluate(() => {
      const fields = document.querySelector('.theme-settings-fields')
      const box = fields.getBoundingClientRect()
      const save = document.querySelector('[data-theme-settings] button[type="submit"]')
      if (fields.scrollHeight > fields.clientHeight + 1 && !['auto', 'scroll'].includes(getComputedStyle(fields).overflowY)) return false
      return [...fields.querySelectorAll('[data-theme-field]')].every((field) => {
        field.scrollIntoView({ block: 'nearest' })
        const row = field.getBoundingClientRect(), button = save.getBoundingClientRect()
        return row.top >= box.top - 1 && row.bottom <= box.bottom + 1 && box.bottom <= button.top + 1
          && save.contains(document.elementFromPoint(button.x + button.width / 2, button.y + button.height / 2))
      })
    }), JSON.stringify(sizes))
    if (!sizes.canSeeAllMapRows) await shot(`settings-${width}-map-end`)

    const controls = []
    for (const group of groups) {
      await goTo(group.label)
      const rows = await evaluate(() => [...document.querySelectorAll('[data-theme-field]')].map((row) => {
        const control = row.querySelector('input:not([type="hidden"]),textarea,[role="switch"],[role="combobox"]')
        const label = document.getElementById(control.getAttribute('aria-labelledby'))
        const hint = document.getElementById(control.getAttribute('aria-describedby'))
        const range = document.createRange()
        range.selectNodeContents(label)
        const title = range.getBoundingClientRect()
        const box = control.getBoundingClientRect()
        const frame = row.getBoundingClientRect()
        const help = hint?.getBoundingClientRect()
        return {
          key: row.dataset.themeField, type: row.dataset.fieldType, label: label.textContent,
          hint: hint?.textContent, helpLines: help ? help.height / parseFloat(getComputedStyle(hint).lineHeight) : 0,
          control: control.tagName.toLowerCase(), width: box.width, height: box.height, x: box.x, right: box.right,
          labelX: title.x, centerDiff: (title.top + title.bottom - box.top - box.bottom) / 2,
          fits: box.left >= frame.left - 1 && box.right <= frame.right + 1 && title.right <= frame.right + 1,
        }
      }))
      assert.deepEqual(rows.map((row) => row.key), group.fields.map((field) => field.key))
      assert.deepEqual(rows.map((row) => row.label), group.fields.map((field) => field.label))
      assert.deepEqual(rows.map((row) => row.hint), group.fields.map((field) => field.help))
      assert.ok(rows.every((row) => row.fits && row.helpLines <= 3), JSON.stringify(rows))
      controls.push(...rows)
    }
    const distinct = (values) => new Set(values.map(Math.round)).size
    const singleLine = controls.filter((control) => ['string', 'number', 'select'].includes(control.type))
    assert.equal(distinct(controls.map((control) => control.labelX)), 1)
    assert.equal(distinct(controls.map((control) => control.right)), 1)
    assert.equal(distinct(singleLine.map((control) => control.width)), 1)
    assert.ok(singleLine.every((control) => Math.abs(control.height - 40) < .5), JSON.stringify(singleLine))
    assert.equal(controls.find((control) => control.key === 'mapFlowCenterId').control, 'input')
    assert.ok(controls.filter((control) => control.type === 'text').every((control) => control.control === 'textarea'))
    if (width >= 640) {
      assert.ok(controls.filter((control) => control.type !== 'text').every((control) => Math.abs(control.centerDiff) < 2.5), JSON.stringify(controls))
    }
    report.push({ width, dark, sizes, controls })
    console.log(`PASS ${width}px ${dark ? '暗色' : '亮色'}，分组、字号、控件边缘和弹窗边界`)
  }

  const css = ':root {\n  --monitor-custom-css-check: saved;\n}'
  saved = { mapFlowCenterId: '42', customCss: css, removedField: 'retained' }
  await navigate()
  const input = '[data-theme-field="mapFlowCenterId"] input'
  assert.equal(await evaluate((selector) => document.querySelector(selector).value, input), '42')
  const edit = (selector, value) => evaluate((selector, value) => {
    const field = document.querySelector(selector)
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }, selector, value)
  const pan = '[data-theme-field="mapPanSeconds"] input'
  const spin = '[data-theme-field="globeSpinSeconds"] input'
  for (const [selector, initial] of [[pan, 120], [spin, 48]]) {
    assert.deepEqual(await evaluate((selector) => {
      const field = document.querySelector(selector)
      return [field.type, field.valueAsNumber, field.min, field.max, field.step, field.required]
    }, selector), ['number', initial, '1', '86400', 'any', true])
  }
  for (const [selector, invalid] of [[pan, ''], [pan, '0'], [spin, '86401']]) {
    await edit(selector, invalid)
    await goTo('外观')
    await click('[data-theme-settings] button[type="submit"]')
    await waitFor(selector)
    assert.equal(writes.length, 0)
    await edit(selector, selector === pan ? '150.5' : '60')
  }
  await edit(input, '108')
  const switchSelector = '[data-theme-field="globeOn"] [role="switch"]'
  await click(switchSelector)
  const select = '[data-theme-field="mapFlowMode"] [role="combobox"]'
  await evaluate((selector) => document.querySelector(selector).focus(), select)
  await key('Enter', 13)
  await waitFor('[role="option"][data-state="checked"]:focus')
  assert.equal(await evaluate(() => document.querySelector('[role="listbox"]').dataset.settingsPalette), 'neutral')
  await key('ArrowUp', 38)
  await waitFor('[role="option"][data-state="unchecked"]:focus')
  await key('Enter', 13)
  await waitFor(`${select}[aria-expanded="false"]`)
  assert.match(await evaluate((selector) => document.querySelector(selector).textContent, select), /自动跟随 Hub/)
  await evaluate((selector) => document.querySelector(selector).focus(), select)
  await key('Enter', 13)
  await waitFor('[role="listbox"]')
  await key('Escape', 27)
  await goTo('汇率')
  await goTo('地图')
  assert.equal(await evaluate((selector) => document.querySelector(selector).value, input), '108')
  await goTo('外观')
  assert.equal(await evaluate(() => document.querySelector('[data-theme-field="customCss"]') !== null), false)
  await click('[data-theme-settings] button[type="submit"]')
  for (let retry = 0; retry < 30; retry++) {
    if (writes.length && await evaluate(() => !document.querySelector('[data-theme-settings]'))) break
    await sleep(100)
  }
  assert.deepEqual(writes[0], { mapPanSeconds: 150.5, globeSpinSeconds: 60, mapFlowCenterId: '108', globeOn: false, mapFlowMode: 'auto', customCss: css, removedField: 'retained' })
  if (publicDist) {
    await send('Page.navigate', { url: base + '/' })
    await waitFor('style[data-theme-custom-css]')
    const applied = await evaluate(() => ({
      value: getComputedStyle(document.documentElement).getPropertyValue('--monitor-custom-css-check').trim(),
      text: document.querySelector('style[data-theme-custom-css]').textContent,
    }))
    assert.deepEqual(applied, { value: 'saved', text: css })
    console.log('PASS 主题设置没有 CSS 控件，旧 Hub 已保存的 CSS 仍然生效')
    await navigate()
  } else {
    await open()
  }
  const periods = () => evaluate((pan, spin) => [pan, spin].map((s) => document.querySelector(s).valueAsNumber), pan, spin)
  assert.deepEqual(await periods(), [150.5, 60])
  await evaluate(() => [...document.querySelectorAll('[data-slot="dialog-footer"] button')].find((button) => button.textContent.trim() === '恢复默认').click())
  assert.deepEqual(await periods(), [120, 48])
  console.log('PASS 每圈秒数的数值输入、跨分组校验、保存回读和默认值')
  await click('[data-theme-settings] button[type="submit"]')
  for (let retry = 0; retry < 30 && writes.length < 2; retry++) await sleep(100)
  assert.deepEqual(writes[1], {})
  if (publicDist) {
    await send('Page.navigate', { url: base + '/' })
    await waitFor('main')
    assert.equal(await evaluate(() => document.querySelectorAll('style[data-theme-custom-css]').length), 0)
  }
  console.log('PASS 键盘打开和退出下拉菜单，跨分组保留编辑，保存和恢复默认')
} finally {
  writeFileSync(join(output, 'report.json'), JSON.stringify({ viewports: report, writes }, null, 2))
  console.log('验收产物', output)
  ws?.close()
  chrome.kill()
  server.closeAllConnections()
  await new Promise((ready) => server.close(ready))
}
