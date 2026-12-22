// 本机 dist + 合成节点夹具，使用原生 Chrome/CDP；不访问线上探针，不引入依赖。
// 用法：node tools/verify_map_controls.mjs [输出目录]；可指定 CHROME_PATH / MAP_DIST。
// MAP_BASELINE_DIST 可指向保留的旧 dist，实测同夹具的地图尺寸作为前后对照。
// MAP_CHECK_GROUP=pan 验收 2D 向左循环、跨边信标和独立播放偏好。
// MAP_CHECK_GROUP=links 验收地图与节点列表的双向联动。
// MAP_CHECK_GROUP=interactions 仅运行节点悬停、选择与实时更新，便于失败后定向复验。
// MAP_CHECK_GROUP=locations 仅运行小队同地点合并、地点引线、缩放与准确详情。
// MAP_CHECK_GROUP=location-confirmation 验收国家回退、已确认地点与未定位筛选。
// MAP_CHECK_GROUP=mobile-layout 对比保留旧版的手机上下留白，并检查标签、控件与节点交互。
// MAP_CHECK_GROUP=flow 仅验收中心节点、流向动效、离线与分组。
// MAP_CHECK_GROUP=appearance 验收简化界面、地点标签及放大的球体布局。
// MAP_CHECK_GROUP=gestures 验收鼠标滚轮、双轴拖动、触屏滚动与固定画布。
// MAP_CHECK_GROUP=colors 验收四套主题下的地图配色、陆海层次与流动线对比度。
// MAP_CHECK_GROUP=countries 验收国界、高亮填充、地区/顶部分组与实时节点变化。
// MAP_CHECK_GROUP=compact 验收缩短面板、地区分页、触屏/键盘和实时数据变化。
// MAP_CHECK_GROUP=pagination 保持系统滚动条可见，验收按高度分页、无内部滚动与2D/3D共用画布。
// 再设 MAP_LOCATION_NEIGHBORS_ONLY=1 可仅复验 Tokyo→Osaka→Tokyo 连续悬停。
// 再设 MAP_INTERACTION_TOUCH_ONLY=1 可仅复验 320px/2D/亮的触屏选择完整前置步骤。
// 临时 Chrome profile、截图与 report.json 全部保留；验收退出只终止本脚本创建的进程。
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, resolve, sep } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { MAP_INSET } from '../src/lib/map.ts'
import { CITY_HINTS } from '../src/lib/world.ts'

const parentOutput = process.argv[2] ? resolve(process.argv[2]) : tmpdir()
mkdirSync(parentOutput, { recursive: true })
const OUT = mkdtempSync(join(parentOutput, 'monitor-map-controls-'))
const DIST = resolve(process.env.MAP_DIST || 'dist')
const BASELINE_DIST = process.env.MAP_BASELINE_DIST ? resolve(process.env.MAP_BASELINE_DIST) : null
const PAN_ONLY = process.env.MAP_CHECK_GROUP === 'pan'
const LINKS_ONLY = process.env.MAP_CHECK_GROUP === 'links'
const INTERACTIONS_ONLY = process.env.MAP_CHECK_GROUP === 'interactions'
const LOCATIONS_ONLY = process.env.MAP_CHECK_GROUP === 'locations'
const LOCATION_CONFIRMATION_ONLY = process.env.MAP_CHECK_GROUP === 'location-confirmation'
const MOBILE_LAYOUT_ONLY = process.env.MAP_CHECK_GROUP === 'mobile-layout'
const NEIGHBORS_ONLY = LOCATIONS_ONLY && process.env.MAP_LOCATION_NEIGHBORS_ONLY === '1'
const FLOW_ONLY = process.env.MAP_CHECK_GROUP === 'flow'
const APPEARANCE_ONLY = process.env.MAP_CHECK_GROUP === 'appearance'
const GESTURES_ONLY = process.env.MAP_CHECK_GROUP === 'gestures'
const COLORS_ONLY = process.env.MAP_CHECK_GROUP === 'colors'
const COUNTRIES_ONLY = process.env.MAP_CHECK_GROUP === 'countries'
const COMPACT_ONLY = process.env.MAP_CHECK_GROUP === 'compact'
const PAGINATION_ONLY = process.env.MAP_CHECK_GROUP === 'pagination'
const TARGETED = PAN_ONLY || LINKS_ONLY || INTERACTIONS_ONLY || LOCATIONS_ONLY || LOCATION_CONFIRMATION_ONLY || MOBILE_LAYOUT_ONLY || FLOW_ONLY || APPEARANCE_ONLY || GESTURES_ONLY || COLORS_ONLY || COUNTRIES_ONLY || COMPACT_ONLY || PAGINATION_ONLY
const TOUCH_ONLY = INTERACTIONS_ONLY && process.env.MAP_INTERACTION_TOUCH_ONLY === '1'
let servingDist = MOBILE_LAYOUT_ONLY ? BASELINE_DIST || DIST : TARGETED ? DIST : BASELINE_DIST || DIST
const CHROME = process.env.CHROME_PATH || [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
].find(existsSync)
if (!CHROME) throw new Error('未找到 Chrome；可设置 CHROME_PATH')
if (!existsSync(join(DIST, 'index.html'))) throw new Error('缺少 dist/index.html；请先构建项目')
if (BASELINE_DIST && !existsSync(join(BASELINE_DIST, 'index.html'))) throw new Error('MAP_BASELINE_DIST 缺少 index.html')
if (typeof WebSocket === 'undefined') throw new Error('本工具需要提供原生 WebSocket 的 Node.js 版本')

const MODE_KEY = 'jikasei:map_mode'
const SPIN_KEY = 'jikasei:map_spin'
const PAN_KEY = 'jikasei:map_pan'
const GB = 1024 ** 3
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon' }
const makeNode = (id, name, country, group, online = true) => ({
  id, name, country, group, online, public: true, sort: id, country_pin: '', last_seen: Math.floor(Date.now() / 1000),
  os: 'Debian 12', kernel: '6.1.0', arch: 'x86_64', virt: 'kvm', cpu_name: 'Xeon', cpu_cores: 2,
  mem_total: 2 * GB, swap_total: 0, disk_total: 40 * GB, agent_version: '1.4.0', price: 12, currency: 'CNY', billing_cycle: 'monthly',
  expires_at: '2027-01-01', expires_in: 90, traffic_limit: 100 * GB, traffic_mode: 'sum', traffic_reset_day: 1,
  total_rx: GB, total_tx: GB, month_rx: GB, month_tx: GB, month_start: '2026-10-01', day_rx: GB, day_tx: GB / 2, public_remark: '',
  metrics: { uptime: 400000, cpu: 12, load: [0.1, 0.2, 0.3], mem_used: GB, mem_total: 2 * GB, swap_used: 0, swap_total: 0, disk_used: 10 * GB, disk_total: 40 * GB, net_rx: 1024, net_tx: 512, procs: 50, tcp: 10, udp: 2, total_rx: GB, total_tx: GB, month_rx: GB, month_tx: GB },
})
// 东京两台含离线；跨半球、近日期变更线、长标签、缺失国家覆盖投影与命中边界。
let nodes = [
  makeNode(1, 'Tokyo 一号', 'JP', '亚太'), makeNode(2, 'Tokyo 二号', 'JP', '亚太', false),
  makeNode(3, 'Frankfurt 一号', 'DE', '欧洲', false), makeNode(4, 'Seattle 一号', 'US', '美洲'),
  makeNode(5, 'Singapore 一号', 'SG', '亚太'), makeNode(6, 'Sydney 一号', 'AU', '亚太'),
  makeNode(7, 'São Paulo 一号', 'BR', '美洲'), makeNode(8, 'Auckland Datacenter Very Long Example Name', 'NZ', '亚太'),
  makeNode(9, 'Toronto 一号', 'CA', '美洲'), makeNode(10, '芬兰节点', 'FI', '欧洲'),
  makeNode(11, 'Xi’an-01', 'CN', '亚太'), makeNode(12, '未定位节点', '', '未定位'),
  makeNode(13, 'Seattle-跨国反例', 'CN', '亚太'),
]
const locatedIds = nodes.filter((node) => node.country).map((node) => node.id).sort((a, b) => a - b)
const xssName = 'Tokyo <img src=x onerror="window.__mapXss=1"> & "测试节点"'
const interactionNodes = () => [
  ...Array.from({ length: 6 }, (_, i) => makeNode(401 + i, i === 5 ? xssName : `Tokyo 交互${i + 1}`, 'JP', '交互', i < 3)),
  ...Array.from({ length: 6 }, (_, i) => makeNode(501 + i, `Frankfurt 交互${i + 1}`, 'DE', '交互', false)),
  ...Array.from({ length: 6 }, (_, i) => makeNode(601 + i, `Singapore 交互${i + 1}`, 'SG', '交互')),
]
// 总数 10 台，复现旧 <30 总量且同地点 <5 不合并；同国不同城市必须分开。
const smallLocationGroups = [
  { ids: [801, 802, 803], code: 'HK', city: 'Hong Kong' },
  { ids: [811, 812], code: 'SG', city: 'Singapore' },
  { ids: [821, 822], code: 'US', city: 'Los Angeles' },
  { ids: [831], code: 'US', city: 'Seattle' },
  { ids: [841], code: 'JP', city: 'Tokyo' }, { ids: [842], code: 'JP', city: 'Osaka' },
]
const smallLocationNodes = () => [
  makeNode(801, 'Hong Kong 一号', 'HK', '小队'), makeNode(802, '香港离线二号', 'HK', '小队', false), makeNode(803, 'HK 三号', 'HK', '小队'),
  makeNode(811, 'Singapore 一号', 'SG', '小队'), makeNode(812, 'Singapore 二号', 'SG', '小队'),
  makeNode(821, 'Los Angeles 离线一号', 'US', '小队', false), makeNode(822, 'Los Angeles 离线二号', 'US', '小队', false),
  makeNode(831, 'Seattle 独立节点', 'US', '小队'),
  makeNode(841, 'Tokyo 近城市单节点', 'JP', '小队'), makeNode(842, 'Osaka 近城市单节点', 'JP', '小队', false),
]
// 预期成员来自夹具声明，不能按同一国家推断，否则不同美国城市误合并会假绿。
const fixtureGroups = [
  [1, 2], ...[101, 201, 301].map((start) => Array.from({ length: 5 }, (_, i) => start + i)),
  ...[401, 501, 601].map((start) => Array.from({ length: 6 }, (_, i) => start + i)),
  ...smallLocationGroups.map((group) => group.ids),
]
const NODE_UI = {
  tooltip: '[data-map-tooltip]', tooltipMember: '[data-map-tooltip-member]',
  dialog: '[data-map-node-dialog]', option: '[data-map-node-option]', close: '[data-map-node-close]', overlay: '[data-map-node-overlay]',
  name: '[data-map-node-name]', idAttribute: 'data-map-node-option', tooltipIdAttribute: 'data-map-tooltip-member', onlineAttribute: 'data-online',
}
const requests = []
const results = []
const evidence = []
const baseline = new Map()
const diagnostics = []
const exceptions = []
let base = 'http://127.0.0.1'
let flowCenterId
let flowMode, hubNodeId, streamHubNodeId, flowSocket
let locationSettings = {}
let motionSettings = {}
let gruvboxOn = false
let chrome, chromeError, ws
let commandId = 0
const pending = new Map()
function sendNodeSnapshot(socket, center) {
  const payload = Buffer.from(JSON.stringify({ nodes, hub_node_id: center }))
  const header = Buffer.from([0x81, 126, 0, 0])
  header.writeUInt16BE(payload.length, 2)
  socket.write(Buffer.concat([header, payload]))
}
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`)
}
const server = createServer((req, res) => {
  const url = new URL(req.url, base)
  if (url.pathname.startsWith('/api/')) {
    requests.push({ path: url.pathname + url.search, at: Date.now(), dist: servingDist })
    const body = url.pathname === '/api/me' ? { authed: false, github: false, public_page: true, site_name: LINKS_ONLY ? 'Monitor M · 演示' : '地图控件验收', history_days: 30 }
      : url.pathname === '/api/nodes' ? { nodes, hub_node_id: hubNodeId }
        : url.pathname.endsWith('/config') ? { globeOn: true, cardStyle: 'detailed', listTop: 'groups', themeMode: 'system', mapFlowMode: flowMode, mapFlowCenterId: flowCenterId, gruvboxOn, ...locationSettings, ...motionSettings }
          : url.pathname === '/api/version' ? { version: '1.4.0' }
            : { metrics: [], ping: [], probes: {}, loss: {}, step: 60 }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    return res.end(JSON.stringify(body))
  }
  const path = resolve(servingDist, '.' + url.pathname)
  const file = (path === servingDist || path.startsWith(servingDist + sep)) && existsSync(path) && statSync(path).isFile() ? path : join(servingDist, 'index.html')
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' })
  res.end(readFileSync(file))
})
server.on('upgrade', (req, socket) => {
  if (req.url !== '/api/ws' || streamHubNodeId === undefined) {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
    return
  }
  flowSocket = socket
  const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n')
  sendNodeSnapshot(socket, streamHubNodeId)
  socket.on('error', () => socket.destroy())
  socket.on('data', (frame) => { if ((frame[0] & 0x0f) === 8) socket.destroy() })
})

function send(method, params = {}) {
  return new Promise((resolveCall, reject) => {
    const id = ++commandId
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP 超时：${method}`)) }, 10000)
    pending.set(id, { timer, reject, resolve: (message) => {
      clearTimeout(timer)
      if (message.error) reject(new Error(JSON.stringify(message.error)))
      else resolveCall(message.result)
    } })
    ws.send(JSON.stringify({ id, method, params }))
  })
}
async function evaluate(fn, ...args) {
  const result = await send('Runtime.evaluate', { expression: `(${fn.toString()})(${args.map((arg) => JSON.stringify(arg)).join(',')})`, returnByValue: true, awaitPromise: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
  return result.result?.value
}
async function waitFor(fn, ...args) {
  for (let i = 0; i < 80; i++) {
    if (await evaluate(fn, ...args)) return
    await sleep(150)
  }
  throw new Error(`等待页面状态超时：${fn.toString().slice(0, 130)}`)
}
const ready = () => waitFor(() => document.querySelector('.globe-panel[data-map-mode] svg[data-map-canvas] path.globe-land')?.getAttribute('d')?.length > 0)
async function control(key) {
  const found = await evaluate((key) => {
    const button = document.querySelector(`[data-map-control="${key}"]`)
    if (!button || button.disabled) return false
    button.click()
    return true
  }, key)
  if (!found) throw new Error(`找不到可用的地图按钮：${key}`)
  await sleep(150)
}
async function mode(value) {
  await control(`mode-${value}`)
  await waitFor((value) => document.querySelector('.globe-panel')?.dataset.mapMode === value, value)
}
async function motion(value) {
  // 地区定位时按钮表示暂停；点开始旋转解除定位而不取消地区筛选。
  for (let i = 0; i < 2; i++) {
    const current = await state()
    if (current.spin === String(value) && (!value || current.spinPressed === 'true')) break
    await control('spin')
  }
  await waitFor((value) => document.querySelector('.globe-panel')?.dataset.mapSpin === String(value), value)
  await sleep(150)
}
async function viewport(width, height, mobile = width < 500) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile })
  await send('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: 1 })
}
async function media(dark, reduced = false) {
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }, { name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }] })
  await sleep(150)
}
async function navigate() {
  await send('Page.navigate', { url: base + '/' })
  await ready()
  await waitFor(() => document.querySelectorAll('[data-slot="card"] h3').length > 0)
  await sleep(250)
}
async function preferences(modeValue, spinValue, panValue = spinValue) {
  await evaluate((modeKey, spinKey, panKey, modeValue, spinValue, panValue) => {
    for (const [key, value] of [[modeKey, modeValue], [spinKey, spinValue], [panKey, panValue]]) {
      if (value === null) localStorage.removeItem(key)
      else localStorage.setItem(key, value)
    }
    localStorage.removeItem('jikasei:globe')
  }, MODE_KEY, SPIN_KEY, PAN_KEY, modeValue, spinValue, panValue)
  await navigate()
}
function inspect() {
  const panel = document.querySelector('.globe-panel')
  const svg = panel?.querySelector('svg[data-map-canvas]')
  if (!panel || !svg) return { missing: true }
  const rect = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom } }
  const svgBox = rect(svg)
  const paths = [...svg.querySelectorAll('path.globe-land,path.globe-coast,path.globe-wire,path.globe-sweep')].map((el) => ({ kind: el.getAttribute('class'), d: el.getAttribute('d') || '' }))
  const labelBoxes = [...svg.querySelectorAll('text.globe-label,text.globe-count')].map((el) => ({ text: el.textContent, ...rect(el) })).filter((el) => el.w > 0)
  const horizontalClipped = labelBoxes.filter((r) => r.x < svgBox.x - 1 || r.right > svgBox.right + 1).map((r) => r.text)
  const lostLabels = labelBoxes.filter((r) => r.right <= svgBox.x || r.x >= svgBox.right || r.y < svgBox.y - 1 || r.bottom > svgBox.bottom + 1).map((r) => r.text)
  const labels = labelBoxes.map((r) => ({ ...r, x: Math.max(r.x, svgBox.x), right: Math.min(r.right, svgBox.right) }))
  const atlasClipsLabels = getComputedStyle(svg.parentElement).overflowX === 'hidden'
  const overlaps = []
  for (let i = 0; i < labels.length; i++) for (let j = i + 1; j < labels.length; j++) {
    const a = labels[i], b = labels[j]
    if (Math.min(a.right, b.right) - Math.max(a.x, b.x) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y) > 1) overlaps.push([a.text, b.text])
  }
  const caption = svg.querySelector('.globe-caption')
  const spin = panel.querySelector('[data-map-control="spin"]')
  const controls = [...panel.querySelectorAll('.globe-toolbar button,.globe-controls input')].map((el) => {
    const box = rect(el)
    const hit = document.elementFromPoint(box.x + box.w / 2, box.y + box.h / 2)
    return { name: el.dataset.mapControl || el.getAttribute('aria-label'), disabled: el.disabled, visible: box.w > 0 && box.h > 0, hittable: hit === el || el.contains(hit), ...box }
  })
  const intersects = (a, b) => Math.min(a.right, b.right) - Math.max(a.x, b.x) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y) > 1
  const pinBoxes = [...svg.querySelectorAll('[data-node]')].map((el) => ({ text: `node:${el.dataset.node}`, ...rect(el) }))
  const ink = [...labels, ...pinBoxes, ...(caption ? [{ text: 'caption', ...rect(caption) }] : [])]
  const controlObscures = controls.filter((control) => control.visible).flatMap((control) => ink.filter((item) => intersects(control, item)).map((item) => `${control.name}:${item.text}`))
  const projection = svg.querySelector('.globe-disk,.globe-map-frame') || svg.querySelector('[data-map-bounds]')
  // 2D 的边界只用于裁切，不再绘制矩形；把 clipPath 的几何映射到屏幕坐标。
  const projectionBox = projection ? (() => {
    const bounds = projection.getBBox(), matrix = svg.getScreenCTM()
    const start = new DOMPoint(bounds.x, bounds.y).matrixTransform(matrix)
    const end = new DOMPoint(bounds.x + bounds.width, bounds.y + bounds.height).matrixTransform(matrix)
    return { x: start.x, y: start.y, w: end.x - start.x, h: end.y - start.y, right: end.x, bottom: end.y }
  })() : null
  const bodyInk = [...(projectionBox ? [projectionBox] : []), ...labels]
  const bodyTop = bodyInk.length ? Math.min(...bodyInk.map((item) => item.y)) : null
  const bodyBottom = bodyInk.length ? Math.max(...bodyInk.map((item) => item.bottom)) : null
  const colorContext = document.createElement('canvas').getContext('2d')
  const color = (value) => {
    if (!colorContext || !value || value === 'none' || value.startsWith('url(')) return null
    colorContext.clearRect(0, 0, 1, 1)
    colorContext.fillStyle = '#000'
    colorContext.fillStyle = value
    colorContext.fillRect(0, 0, 1, 1)
    return [...colorContext.getImageData(0, 0, 1, 1).data]
  }
  const part = (element) => {
    if (!element) return null
    const style = getComputedStyle(element), matrix = element.getScreenCTM(), box = rect(element)
    const scaleX = matrix ? Math.hypot(matrix.a, matrix.b) : 1
    const scaleY = matrix ? Math.hypot(matrix.c, matrix.d) : 1
    const strokeWidth = parseFloat(style.strokeWidth) || 0
    const strokePixels = style.stroke === 'none' ? 0 : strokeWidth * (style.vectorEffect === 'non-scaling-stroke' ? 1 : Math.max(scaleX, scaleY))
    let effectiveOpacity = 1
    for (let parent = element; parent; parent = parent.parentElement) {
      effectiveOpacity *= Number(getComputedStyle(parent).opacity)
      if (parent === svg) break
    }
    const gradientId = style.fill.match(/#([^)'"\s]+)/)?.[1]
    const gradient = gradientId ? document.getElementById(gradientId) : null
    return {
      tag: element.tagName, state: element.dataset.markerState, fill: style.fill, stroke: style.stroke,
      fillColor: color(style.fill), strokeColor: color(style.stroke), strokeWidth: style.strokeWidth, strokePixels,
      opacity: Number(style.opacity), effectiveOpacity, fillOpacity: Number(style.fillOpacity),
      animationName: style.animationName, animationDuration: style.animationDuration, animationPlayState: style.animationPlayState,
      d: element.getAttribute('d'), r: element.getAttribute('r'), ...box,
      outerWidth: box.w + strokePixels, outerHeight: box.h + strokePixels,
      stops: gradient ? [...gradient.querySelectorAll('stop')].map((stop) => ({ color: color(getComputedStyle(stop).stopColor), opacity: Number(getComputedStyle(stop).stopOpacity) })) : [],
    }
  }
  const pins = [...svg.querySelectorAll('.hit[data-node]')].map((el) => {
    const x = Number(el.getAttribute('cx')), y = Number(el.getAttribute('cy'))
    const marker = [...(el.parentElement?.querySelectorAll('.globe-pin') || [])].find((candidate) => {
      if (candidate.hasAttribute('data-marker-x')) return Math.abs(Number(candidate.dataset.markerX) - x) < 0.15 && Math.abs(Number(candidate.dataset.markerY) - y) < 0.15
      const b = candidate.getBBox()
      return Math.abs(b.x + b.width / 2 - x) < 0.15 && Math.abs(b.y + b.height / 2 - y) < 0.15
    })
    const core = el.parentElement?.querySelector('.globe-pin-core')
    const ring = el.parentElement?.querySelector('.globe-pin-ring')
    const halo = el.parentElement?.querySelector('.globe-pin-halo')
    const detail = el.parentElement?.querySelector('.globe-pin-detail')
    return {
      id: Number(el.dataset.node), key: el.dataset.pinKey, online: el.dataset.online, count: Number(el.dataset.count),
      offlineCount: Number(el.dataset.offlineCount), markerState: el.dataset.markerState,
      region: el.dataset.region, x: el.getAttribute('cx'), y: el.getAttribute('cy'), hitBox: rect(el),
      title: el.querySelector('title')?.textContent.trim() || el.getAttribute('aria-label'), hit: el.classList.contains('hit'), ring: !!marker,
      role: el.getAttribute('role'), tabIndex: el.getAttribute('tabindex'), accessibleName: el.getAttribute('aria-label'),
      describedBy: el.getAttribute('aria-describedby'), popup: el.getAttribute('aria-haspopup'), expanded: el.getAttribute('aria-expanded'),
      marker: marker ? { ...part(marker), core: part(core), ring: part(ring), halo: part(halo), detail: part(detail), beacon: !!marker.closest('.globe-beacon') } : null,
    }
  })
  return {
    mode: panel.dataset.mapMode, spin: panel.dataset.mapSpin, spinning: panel.dataset.mapSpinning,
    pulse: panel.dataset.markerPulse,
    spinPressed: spin?.getAttribute('aria-pressed'), spinDisabled: !spin || spin.disabled,
    zoom: Number(panel.querySelector('input[type="range"]')?.value), drag: panel.querySelector('.globe-atlas')?.dataset.drag,
    touchAction: getComputedStyle(panel.querySelector('.globe-atlas')).touchAction,
    paths, caption: caption?.textContent, pins,
    memberLabels: [...svg.querySelectorAll('text.globe-label')].map((el) => ({
      id: Number(el.dataset.labelNode), key: el.dataset.pinKey, end: el.getAttribute('text-anchor') === 'end',
      text: el.textContent, singleLine: el.querySelectorAll('tspan').length <= 1, anchor: Number(el.getAttribute('x')),
      fontSize: parseFloat(getComputedStyle(el).fontSize), lengthAdjusted: el.hasAttribute('textLength') || el.hasAttribute('lengthAdjust'), ...rect(el),
    })),
    memberStems: [...svg.querySelectorAll('path.globe-stem')].map((el) => {
      const d = el.getAttribute('d') || '', origin = d.match(/^M\s*(-?[\d.]+)[,\s]+(-?[\d.]+)/)
      return { id: Number(el.dataset.labelNode), key: el.dataset.pinKey, d, x: origin ? Number(origin[1]) : null, y: origin ? Number(origin[2]) : null }
    }),
    cameraLongitude: svg.hasAttribute('data-camera-longitude') ? Number(svg.dataset.cameraLongitude) : null,
    cameraLatitude: svg.hasAttribute('data-camera-latitude') ? Number(svg.dataset.cameraLatitude) : null,
    cameraView: { w: svg.viewBox.baseVal.width, h: svg.viewBox.baseVal.height, cx: Number(svg.dataset.cameraCx), cy: Number(svg.dataset.cameraCy), r: Number(svg.dataset.cameraR) },
    nameLabels: svg.querySelectorAll('.globe-label').length, countLabels: svg.querySelectorAll('.globe-count').length,
    stems: svg.querySelectorAll('.globe-stem').length, links: svg.querySelectorAll('.globe-link').length,
    selected: !!svg.querySelector('.globe-selected'), markersAboveSelection: !svg.querySelector('.globe-selected') || [...svg.querySelectorAll('.globe-pin')].every((marker) => !!(svg.querySelector('.globe-selected').compareDocumentPosition(marker) & Node.DOCUMENT_POSITION_FOLLOWING)),
    mapFrame: !!svg.querySelector('.globe-map-frame'), globeDisk: !!svg.querySelector('.globe-disk'),
    mapDecorations: svg.querySelectorAll('.globe-map-frame,.globe-ocean,.globe-wire,.globe-sweep,.globe-base,.globe-caption').length,
    rows: [...panel.querySelectorAll('.globe-reg')].map((el) => ({ text: el.querySelector('span')?.textContent.trim(), code: el.querySelector('img')?.getAttribute('src')?.match(/\/([^/]+)\.svg$/)?.[1], count: Number(el.querySelector('b')?.textContent), pressed: el.getAttribute('aria-pressed'), title: el.title, offline: !!el.querySelector('.globe-reg-dot') })),
    cards: [...document.querySelectorAll('[data-slot="card"] h3')].map((el) => el.textContent.trim()),
    dark: document.documentElement.classList.contains('dark'), overflow: document.documentElement.scrollWidth > innerWidth + 1,
    colors: { land: getComputedStyle(svg.querySelector('.globe-land')).fill, coast: getComputedStyle(svg.querySelector('.globe-coast')).stroke },
    horizontalClipped, lostLabels, atlasClipsLabels, overlaps, captionOverlap: caption ? labels.filter((r) => r.bottom > rect(caption).y + 1).map((r) => r.text) : [],
    labels: labels.length, controls, controlObscures, projection: projectionBox,
    bodyTop, bodyBottom, captionBox: caption ? rect(caption) : null,
    viewportWidth: innerWidth, svg: svgBox, viewBox: svg.getAttribute('viewBox'), resizeObserverErrors: window.__mapResizeErrors || [], host: rect(panel.querySelector('.globe-atlas')),
    panel: rect(panel), main: rect(panel.querySelector('.globe-main')), side: rect(panel.querySelector('.globe-side')), toolbar: rect(panel.querySelector('.globe-toolbar')),
    modeGroup: rect(panel.querySelector('.globe-map-controls')), zoomGroup: rect(panel.querySelector('.globe-controls')),
  }
}
async function state(label) {
  const snapshot = await evaluate(inspect)
  if (label) evidence.push({ label, at: Date.now(), ...snapshot })
  return snapshot
}
const geometry = (snapshot) => JSON.stringify({ paths: snapshot.paths, caption: snapshot.caption, pins: snapshot.pins?.map(({ id, x, y }) => ({ id, x, y })) })
async function stable(name, expected = false) {
  await sleep(200)
  const first = await state(name + ':before')
  await sleep(1100)
  const second = await state(name + ':after')
  check(name, first.spinning === String(expected) && second.spinning === String(expected) && (geometry(first) === geometry(second)) !== expected, `actual=${second.spinning}, geometryChanged=${geometry(first) !== geometry(second)}`)
  return second
}
async function zoom(key) {
  const found = await evaluate(() => { const input = document.querySelector('.globe-controls input[type="range"]'); input?.focus(); return !!input })
  if (!found) throw new Error('找不到地图缩放滑条')
  const code = { Home: 36, End: 35, ArrowLeft: 37, ArrowRight: 39 }[key]
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: code })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code })
  await sleep(200)
}
async function resetZoom() {
  await clearPointer()
  const found = await evaluate(() => { const b = document.querySelector('.globe-controls .globe-zoom-reset'); b?.click(); return !!b })
  if (!found) throw new Error('找不到缩放重置按钮')
  await sleep(200)
}
async function mouseDrag(dx, dy = 0) {
  const position = await evaluate(() => {
    const rect = document.querySelector('.globe-atlas').getBoundingClientRect()
    return { x: rect.x + rect.width / 4, y: rect.y + rect.height / 2 }
  })
  await dragFrom(position, dx, dy)
}
async function dragFrom(position, dx, dy = 0, touch = false) {
  const point = (x, y) => [{ x, y, id: 1, radiusX: 2, radiusY: 2, force: 1 }]
  if (touch) await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(position.x, position.y) })
  else {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...position })
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...position, button: 'left', clickCount: 1 })
  }
  for (let i = 1; i <= 6; i++) {
    const x = position.x + dx * i / 6, y = position.y + dy * i / 6
    if (touch) await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(x, y) })
    else await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 })
    await sleep(50)
  }
  if (touch) await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  else await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: position.x + dx, y: position.y + dy, button: 'left', clickCount: 1 })
  await sleep(touch ? 350 : 200)
}
async function touchDrag(dx, dy) {
  const position = await evaluate(() => {
    const r = document.querySelector('.globe-atlas').getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height * 0.7 }
  })
  const point = (x, y) => [{ x, y, id: 1, radiusX: 2, radiusY: 2, force: 1 }]
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(position.x, position.y) })
  for (let i = 1; i <= 8; i++) {
    await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(position.x + dx * i / 8, position.y + dy * i / 8) })
    await sleep(50)
  }
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await sleep(350)
}
async function region(code) {
  for (let step = 0; step < 64; step++) {
    const moved = await evaluate(() => {
      const button = document.querySelector('button[aria-label="上一页地区"]')
      if (!button || button.disabled) return false
      button.click()
      return true
    })
    if (!moved) break
    await sleep(50)
  }
  for (let step = 0; step < 64; step++) {
    const found = await evaluate((code) => {
      const button = [...document.querySelectorAll('.globe-reg')].find((el) => el.dataset.regionCode === code)
      button?.click()
      return !!button
    }, code)
    if (found) { await sleep(250); return }
    const moved = await evaluate(() => {
      const button = document.querySelector('button[aria-label="下一页地区"]')
      if (!button || button.disabled) return false
      button.click()
      return true
    })
    if (!moved) break
    await sleep(50)
  }
  throw new Error(`找不到地区行：${code}`)
}
async function allRegions() {
  await evaluate(() => document.querySelector('[aria-label="清除地区筛选"]')?.click())
  await sleep(200)
}
async function screenshot(name) {
  const result = await send('Page.captureScreenshot', { format: 'png' })
  if (result.data) writeFileSync(join(OUT, `${name}.png`), Buffer.from(result.data, 'base64'))
}
async function clearPointer() {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 })
  // Radix 的可悬停 Tooltip 在 leave 后建立过渡区域；再移到区域外，模拟连续鼠标移动。
  await sleep(80)
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: await evaluate(() => innerWidth - 2), y: 2 })
  await evaluate(() => { if (document.activeElement?.closest('svg[data-map-canvas]')) document.activeElement.blur() })
  await sleep(250)
}
async function keyPress(key) {
  const code = { Enter: 'Enter', ' ': 'Space', Escape: 'Escape', Tab: 'Tab' }[key]
  const windowsVirtualKeyCode = { Enter: 13, ' ': 32, Escape: 27, Tab: 9 }[key]
  const text = key === 'Enter' ? '\r' : key === ' ' ? ' ' : undefined
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode, text, unmodifiedText: text })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode })
  await sleep(200)
}
async function clickAt(target, touch = false) {
  if (touch) {
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: target.x, y: target.y, id: 1, radiusX: 2, radiusY: 2, force: 1 }] })
    await sleep(80)
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  } else {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: target.x, y: target.y })
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: target.x, y: target.y, button: 'left', clickCount: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: target.x, y: target.y, button: 'left', clickCount: 1 })
  }
  await sleep(touch ? 350 : 200)
}
async function pinTarget(preferred = 4, exact = false) {
  const target = await evaluate((preferred, exact) => {
    const hits = [...document.querySelectorAll('svg[data-map-canvas] .hit[data-node]')]
    hits.sort((a, b) => Number(b.dataset.node === String(preferred)) - Number(a.dataset.node === String(preferred)))
    for (const hit of hits) {
      if (exact && hit.dataset.node !== String(preferred)) continue
      const r = hit.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2
      if (document.elementFromPoint(x, y)?.closest('.hit[data-node]') !== hit) continue
      return { id: Number(hit.dataset.node), count: Number(hit.dataset.count), offlineCount: Number(hit.dataset.offlineCount), title: hit.querySelector('title')?.textContent.trim() || hit.getAttribute('aria-label'), x, y }
    }
    return null
  }, preferred, exact)
  if (!target) throw new Error(`找不到可实际命中的节点：${preferred}${exact ? '（精确）' : ''}`)
  return target
}
const expectedMembers = (target) => {
  const ids = fixtureGroups.find((group) => group.includes(target.id)) || [target.id]
  return nodes.filter((node) => ids.includes(node.id))
}
function inspectNodeUi(selectors) {
  const rect = (element) => { const r = element.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom } }
  const read = (selector, memberSelector, idAttribute) => {
    const element = document.querySelector(selector)
    if (!element) return null
    const box = rect(element), style = getComputedStyle(element)
    return {
      ...box, visible: box.w > 0 && box.h > 0 && style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0,
      role: element.getAttribute('role') || element.querySelector('[role="tooltip"]')?.getAttribute('role'), text: element.textContent,
      accessibleName: element.getAttribute('aria-label'),
      modal: element.getAttribute('aria-modal'), labelledBy: element.getAttribute('aria-labelledby'),
      members: [...element.querySelectorAll(memberSelector)].map((member) => {
        const r = rect(member), hit = document.elementFromPoint(r.x + r.w / 2, r.y + r.h / 2)
        return { id: Number(member.getAttribute(idAttribute)), name: member.querySelector(selectors.name)?.textContent, online: member.getAttribute(selectors.onlineAttribute), text: member.textContent, hittable: hit === member || member.contains(hit), ...r }
      }),
      injected: !!element.querySelector('img[src="x"],svg[onload],script'),
    }
  }
  const dialog = document.querySelector(selectors.dialog), overlay = document.querySelector(selectors.overlay)
  return {
    tooltip: read(selectors.tooltip, selectors.tooltipMember, selectors.tooltipIdAttribute), dialog: read(selectors.dialog, selectors.option, selectors.idAttribute),
    dialogFocused: !!dialog?.contains(document.activeElement), backgroundHidden: !!document.querySelector('main')?.closest('[aria-hidden="true"]'), overlayEvents: overlay ? getComputedStyle(overlay).pointerEvents : null,
    focused: { tag: document.activeElement?.tagName, node: document.activeElement?.getAttribute('data-node'), option: document.activeElement?.getAttribute('data-map-node-option') },
    path: location.pathname, scrollY, innerWidth, innerHeight, xss: window.__mapXss ?? null,
  }
}
async function nodeUi(label) {
  const snapshot = await evaluate(inspectNodeUi, NODE_UI)
  if (label) evidence.push({ label, at: Date.now(), nodeUi: snapshot })
  return snapshot
}
function memberChecks(tag, list, expected) {
  check(`${tag}：全部成员名称和真实在线状态准确`, list && list.length === expected.length && expected.every((node) => list.some((member) => member.id === node.id && member.name === node.name && member.online === (node.online ? '1' : '0') && member.text.includes(node.online ? '在线' : '离线'))), list?.map((member) => `${member.id}:${member.online}:${member.name}`).join(' | '))
}
function uiBoundsChecks(tag, ui, kind) {
  const box = ui[kind]
  check(`${tag}：${kind === 'dialog' ? '选择框' : '悬停内容'}实际可见且完整位于屏幕内`, box?.visible && box.x >= -1 && box.right <= ui.innerWidth + 1 && box.y >= -1 && box.bottom <= ui.innerHeight + 1, box ? `${box.x.toFixed(1)},${box.y.toFixed(1)} ${box.w.toFixed(1)}×${box.h.toFixed(1)}` : 'missing UI')
  check(`${tag}：名称中的HTML作为文本显示`, box && !box.injected && ui.xss === null)
}
async function actualTarget(selector) {
  const target = await evaluate((selector) => {
    const element = document.querySelector(selector)
    if (!element) return null
    element.scrollIntoView({ block: 'nearest' })
    const r = element.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2
    const hit = document.elementFromPoint(x, y)
    return hit === element || element.contains(hit) ? { x, y } : null
  }, selector)
  if (!target) throw new Error(`元素不可实际命中：${selector}`)
  return target
}
function dockChecks(tag, snapshot) {
  const { main, toolbar, modeGroup, zoomGroup, host } = snapshot
  const controls = snapshot.controls.filter((r) => r.visible)
  const within = (box, parent) => box.x >= parent.x - 1 && box.right <= parent.right + 1 && box.y >= parent.y - 1 && box.bottom <= parent.bottom + 1
  const overlap = (a, b) => Math.min(a.right, b.right) - Math.max(a.x, b.x) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y) > 1
  check(`${tag}：显示组左下、缩放组右下，底行不占画布`, modeGroup.x - main.x >= -1 && modeGroup.x - main.x <= 20 && main.right - zoomGroup.right >= -1 && main.right - zoomGroup.right <= 20 && main.bottom - toolbar.bottom <= 1 && host.bottom <= toolbar.y + 1 && within(modeGroup, toolbar) && within(zoomGroup, toolbar), `atlasBottom=${host.bottom.toFixed(1)}, dockTop=${toolbar.y.toFixed(1)}, groupGap=${(zoomGroup.x - modeGroup.right).toFixed(1)}`)
  check(`${tag}：两组同底行且互不重叠`, Math.abs(modeGroup.bottom - zoomGroup.bottom) <= 1 && !overlap(modeGroup, zoomGroup), `bottomDifference=${(modeGroup.bottom - zoomGroup.bottom).toFixed(1)}`)
  const hidden = snapshot.controls.filter((r) => !r.visible).map((r) => r.name).sort()
  const expectedHidden = snapshot.viewportWidth < 360 ? ['放大地球', '缩小地球'].sort() : []
  check(`${tag}：可见控件完整且启用项实际命中，无互相遮挡`, JSON.stringify(hidden) === JSON.stringify(expectedHidden) && controls.length === 8 - expectedHidden.length && controls.every((r) => (r.disabled || r.hittable) && r.w >= (snapshot.viewportWidth < 1200 ? 31 : 24) && r.h >= (snapshot.viewportWidth < 1200 ? 39 : 20) && within(r, toolbar)) && controls.every((a, i) => controls.slice(i + 1).every((b) => !overlap(a, b))), controls.filter((r) => (!r.disabled && !r.hittable) || !within(r, toolbar)).map((r) => r.name).join(' | '))
  check(`${tag}：控件不遮节点、名称与地图底注`, snapshot.controlObscures.length === 0, snapshot.controlObscures.slice(0, 4).join(' | '))
}
function growthChecks(tag, snapshot, width, selectedMode) {
  const previous = baseline.get(`${selectedMode}-${width}`)
  const oldHeight = previous?.host.h ?? 320
  diagnostics.push({ label: tag, mode: selectedMode, host: snapshot.host, projection: snapshot.projection, baselineHost: previous?.host, baselineProjection: previous?.projection, widthRatio: previous?.projection && snapshot.projection ? snapshot.projection.w / previous.projection.w : null })
  if (width > 720) check(`${tag}：画布空间不缩小`, snapshot.host.h >= oldHeight - 0.5, `${oldHeight.toFixed(1)}→${snapshot.host.h.toFixed(1)}px`)
  if (!previous) return
  const before = previous.projection
  const after = snapshot.projection
  check(`${tag}：实际地图尺寸不缩小`, before && after && after.w >= before.w - 0.5 && after.h >= before.h - 0.5, before && after ? `${before.w.toFixed(1)}×${before.h.toFixed(1)}→${after.w.toFixed(1)}×${after.h.toFixed(1)}px` : 'missing rendered projection')
}
function mobileWhitespaceChecks(tag, previous, snapshot) {
  const gaps = (item) => ({
    top: item.bodyTop - item.host.y,
    beforeCaption: item.captionBox ? item.captionBox.y - item.bodyBottom : 0,
    afterCaption: item.toolbar.y - (item.captionBox?.bottom ?? item.bodyBottom),
  })
  const measurable = [previous, snapshot].every((item) => item.projection && Number.isFinite(item.bodyTop) && Number.isFinite(item.bodyBottom))
  check(`${tag}：上下留白比较确实量到地图、标签与底部控件`, measurable)
  if (!measurable) return
  const before = gaps(previous), after = gaps(snapshot)
  diagnostics.push({ label: tag, baselineHost: previous.host, host: snapshot.host, baselineGaps: before, gaps: after, baselineProjection: previous.projection, projection: snapshot.projection })
  check(`${tag}：压缩画布留白而不挤小地图`, snapshot.host.h <= previous.host.h - 10 && snapshot.projection.w >= previous.projection.w - 1 && snapshot.projection.h >= previous.projection.h - 1, `${previous.host.h.toFixed(1)}→${snapshot.host.h.toFixed(1)}px；地图 ${previous.projection.w.toFixed(1)}×${previous.projection.h.toFixed(1)}→${snapshot.projection.w.toFixed(1)}×${snapshot.projection.h.toFixed(1)}px`)
  if (snapshot.mode === '2d') check(`${tag}：2D取消底注后上下居中且图形未被裁`, after.top >= -1 && Math.abs(after.top - after.afterCaption) <= 1, `top=${after.top.toFixed(1)}, bottom=${after.afterCaption.toFixed(1)}px`)
  else check(`${tag}：地图上方空白减少且图形未被裁`, after.top >= -1 && after.top <= before.top - 4, `${before.top.toFixed(1)}→${after.top.toFixed(1)}px`)
  const bottomBefore = before.beforeCaption + before.afterCaption
  const bottomAfter = after.beforeCaption + after.afterCaption
  check(`${tag}：地图到说明及底角控件的空白减少`, after.beforeCaption >= -1 && after.afterCaption >= -1 && bottomAfter <= bottomBefore - 4, `${bottomBefore.toFixed(1)}→${bottomAfter.toFixed(1)}px`)
}
function renderingChecks(tag, snapshot) {
  check(`${tag}：没有节点间装饰性路径`, snapshot.links === 0, `globe-link=${snapshot.links}`)
  check(`${tag}：画布与模式对应的地点标签和引线一致`, snapshot.countLabels === 0 && (snapshot.mode === '2d' || snapshot.viewportWidth <= 720
    ? snapshot.nameLabels === 0 && snapshot.stems === 0
    : snapshot.nameLabels === snapshot.stems && snapshot.nameLabels > 0
      && snapshot.nameLabels === snapshot.pins.length
      && snapshot.memberLabels.every((label) => snapshot.pins.some((pin) => {
        const code = pin.region.slice(0, 2), text = label.text.replace(/\s/gu, '')
        return label.key === pin.key && label.singleLine && (label.end ? text.endsWith(`·${code}`) : text.startsWith(`${code}·`))
          && snapshot.memberStems.some((stem) => stem.key === pin.key && Math.abs(stem.x - pin.x) <= 0.15 && Math.abs(stem.y - pin.y) <= 0.15)
      }))))
  check(`${tag}：节点圈、命中区域与名称状态说明保留`, snapshot.pins.length > 0 && snapshot.pins.every((p) => p.hit && p.ring && p.title && p.count > 0), `pins=${snapshot.pins.length}`)
  markerChecks(tag, snapshot)
  if (snapshot.mode === '2d') {
    const { host, projection } = snapshot
    const worldWidth = Math.min(host.w - 2 * MAP_INSET, 2 * (host.h - 2 * MAP_INSET))
    const worldHeight = worldWidth / 2
    const expectedX = host.x + (host.w - worldWidth) / 2
    const expectedY = host.y + (host.h - worldHeight) / 2
    check(`${tag}：2D只保留大陆和信标，没有网格、边框、底色及底注`, snapshot.mapDecorations === 0 && !snapshot.globeDisk)
    check(`${tag}：完整世界用满可用区并上下居中`, projection && Math.abs(projection.w - worldWidth) <= 2 && Math.abs(projection.h - worldHeight) <= 2 && Math.abs(projection.x - expectedX) <= 2 && Math.abs(projection.y - expectedY) <= 2, projection ? `map=${projection.w.toFixed(1)}×${projection.h.toFixed(1)}, usable=${worldWidth.toFixed(1)}×${worldHeight.toFixed(1)}` : 'missing map bounds')
  }
}
function markerChecks(tag, snapshot) {
  const expectedState = (p) => p.offlineCount === 0 ? 'online' : p.offlineCount === p.count ? 'offline' : 'mixed'
  const green = (rgba) => rgba?.[1] > rgba[0] + 12 && rgba[1] > rgba[2] + 4
  const red = (rgba) => rgba?.[0] > rgba[1] + 20 && rgba[0] > rgba[2] + 20
  const close = (value, expected) => Number.isFinite(value) && Math.abs(value - expected) <= 0.2
  const scale = snapshot.zoom / 100
  check(`${tag}：信标结构与真实在线计数一致`, snapshot.pins.length > 0 && snapshot.pins.every((p) => Number.isInteger(p.offlineCount) && p.offlineCount >= 0 && p.offlineCount <= p.count && p.markerState === expectedState(p) && p.marker?.state === expectedState(p) && p.online === String(p.offlineCount === 0 ? 1 : 0) && p.marker.tag === 'circle' && p.marker.beacon && p.marker.ring?.tag === 'circle' && p.marker.halo?.tag === 'circle' && (p.markerState !== 'mixed' || p.marker.core?.tag === 'circle')), snapshot.pins.map((p) => `${p.id}:${p.markerState}/${p.offlineCount}/${p.count}`).join(' | '))
  check(`${tag}：核心、外圈含描边与光晕按当前${snapshot.zoom}%同比缩放`, snapshot.pins.every((p) => close(p.marker?.w, 6.4 * scale) && close(p.marker?.h, 6.4 * scale) && close(p.marker?.ring?.outerWidth, 11.52 * scale) && close(p.marker?.ring?.outerHeight, 11.52 * scale) && close(p.marker?.halo?.w, 15.04 * scale) && close(p.marker?.halo?.h, 15.04 * scale)), snapshot.pins.map((p) => `${p.id}:${p.marker?.w?.toFixed(2)}/${p.marker?.ring?.outerWidth?.toFixed(2)}/${p.marker?.halo?.w?.toFixed(2)}px`).join(' | '))
  check(`${tag}：透明命中区域随倍率缩放，保持100%直径18px基准`, snapshot.pins.every((p) => close(p.hitBox.w, 18 * scale) && close(p.hitBox.h, 18 * scale)), snapshot.pins.map((p) => `${p.id}:${p.hitBox.w.toFixed(2)}×${p.hitBox.h.toFixed(2)}`).join(' | '))
  check(`${tag}：可见核心与原透明命中圆中心一致`, snapshot.pins.every((p) => p.marker && Math.abs(p.marker.x + p.marker.w / 2 - p.hitBox.x - p.hitBox.w / 2) <= 0.2 && Math.abs(p.marker.y + p.marker.h / 2 - p.hitBox.y - p.hitBox.h / 2) <= 0.2))
  check(`${tag}：核心常亮无黑描边，外圈描边与倍率同步`, snapshot.pins.every((p) => p.marker?.stroke === 'none' && p.marker.opacity === 1 && p.marker.effectiveOpacity === 1 && p.marker.fillOpacity === 1 && p.marker.animationName === 'none' && Math.abs(p.marker.ring?.strokePixels - 0.64 * scale) <= 0.05 && (p.markerState === 'online' ? green(p.marker.ring?.strokeColor) : red(p.marker.ring?.strokeColor))))
  check(`${tag}：在线绿芯、离线红芯短横线、部分离线绿芯红圈`, snapshot.pins.every((p) => p.markerState === 'offline' ? red(p.marker?.fillColor) && p.marker.detail?.tag === 'path' && p.marker.detail.d?.length > 5 && p.marker.detail.w > 1 && p.marker.detail.h <= 0.2 : green(p.marker?.fillColor) && !p.marker.detail && (p.markerState !== 'mixed' || red(p.marker.ring?.strokeColor))))
  check(`${tag}：光晕渐隐且非在线状态没有呼吸动画`, snapshot.pins.every((p) => p.marker?.halo?.stops.length >= 3 && p.marker.halo.stops.at(-1).opacity === 0 && (p.markerState === 'online' ? green(p.marker.halo.stops[0].color) : red(p.marker.halo.stops[0].color) && p.marker.halo.animationName === 'none')))
  check(`${tag}：title说明真实在线/离线状态与台数`, snapshot.pins.every((p) => p.count > 1 ? new RegExp(`在线\\s*${p.count - p.offlineCount}\\s*台`).test(p.title) && new RegExp(`离线\\s*${p.offlineCount}\\s*台`).test(p.title) : p.title?.includes(p.offlineCount ? '离线' : '在线') && p.offlineCount === Number(!nodes.find((node) => node.id === p.id)?.online)))
  const online = snapshot.pins.find((p) => p.markerState === 'online')?.marker
  const offline = snapshot.pins.find((p) => p.markerState === 'offline')?.marker
  if (online && offline) check(`${tag}：在线与离线有颜色和短横线双重区别`, online.fill !== offline.fill && !online.detail && !!offline.detail, `${online.fill} ↔ ${offline.fill}`)
  if (snapshot.selected) check(`${tag}：选中地区不会盖住节点状态图形`, snapshot.markersAboveSelection)
}

async function beaconMotionChecks(tag, active) {
  await clearPointer()
  await evaluate(() => { window.__mapBeaconNodes = new Map([...document.querySelectorAll('svg[data-map-canvas] .hit')].map((hit) => [Number(hit.dataset.node), hit.parentElement.querySelector('.globe-pin-halo')])) })
  const samples = [await state(`${tag}:pulse-0`)]
  for (let i = 1; i <= 4; i++) { await sleep(300); samples.push(await state(`${tag}:pulse-${i}`)) }
  const common = samples[0].pins.filter((pin) => samples.every((sample) => sample.pins.some((candidate) => candidate.id === pin.id && candidate.markerState === pin.markerState)))
  const series = (pin) => samples.map((sample) => sample.pins.find((candidate) => candidate.id === pin.id).marker)
  const spread = (values) => Math.max(...values) - Math.min(...values)
  const online = common.filter((pin) => pin.markerState === 'online')
  const steady = common.filter((pin) => pin.markerState !== 'online')
  check(`${tag}：呼吸总门控符合实际状态`, samples.every((sample) => sample.pulse === String(active)), samples.map((sample) => sample.pulse).join(' / '))
  check(`${tag}：所有核心始终常亮，呼吸不改核心和外圈`, common.length > 0 && common.every((pin) => series(pin).every((marker) => marker?.opacity === 1 && marker.effectiveOpacity === 1 && marker.fillOpacity === 1) && spread(series(pin).map((marker) => marker.ring.effectiveOpacity)) <= 0.001))
  check(`${tag}：在线光晕${active ? '实际轻微呼吸' : '实际静止'}`, online.length > 0 && online.every((pin) => {
    const halos = series(pin).map((marker) => marker.halo)
    const delta = spread(halos.map((halo) => halo?.effectiveOpacity))
    return active ? delta > 0.025 && halos.every((halo) => halo.animationName !== 'none' && halo.animationPlayState === 'running' && halo.opacity >= 0.35 && halo.opacity <= 0.8) : delta <= 0.001 && halos.every((halo) => halo.animationName === 'none' || halo.animationPlayState === 'paused')
  }), online.map((pin) => `${pin.id}:${spread(series(pin).map((marker) => marker.halo?.effectiveOpacity)).toFixed(3)}`).join(' | '))
  if (steady.length) check(`${tag}：离线和部分离线光晕不呼吸`, steady.every((pin) => spread(series(pin).map((marker) => marker.halo?.effectiveOpacity)) <= 0.001 && series(pin).every((marker) => marker.halo.animationName === 'none')))
  check(`${tag}：跨重画保留光晕DOM，呼吸不会每帧重启`, await evaluate((ids) => ids.every((id) => window.__mapBeaconNodes.get(id) === document.querySelector(`svg[data-map-canvas] .hit[data-node="${id}"]`)?.parentElement.querySelector('.globe-pin-halo')), common.map((pin) => pin.id)))
}

async function beaconGateChecks() {
  await viewport(1440, 1000)
  await media(false)
  await preferences('2d', '0')
  for (const selectedMode of ['2d', '3d']) {
    await mode(selectedMode)
    await resetZoom()
    await evaluate(() => scrollTo(0, 0))
    await waitFor(() => document.querySelector('.globe-panel')?.dataset.markerPulse === 'true')
    check(`${selectedMode}：呼吸独立于旋转暂停`, (await state()).spinning === 'false')
    await beaconMotionChecks(`${selectedMode}/旋转暂停仍呼吸`, true)
    await media(false, true)
    await waitFor(() => document.querySelector('.globe-panel')?.dataset.markerPulse === 'false')
    await beaconMotionChecks(`${selectedMode}/reduce-motion`, false)
    await media(false)
    await waitFor(() => document.querySelector('.globe-panel')?.dataset.markerPulse === 'true')
    await evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')) })
    await waitFor(() => document.querySelector('.globe-panel')?.dataset.markerPulse === 'false')
    await beaconMotionChecks(`${selectedMode}/后台`, false)
    await evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }); document.dispatchEvent(new Event('visibilitychange')) })
    await waitFor(() => document.querySelector('.globe-panel')?.dataset.markerPulse === 'true')
    await evaluate(() => { const space = document.createElement('div'); space.style.height = '2500px'; document.body.append(space); scrollTo(0, document.documentElement.scrollHeight) })
    await waitFor(() => document.querySelector('.globe-panel')?.dataset.markerPulse === 'false')
    await beaconMotionChecks(`${selectedMode}/离屏`, false)
    await evaluate(() => scrollTo(0, 0))
    await waitFor(() => document.querySelector('.globe-panel')?.dataset.markerPulse === 'true')
    await beaconMotionChecks(`${selectedMode}/门控恢复`, true)
  }
}
async function physicalControl(key) {
  const target = await evaluate((key) => {
    const button = key.startsWith('mode-') || key === 'spin' ? document.querySelector(`[data-map-control="${key}"]`) : document.querySelector(`.globe-controls button[aria-label="${key}"]`)
    if (!button || button.disabled) return null
    const r = button.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  }, key)
  if (!target) throw new Error(`找不到实际可点击的控件：${key}`)
  await clickAt(target)
}
async function hoverNode(tag, preferred = 4, exact = false) {
  await clearPointer()
  const before = await state(`${tag}:hover-before`)
  const target = await pinTarget(preferred, exact)
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: target.x, y: target.y })
  await waitFor((selector) => !!document.querySelector(selector)?.getBoundingClientRect().width, NODE_UI.tooltip)
  await sleep(250)
  const hovered = await state(`${tag}:hover-active`)
  const ui = await nodeUi(`${tag}:tooltip`)
  const node = nodes.find((n) => n.id === target.id)
  check(`${tag}：真实悬停命中节点并有完整无障碍名称`, node && (target.count > 1 ? target.title?.includes(`×${target.count}`) && new RegExp(`在线\\s*${target.count - target.offlineCount}\\s*台`).test(target.title) && new RegExp(`离线\\s*${target.offlineCount}\\s*台`).test(target.title) : target.title?.includes(node.name)) && await evaluate((id) => document.querySelector(`svg[data-map-canvas] [data-node="${id}"]`)?.matches(':hover'), target.id), `${target.id}:${target.title}`)
  const beforePin = before.pins.find((pin) => pin.id === target.id), activePin = hovered.pins.find((pin) => pin.id === target.id)
  check(`${tag}：只有当前信标实际放大约1.25倍`, beforePin && activePin && Math.abs(activePin.marker.w / beforePin.marker.w - 1.25) <= 0.04 && hovered.pins.filter((pin) => pin.id !== target.id).every((pin) => Math.abs(pin.marker.w - before.pins.find((old) => old.id === pin.id)?.marker.w) <= 0.2), `core ${beforePin?.marker?.w.toFixed(2)}→${activePin?.marker?.w.toFixed(2)}px`)
  check(`${tag}：悬停只放大可见信标，不改变透明命中区域`, beforePin && activePin && Math.abs(activePin.hitBox.w - beforePin.hitBox.w) <= 0.2 && Math.abs(activePin.hitBox.h - beforePin.hitBox.h) <= 0.2)
  check(`${tag}：悬停内容有tooltip语义且不会导航`, ui.tooltip?.role === 'tooltip' && ui.path === '/' && await evaluate((id) => {
    const trigger = document.querySelector(`svg[data-map-canvas] .hit[data-node="${id}"]`)
    return trigger?.getAttribute('aria-describedby')?.split(' ').some((descriptionId) => document.getElementById(descriptionId)?.getAttribute('role') === 'tooltip')
  }, target.id))
  memberChecks(`${tag}/tooltip`, ui.tooltip?.members, expectedMembers(target))
  check(`${tag}：Tooltip只显示节点、状态与计数，不含操作提示`, ui.tooltip && !/(点击|请选择|选择要|查看详情|click|tap|press|select a node)/i.test(`${ui.tooltip.text} ${ui.tooltip.accessibleName || ''}`), ui.tooltip?.text)
  uiBoundsChecks(tag, ui, 'tooltip')
  await screenshot(`hover-${tag.replaceAll('/', '-')}`)
  await clearPointer()
  const restored = await state(`${tag}:hover-restored`)
  check(`${tag}：离开恢复信标大小并移除悬停内容`, !(await nodeUi()).tooltip?.visible && restored.pins.every((pin) => Math.abs(pin.marker.w - before.pins.find((old) => old.id === pin.id)?.marker.w) <= 0.2))
  return target
}
async function openNodeAndReturn(tag, target, selectedMode) {
  const node = nodes.find((n) => n.id === target.id)
  if (target.count > 1) {
    await openChoice(`${tag}/同地点选择`, target.id)
    await chooseMember(tag, target.id)
  } else await clickAt(target)
  await waitFor((id, name) => location.pathname === `/node/${id}` && document.querySelector('h2')?.textContent === name, target.id, node.name)
  check(`${tag}：无侧边名称后真实点针仍打开正确节点`, await evaluate(() => !!document.querySelector('main')))
  await evaluate(() => [...document.querySelectorAll('header button')].find((b) => b.textContent.trim() === '地图控件验收')?.click())
  await ready()
  await waitFor((count) => document.querySelectorAll('[data-slot="card"] h3').length === count, nodes.length)
  check(`${tag}：详情返回保留地图模式与全部节点`, (await state()).mode === selectedMode)
  await evaluate(() => scrollTo(0, 0))
}
async function returnHome(selectedMode) {
  await evaluate(() => [...document.querySelectorAll('header button')].find((button) => button.textContent.trim() === '地图控件验收')?.click())
  await ready()
  await waitFor((count) => document.querySelectorAll('[data-slot="card"] h3').length === count, nodes.length)
  await evaluate(() => scrollTo(0, 0))
  await clearPointer()
  check(`${selectedMode}：返回首页保持地图模式`, (await state()).mode === selectedMode)
}
async function focusPin(id) {
  const focused = await evaluate((id) => {
    const pin = document.querySelector(`svg[data-map-canvas] .hit[data-node="${id}"]`)
    pin?.focus({ preventScroll: true })
    return pin && document.activeElement === pin && pin.getAttribute('role') === 'button' && pin.tabIndex === 0 && !pin.closest('svg').hasAttribute('aria-hidden')
  }, id)
  check(`节点${id}：地图针有可聚焦按钮语义且SVG未隐藏`, focused)
  if (!focused) throw new Error(`节点不可通过键盘聚焦：${id}`)
}
async function openChoice(tag, id = 401, activation = 'mouse') {
  await clearPointer()
  const target = await pinTarget(id, true)
  if (target.count < 2) throw new Error(`选择夹具必须聚合：${id}`)
  if (activation === 'Enter' || activation === ' ') {
    await focusPin(id)
    await keyPress(activation)
  } else if (activation === 'AT') {
    await evaluate((id) => document.querySelector(`svg[data-map-canvas] .hit[data-node="${id}"]`).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 })), id)
    await sleep(200)
  } else await clickAt(target, activation === 'touch')
  await waitFor((selector) => !!document.querySelector(selector), NODE_UI.dialog)
  const ui = await nodeUi(`${tag}:dialog`)
  check(`${tag}：聚合激活先打开选择框，未自动进入第一台`, ui.path === '/' && ui.dialog?.role === 'dialog' && ui.dialog.labelledBy && !target.title.includes('第一台'))
  check(`${tag}：模态选择框接管焦点且后台不可交互`, ui.dialogFocused && ui.backgroundHidden && ui.overlayEvents !== 'none', JSON.stringify({ focused: ui.focused, dialogFocused: ui.dialogFocused, backgroundHidden: ui.backgroundHidden, overlayEvents: ui.overlayEvents }))
  memberChecks(`${tag}/选择框`, ui.dialog?.members, expectedMembers(target))
  uiBoundsChecks(tag, ui, 'dialog')
  return target
}
async function dismissChoice(tag, mechanism, pinId = 401) {
  if (mechanism === 'Escape') await keyPress('Escape')
  else if (mechanism === 'close') await clickAt(await actualTarget(NODE_UI.close))
  else {
    const outside = await evaluate((selector) => {
      const overlay = document.querySelector(selector)
      for (const [x, y] of [[2, 2], [innerWidth - 2, 2], [2, innerHeight - 2]]) {
        const hit = document.elementFromPoint(x, y)
        if (overlay && (hit === overlay || overlay.contains(hit))) return { x, y }
      }
      return null
    }, NODE_UI.overlay)
    if (!outside) throw new Error('没有可实际点击的选择框外侧遮罩')
    await clickAt(outside)
  }
  await waitFor((selector) => !document.querySelector(selector), NODE_UI.dialog)
  const ui = await nodeUi(`${tag}:dismissed`)
  check(`${tag}：${mechanism}关闭选择框且不导航`, !ui.dialog && ui.path === '/')
  check(`${tag}：关闭后焦点返回原地图针`, await evaluate((id) => document.activeElement === document.querySelector(`svg[data-map-canvas] .hit[data-node="${id}"]`), pinId))
  await clearPointer()
}
const optionSelector = (id) => `${NODE_UI.option.slice(0, -1)}="${id}"]`
async function chooseMember(tag, id, activation = 'mouse') {
  const node = nodes.find((candidate) => candidate.id === id)
  if (!node) throw new Error(`选择的节点不在当前夹具：${id}`)
  const selector = optionSelector(id)
  const target = await actualTarget(selector)
  if (activation === 'Enter' || activation === ' ') {
    await evaluate((selector) => document.querySelector(selector).focus({ preventScroll: true }), selector)
    await keyPress(activation)
  } else await clickAt(target, activation === 'touch')
  await waitFor((id, name) => location.pathname === `/node/${id}` && document.querySelector('h2')?.textContent === name, id, node.name)
  check(`${tag}：选择${node.online ? '非首在线' : '离线'}成员打开准确详情`, await evaluate((id) => location.pathname === `/node/${id}` && !!document.querySelector('main'), id), `${id}:${node.name}`)
}
async function fullscreenChecks() {
  const button = '[data-map-control="fullscreen"]'
  const cameraState = () => evaluate(() => {
    const svg = document.querySelector('[data-map-canvas]')
    return [svg.dataset.cameraLongitude, svg.dataset.cameraLatitude, document.querySelector('.globe-controls input').value, scrollY].join()
  })
  for (const width of [1280,390,360,320]) {
    const mobile = width < 500
    await viewport(width, 844)
    await media(width === 1280 || width === 320, width === 320)
    await preferences('3d','0')
    await evaluate(() => document.querySelector('.globe-panel').scrollIntoView({block:'center'}))
    await sleep(180)
    dockChecks('首页 '+width, await state())
    const entry = await actualTarget(button)
    const before = await cameraState()
    await clickAt(entry, mobile)
    await sleep(250)
    const fits = await evaluate(() => {
      const panel = document.querySelector('.globe-fullscreen')
      const box = panel?.getBoundingClientRect()
      const svg = panel?.querySelector('svg[data-map-canvas]')
      return box && box.width === innerWidth && box.height === innerHeight && svg.viewBox.baseVal.height > innerHeight - 65 &&
        svg.viewBox.baseVal.width === innerWidth && panel.scrollWidth <= innerWidth &&
        !!panel.querySelector('.globe-label') === (innerWidth > 720) && document.activeElement.getAttribute('aria-label') === '退出全屏'
    })
    check(width+' 全屏画布、标签、焦点及视角', fits && before === await cameraState(),before+' -> '+await cameraState())
    await screenshot('full-'+width)
    if (!mobile) {
      await clickAt(await pinTarget(1,true))
      await waitFor(() => !!document.querySelector('[data-map-node-dialog]'))
      await keyPress('Escape')
      check('Esc 先关闭同城选择',await evaluate(()=>!document.querySelector('[data-map-node-dialog]') && !!document.querySelector('.globe-fullscreen')))
    }
    await dragFrom({x:width/3,y:320},38,52,mobile)
    const moved = await cameraState()
    check(width+' 全屏可双轴拖动，页面不滚动',moved.split(',')[0]!==before.split(',')[0] && moved.split(',')[1]!==before.split(',')[1] && moved.split(',')[3]===before.split(',')[3])
    await clickAt(await actualTarget('[data-map-control="mode-2d"]'),mobile)
    await send('Input.dispatchMouseEvent',{type:'mouseWheel',x:width/2,y:350,deltaX:0,deltaY:-80})
    await sleep(240)
    const flat = await cameraState()
    check(width+' 全屏平面地图切换与滚轮缩放',flat.split(',')[2]==='105' && await evaluate(()=>!!document.querySelector('.globe-fullscreen .hit') && !document.querySelector('.globe-label')))
    if (mobile) await clickAt(await actualTarget(button),true)
    else await keyPress('Escape')
    await sleep(300)
    check(width+' 退出保留模式、缩放和位置，焦点回到入口',flat===await cameraState() && await evaluate(()=>!document.querySelector('.globe-fullscreen') && document.activeElement.getAttribute('aria-label')==='全屏地图' && document.querySelector('.globe-panel').dataset.mapMode==='2d'),flat+' -> '+await cameraState())
  }
  await media(false)
}


async function nodeLinkChecks() {
  const original = nodes
  const click = async (selector, touch = false) => clickAt(await actualTarget(selector), touch)
  const flag = (id) => '[data-locate-node="' + id + '"]'
  const list = () => evaluate(() => [...document.querySelectorAll('[data-list-node]')].map((el) => el.dataset.listNode).join())
  const verify = async (name, id, pinId = id) => {
    const result = await evaluate((id) => {
      const bar = document.querySelector('[data-map-location]')
      const ring = document.querySelector('[data-linked-pin]')
      const pin = document.querySelector('.hit[data-node="' + id + '"]')
      const row = document.querySelector('.globe-reg[data-linked]')
      const b = bar?.getBoundingClientRect()
      return { target: bar?.dataset.mapLocation, active: document.activeElement?.hasAttribute('data-return-node'),
        row: row?.dataset.regionCode, visible: b && b.top >= document.querySelector('header').getBoundingClientRect().bottom && b.bottom < innerHeight,
        matches: !!pin && !!ring && ['cx', 'cy'].every((a) => pin.getAttribute(a) === ring.getAttribute(a)),
        fits: document.documentElement.scrollWidth <= innerWidth, path: location.pathname,
        spinning: document.querySelector('.globe-panel').dataset.mapSpinning }
    }, pinId)
    check(name, result.target === String(id) && result.active && result.visible && !!result.row && result.matches &&
      result.fits && result.path === '/' && result.spinning === 'false', JSON.stringify(result))
  }
  await viewport(1280, 930)
  await preferences('3d', '0')
  // 按绘制帧取经度，覆盖从亚洲向东越过日期变更线的路径。
  const track = id => evaluate(async id => {
    const lon = () => Number(document.querySelector('[data-map-canvas]').dataset.cameraLongitude)
    const trace = [lon()]
    document.querySelector('[data-locate-node="' + id + '"]').click()
    const start = performance.now()
    do {
      await new Promise(resolve => requestAnimationFrame(resolve))
      trace.push(lon())
    } while (performance.now() - start < 450)
    return [...new Set(trace)]
  }, id)
  const path = await track(4)
  const east = path.map(x => x < 0 ? x + 360 : x)
  check('3D 定位西雅图沿短弧转动且准确停靠', east.length > 2 && east[0] === 80 &&
    east.at(-1) > 237 && east.at(-1) < 239 && east.every((x, i) => !i || x > east[i - 1]), JSON.stringify(path))
  await click('[data-return-node]')
  await mode('2d')
  const pan = await track(2)
  check('2D 平移定位东京', pan.length > 2 && pan[0] === 0 && pan.at(-1) > 139 && pan.at(-1) < 140, JSON.stringify(pan))
  await click('[data-return-node]')
  await media(false, true)
  const instant = await track(2)
  check('减少动态效果时直接定位', instant.length === 2 && instant.at(-1) === pan.at(-1) &&
    await evaluate(() => getComputedStyle(document.querySelector('[data-map-location]')).animationName === 'none'))
  await click('[data-return-node]')
  await media(false)
  await preferences('3d', '0')
  await evaluate(async () => {
    document.querySelector('[data-region-code="JP"]').click()
    await new Promise(resolve => requestAnimationFrame(resolve))
    document.querySelector('[data-region-code="DE"]').click()
  })
  await sleep(450)
  check('快速切换地区只停在最后一次选择的法兰克福', await evaluate(() => {
    const lon = Number(document.querySelector('[data-map-canvas]').dataset.cameraLongitude)
    return lon > 8 && lon < 9 && document.querySelector('[data-region-code="DE"]').ariaPressed === 'true'
  }))
  await preferences('3d', '0')
  const initial = await list()
  const point = await pinTarget(1, true)
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y })
  await waitFor(() => !!document.querySelector('[data-map-tooltip]'))
  check('悬停聚合信标只高亮同地点的两台节点', await evaluate(() =>
    [...document.querySelectorAll('[data-list-node][data-map-highlight]')].map((el) => el.dataset.listNode).join() === '1,2'))
  await screenshot('linked-hover')
  await clearPointer()
  const card = await actualTarget('[data-list-node="2"]')
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: card.x, y: card.y })
  await sleep(250)
  check('悬停卡片突出信标和对应地区，离开信标清除列表高亮', await evaluate(() =>
    !!document.querySelector('[data-linked-pin]') && !!document.querySelector('.globe-reg[data-linked][data-region-code=JP]') &&
    !document.querySelector('[data-map-highlight], [data-map-location], .globe-reg[aria-pressed=true]')))
  await click(flag(2))
  await verify('定位同城离线成员，列表保持原样', 2, 1)
  await sleep(250)
  await screenshot('linked-desktop')
  await mode('2d')
  check('切到 2D 仍定位原节点，无过滤和排序变化', await list() === initial && await evaluate(() =>
    !!document.querySelector('[data-map-location="2"]') && !!document.querySelector('[data-linked-pin]')))
  await screenshot('linked-flat')
  await click('[data-return-node]')
  check('返回原成员卡片并恢复暂停偏好', await evaluate(() => document.activeElement.dataset.listNode === '2'
    && !document.querySelector('[data-map-location]') && localStorage.getItem('jikasei:map_spin') === '0'))
  await evaluate(() => scrollTo(0, 0))
  await click('[data-region-code=JP]')
  await click('[data-region-results]')
  check('地区筛选跳到结果首台且保留筛选', await list() === '1,2' && await evaluate(() => document.activeElement.dataset.listNode === '1'))
  await evaluate(() => document.querySelector('[data-locate-node="2"]').focus())
  await keyPress('Enter')
  await verify('键盘定位不打开详情，保留地区筛选', 2, 1)
  await keyPress('Enter')
  check('键盘返回锁定原 ID', await list() === '1,2' && await evaluate(() => document.activeElement.dataset.listNode === '2'))
  await viewport(390, 844)
  await media(true)
  await preferences('3d', '1')
  check('未定位节点没有虚假入口', !await evaluate(() => !!document.querySelector('[data-locate-node="12"]')))
  await click(flag(7), true)
  await verify('手机从背面定位到圣保罗并翻到所在地区页', 7)
  check('手机定位保留 3D 无侧标签、无引线，地区已翻页', await evaluate(() =>
    !document.querySelector('.globe-stem,.globe-label') && +document.querySelector('[data-region-page]').dataset.regionPage > 1))
  await screenshot('linked-mobile')
  await click('[data-return-node]', true)
  check('手机返回原卡片且未改自转设置', await evaluate(() =>
    document.activeElement.dataset.listNode === '7' && localStorage.getItem('jikasei:map_spin') === '1'))
  await viewport(320, 720)
  locationSettings = { cardStyle: 'compact', mapNodeLocations: '12|SG|Singapore|103.85|1.29' }
  await send('Page.navigate', { url: base + '/' })
  await ready()
  await waitFor(() => !!document.querySelector('tr [data-locate-node="12"]'))
  await click(flag(12), true)
  await verify('紧凑布局可定位手动更正的节点且不误展开', 12)
  check('定位保持紧凑列表收起', await evaluate(() => !document.querySelector('tr[aria-expanded=true]')))
  await click('[data-return-node]', true)
  await click('.globe-toggle', true)
  check('关闭地图撤下定位入口，保留国旗', await evaluate(() =>
    !document.querySelector('[data-locate-node],.globe-panel') && !!document.querySelector('[data-list-node] img')))
  await viewport(1280, 900)
  await media(false)
  nodes = Array.from({ length: 100 }, (_, index) => makeNode(index + 1, 'Tokyo 同名', 'JP', index === 99 ? '备用' : '常用'))
  for (const cardStyle of ['classic', 'plain', 'latency']) {
    locationSettings = { cardStyle }
    await preferences('2d', '0')
    await waitFor(() => !!document.querySelector('[data-locate-node="100"]'))
    await click(flag(100))
    check(cardStyle + ' 百台同名节点按 ID 定位，突出正确分组', await evaluate(() =>
      document.querySelector('[data-map-location]')?.dataset.mapLocation === '100' &&
      document.querySelector('.globe-reg[data-linked]')?.dataset.regionGroup === '备用' &&
      document.querySelectorAll('[data-map-highlight]').length === 1))
    await keyPress('Escape')
    check(cardStyle + ' 退出返回第 100 台', await evaluate(() => document.activeElement.dataset.listNode === '100'))
  }
  await evaluate(() => {
    localStorage.setItem('jikasei:favorite_nodes', '[1,100]')
    localStorage.setItem('jikasei:pinned_nodes', '[100]')
  })
  await preferences('3d', '0')
  await click('[data-favorites-only]')
  await click(flag(100))
  check('定位期间保留只看收藏与置顶顺序', await list() === '100,1')
  nodes = nodes.slice(0, 99)
  await waitFor(() => !document.querySelector('[data-list-node="100"]'))
  check('实时移除目标时退出定位且不误切到同名节点', await list() === '1' && await evaluate(() => !document.querySelector('[data-map-location]')))
  locationSettings = {}
  nodes = original
}

async function singleActivationChecks() {
  nodes = [makeNode(701, 'Tokyo 单节点键盘', 'JP', '交互'), makeNode(702, 'Frankfurt 离线键盘', 'DE', '交互', false), makeNode(703, 'Singapore 单节点', 'SG', '交互')]
  await viewport(360, 780)
  for (const selectedMode of ['2d', '3d']) for (const dark of [false, true]) {
    const tag = `单针/${selectedMode}/360/${dark ? '暗' : '亮'}`
    await media(dark)
    await preferences(selectedMode, '0')
    await hoverNode(tag, 701, true)
    for (const [activation, id] of [['Enter', 701], [' ', 702], ['touch', 702], ['AT', 701]]) {
      await clearPointer()
      if (activation === 'touch') await clickAt(await pinTarget(id, true), true)
      else if (activation === 'AT') await evaluate((id) => document.querySelector(`svg[data-map-canvas] .hit[data-node="${id}"]`).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 })), id)
      else { await focusPin(id); await keyPress(activation) }
      const expected = nodes.find((node) => node.id === id)
      await waitFor((id, name) => location.pathname === `/node/${id}` && document.querySelector('h2')?.textContent === name, id, expected.name)
      check(`${tag}：${activation === ' ' ? 'Space' : activation}直接打开准确单节点且不显示选择框`, !(await nodeUi()).dialog && await evaluate((id) => location.pathname === `/node/${id}`, id))
      await returnHome(selectedMode)
    }
    await clearPointer()
    const cancelled = await pinTarget(701, true)
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cancelled.x, y: cancelled.y, id: 1, radiusX: 2, radiusY: 2, force: 1 }] })
    await sleep(80)
    await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: cancelled.x, y: cancelled.y - 55, id: 1, radiusX: 2, radiusY: 2, force: 1 }] })
    await send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
    await sleep(250)
    await evaluate(() => new Promise((resolve) => {
      scrollTo({ top: 0, behavior: 'instant' })
      // 先派发回到页首的 scroll 事件，再检查键盘打开的提示；Tooltip 会响应滚动而关闭。
      requestAnimationFrame(() => requestAnimationFrame(resolve))
    }))
    const cancelState = await state()
    check(`${tag}：针上竖滑touchCancel不打开详情或选择框且结束drag`, cancelState.drag === 'false' && (await nodeUi()).path === '/' && !(await nodeUi()).dialog)
    const prior = await evaluate(() => {
      const wanted = document.querySelector('svg[data-map-canvas] .hit[data-node="701"]')
      const tabbable = [...document.querySelectorAll('button,input,a[href],[tabindex]')].filter((element) => element.tabIndex >= 0 && !element.disabled && element.getBoundingClientRect().width > 0 && !element.closest('[aria-hidden="true"]'))
      const previous = tabbable[tabbable.indexOf(wanted) - 1]
      previous?.focus({ preventScroll: true })
      return !!previous && document.activeElement === previous
    })
    if (!prior) throw new Error('找不到地图第一枚针的前一个Tab焦点')
    await keyPress('Tab')
    await waitFor((selector) => !!document.querySelector(selector), NODE_UI.tooltip)
    await sleep(250)
    const afterTab = await state(`${tag}:touch-cancel-tab`), tabUi = await nodeUi(`${tag}:touch-cancel-tooltip`)
    check(`${tag}：touchCancel后真实Tab回同针仍放大并显示Tooltip`, await evaluate(() => document.activeElement === document.querySelector('svg[data-map-canvas] .hit[data-node="701"]') && document.activeElement.matches(':focus-visible')) && Math.abs(afterTab.pins.find((pin) => pin.id === 701)?.marker?.w - 8) <= 0.2 && tabUi.tooltip?.visible)
    memberChecks(`${tag}/touchCancel后键盘提示`, tabUi.tooltip?.members, nodes.filter((node) => node.id === 701))
    await clearPointer()
  }
}
async function nodeInteractionChecks() {
  const ordinaryNodes = nodes
  for (const [width, height] of TOUCH_ONLY ? [[320, 720]] : [[1440, 1000], [320, 720]]) {
    await viewport(width, height)
    for (const selectedMode of TOUCH_ONLY ? ['2d'] : ['2d', '3d']) for (const dark of TOUCH_ONLY ? [false] : [false, true]) {
      nodes = interactionNodes()
      const tag = `聚合交互/${selectedMode}/${width}/${dark ? '暗' : '亮'}`
      await media(dark)
      await preferences(selectedMode, '0')
      await waitFor(() => document.querySelectorAll('svg[data-map-canvas] .hit').length === 3)
      await resetZoom()
      await hoverNode(tag, 401, true)
      for (const mechanism of ['Escape', 'close', 'outside']) {
        await openChoice(`${tag}/${mechanism}`)
        if (mechanism === 'Escape') await screenshot(`node-choice-${selectedMode}-${width}-${dark ? 'dark' : 'light'}`)
        await dismissChoice(tag, mechanism)
      }
      await openChoice(`${tag}/detail=0合成点击`, 401, 'AT')
      await dismissChoice(`${tag}/detail=0合成点击`, 'Escape')
      for (const id of [402, 404]) {
        await openChoice(`${tag}/鼠标选择${id}`)
        await chooseMember(tag, id)
        await returnHome(selectedMode)
      }
      for (const [activation, id] of [['Enter', 402], [' ', 404]]) {
        const key = activation === ' ' ? 'Space' : activation
        await openChoice(`${tag}/${key}`, 401, activation)
        await chooseMember(`${tag}/${key}`, id, activation)
        await returnHome(selectedMode)
      }
      if (width <= 360) {
        await openChoice(`${tag}/触屏`, 401, 'touch')
        await chooseMember(`${tag}/触屏`, 404, 'touch')
        await returnHome(selectedMode)
      }
      for (const touch of width <= 360 ? [false, true] : [false]) {
        await resetZoom()
        if (selectedMode === '2d') await zoom('End')
        await clearPointer()
        const before = await state()
        await dragFrom(await pinTarget(selectedMode === '2d' ? 501 : 401, true), 32, 3, touch)
        const after = await state(`${tag}:${touch ? 'touch' : 'mouse'}-pin-drag`), ui = await nodeUi()
        check(`${tag}：${touch ? '触屏' : '鼠标'}从针起手拖动不误开选择框或详情`, geometry(before) !== geometry(after) && after.drag === 'false' && ui.path === '/' && !ui.dialog)
        await region('JP')
        await allRegions()
      }
      await screenshot(`node-interactions-${selectedMode}-${width}-${dark ? 'dark' : 'light'}`)
    }
  }

  if (TOUCH_ONLY) { nodes = ordinaryNodes; await navigate(); return }

  nodes = interactionNodes()
  await viewport(360, 780)
  await media(true)
  await preferences('2d', '0')
  await openChoice('实时列表/修改前')
  const removedName = nodes.find((node) => node.id === 405).name
  nodes = nodes.filter((node) => node.id !== 405).map((node) => node.id === 402 ? { ...node, name: 'Tokyo 实时改名节点' } : node.id === 404 ? { ...node, online: true } : node)
  await waitFor((selectors) => {
    const dialog = document.querySelector(selectors.dialog)
    const options = dialog?.querySelectorAll(selectors.option)
    return options?.length === 5 && dialog.querySelector('[data-map-node-option="402"] [data-map-node-name]')?.textContent === 'Tokyo 实时改名节点' && dialog.querySelector('[data-map-node-option="404"]')?.dataset.online === '1' && !dialog.querySelector('[data-map-node-option="405"]')
  }, NODE_UI)
  await waitFor((count) => document.querySelectorAll('[data-slot="card"] h3').length === count, nodes.length)
  const live = await nodeUi('实时列表/修改后'), map = await state('实时列表/针同步')
  memberChecks('实时列表/改名删除与上线', live.dialog?.members, nodes.filter((node) => node.country === 'JP'))
  check('实时列表：移除删除成员、保留HTML字面名称、地图计数同步', !live.dialog.text.includes(removedName) && !live.dialog.injected && live.xss === null && map.pins.find((pin) => pin.id === 401)?.count === 5 && map.pins.find((pin) => pin.id === 401)?.offlineCount === 1 && map.cards.includes('Tokyo 实时改名节点') && !map.cards.includes(removedName))
  await screenshot('node-choice-live-updated')
  await dismissChoice('实时列表', 'Escape')
  await hoverNode('实时列表/tooltip同步', 401, true)
  await openChoice('实时列表/全部移除前')
  nodes = nodes.filter((node) => node.country !== 'JP')
  await waitFor((selector) => !document.querySelector(selector), NODE_UI.dialog)
  await waitFor(() => !document.querySelector('svg[data-map-canvas] .hit[data-region^="JP"]'))
  check('实时删除整个地区后关闭旧选择框且不导航', (await nodeUi()).path === '/' && !(await nodeUi()).dialog)

  nodes = interactionNodes()
  await viewport(1440, 1000)
  await media(false)
  await preferences('3d', '1')
  await clearPointer()
  await waitFor(() => document.querySelector('.globe-panel')?.dataset.mapSpinning === 'true')
  const target = await pinTarget(401, true)
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: target.x, y: target.y })
  await waitFor(() => document.querySelector('.globe-panel')?.dataset.mapSpinning === 'false')
  await stable('悬停暂时冻结3D岸线和扫掠，旋转偏好保留')
  check('悬停不改旋转偏好', (await state()).spin === 'true')
  await clearPointer()
  await waitFor(() => document.querySelector('.globe-panel')?.dataset.mapSpinning === 'true')
  await openChoice('旋转中聚合选择')
  await stable('选择框期间3D岸线和扫掠冻结')
  check('选择框不改旋转偏好', (await state()).spin === 'true')
  await dismissChoice('旋转中聚合选择', 'Escape')
  await waitFor(() => document.querySelector('.globe-panel')?.dataset.mapSpinning === 'true')
  await stable('退出节点交互后3D旋转恢复', true)
  await singleActivationChecks()
  nodes = ordinaryNodes
  await navigate()
}
async function locateSmallGroup(group) {
  await allRegions() // 清掉上一个筛选；点同一地区会取消筛选，不能当作再次定位。
  const found = await evaluate((code, city) => {
    const row = [...document.querySelectorAll('.globe-reg')].find((button) => button.dataset.regionCode === code && button.querySelector('span')?.textContent.trim() === city)
    row?.click()
    return !!row
  }, group.code, group.city)
  if (!found) throw new Error(`小队夹具缺少地区：${group.code}/${group.city}`)
  await sleep(250)
}
async function neighboringHoverChecks(tag) {
  await clearPointer()
  const before = await state(`${tag}:neighbor-before`)
  const centers = new Map([841, 842].map((id) => {
    const pin = before.pins.find((candidate) => candidate.id === id)
    return [id, pin?.marker && { x: pin.marker.x + pin.marker.w / 2, y: pin.marker.y + pin.marker.h / 2 }]
  }))
  for (const id of [841, 842, 841]) {
    const center = centers.get(id)
    if (!center) throw new Error(`连续悬停夹具缺少近城市针：${id}`)
    // 不移远、不blur，模拟指针直接跨过两个城市的最近中心分界。
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...center })
    await sleep(500)
    const ui = await nodeUi(`${tag}:continuous-${id}`), current = await state(`${tag}:continuous-marker-${id}`)
    const actual = await evaluate(({ x, y }) => Number(document.elementFromPoint(x, y)?.closest('.hit[data-node]')?.dataset.node), center)
    check(`${tag}：连续移入${id}真实命中自身且Tooltip立即切换`, actual === id && ui.tooltip?.visible && ui.tooltip.members.length === 1 && ui.tooltip.members[0].id === id, `hit=${actual}, tooltip=${ui.tooltip?.members?.map((member) => member.id).join(',') ?? 'none'}`)
    check(`${tag}：连续悬停仅放大当前${id}，邻针恢复`, [841, 842].every((wanted) => {
      const marker = current.pins.find((pin) => pin.id === wanted)?.marker, old = before.pins.find((pin) => pin.id === wanted)?.marker
      return marker && old && Math.abs(marker.w / old.w - (wanted === id ? 1.25 : 1)) <= 0.04
    }), current.pins.filter((pin) => [841, 842].includes(pin.id)).map((pin) => `${pin.id}:${pin.marker?.w.toFixed(2)}`).join(' | '))
    memberChecks(`${tag}/连续悬停${id}`, ui.tooltip?.members, nodes.filter((node) => node.id === id))
    await screenshot(`neighbor-hover-${tag.replaceAll('/', '-')}-${id}`)
  }
  await clearPointer()
}
async function smallLocationChecks() {
  const ordinaryNodes = nodes
  for (const [width, height] of [[1440, 1000], [320, 720]]) {
    await viewport(width, height)
    for (const selectedMode of ['2d', '3d']) for (const dark of [false, true]) {
      nodes = smallLocationNodes()
      const tag = `小队10台/${selectedMode}/${width}/${dark ? '暗' : '亮'}`
      await media(dark)
      await preferences(selectedMode, '0')
      await resetZoom()
      const initial = await state(`${tag}:default`)
      if (selectedMode === '2d') {
        check(`${tag}：HK3、Singapore2、LA2各一信标，同国不同城市保持独立`, initial.pins.length === 6 && smallLocationGroups.every((group) => {
          const pins = initial.pins.filter((pin) => group.ids.includes(pin.id))
          return pins.length === 1 && pins[0].count === group.ids.length
        }), initial.pins.map((pin) => `${pin.id}×${pin.count}`).join(' | '))
        check(`${tag}：所有10台成员完整保留，没有同地点重复hit或丢成员`, JSON.stringify(initial.pins.flatMap((pin) => expectedMembers(pin).map((node) => node.id)).sort((a, b) => a - b)) === JSON.stringify(nodes.map((node) => node.id).sort((a, b) => a - b)) && new Set(initial.pins.map((pin) => pin.key)).size === initial.pins.length)
      }
      await neighboringHoverChecks(tag)
      if (NEIGHBORS_ONLY) continue
      for (const id of [841, 842]) {
        await clearPointer()
        const snapshot = await state(`${tag}:near-city-${id}`), pin = snapshot.pins.find((candidate) => candidate.id === id)
        const center = pin?.marker && { x: pin.marker.x + pin.marker.w / 2, y: pin.marker.y + pin.marker.h / 2 }
        const actual = center && await evaluate(({ x, y }) => Number(document.elementFromPoint(x, y)?.closest('.hit[data-node]')?.dataset.node), center)
        check(`${tag}：近城市${id}真实核心中心命中自身，未被另一城市截走`, pin?.count === 1 && actual === id, `center=${JSON.stringify(center)}, hit=${actual}`)
        await hoverNode(`${tag}/近城市${id}`, id, true)
        await clickAt(await pinTarget(id, true), width <= 360)
        const node = nodes.find((candidate) => candidate.id === id)
        await waitFor((id, name) => location.pathname === `/node/${id}` && document.querySelector('h2')?.textContent === name, id, node.name)
        check(`${tag}：近城市${id}分别激活准确详情且不打开聚合选择`, (await nodeUi()).path === `/node/${id}` && !(await nodeUi()).dialog)
        await preferences(selectedMode, '0')
      }
      for (const group of smallLocationGroups.filter((item) => item.ids.length > 1)) {
        const pointTag = `${tag}/${group.city}`
        await locateSmallGroup(group)
        await resetZoom()
        const before = await state(`${pointTag}:100`)
        const locationPins = before.pins.filter((pin) => group.ids.includes(pin.id))
        check(`${pointTag}：不足旧门槛仍只有一处可见hit与信标，台数准确`, locationPins.length === 1 && locationPins[0].count === group.ids.length && locationPins[0].marker?.beacon, locationPins.map((pin) => `${pin.id}×${pin.count}`).join(' | '))
        layoutChecks(`${pointTag}/100%`, before)
        await hoverNode(`${pointTag}/100%`, group.ids[0], true)
        for (const [key, percent] of [['Home', 50], ['End', 150]]) {
          await zoom(key)
          const snapshot = await state(`${pointTag}:${percent}`)
          check(`${pointTag}/${percent}%：缩放不导航、不拖动且目标地点只有一枚针`, snapshot.zoom === percent && snapshot.drag === 'false' && (await nodeUi()).path === '/' && snapshot.pins.filter((pin) => group.ids.includes(pin.id)).length === 1)
          layoutChecks(`${pointTag}/${percent}%`, snapshot)
          await hoverNode(`${pointTag}/${percent}%`, group.ids[0], true)
        }
        await resetZoom()
        // 每一名成员都实际选择，尤其非首台及离线台；不能只验证Dialog列出了名字。
        for (const id of group.ids) {
          await locateSmallGroup(group)
          await openChoice(`${pointTag}/成员${id}`, group.ids[0], width <= 360 ? 'touch' : 'mouse')
          if (id === group.ids[0]) await screenshot(`small-choice-${selectedMode}-${width}-${dark ? 'dark' : 'light'}-${group.city.replaceAll(' ', '-')}`)
          await chooseMember(pointTag, id, width <= 360 ? 'touch' : 'mouse')
          await preferences(selectedMode, '0') // 重载清除地区筛选，下一名成员重新定位，避免沿用旧相机。
          check(`${pointTag}：详情返回首页保持地图模式`, (await state()).mode === selectedMode && (await nodeUi()).path === '/')
        }
      }
      await screenshot(`small-locations-${selectedMode}-${width}-${dark ? 'dark' : 'light'}`)
    }
  }
  nodes = ordinaryNodes
  await navigate()
}
async function mobileLayoutChecks() {
  if (!BASELINE_DIST) throw new Error('mobile-layout 需要 MAP_BASELINE_DIST，避免未比较旧版留白就宣称改善')
  await send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.__mapResizeErrors = []; window.addEventListener("error", event => { if (/ResizeObserver loop/i.test(event.message)) window.__mapResizeErrors.push(event.message) })' })
  nodes = smallLocationNodes()
  const sizes = [[320, 720], [360, 780], [390, 844], [430, 900]]
  for (const [width, height] of sizes) {
    await viewport(width, height)
    await media(false)
    for (const selectedMode of ['2d', '3d']) {
      await preferences(selectedMode, '0')
      for (const [key, percent] of [[null, 100], ['Home', 50], ['End', 150]]) {
        if (key) await zoom(key)
        const snapshot = await state(`baseline-mobile-${selectedMode}-${width}-${percent}`)
        if (!snapshot.projection || snapshot.zoom !== percent || snapshot.mode !== selectedMode || snapshot.viewportWidth !== width || snapshot.dark) throw new Error(`旧版手机基准无效：${selectedMode}/${width}/${percent}`)
        baseline.set(`${selectedMode}-${width}-${percent}`, snapshot)
        if (percent === 100) await screenshot(`baseline-mobile-${selectedMode}-${width}`)
      }
    }
  }
  servingDist = DIST
  for (const [width, height] of sizes) {
    await viewport(width, height)
    for (const selectedMode of ['2d', '3d']) for (const dark of [false, true]) {
      await media(dark)
      await preferences(selectedMode, '0')
      const tag = `手机紧凑/${selectedMode}/${width}/${dark ? '暗' : '亮'}`
      for (const [key, percent] of [[null, 100], ['Home', 50], ['End', 150]]) {
        if (key) await zoom(key)
        const snapshot = await state(`${tag}:${percent}`)
        check(`${tag}/${percent}%：模式、主题与视口准确，缩放未导航或拖动`, snapshot.mode === selectedMode && snapshot.dark === dark && snapshot.viewportWidth === width && snapshot.zoom === percent && snapshot.drag === 'false' && snapshot.spinning === 'false' && (await nodeUi()).path === '/')
        mobileWhitespaceChecks(`${tag}/${percent}%`, baseline.get(`${selectedMode}-${width}-${percent}`), snapshot)
        layoutChecks(`${tag}/${percent}%`, snapshot)
        await sleep(450)
        const settled = await state(`${tag}:${percent}:settled`)
        check(`${tag}/${percent}%：尺寸观察器收敛，画布与标签不持续来回变化`, Math.abs(settled.host.h - snapshot.host.h) <= 0.5 && Math.abs(settled.host.w - snapshot.host.w) <= 0.5 && settled.viewBox === snapshot.viewBox && geometry(settled) === geometry(snapshot) && JSON.stringify(settled.memberLabels) === JSON.stringify(snapshot.memberLabels) && JSON.stringify(settled.memberStems) === JSON.stringify(snapshot.memberStems) && settled.resizeObserverErrors.length === 0, `height=${snapshot.host.h.toFixed(2)}→${settled.host.h.toFixed(2)}, viewBox=${snapshot.viewBox}, errors=${JSON.stringify(settled.resizeObserverErrors)}`)
        if (percent === 100 || width === 320) await screenshot(`compact-mobile-${selectedMode}-${width}-${dark ? 'dark' : 'light'}-${percent}`)
      }
      await resetZoom()
      await hoverNode(`${tag}/悬停`, 801, true)
      await openChoice(`${tag}/触屏选择`, 801, 'touch')
      await screenshot(`compact-mobile-choice-${selectedMode}-${width}-${dark ? 'dark' : 'light'}`)
      await chooseMember(`${tag}/触屏选择`, 802, 'touch')
      await returnHome(selectedMode)
      if (width === 390 && !dark) {
        await zoom('End')
        const before = await state()
        await touchDrag(45, 0)
        const dragged = await state(`${tag}:horizontal-touch`)
        check(`${tag}：减少盒高后横向触摸仍拖动地图且不误开详情`, geometry(before) !== geometry(dragged) && dragged.drag === 'false' && (await nodeUi()).path === '/')
        layoutChecks(`${tag}/触摸平移后`, dragged)
        await evaluate(() => scrollTo(0, 0))
        await touchDrag(0, -85)
        check(`${tag}：竖向触摸仍滚动页面并取消地图拖动`, await evaluate(() => scrollY > 10) && (await state()).drag === 'false' && (await state()).touchAction.includes('pan-y') && (await nodeUi()).path === '/')
        await evaluate(() => scrollTo(0, 0))
      }
    }
  }
}
function installRafGate() {
  let next = 0
  const callbacks = new Map()
  window.requestAnimationFrame = (callback) => { const id = ++next; callbacks.set(id, callback); return id }
  window.cancelAnimationFrame = (id) => callbacks.delete(id)
  window.__mapRafGate = { frame: (ahead = 80) => {
    const at = performance.now() + ahead
    const frame = [...callbacks.values()]
    callbacks.clear()
    for (const callback of frame) callback(at)
    return { at, callbacks: frame.length }
  } }
}
async function panChecks() {
  await viewport(1440, 1000)
  await media(false)
  await clearPointer()
  flowCenterId = '4'
  const gate = await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${installRafGate.toString()})()` })
  // 用受控的一秒测量经度，切换模式后只读取当前模式的秒数。
  for (const [settings, pan, spin] of [
    [{ mapPanSeconds: 150.5, globeSpinSeconds: 60 }, 150.5, 60],
    [{ mapPanSeconds: 0, globeSpinSeconds: 30 }, 120, 30],
    [{ mapPanSeconds: 90, globeSpinSeconds: 'bad' }, 90, 48],
  ]) {
    motionSettings = settings
    await preferences('2d', '1')
    for (const [selectedMode, seconds] of [['2d', pan], ['3d', spin]]) {
      if (selectedMode === '3d') await mode('3d')
      const before = (await state()).cameraLongitude
      await evaluate(() => window.__mapRafGate.frame(1000))
      await waitFor((lon) => Number(document.querySelector('svg[data-map-canvas]').dataset.cameraLongitude) !== lon, before)
      const delta = (await state()).cameraLongitude - before
      check(`${selectedMode} 独立应用 ${seconds} 秒/圈`, Math.abs(delta - 360 / seconds) < 0.0001, `${delta}°/s`)
    }
  }
  motionSettings = {}
  await preferences('2d', '0', null)
  const initial = await state('pan-start')
  check('3D 已暂停时，首次使用 2D 仍默认移动', initial.spinning === 'true' && !initial.spinDisabled
    && await evaluate(() => !!document.querySelector('[aria-label="暂停移动"]')))
  // 控制真实页面的帧时间，逐秒验证一整圈。每步等 React 提交再读取 SVG。
  const loop = await evaluate(async () => {
    const svg = document.querySelector('svg[data-map-canvas]')
    const pin = svg.querySelector('[data-node="4"]')
    const width = svg.querySelector('[data-map-bounds]').getBBox().width
    const coast = () => svg.querySelector('.globe-coast').getAttribute('d')
    const original = coast(), start = performance.now()
    let x = Number(pin.getAttribute('cx')), error = 0, wraps = 0, split = false, synced = false
    for (let t = 1; t <= 120; t++) {
      const last = svg.dataset.cameraLongitude
      window.__mapRafGate.frame(start + t * 1000 - performance.now())
      for (let i = 0; i < 100 && svg.dataset.cameraLongitude === last; i++) await new Promise(resolve => setTimeout(resolve, 4))
      const next = Number(pin.getAttribute('cx'))
      const copy = svg.querySelector('[data-wrapped-node="4"]')
      if (copy && copy.tabIndex === -1 && Math.abs(Math.abs(Number(copy.getAttribute('cx')) - next) - width) < 0.01) {
        const bounds = svg.querySelector('[data-map-bounds]').getBBox()
        const edge = bounds.x + (next < bounds.x + width / 2 ? width - 1 : 1)
        const hit = new DOMPoint(edge, Number(copy.getAttribute('cy'))).matrixTransform(svg.getScreenCTM())
        if (document.elementFromPoint(hit.x, hit.y) === copy) split = true
      }
      const pair = svg.querySelector('.globe-flow-pulse:has(path + path)')
      if (pair && getComputedStyle(pair.firstElementChild).strokeDashoffset === getComputedStyle(pair.lastElementChild).strokeDashoffset) synced = true
      if (next > x) wraps++
      error = Math.max(error, Math.abs((x - next + width) % width - width / 120))
      x = next
      if (t === 60 && original === coast()) throw new Error('半圈后底图没有移动')
    }
    return { error, wraps, split, synced, longitude: Number(svg.dataset.cameraLongitude), latitude: Number(svg.dataset.cameraLatitude) }
  })
  check('2D 每秒向左移动 3°，120 秒后回到原经纬度', loop.error < 0.01 && loop.wraps === 1 && Math.abs(loop.longitude) < 0.01 && loop.latitude === 0, JSON.stringify(loop))
  check('跨边信标两侧相距一个世界宽，线路两段共用进度', loop.split && loop.synced, JSON.stringify(loop))
  await control('spin')
  await stable('2D 手动暂停后相机与路径冻结')
  await mode('3d')
  await motion(true)
  await mode('2d')
  check('切换模式保留独立偏好', (await state()).spin === 'false' && await evaluate(() => !!document.querySelector('[aria-label="开始移动"]')))
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: gate.identifier })
  await navigate()
  check('刷新后仍保留 2D 暂停与 3D 播放', (await state()).spinning === 'false' && await evaluate((key) => localStorage.getItem(key) === '1', SPIN_KEY))
  await motion(true)
  await stable('2D 实际帧持续移动', true)
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...await pinTarget(1, true) })
  await stable('悬停信标暂停 2D 移动')
  await clearPointer()
  await stable('移开指针后 2D 继续移动', true)
  await mouseDrag(35, 12)
  await clearPointer()
  const dragged = await state()
  const continued = await stable('手动平移后继续自动移动', true)
  check('自动移动保留拖动后的纬度', dragged.cameraLatitude !== 0 && continued.cameraLatitude === dragged.cameraLatitude)
  await region('JP')
  await stable('定位地区后 2D 暂停')
  const held = await state()
  await control('spin')
  const resumed = await state()
  check('从定位处继续向左，保留筛选', resumed.spinning === 'true' && resumed.cameraLongitude >= held.cameraLongitude
    && resumed.cameraLongitude - held.cameraLongitude < 2 && resumed.cards.length === held.cards.length)
  await media(false, true)
  await stable('减弱动态效果暂停 2D 移动')
  await media(false)
  await viewport(390, 844)
  await allRegions()
  await clearPointer()
  await stable('手机 2D 恢复移动', true)
  await screenshot('pan-mobile')
  flowCenterId = undefined
  await viewport(1440, 1000)
  await preferences(null, null)
}
async function rotationPathCheck(tag, snapshot) {
  const { camera, globeProfile, graticule } = await import('../src/lib/globe.ts')
  const expected = graticule(camera(snapshot.cameraLongitude, snapshot.cameraLatitude, snapshot.cameraView), globeProfile('medium'), null).map((wire) => wire.d)
  const actual = snapshot.paths.filter((wire) => wire.kind === 'globe-wire').map((wire) => wire.d)
  check(`${tag}：静态经纬网匹配旋转相机且没有扫掠`, Number.isFinite(snapshot.cameraLongitude) && expected.length > 0 && !snapshot.paths.some((wire) => wire.kind === 'globe-sweep') && JSON.stringify(actual) === JSON.stringify(expected), `paths=${actual.length}/${expected.length}`)
}
async function continuityCase(name, pause, resume) {
  await pause()
  const before = await state(`${name}:paused`)
  const wallStart = await evaluate(() => Date.now())
  await sleep(4000)
  const frozen = await state(`${name}:after-4s`)
  const wallElapsed = await evaluate(() => Date.now()) - wallStart
  check(`${name}：暂停4秒相机和真实路径均冻结`, wallElapsed >= 3900 && before.spinning === 'false' && frozen.spinning === 'false' && frozen.cameraLongitude === before.cameraLongitude && geometry(frozen) === geometry(before), `wall=${wallElapsed}ms`)
  await resume()
  await waitFor(() => document.querySelector('.globe-panel')?.dataset.mapSpinning === 'true')
  const resumed = await state(`${name}:before-first-frame`)
  check(`${name}：恢复前不追赶暂停角度`, resumed.cameraLongitude === frozen.cameraLongitude)
  const frame = await evaluate(() => window.__mapRafGate.frame(80))
  await waitFor((longitude) => Number(document.querySelector('svg[data-map-canvas]')?.dataset.cameraLongitude) !== longitude, frozen.cameraLongitude)
  const after = await state(`${name}:first-frame`)
  const delta = (after.cameraLongitude - frozen.cameraLongitude + 360) % 360
  check(`${name}：恢复首个短帧连续，不追赶4秒墙上时间`, frame.callbacks > 0 && delta > 0 && delta < 3.75, `firstFrame=${delta.toFixed(2)}°, wallPause=${wallElapsed}ms`)
  await rotationPathCheck(name, after)
}
async function rotationContinuity() {
  await navigate() // 重新载入正常存储上下文，移除前面故意拒绝Storage的当前文档。
  const gate = await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${installRafGate.toString()})()` })
  await viewport(1440, 1000)
  await media(false)
  await preferences('3d', '1', '0')
  await evaluate(() => window.__mapRafGate.frame(80))
  await sleep(100)
  await rotationPathCheck('连续性基准', await state('rotation-controlled-baseline'))
  await continuityCase('手动暂停恢复', () => control('spin'), () => control('spin'))
  await continuityCase('2D返回3D', () => mode('2d'), () => mode('3d'))
  let held
  await continuityCase('拖动暂停恢复', async () => {
    held = await evaluate(() => {
      const svg = document.querySelector('svg[data-map-canvas]'), disk = svg.querySelector('.globe-disk'), point = svg.createSVGPoint()
      point.x = Number(disk.getAttribute('cx'))
      point.y = Number(disk.getAttribute('cy')) - Number(disk.getAttribute('r')) + 14
      const p = point.matrixTransform(svg.getScreenCTM())
      return { x: p.x, y: p.y }
    })
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...held, button: 'left', clickCount: 1 })
    held.x += 15
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...held, button: 'left', buttons: 1 })
    await waitFor(() => document.querySelector('.globe-panel')?.dataset.mapSpinning === 'false')
  }, async () => {
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...held, button: 'left', clickCount: 1 })
    await sleep(120)
  })
  await continuityCase('地区定位重新开始', () => region('JP'), () => control('spin'))
  await allRegions()
  await continuityCase('离屏恢复', async () => {
    await evaluate(() => { const space = document.createElement('div'); space.style.height = '2500px'; document.body.append(space); scrollTo(0, document.documentElement.scrollHeight) })
    await waitFor(() => document.querySelector('.globe-panel')?.dataset.mapSpinning === 'false')
  }, async () => {
    await evaluate(() => scrollTo(0, 0))
    await waitFor(() => document.querySelector('.globe-panel')?.dataset.mapSpinning === 'true')
  })
  await continuityCase('减弱动态效果恢复', () => media(false, true), () => media(false))
  await continuityCase('visibilitychange恢复', async () => {
    await evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')) })
    await waitFor(() => document.querySelector('.globe-panel')?.dataset.mapSpinning === 'false')
  }, async () => {
    await evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }); Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); document.dispatchEvent(new Event('visibilitychange')) })
    await waitFor(() => document.querySelector('.globe-panel')?.dataset.mapSpinning === 'true')
  })
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: gate.identifier })
  await navigate()
}
async function aggregateMarkerChecks() {
  const ordinaryNodes = nodes
  nodes = [
    ...Array.from({ length: 5 }, (_, i) => makeNode(101 + i, `Tokyo 聚合${i + 1}`, 'JP', '聚合', i < 3)),
    ...Array.from({ length: 5 }, (_, i) => makeNode(201 + i, `Frankfurt 聚合${i + 1}`, 'DE', '聚合', false)),
    ...Array.from({ length: 5 }, (_, i) => makeNode(301 + i, `Singapore 聚合${i + 1}`, 'SG', '聚合')),
  ]
  await viewport(1440, 1000)
  await media(false)
  await preferences('2d', '0')
  await waitFor(() => document.querySelectorAll('svg[data-map-canvas] [data-node]').length === 3)
  for (const selectedMode of ['2d', '3d']) {
    await mode(selectedMode)
    for (const dark of [false, true]) {
      await media(dark)
      await clearPointer()
      const snapshot = await state(`markers-aggregate-${selectedMode}-${dark ? 'dark' : 'light'}`)
      const mixed = snapshot.pins.find((p) => p.id === 101)
      const offline = snapshot.pins.find((p) => p.id === 201)
      const online = snapshot.pins.find((p) => p.id === 301)
      renderingChecks(`聚合/${selectedMode}/${dark ? '暗' : '亮'}`, snapshot)
      check(`聚合/${selectedMode}/${dark ? '暗' : '亮'}：三种真实状态精确区分`, mixed?.count === 5 && mixed.offlineCount === 2 && mixed.markerState === 'mixed' && offline?.count === 5 && offline.offlineCount === 5 && offline.markerState === 'offline' && online?.count === 5 && online.offlineCount === 0 && online.markerState === 'online')
      check(`聚合/${selectedMode}/${dark ? '暗' : '亮'}：部分离线绿芯红圈，三种信标保持准确状态`, mixed?.marker?.tag === 'circle' && mixed.marker.core?.tag === 'circle' && mixed.marker.fill === online?.marker?.fill && offline?.marker?.tag === 'circle' && offline.marker.detail?.tag === 'path' && !mixed.marker.detail && mixed.marker.ring?.stroke === offline.marker.ring?.stroke && mixed.marker.ring?.stroke !== online.marker.ring?.stroke)
      if (selectedMode === '2d') await beaconMotionChecks(`聚合/${selectedMode}/${dark ? '暗' : '亮'}`, true)
      await hoverNode(`聚合/${selectedMode}/${dark ? '暗' : '亮'}`, 101)
      await screenshot(`markers-aggregate-${selectedMode}-${dark ? 'dark' : 'light'}`)
    }
    await region('JP')
    const selected = await state(`markers-selected-${selectedMode}`)
    check(`聚合/${selectedMode}：地区定位不会盖住部分离线核心`, selected.selected && selected.markersAboveSelection && selected.pins.find((p) => p.id === 101)?.marker?.core)
    await allRegions()
  }
  await mode('2d')
  await media(false)
  const before = (await state('markers-live-mixed-before')).pins.find((p) => p.id === 101)
  nodes = nodes.map((n) => n.country === 'JP' ? { ...n, online: true } : n)
  await waitFor(() => document.querySelector('svg[data-map-canvas] [data-node="101"]')?.dataset.markerState === 'online')
  const after = await state('markers-live-online-after')
  const online = after.pins.find((p) => p.id === 101)
  check('实时聚合由部分离线恢复全在线，红圈变绿圈且计数与title同步', before?.markerState === 'mixed' && before.marker?.core && online?.markerState === 'online' && online.marker?.tag === 'circle' && online.count === 5 && online.offlineCount === 0 && /在线\s*5\s*台/.test(online.title) && /离线\s*0\s*台/.test(online.title) && before.marker.fill === online.marker.fill && before.marker.ring?.stroke !== online.marker.ring?.stroke)
  markerChecks('实时聚合全在线', after)
  await screenshot('markers-aggregate-live-online')
  nodes = nodes.map((n) => n.country === 'JP' ? { ...n, online: false } : n)
  await waitFor(() => document.querySelector('svg[data-map-canvas] [data-node="101"]')?.dataset.markerState === 'offline')
  const allOffline = await state('markers-live-offline-after')
  const offline = allOffline.pins.find((p) => p.id === 101)
  check('实时聚合全离线改为红芯短横，title计数正确', offline?.markerState === 'offline' && offline.marker?.tag === 'circle' && offline.marker.detail?.tag === 'path' && offline.marker.fill !== online.marker.fill && offline.count === 5 && offline.offlineCount === 5 && /在线\s*0\s*台/.test(offline.title) && /离线\s*5\s*台/.test(offline.title))
  markerChecks('实时聚合全离线', allOffline)
  await screenshot('markers-aggregate-live-offline')
  nodes = ordinaryNodes
  await navigate()
}
async function flowChecks() {
  const snapshot = () => evaluate(() => {
    const panel = document.querySelector('.globe-panel')
    const ring = panel.querySelector('[data-map-flow-center]')
    return {
      clean: !panel.querySelector('.globe-flow-legend,[data-map-control="flow"],.globe-sweep,.globe-base,.globe-caption'),
      center: ring && [Number(ring.getAttribute('cx')), Number(ring.getAttribute('cy'))],
      centerBack: ring?.dataset.back,
      routes: [...panel.querySelectorAll('[data-map-flow-route]')].map((route) => ({
        end: [...route.querySelectorAll('.globe-flow-track')].at(-1).getAttribute('d').split(' ').slice(-2).map(Number),
        arrow: !!route.querySelector('.globe-flow-arrow')?.getAttribute('d'),
        active: route.dataset.active === 'true',
        back: !!route.querySelector('.globe-flow-back')?.getAttribute('d'),
      })),
      animation: [...panel.querySelectorAll('.globe-flow-pulse')].map((pulse) => {
        const style = getComputedStyle(pulse)
        return { state: style.animationPlayState, offset: parseFloat(style.strokeDashoffset), display: style.display }
      }),
    }
  })
  const ordinaryNodes = nodes
  const disabled = await snapshot()
  check('旧配置不画流向或中心圈', disabled.routes.length === 0 && disabled.center === null)
  nodes = [
    makeNode(201, 'Frankfurt 一号', 'DE', '欧洲'), makeNode(202, 'Frankfurt 中心', 'DE', '欧洲'),
    makeNode(203, 'Tokyo 一号', 'JP', '亚太'), makeNode(204, 'Tokyo 二号', 'JP', '亚太', false),
    makeNode(205, 'San Jose 一号', 'US', '美洲'), makeNode(206, 'Auckland 一号', 'NZ', '亚太', false),
    makeNode(207, '未定位节点', '', '亚太'),
  ]
  flowCenterId = '202'
  await media(true)
  await preferences('3d', '0')
  await waitFor(() => !!document.querySelector('[data-map-flow-center]'))
  const globe = await snapshot()
  check('3D 空间弧包含全部地点且不显示箭头', globe.clean && globe.routes.length === 3 && globe.routes.filter((route) => route.active).length === 2 && globe.routes.every((route) => !route.arrow))
  check('3D 保留光点的前后裁切，整组路线不受标签遮罩影响', await evaluate(() => {
    const routes = document.querySelector('.globe-flow-route')?.parentElement
    const pulses = [...(routes?.querySelectorAll('.globe-flow-pulse:not(.globe-flow-pulse-back)') ?? [])]
    return routes && !routes.hasAttribute('mask') && !routes.hasAttribute('clip-path')
      && pulses.length === 2 && pulses.every((pulse) => pulse.parentElement.querySelector(`mask[id="${pulse.getAttribute('mask')?.slice(5, -1)}"]`))
  }))
  const spatialGeometry = () => evaluate(() => {
    const svg = document.querySelector('svg[data-map-canvas]')
    const frame = svg.viewBox.baseVal
    const routes = [...svg.querySelectorAll('.globe-flow-route')]
    const layer = routes[0]?.parentElement
    const cx = Number(svg.dataset.cameraCx), cy = Number(svg.dataset.cameraCy), r = Number(svg.dataset.cameraR)
    const paths = [...svg.querySelectorAll('.globe-flow-track')].filter((path) => path.getAttribute('d'))
    const contains = (box, { x, y }) => x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height
    const sample = (path) => {
      const length = path.getTotalLength()
      const steps = Math.max(1, Math.ceil(length))
      return Array.from({ length: steps + 1 }, (_, i) => path.getPointAtLength(length * i / steps))
    }
    const visible = (path) => sample(path).some((p) => contains(frame, p))
    const labels = [...svg.querySelectorAll('.globe-label,.globe-stem')]
    const text = [...svg.querySelectorAll('.globe-label')]
    const trackBoxes = paths.map((path) => path.getBBox())
    // 光点沿同一条轨迹，按 2px 描边另留半个线宽。
    const pulseRadius = 1 / svg.getScreenCTM().a
    const leftEdge = Math.min(...trackBoxes.map(({ x }) => x)) - pulseRadius
    const rightEdge = Math.max(...trackBoxes.map(({ x, width }) => x + width)) + pulseRadius
    const labelGap = text.length && paths.length ? Math.min(...text.map((label) => {
      const { x, width } = label.getBBox()
      const halfStroke = parseFloat(getComputedStyle(label).strokeWidth) / 2
      const gap = label.getAttribute('text-anchor') === 'end' ? leftEdge - x - width : x - rightEdge
      return gap - halfStroke
    })) : null
    return {
      inFront: !!layer && labels.length > 0 && !layer.hasAttribute('mask') && !layer.hasAttribute('clip-path')
        && labels.every((label) => label.compareDocumentPosition(layer) & Node.DOCUMENT_POSITION_FOLLOWING),
      labelGap,
      anchors: text.map((label) => label.getAttribute('x')),
      raised: paths.some((path) => Array.from({ length: 21 }, (_, i) => path.getPointAtLength(path.getTotalLength() * i / 20)).some((p) => Math.hypot(p.x - cx, p.y - cy) > r + 1)),
      inside: paths.every((path) => {
        if (!path.getAttribute('d')) return true
        const box = path.getBBox()
        return box.x >= frame.x + 2 && box.x + box.width <= frame.x + frame.width - 2
          && box.y >= frame.y + 2 && box.y + box.height <= frame.y + frame.height - 2
      }),
      visibleRoutes: routes.filter((route) => paths.some((path) => route.contains(path) && visible(path))).length,
      data: paths.map((path) => path.getAttribute('d')).join('|'),
    }
  })
  check('3D 弧线抬出地球轮廓并在画布留白内', (await spatialGeometry()).raised && (await spatialGeometry()).inside)
  await screenshot('flow-3d-dark')
  flowCenterId = '205'
  await navigate()
  await waitFor(() => document.querySelector('[data-map-flow-center]')?.dataset.back === 'true')
  const rear = await snapshot()
  check('背面中心保留路线及虚线金圈且不显示箭头', rear.clean && rear.routes.length === 3 && rear.routes.every((route) => !route.arrow) && rear.routes.some((route) => route.back) && rear.centerBack === 'true' && await evaluate(() => !document.querySelector('.hit[data-node="205"]')))
  await screenshot('flow-3d-center-behind')
  const frozenGeometry = (await spatialGeometry()).data
  await motion(true)
  await waitFor((before) => [...document.querySelectorAll('.globe-flow-track')].map((path) => path.getAttribute('d')).join('|') !== before, frozenGeometry)
  check('自转重投影空间弧时保留所有线路', (await snapshot()).routes.length === 3)
  await motion(false)
  for (const width of [1440, 390, 320]) {
    await viewport(width, width === 320 ? 720 : width === 390 ? 844 : 1000)
    for (const dark of [false, true]) {
      await media(dark)
      for (const zoom of [50, 100, 150]) {
        await evaluate((value) => {
          const input = document.querySelector('.globe-controls input')
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, String(value))
          input.dispatchEvent(new Event('input', { bubbles: true }))
        }, zoom)
        await waitFor((value) => document.querySelector('.globe-controls output')?.textContent === `${value}%`, zoom)
        const spatial = await spatialGeometry()
        const map = await state()
        if (width <= 720) {
          check(`空间弧/${width}/${dark ? '暗' : '亮'}/${zoom}%：保留信标且无两侧文字和引线`,
            map.pins.length > 0 && map.nameLabels === 0 && map.stems === 0)
        } else {
          check(`空间弧/${width}/${dark ? '暗' : '亮'}/${zoom}%：左右文字与线路、光点有实际间距`,
            spatial.inFront && spatial.labelGap >= 8, `最小间距 ${spatial.labelGap?.toFixed(2)}px`)
          check(`空间弧/${width}/${dark ? '暗' : '亮'}/${zoom}%：所有正面标签保留单行全名和固定字形`,
            map.nameLabels === map.pins.length && map.memberLabels.every(({ fontSize, lengthAdjusted }) => fontSize === 12 && !lengthAdjusted)
            && map.memberLabels.some(({ id, text, end, singleLine }) => id === 201 && singleLine
              && text.replace(/\s/gu, '') === (end ? 'FrankfurtamMain·DE' : 'DE·FrankfurtamMain')))
        }
        check(`空间弧/${width}/${dark ? '暗' : '亮'}/${zoom}%：背面中心线路按画布裁切并保持可见`, (await snapshot()).routes.length === 3
          && (zoom > 100 ? spatial.visibleRoutes > 0 : spatial.inside && spatial.visibleRoutes === 3) && !(await state()).overflow)
      }
    }
    await screenshot(`flow-3d-behind-${width}`)
  }
  await viewport(1440, 1000)
  await media(true)
  flowCenterId = '202'
  await preferences('3d', '0')
  await mode('2d')
  const flat = await snapshot()
  const nearCenter = ([x, y]) => Math.hypot(x - flat.center[0], y - flat.center[1]) < 0.02
  check('2D 同地点共享线路且无箭头，离线仅保留静态线', flat.routes.length === 3 && flat.animation.length === 2 && flat.routes.every((route) => !route.arrow && nearCenter(route.end)))
  await waitFor((offset) => {
    const pulse = document.querySelector('.globe-flow-pulse')
    return parseFloat(getComputedStyle(pulse).strokeDashoffset) < offset - 0.2
  }, flat.animation[0].offset)
  check('2D 光点沿 SVG 路径从源点向中心推进', flat.animation.every((item) => item.state === 'running'))
  await screenshot('flow-2d-dark')
  check('2D 移除中心说明与流向暂停按钮', flat.clean)
  await media(false, true)
  const reduced = await snapshot()
  check('减弱动态效果保留线路并隐藏光点', reduced.routes.length === 3 && reduced.routes.every((route) => !route.arrow) && reduced.animation.every((item) => item.display === 'none'))
  await media(false)
  await viewport(320, 720)
  check('320px 可见流向且页面不横向溢出', (await snapshot()).routes.length === 3 && !(await state()).overflow)
  await screenshot('flow-2d-light-mobile')
  await viewport(1440, 1000)
  await evaluate(() => [...document.querySelectorAll('.group-tab')].find((button) => button.firstChild?.textContent.trim() === '亚太')?.click())
  await waitFor(() => !document.querySelector('[data-map-flow-center]'))
  check('当前分组不含中心时不画线路', (await snapshot()).routes.length === 0 && (await snapshot()).center === null)

  flowMode = 'auto'
  hubNodeId = null
  streamHubNodeId = 202
  await navigate()
  await waitFor(() => document.querySelector('[data-map-flow-center]')?.dataset.mapFlowCenter === '202')
  await evaluate(() => { window.mapMigrationPage = true })
  check('自动使用 WebSocket 里的中心节点', await evaluate(() => document.querySelector('[data-map-flow-center]')?.dataset.mapFlowCenter === '202'))
  streamHubNodeId = undefined
  flowSocket.destroy()
  await waitFor(() => !document.querySelector('[data-map-flow-center]'))
  check('迁移未确认期间清除旧中心和线路', (await snapshot()).routes.length === 0)
  hubNodeId = 205
  await waitFor(() => document.querySelector('[data-map-flow-center]')?.dataset.mapFlowCenter === '205')
  check('REST 降级时不刷新页面即切到新中心，旧中心仍在线', await evaluate(() => window.mapMigrationPage === true
    && !!document.querySelector('[data-map-flow-center="205"]') && document.querySelector('.hit[data-node="201"]')?.dataset.online === '1'))
  hubNodeId = undefined
  await navigate()
  check('旧 Hub 缺少中心字段时自动模式不回退到旧手动 ID', (await snapshot()).center === null)
  flowMode = 'off'
  hubNodeId = 205
  await navigate()
  check('关闭模式忽略自动中心和手动 ID', (await snapshot()).center === null)
  hubNodeId = undefined
  flowMode = undefined

  nodes = nodes.map((node) => node.id === 202 ? { ...node, online: false } : node)
  await navigate()
  const offline = await snapshot()
  check('指定中心离线时，同地点其他成员在线也不播放', offline.routes.length === 3 && offline.animation.length === 0)
  flowCenterId = '999'
  await navigate()
  check('无匹配 ID 时回到普通地图', (await snapshot()).routes.length === 0 && (await snapshot()).center === null)
  nodes = [
    makeNode(31, 'Andalusia-01, ES (JCloud)', 'ES', 'Europe'),
    makeNode(32, 'ES-unknown', 'ES', 'Europe'), makeNode(33, 'Singapore 中心', 'SG', 'Asia'),
  ]
  flowCenterId = '33'
  await preferences('3d', '0')
  check('实际西班牙节点识别为 Andalusia，未知城市仍显示 Spain', await evaluate(() => {
    const labels = [...document.querySelectorAll('.globe-reg span')].map((item) => item.textContent.trim())
    return labels.includes('Andalusia') && labels.includes('Spain')
  }))
  for (const width of [1440, 320]) {
    await viewport(width, width === 320 ? 844 : 1000)
    for (const selectedMode of ['3d', '2d']) {
      await mode(selectedMode)
      await allRegions()
      await evaluate(() => [...document.querySelectorAll('.globe-reg')].find((button) => button.querySelector('span')?.textContent.trim() === 'Andalusia')?.click())
      await waitFor(() => document.querySelectorAll('[data-slot="card"] h3').length === 1 && !!document.querySelector('.hit[data-node="31"]'))
      await sleep(250)
      const tag = `Andalusia/${selectedMode}/${width}`
      const location = await state(tag)
      const flow = await snapshot()
      check(`${tag}：筛选定位到实际节点，保留完整名称`, JSON.stringify(location.cards) === JSON.stringify(['Andalusia-01, ES (JCloud)']) && location.pins.some((pin) => pin.id === 31) && !location.overflow)
      if (width <= 720) {
        check(`${tag}：筛选后仍无两侧文字和引线`, location.nameLabels === 0 && location.stems === 0)
      } else if (selectedMode === '3d') {
        check(`${tag}：单行标签保留国家代码和行政区全名`, location.memberLabels.some((label) => label.singleLine &&
          label.id === 31 && label.text.replace(/\s/gu, '') === (label.end ? 'Andalusia·ES' : 'ES·Andalusia')))
      }
      check(`${tag}：地区筛选不缩减地图线路且没有箭头`, flow.routes.length === 2 && flow.routes.every((route) => !route.arrow))
      if (selectedMode === '3d' && width === 1440) {
        await clearPointer()
        const target = await pinTarget(31, true)
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: target.x, y: target.y })
        await waitFor(() => document.querySelector('.globe-node-tooltip-heading')?.textContent === 'Andalusia')
        check(`${tag}：悬停信标显示完整地点与节点`, await evaluate(() => !!document.querySelector('[data-map-tooltip-member="31"]')))
        await clearPointer()
      }
      await screenshot(`flow-andalusia-${selectedMode}-${width}`)
    }
  }

  // 这个视角下抬高的空间弧曾穿过右列，移动视角后文字列仍留在弧线外。
  nodes = [
    makeNode(81, 'Center', 'JP', ''), makeNode(82, 'Source', 'AU', ''),
    makeNode(83, 'Label carries text', 'NZ', ''), makeNode(84, 'Left region', 'SG', ''),
  ]
  const previousSettings = locationSettings
  locationSettings = { mapNodeLocations: '81|JP|Center|166|50\n82|AU|Source|166|-50\n83|NZ|Label carries text|152|2\n84|SG|Left region|40|0' }
  flowCenterId = '81'
  await viewport(1440, 1000)
  await preferences('3d', '0')
  const clearance = await spatialGeometry()
  check('原先相交的右列与空间弧之间留白，三条线路保持可见',
    clearance.labelGap >= 8 && clearance.visibleRoutes === 3, `最小间距 ${clearance.labelGap?.toFixed(2)}px`)
  await screenshot('flow-3d-label-clearance')
  await mouseDrag(47, 0)
  const rotated = await spatialGeometry()
  const columns = new Set(clearance.anchors)
  check('旋转后两列横向位置稳定，文字仍在流动线外', rotated.data !== clearance.data
    && rotated.anchors.length > 0 && rotated.anchors.every((x) => columns.has(x)) && rotated.labelGap >= 8,
  `最小间距 ${rotated.labelGap?.toFixed(2)}px`)
  locationSettings = previousSettings
  flowCenterId = undefined
  nodes = ordinaryNodes
  await preferences(null, null)
}

async function appearanceChecks() {
  const layout = ({ panel, host, side, toolbar }) => JSON.stringify([panel, host, side, toolbar])
  await preferences('3d', '0')
  for (const width of [1440, 768, 721, 720, 390, 320]) {
    await viewport(width, width <= 390 ? 844 : 1000)
    for (const selectedMode of ['3d', '2d']) {
      await mode(selectedMode)
      for (const dark of [false, true]) {
        await media(dark)
        await resetZoom()
        const normal = await state()
        const before = layout(normal)
        for (const percent of [50, 100, 150]) {
          await evaluate((value) => {
            const input = document.querySelector('.globe-controls input')
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, String(value))
            input.dispatchEvent(new Event('input', { bubbles: true }))
          }, percent)
          await waitFor((value) => document.querySelector('.globe-controls output')?.textContent === `${value}%`, percent)
          await sleep(250) // 等待缩放触发的 ResizeObserver 和标签留白重新计算。
          const tag = `简化地图/${selectedMode}/${width}/${dark ? '暗' : '亮'}/${percent}%`
          const snapshot = await state(tag)
          layoutChecks(tag, snapshot)
          check(`${tag}：卡片、画布、地区侧栏及工具栏位置和尺寸固定`, layout(snapshot) === before)
          check(`${tag}：移除流向说明、独立暂停、扫掠和底注`, await evaluate(() => !document.querySelector('.globe-flow-legend,[data-map-control="flow"],.globe-sweep,.globe-base,.globe-caption')))
          if (selectedMode === '3d') {
            const narrow = width <= 720
            check(`${tag}：球体随倍率放大且不超过缩放上限`, percent <= 100
              ? Math.abs(snapshot.cameraView.r - normal.cameraView.r * percent / 100) < 0.01
              : snapshot.cameraView.r > normal.cameraView.r && snapshot.cameraView.r <= normal.cameraView.r * percent / 100 + 0.01)
            if (!narrow) {
              check(`${tag}：所有正面标签保留单行全名，国家码位于球体一侧`, snapshot.nameLabels === snapshot.pins.length
                && snapshot.memberLabels.some(({ id, text, end, singleLine }) => id === 3 && singleLine
                  && text.replace(/\s/gu, '') === (end ? 'FrankfurtamMain·DE' : 'DE·FrankfurtamMain')))
              check(`${tag}：所有标签字号和字宽保持固定`, snapshot.memberLabels.every((label) => {
                const initial = normal.memberLabels.find((item) => item.key === label.key && item.end === label.end)
                return label.fontSize === 12 && !label.lengthAdjusted && (!initial || Math.abs(initial.w - label.w) < 0.05)
              }))
              check(`${tag}：标签横坐标固定成两列`, [true, false].every((end) =>
                new Set(snapshot.memberLabels.filter((label) => label.end === end).map((label) => label.anchor)).size === 1))
            }
            if (snapshot.horizontalClipped.length > 0 && percent === 150) {
              const clippedAtEdge = await evaluate(() => {
                const svg = document.querySelector('svg[data-map-canvas]')
                const view = svg.getBoundingClientRect()
                return [...svg.querySelectorAll('text.globe-label')].some((label) => {
                  const box = label.getBoundingClientRect()
                  const left = box.left < view.left - 3
                  if (!left && box.right <= view.right + 3) return false
                  const y = box.y + box.height / 2
                  const edge = left ? view.left : view.right
                  const dx = left ? 2 : -2
                  label.style.pointerEvents = 'bounding-box'
                  try {
                    return document.elementsFromPoint(edge + dx, y).includes(label)
                      && !document.elementsFromPoint(edge - dx, y).includes(label)
                  } finally {
                    label.style.removeProperty('pointer-events')
                  }
                })
              })
              check(`${tag}：超宽文字在画布边缘实际被裁切`, clippedAtEdge)
            }
            const visibleEdges = await evaluate((narrow) => {
              const ocean = document.querySelector('.globe-ocean')
              const { x, y, width, height } = ocean.getBBox()
              const matrix = ocean.getScreenCTM()
              // 命中检测遵守实际裁切，单独测量圆的 BBox 会漏掉两侧被裁掉的回归。
              ocean.style.pointerEvents = 'fill'
              try {
                const sides = [[x + 1, y + height / 2], [x + width - 1, y + height / 2]]
                if (narrow) sides.push([x + width / 2, y + 1], [x + width / 2, y + height - 1])
                return sides.map(([edgeX, edgeY]) => {
                  const point = new DOMPoint(edgeX, edgeY).matrixTransform(matrix)
                  return document.elementsFromPoint(point.x, point.y).includes(ocean)
                })
              } finally {
                ocean.style.removeProperty('pointer-events')
              }
            }, narrow)
            check(`${tag}：${narrow ? '球体完整可见' : '球体左右边缘实际可见'}`, visibleEdges.every(Boolean), JSON.stringify(visibleEdges))
          }
          if (percent === 100 || (selectedMode === '3d' && percent === 150)) {
            await screenshot(`appearance-${selectedMode}-${width}-${dark ? 'dark' : 'light'}${percent === 150 ? '-zoomed' : ''}`)
          }
        }
      }
    }
  }
}

async function denseMobileMapChecks() {
  const previousNodes = nodes
  const previousSettings = locationSettings
  const places = Array.from({ length: 36 }, (_, i) => ({
    id: 3200 + i, name: `Station ${i + 1} Research Campus`, lon: 28 + i % 9 * 12, lat: 8 + Math.floor(i / 9) * 13,
  }))
  nodes = places.map(({ id, name }, i) => makeNode(id, name, 'CN', '多地区', i > 0))
  locationSettings = { mapNodeLocations: places.map(({ id, name, lon, lat }) => `${id}|CN|${name}|${lon}|${lat}`).join('\n') }
  for (const width of [320, 360, 430]) {
    await viewport(width, 900)
    await media(false)
    await preferences('3d', '0')
    const tag = `密集手机地图/${width}`
    const globe = await state(`${tag}/3D`)
    layoutChecks(`${tag}/3D`, globe)
    check(`${tag}：长标签未把 3D 画布撑高，仍保留全部地点信标`, globe.host.h <= globe.host.w * 0.66
      && globe.pins.length === places.length && globe.nameLabels === 0 && globe.stems === 0,
    `画布 ${globe.host.w}×${globe.host.h}，信标 ${globe.pins.length}，标签 ${globe.nameLabels}`)
    await mode('2d')
    const flat = await state(`${tag}/2D`)
    layoutChecks(`${tag}/2D`, flat)
    check(`${tag}：两种地图画布一样高，2D 完整世界贴合宽度`, Math.abs(flat.host.h - globe.host.h) <= 1
      && flat.host.h - flat.projection.h <= flat.host.w * 0.15 + 10 && flat.pins.length === places.length)
    const countOnOneLine = await evaluate(() => {
      const dot = document.querySelector('.globe-reg-dot')
      if (!dot) return false
      const tally = dot.parentElement
      const digit = document.createRange()
      digit.selectNode(tally.firstChild)
      const { top, bottom } = digit.getBoundingClientRect()
      const dotBox = dot.getBoundingClientRect()
      return dotBox.top >= top && dotBox.bottom <= bottom
    })
    check(`${tag}：地区台数与离线提示在同一行`, countOnOneLine)
  }
  nodes = previousNodes
  locationSettings = previousSettings
}

async function gestureChecks() {
  await viewport(1440, 900)
  const deviceScale = await evaluate(() => devicePixelRatio)
  for (const selectedMode of ['3d', '2d']) {
    await preferences(selectedMode, '0')
    const initial = await state(`${selectedMode}/鼠标手势前`)
    const wheelPoint = { x: initial.host.x + initial.host.w / 2, y: initial.host.y + initial.host.h / 2 }
    // CDP 的滚轮增量在此处按设备像素发送，页面事件按 CSS 像素接收。
    const wheel = (deltaY, at = wheelPoint) => send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...at, deltaX: 0, deltaY: deltaY * deviceScale })
    const pageY = await evaluate(() => scrollY)
    await wheel(-160)
    await waitFor(() => document.querySelector('.globe-controls output')?.textContent === '110%')
    const larger = await state(`${selectedMode}/滚轮放大`)
    const unchanged = (after) => JSON.stringify([after.panel, after.host, after.side, after.toolbar]) === JSON.stringify([initial.panel, initial.host, initial.side, initial.toolbar])
    check(`${selectedMode}：滚轮放大实际投影，卡片尺寸和页面滚动位置固定`, geometry(larger) !== geometry(initial) && unchanged(larger)
      && (selectedMode === '2d' || Math.abs(larger.projection.w / initial.projection.w - 1.1) < 0.01) && await evaluate(() => scrollY) === pageY)
    await wheel(160)
    await waitFor(() => document.querySelector('.globe-controls output')?.textContent === '100%')
    const smaller = await state()
    check(`${selectedMode}：滚轮缩小，恢复原投影与卡片尺寸`, geometry(smaller) === geometry(initial) && unchanged(smaller))
    await wheel(-24)
    await waitFor(() => document.querySelector('.globe-controls output')?.textContent === '105%')
    check(`${selectedMode}：单次小幅滚动也能缩放`, unchanged(await state()))
    await wheel(1200)
    await waitFor(() => document.querySelector('.globe-controls output')?.textContent === '50%')
    await wheel(-2400)
    await waitFor(() => document.querySelector('.globe-controls output')?.textContent === '150%')
    check(`${selectedMode}：真实滚轮到达两端，画布尺寸固定`, unchanged(await state()) && await evaluate(() => scrollY) === pageY)
    await resetZoom()
    await mouseDrag(43, 0)
    const right = await state()
    await mouseDrag(-43, 0)
    const left = await state()
    await mouseDrag(0, 36)
    const down = await state()
    await mouseDrag(0, -36)
    const up = await state()
    check(`${selectedMode}：100% 可向右、左、下、上拖动，页面与卡片留在原位`, right.cameraLongitude < initial.cameraLongitude
      && left.cameraLongitude > right.cameraLongitude && down.cameraLatitude > left.cameraLatitude && up.cameraLatitude < down.cameraLatitude
      && geometry(right) !== geometry(initial) && geometry(down) !== geometry(left)
      && [right, left, down, up].every((sample) => unchanged(sample) && sample.drag === 'false')
      && await evaluate(() => location.pathname === '/' && scrollY === 0))
    await wheel(240, { x: initial.side.x + initial.side.w / 2, y: initial.side.y + initial.side.h / 2 })
    await waitFor(() => scrollY > 0)
    check(`${selectedMode}：鼠标移出画布后滚轮正常滚动页面`, (await state()).zoom === 100)
  }
  await viewport(390, 760)
  for (const selectedMode of ['3d', '2d']) {
    await preferences(selectedMode, '0')
    const initial = await state()
    await touchDrag(48, 0)
    const moved = await state()
    check(`${selectedMode}：触屏横向拖动地图`, moved.cameraLongitude !== initial.cameraLongitude && moved.drag === 'false')
    await touchDrag(0, -120)
    const scroll = await evaluate(() => scrollY)
    const after = await state()
    check(`${selectedMode}：触屏竖向滑动仍滚动页面`, scroll > 25 && after.cameraLatitude === moved.cameraLatitude && after.drag === 'false', `scrollY=${scroll}, latitude=${moved.cameraLatitude}→${after.cameraLatitude}`)
  }
}

async function compactRegionChecks() {
  const ordinaryNodes = nodes
  const panel = () => evaluate(() => {
    const root = document.querySelector('.globe-panel'), list = root.querySelector('.globe-regions')
    const regionCount = root.querySelector('.globe-side-count')
    return {
      height: root.getBoundingClientRect().height, atlasHeight: root.querySelector('.globe-atlas').getBoundingClientRect().height,
      page: Number(list.dataset.regionPage || 1), pages: Number(list.dataset.regionPages || 1),
      total: Number(list.dataset.regionTotal), regionCount: Number(regionCount.textContent),
      separateTotalRow: list.innerText.includes('全部节点'),
      countAligned: Math.abs(regionCount.getBoundingClientRect().right - list.getBoundingClientRect().right) <= 0.5,
      clear: !!list.querySelector('[aria-label="清除地区筛选"]'),
      keys: [...root.querySelectorAll('[data-region-key]')].map((button) => button.dataset.regionKey),
      prev: root.querySelector('[aria-label="上一页地区"]')?.disabled,
      next: root.querySelector('[aria-label="下一页地区"]')?.disabled,
    }
  })
  const turn = async (next = true, physical = false) => {
    const before = await panel()
    const label = next ? '下一页地区' : '上一页地区'
    if (physical) {
      const target = await evaluate((label) => {
        const button = document.querySelector('button[aria-label="' + label + '"]')
        button.scrollIntoView({ block: 'nearest' })
        const rect = button.getBoundingClientRect()
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
      }, label)
      await clickAt(target, true)
    } else await evaluate((label) => document.querySelector('button[aria-label="' + label + '"]').click(), label)
    await waitFor((page) => Number(document.querySelector('.globe-regions').dataset.regionPage) !== page, before.page)
    await sleep(100)
  }
  const heights = new Map()
  for (const before of BASELINE_DIST ? [true, false] : [false]) {
    servingDist = before ? BASELINE_DIST : DIST
    for (const width of [1440, 900, 768, 390, 320]) {
      await viewport(width, 1000)
      for (const flow of [false, true]) {
        flowCenterId = flow ? '5' : undefined
        for (const selectedMode of ['3d', '2d']) {
          await preferences(selectedMode, '0')
          const tag = [width, selectedMode, flow ? 'flow' : 'plain'].join('/')
          const snapshot = await state('compact-' + (before ? 'before-' : '') + tag)
          const measured = await panel()
          if (before) { heights.set(tag, { ...measured, projection: snapshot.projection }); continue }
          if (heights.has(tag) && selectedMode === '2d') {
            const old = heights.get(tag)
            check(tag + '：2D 完整世界保持对照版的大小', Math.abs(snapshot.projection.w - old.projection.w) < 0.5)
          }
          layoutChecks('紧凑/' + tag, snapshot)
          if (flow && width === 1440) await screenshot('compact-panel-' + selectedMode)
        }
      }
    }
  }
  const places = [...new Map(CITY_HINTS.map((hint) => [hint.country + ' · ' + hint.name, hint])).values()].slice(0, 36)
  const expectedKeys = [...places.map((hint) => hint.country + ' · ' + hint.name), 'unlocated'].sort()
  // 地图随地点数量增高。用多个分组标题占用侧栏高度，覆盖桌面多页布局。
  const fixture = places.map((hint, i) => makeNode(2000 + i, hint.name + '-01', hint.country, i < 32 ? `多地区 ${Math.floor(i / 8) + 1}` : '少地区'))
  const withUnlocated = [...fixture, makeNode(2999, '无位置节点', '', '多地区 4')]
  nodes = withUnlocated
  flowCenterId = '2000'
  for (const width of [1440, 768, 320]) for (const selectedMode of ['3d', '2d']) {
    await viewport(width, 1000)
    await preferences(selectedMode, '0')
    const tag = '地区分页/' + width + '/' + selectedMode
    const first = await panel(), initialMap = await state(tag + '/first')
    check(tag + '：页数与每页容量准确', first.total === expectedKeys.length && first.pages >= 2 && first.keys.length > 0 && first.keys.length < expectedKeys.length && first.prev === true && first.next === false)
    check(tag + '：地区总数在标题右侧，无额外总数行', first.regionCount === expectedKeys.length && !first.separateTotalRow && first.countAligned && !first.clear, JSON.stringify(first))
    const seen = [...first.keys]
    for (let page = 2; page <= first.pages; page++) {
      await turn(true, width === 320)
      const current = await panel(), snapshot = await state(tag + '/' + page)
      seen.push(...current.keys)
      check(tag + '：第 ' + page + ' 页不撑高面板、不改变地图或筛选', current.page === page && Math.abs(current.height - first.height) <= 1 && geometry(snapshot) === geometry(initialMap) && snapshot.cards.length === expectedKeys.length && !snapshot.overflow)
      check(tag + '：第 ' + page + ' 页保留地区总数', current.regionCount === expectedKeys.length && current.countAligned)
    }
    const last = await panel()
    check(tag + '：所有地区可翻页到达且无重复遗漏，末页正确禁用', JSON.stringify(seen.sort()) === JSON.stringify(expectedKeys) && last.next === true && last.prev === false)
    await screenshot('region-pages-' + width + '-' + selectedMode)
    await evaluate(() => document.querySelector('[aria-label="上一页地区"]').focus())
    await keyPress('Enter')
    check(tag + '：键盘 Enter 可以翻页', (await panel()).page === first.pages - 1)
    const selectedKey = (await panel()).keys[0]
    const targetName = fixture.find((node) => {
      const place = places[node.id - 2000]
      return place.country + ' · ' + place.name === selectedKey
    }).name
    await evaluate((key) => [...document.querySelectorAll('[data-region-key]')].find((button) => button.dataset.regionKey === key).click(), selectedKey)
    await waitFor(() => document.querySelectorAll('[data-slot="card"] h3').length === 1)
    const selected = await panel()
    await evaluate(() => document.querySelector('[data-slot="card"] h3').click())
    await waitFor(() => /^\/node\/\d+$/.test(location.pathname) && !!document.querySelector('h2'))
    await evaluate(() => [...document.querySelectorAll('header button')].find((button) => button.textContent.trim() === '地图控件验收').click())
    await ready()
    await waitFor(() => document.querySelectorAll('[data-slot="card"] h3').length === 1)
    await sleep(250) // 等待重新挂载后的 ResizeObserver 完成容量测量。
    check(tag + '：从详情返回恢复选中地区所在页与筛选', (await panel()).page === selected.page && (await panel()).keys.includes(selectedKey) && (await state()).cards[0] === targetName)
    await turn()
    check(tag + '：翻页保留已选地区与节点筛选', (await state()).cards[0] === targetName && (await state()).cards.length === 1 && (await panel()).page === selected.page + 1)
    await allRegions()
    await waitFor((count) => document.querySelectorAll('[data-slot="card"] h3').length === count, expectedKeys.length)
    check(tag + '：选中地区翻出当前页后仍可清除筛选', !(await panel()).clear)
    await evaluate(() => [...document.querySelectorAll('.group-tab')].find((button) => button.firstChild?.textContent.trim() === '少地区').click())
    await waitFor(() => document.querySelector('.globe-regions')?.dataset.regionTotal === '4')
    const small = await panel()
    check(tag + '：切小分组回到有效页码并隐藏分页', small.page === 1 && small.pages === 1 && small.keys.length === 4 && small.prev === undefined && small.next === undefined)
    check(tag + '：切换顶部分组后更新地区总数', small.regionCount === 4 && small.countAligned)
  }
  await viewport(1440, 1000)
  await preferences('3d', '0')
  await turn()
  const resizeKey = (await panel()).keys[0]
  await evaluate((key) => [...document.querySelectorAll('[data-region-key]')].find((button) => button.dataset.regionKey === key).click(), resizeKey)
  await viewport(320, 1000)
  await sleep(250)
  check('改变窗口宽度后选中地区仍在当前页', (await panel()).keys.includes(resizeKey) && (await state()).cards.length === 1)
  await allRegions()
  if ((await panel()).page === 1) await turn()
  nodes = fixture.slice(0, 5)
  await waitFor(() => document.querySelector('.globe-regions')?.dataset.regionTotal === '5')
  check('实时删除地区后纠正页码，未出现空白页', (await panel()).page === 1 && (await panel()).pages === 1 && (await panel()).keys.length === 5)
  nodes = withUnlocated
  await waitFor((count) => Number(document.querySelector('.globe-regions')?.dataset.regionTotal) === count, expectedKeys.length)
  check('实时恢复地区后不复活旧末页', (await panel()).page === 1 && (await panel()).keys.length > 0)
  nodes = [
    makeNode(3100, 'Tokyo A1', 'JP', '常用节点'), makeNode(3101, 'Tokyo A2', 'JP', '常用节点', false),
    makeNode(3102, 'Osaka A', 'JP', '常用节点'), makeNode(3103, 'Singapore A', 'SG', '常用节点'),
    makeNode(3104, 'Tokyo B', 'JP', '备用节点'), makeNode(3105, 'Frankfurt B', 'DE', '备用节点'),
    makeNode(3106, 'Seattle B', 'US', '备用节点'), makeNode(3107, 'Hong Kong B', 'HK', '备用节点'),
    makeNode(3108, 'London Ungrouped', 'GB', ''), makeNode(3109, '未知位置', '', '无位置'),
  ]
  for (const width of [1440, 900, 768, 390, 320]) for (const selectedMode of ['3d', '2d']) {
    await viewport(width, 1000)
    await media(false)
    await preferences(selectedMode, '0')
    const grouped = await evaluate(() => {
      const root = document.querySelector('.globe-panel'), side = root.querySelector('.globe-side'), main = root.querySelector('.globe-main')
      const groups = [...root.querySelectorAll('.globe-region-group')]
      return {
        titles: groups.map((group) => group.querySelector('h3').textContent),
        columns: groups.map((group) => getComputedStyle(group.querySelector('.globe-region-grid')).gridTemplateColumns.split(' ').length),
        fullTitles: groups.every((group) => group.querySelector('h3').getBoundingClientRect().width >= group.getBoundingClientRect().width - 1),
        main: main.getBoundingClientRect().width, side: side.getBoundingClientRect().width,
        tokyo: [...root.querySelectorAll('[data-region-key="JP · Tokyo"]')].map((b) => [b.dataset.regionGroup, Number(b.querySelector('b').textContent)]),
        placed: [...root.querySelectorAll('[data-region-key] b')].reduce((sum, b) => sum + Number(b.textContent), 0),
      }
    })
    const tag = '分组地区/' + width + '/' + selectedMode
    check(tag + '：标题独占整行，组内列数正确，未分组独立展示', grouped.titles.length >= 2 && grouped.titles.every((title, i) => title === ['常用节点', '备用节点', '无位置', '未分组'][i]) && grouped.columns.every((n) => n === (width <= 720 ? 2 : 3)) && grouped.fullTitles, JSON.stringify(grouped))
    if (width >= 900) check(tag + '：左右等宽，地区区域较旧版加宽', Math.abs(grouped.main - grouped.side) <= 2)
    check(tag + '：同城按组独立计数，地区计数包含未定位节点', JSON.stringify(grouped.tokyo) === JSON.stringify([['常用节点', 2], ['备用节点', 1]]) && grouped.placed <= 10 && grouped.placed >= 8 && (await panel()).total === 9)
    layoutChecks(tag, await state())
    if ([1440, 390].includes(width)) await screenshot('grouped-regions-' + width + '-' + selectedMode + '-light')
    if (width === 1440) {
      const clip = await evaluate(() => { const r = document.querySelector('.globe-panel').getBoundingClientRect(); return { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height, scale: 1 } })
      const response = await send('Page.captureScreenshot', { format: 'png', clip })
      writeFileSync(join(OUT, 'grouped-panel-' + selectedMode + '.png'), Buffer.from(response.data, 'base64'))
    }
    await evaluate(() => document.querySelector('[data-region-group="常用节点"][data-region-key="JP · Tokyo"]').click())
    await waitFor(() => document.querySelectorAll('[data-slot="card"] h3').length === 2)
    const first = await state()
    const selected = await panel()
    check(tag + '：点击常用东京只筛两台，地图保持全部当前节点', JSON.stringify(first.cards) === JSON.stringify(['Tokyo A1', 'Tokyo A2']) && selected.total === 9)
    check(tag + '：已定位时地区计数仍按分组条目统计并对齐', selected.regionCount === 9 && selected.countAligned && selected.clear && await evaluate(() => document.querySelector('.globe-side-status')?.textContent === '已定位'))
    await evaluate(() => document.querySelector('[data-region-group="备用节点"][data-region-key="JP · Tokyo"]').click())
    await waitFor(() => document.querySelectorAll('[data-slot="card"] h3').length === 1)
    check(tag + '：点击同城另一分组正确切换，不误取消选择', (await state()).cards[0] === 'Tokyo B' && await evaluate(() => document.querySelectorAll('[data-region-key][aria-pressed="true"]').length === 1))
    await allRegions()
    check(tag + '：全部恢复10台与地图，组名不改变顶部分组选择', (await state()).cards.length === 10)
  }
  await viewport(1440, 1000)
  await media(true)
  await preferences('3d', '0')
  await screenshot('grouped-regions-1440-3d-dark')
  nodes = ordinaryNodes
  flowCenterId = undefined
  servingDist = DIST
}

async function locationConfirmationChecks() {
  nodes = [
    makeNode(40, 'North Bergen-01', 'US', 'Fixtures'),
    makeNode(41, 'Skopje-01', 'MK', 'Fixtures'),
    makeNode(43, 'Tirana-01', 'AL', 'Fixtures'),
    makeNode(44, '未知地点', '', 'Fixtures'),
    makeNode(45, '刚添加的节点', 'BF', 'Fixtures'),
    makeNode(46, 'Thessaloniki-01, GR (Host.AL)', 'GR', 'Fixtures'),
    makeNode(47, 'Johor-01', 'MY', 'Fixtures'),
    makeNode(48, 'Andalusia-01', 'ES', 'Fixtures'),
    makeNode(49, 'Johor Bahru-01, MY (Terabix)', 'MY', 'Fixtures'),
    makeNode(50, 'Málaga-01, ES (JCloud)', 'ES', 'Fixtures'),
  ]
  const chooseRegion = (key) => evaluate((value) => {
    const button = [...document.querySelectorAll('[data-region-key]')].find((row) => row.dataset.regionKey === value)
    if (!button) throw Error(`找不到地区 ${value}`)
    button.click()
  }, key)
  const places = [
    ['US · North Bergen', 40], ['MK · Skopje', 41], ['AL · Tirana', 43], ['BF', 45],
    ['GR · Thessaloniki', 46], ['MY · Johor', 47], ['ES · Andalusia', 48],
    ['MY · Johor Bahru', 49], ['ES · Málaga', 50],
  ]
  for (const modeName of ['2d', '3d']) {
    await preferences(modeName, '0')
    for (const [key, id] of places) {
      await chooseRegion(key)
      await waitFor((value) => document.querySelector(`.hit[data-node="${value}"]`) &&
        document.querySelectorAll('[data-slot="card"] h3').length === 1, id)
      check(`${modeName} ${key} 的信标与节点筛选一致`, true)
    }
    await chooseRegion('unlocated')
    await waitFor(() => document.querySelector('[data-slot="card"] h3')?.textContent === '未知地点')
    check(`${modeName} 未定位可筛选且无信标`, await evaluate(() => !document.querySelector('.hit[data-node="44"]')))
    await screenshot(`location-confirmation-${modeName}`)
  }
  locationSettings = {
    mapConfirmedOnly: true,
    mapNodeLocations: '40|US|North Bergen|-74.01208|40.80427\n44|GB|自定义小镇|0|52',
  }
  await preferences('2d', '0')
  await waitFor(() => !!document.querySelector('.hit[data-node="44"]'))
  check('确认模式保留已确认地点并将未确认城市回退到国家', await evaluate(() => {
    const keys = [...document.querySelectorAll('[data-region-key]')].map((row) => row.dataset.regionKey)
    return keys.includes('US · North Bergen') && keys.includes('MK') && keys.includes('AL') && keys.includes('GR') &&
      keys.some((key) => key.includes('自定义小镇')) && !keys.includes('MK · Skopje') &&
      !keys.includes('GR · Thessaloniki') && !keys.includes('unlocated')
  }))
}

async function paginationChecks() {
  const original = nodes
  const places = [...new Map(CITY_HINTS.map((hint) => [hint.country + hint.name, hint])).values()].slice(0, 18)
  nodes = places.map((place, i) => makeNode(4000 + i, place.name, place.country, '分组 ' + (i + 1)))
  const expected = places.map((place, i) => JSON.stringify(['分组 ' + (i + 1), place.country + ' · ' + place.name]))
  const inspectPage = () => evaluate(() => {
    const el = document.querySelector('.globe-region-groups'), rect = el.getBoundingClientRect(), root = document.querySelector('.globe-panel')
    const list = document.querySelector('.globe-regions'), host = root.querySelector('.globe-atlas').getBoundingClientRect()
    const cells = [...el.querySelectorAll('button,h3')]
    const title = root.querySelector('.globe-side-title'), heading = el.querySelector('h3'), city = el.querySelector('[data-region-key]')
    const titleStyle = getComputedStyle(title), headingStyle = getComputedStyle(heading.querySelector('button')), cityStyle = getComputedStyle(city)
    return { page: Number(list.dataset.regionPage), pages: Number(list.dataset.regionPages),
      hierarchy: {
        title: title.firstElementChild.textContent.trim(), semantic: title.tagName === 'H2' && heading.tagName === 'H3',
        titleProminent: parseFloat(titleStyle.fontSize) > parseFloat(cityStyle.fontSize) && Number(titleStyle.fontWeight) > Number(cityStyle.fontWeight) && titleStyle.color !== cityStyle.color,
        groupDistinct: Number(headingStyle.fontWeight) > Number(cityStyle.fontWeight) && Number(headingStyle.fontWeight) < Number(titleStyle.fontWeight) && headingStyle.backgroundColor === 'rgba(0, 0, 0, 0)' && parseFloat(headingStyle.borderLeftWidth) === 0,
        indented: city.getBoundingClientRect().left > heading.getBoundingClientRect().left,
      },
      keys: [...el.querySelectorAll('[data-region-key]')].map((button) => JSON.stringify([button.dataset.regionGroup, button.dataset.regionKey])),
      fits: el.scrollHeight <= el.clientHeight + 1 && cells.every((cell) => { const r = cell.getBoundingClientRect(); return r.top >= rect.top - 1 && r.bottom <= rect.bottom + 1 }),
      gutter: el.offsetWidth - el.clientWidth, scroll: el.scrollTop, w: host.width, h: host.height,
      next: root.querySelector('[aria-label="下一页地区"]')?.disabled,
      panelHeight: root.getBoundingClientRect().height,
      overflow: document.documentElement.scrollWidth > innerWidth + 1 }
  })
  const snapshots = new Map()
  for (const palette of ['default', 'gruvbox']) for (const dark of [false, true]) {
    gruvboxOn = palette === 'gruvbox'
    for (const width of [1440, 900, 768, 390, 320]) for (const selectedMode of ['3d', '2d']) {
      await viewport(width, 1000)
      await media(dark)
      await preferences(selectedMode, '0')
      const first = await inspectPage(), tag = `高度分页/${palette}/${dark ? '暗' : '亮'}/${width}/${selectedMode}`
      const seen = [...first.keys]
      check(tag + '：标题层级清晰，分组名为无底色无竖线的轻量文字', first.hierarchy.title === '地区分布' && first.hierarchy.semantic && first.hierarchy.titleProminent && first.hierarchy.groupDistinct && first.hierarchy.indented, JSON.stringify(first.hierarchy))
      check(tag + '：标题与地区均完整可见，没有内部滚动条', first.fits && first.gutter === 0 && first.scroll === 0 && !first.overflow && first.pages > 1, JSON.stringify(first))
      for (let page = 2; page <= first.pages; page++) {
        const previous = (await inspectPage()).page
        if (width === 320) {
          const point = await evaluate(() => { const r = document.querySelector('[aria-label="下一页地区"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })
          await clickAt(point, true)
        } else await evaluate(() => document.querySelector('[aria-label="下一页地区"]').click())
        await waitFor((previous) => Number(document.querySelector('.globe-regions').dataset.regionPage) !== previous, previous)
        const current = await inspectPage()
        seen.push(...current.keys)
        check(tag + '：第' + page + '页无裁切、无滚动，面板高度稳定', current.fits && current.gutter === 0 && Math.abs(current.panelHeight - first.panelHeight) <= 1 && !current.overflow)
      }
      check(tag + '：各分组地区可翻页到达，无遗漏和重复', JSON.stringify(seen) === JSON.stringify(expected) && (await inspectPage()).next === true)
      await evaluate(() => { document.querySelector('.globe-region-groups').scrollTop = 100 })
      check(tag + '：内容不会被滚轮或焦点挤入隐藏滚动区', (await inspectPage()).scroll === 0)
      const key = [palette, dark, width].join('/')
      if (selectedMode === '3d') snapshots.set(key, first)
      else {
        const globe = snapshots.get(key)
        check(tag + '：2D和3D画布尺寸一致', Math.abs(first.w - globe.w) <= 1 && Math.abs(first.h - globe.h) <= 1, `${globe.w}×${globe.h} / ${first.w}×${first.h}`)
        const flat = await state()
        const maximum = Math.min(flat.host.w - 2 * MAP_INSET, 2 * (flat.host.h - 2 * MAP_INSET))
        check(tag + '：完整世界保持2:1并最大化铺满可用区域', flat.projection && Math.abs(flat.projection.w - maximum) <= 2 && Math.abs(flat.projection.h * 2 - maximum) <= 2 && flat.nameLabels === 0)
      }
      await mode(selectedMode === '3d' ? '2d' : '3d')
      check(tag + '：切换2D/3D保留页码', (await inspectPage()).page === first.pages)
      await mode(selectedMode)
      if (width === 1440 || width === 390) {
        const clip = await evaluate(() => { const r = document.querySelector('.globe-panel').getBoundingClientRect(); return { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height, scale: 1 } })
        const shot = await send('Page.captureScreenshot', { format: 'png', clip })
        writeFileSync(join(OUT, `pagination-${palette}-${dark ? 'dark' : 'light'}-${width}-${selectedMode}.png`), Buffer.from(shot.data, 'base64'))
      }
    }
  }
  nodes = original
  gruvboxOn = false
}

async function countryChecks() {
  const original = nodes
  nodes = [
    makeNode(61, '德国节点', 'DE', '常用'),
    makeNode(62, '法国离线节点', 'FR', '常用', false),
    makeNode(63, '新加坡节点', 'SG', '常用'),
    makeNode(64, '已确认日本节点', 'US', '常用'),
    makeNode(65, '未定位节点', '', '常用'),
    makeNode(66, '巴西节点', 'BR', '其他'),
  ]
  locationSettings = { mapNodeLocations: '64|JP|Tokyo|139.6917|35.6895' }
  streamHubNodeId = 61
  const readCodes = () => evaluate(() => [...document.querySelectorAll('[data-map-country]')].map((path) => path.dataset.mapCountry).sort())
  const groupTab = (name) => evaluate((value) => [...document.querySelectorAll('.group-tab')].find((button) => button.firstChild?.textContent.trim() === value)?.click(), name)
  await preferences('2d', '0')
  check('2D：高亮覆盖离线节点、小国和已更正的国家；未定位节点无额外高亮', JSON.stringify(await readCodes()) === JSON.stringify(['BR', 'DE', 'FR', 'JP', 'SG']))
  const geometry = await evaluate(() => {
    const svg = document.querySelector('[data-map-canvas]')
    const { x, y, width: w, height: h } = svg.querySelector('[data-map-bounds]').getBBox()
    const inside = (selector, lon, lat) => svg.querySelector(selector)?.isPointInFill(new DOMPoint(x + w * (lon + 180) / 360, y + h * (90 - lat) / 180))
    const germany = '[data-map-country="DE"]'
    const france = '[data-map-country="FR"]'
    const border = svg.querySelector('.globe-border')
    return {
      borders: !!border?.getTotalLength() && getComputedStyle(border).stroke !== 'none',
      germany: inside(germany, 10, 51) && !inside(germany, 2, 46) && !inside(germany, 19, 52),
      france: inside(france, 2, 46) && !inside(france, 10, 51),
      otherLand: inside('.globe-land', 19, 52) && !inside('.globe-land', -40, 0),
      small: svg.querySelector('[data-map-country="SG"]').getBBox().width > 0,
    }
  })
  check('2D：真实国界与独立国土填充，无节点的普通陆地及海域保持可辨', Object.values(geometry).every(Boolean), JSON.stringify(geometry))
  await screenshot('countries-2d-desktop')
  await groupTab('常用')
  check('顶部分组切换移除组外高亮', JSON.stringify(await readCodes()) === JSON.stringify(['DE', 'FR', 'JP', 'SG']))
  await evaluate(() => document.querySelector('[data-region-key="DE"]').click())
  await waitFor(() => document.querySelectorAll('[data-slot="card"] h3').length === 1)
  check('点击地区筛选列表，仍高亮顶部分组的其他国家', JSON.stringify(await readCodes()) === JSON.stringify(['DE', 'FR', 'JP', 'SG']))
  nodes = [...nodes.filter((node) => node.id !== 61), makeNode(67, '西班牙节点', 'ES', '常用')]
  sendNodeSnapshot(flowSocket, 62)
  await waitFor(() => document.querySelector('[data-map-country="ES"]') && !document.querySelector('[data-map-country="DE"]'))
  check('实时完整快照同步新增与移除的高亮，无须刷新', JSON.stringify(await readCodes()) === JSON.stringify(['ES', 'FR', 'JP', 'SG']))
  await media(true)
  await preferences('3d', '0')
  check('3D：剔除背面高亮，正面仍绘制国界与已确认国家', await evaluate(() => {
    const svg = document.querySelector('[data-map-canvas]')
    const japan = svg.querySelector('[data-map-country="JP"]')
    const { x, y, width, height } = japan.getBBox()
    const { cameraCx, cameraCy, cameraR } = svg.dataset
    return svg.querySelector('.globe-border')?.getTotalLength() > 0 && !svg.querySelector('[data-map-country="BR"]')
      && width > 0 && height > 0 && Math.hypot(x + width / 2 - cameraCx, y + height / 2 - cameraCy) < Number(cameraR)
  }))
  await screenshot('countries-3d-desktop')
  await viewport(390, 844)
  await screenshot('countries-3d-mobile')
  await mode('2d')
  check('手机切回 2D 后恢复全球高亮', (await readCodes()).includes('BR') && !(await state()).overflow)
  await screenshot('countries-2d-mobile')
  nodes = original
  streamHubNodeId = undefined
  flowSocket?.destroy()
  locationSettings = {}
}

async function colorChecks() {
  const sample = () => evaluate(async () => {
    const svg = document.querySelector('svg[data-map-canvas]')
    const panel = document.querySelector('.globe-panel')
    const model = svg.querySelector('g[aria-hidden="true"]')
    const clone = svg.cloneNode(true)
    const copy = (source, target) => {
      const style = getComputedStyle(source)
      for (const key of ['fill', 'stroke', 'stroke-width', 'stroke-opacity', 'fill-opacity', 'opacity', 'stop-color', 'stop-opacity']) {
        target.style.setProperty(key, style.getPropertyValue(key).replace(/url\(["']?[^)]*#([^)"']+)["']?\)/g, 'url(#$1)'))
      }
      for (let i = 0; i < source.children.length; i++) copy(source.children[i], target.children[i])
    }
    copy(svg, clone)
    const cloneModel = clone.querySelector('g[aria-hidden="true"]')
    for (const child of [...clone.children]) if (child.tagName !== 'defs' && child !== cloneModel) child.remove()
    for (const path of cloneModel.querySelectorAll('.globe-coast,.globe-wire,.globe-border,.globe-country')) path.remove()
    const bounds = svg.viewBox.baseVal
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
    clone.setAttribute('width', bounds.width)
    clone.setAttribute('height', bounds.height)
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(bounds.width * 3)
    canvas.height = Math.ceil(bounds.height * 3)
    const ctx = canvas.getContext('2d')
    const cardSurface = panel.closest('[data-home-panel]') ?? panel
    ctx.fillStyle = getComputedStyle(cardSurface).backgroundColor
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    const card = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3)
    const image = new Image()
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(clone))
    await image.decode()
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    const land = [], sea = []
    const globe = panel.dataset.mapMode === '3d'
    const cx = Number(svg.dataset.cameraCx), cy = Number(svg.dataset.cameraCy), radius = Number(svg.dataset.cameraR)
    const map = svg.querySelector('[data-map-bounds]')
    const box = globe ? { x: cx - radius * 0.65, y: cy - radius * 0.65, width: radius * 1.3, height: radius * 1.3 } : map.getBBox()
    const fill = model.querySelector('.globe-land')
    for (let row = 1; row < 25; row++) for (let column = 1; column < 25; column++) {
      const x = box.x + box.width * column / 25, y = box.y + box.height * row / 25
      if (globe && Math.hypot(x - cx, y - cy) > radius * 0.65) continue
      const pixel = [...ctx.getImageData(Math.floor((x - bounds.x) * 3), Math.floor((y - bounds.y) * 3), 1, 1).data].slice(0, 3)
      ;(fill.isPointInFill(new DOMPoint(x, y)) ? land : sea).push(pixel)
    }
    const rgb = (value) => {
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = value
      ctx.fillRect(0, 0, 1, 1)
      return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3)
    }
    const paint = (selector, key = 'stroke') => rgb(getComputedStyle(svg.querySelector(selector))[key])
    const country = svg.querySelector('.globe-country')
    const border = svg.querySelector('.globe-border')
    return {
      land, sea, card, landFill: paint('.globe-land', 'fill'), coast: paint('.globe-coast'),
      country: country ? paint('.globe-country', 'fill') : null,
      border: border ? paint('.globe-border') : null,
      page: rgb(getComputedStyle(document.body).backgroundColor),
      themeColor: rgb(document.querySelector('meta[name="theme-color"]').content),
      track: paint('.globe-flow-route[data-active="true"] .globe-flow-track:not(.globe-flow-back)'),
      trackOpacity: Number(getComputedStyle(svg.querySelector('.globe-flow-track:not(.globe-flow-back)')).opacity),
      pulse: paint('.globe-flow-pulse'), center: paint('.globe-flow-center'),
    }
  })
  const light = (rgb) => rgb.reduce((sum, channel, index) => {
    const value = channel / 255
    return sum + (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4) * [0.2126, 0.7152, 0.0722][index]
  }, 0)
  const contrast = (a, b) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05)
  const brightness = (rgb) => rgb.reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i], 0)
  const mean = (pixels) => [0, 1, 2].map((i) => pixels.reduce((sum, pixel) => sum + pixel[i], 0) / pixels.length)
  const over = (color, alpha, background) => color.map((value, i) => value * alpha + background[i] * (1 - alpha))
  const captures = new Map()
  flowCenterId = '5'
  for (const before of BASELINE_DIST ? [true, false] : [false]) {
    servingDist = before ? BASELINE_DIST : DIST
    for (const palette of ['default', 'gruvbox']) {
      gruvboxOn = palette === 'gruvbox'
      for (const dark of [false, true]) {
        await viewport(1440, 1000)
        await media(dark)
        await preferences('3d', '0')
        await waitFor((value) => document.documentElement.dataset.palette === value, palette)
        for (const selectedMode of ['3d', '2d']) {
          await mode(selectedMode)
          const tag = [palette, dark ? 'dark' : 'light', selectedMode].join('/')
          const colors = await sample()
          captures.set((before ? 'before/' : '') + tag, colors)
          diagnostics.push({ colors: tag, before, ...colors })
          if (before) continue
          const land = mean(colors.land), sea = mean(colors.sea)
          if (!dark) {
            check(tag + '：亮色页面、卡片和浏览器主题均为纯白', [colors.page, colors.card, colors.themeColor].every((rgb) => rgb.every((channel) => channel === 255)))
            check(tag + '：亮色地图的陆地、海面及岸线为中性灰', [land, sea, colors.coast].every((rgb) => Math.max(...rgb) - Math.min(...rgb) <= 1))
          }
          const gap = dark ? brightness(land) - brightness(sea) : brightness(sea) - brightness(land)
          check(tag + '：真实填充陆海分明', colors.land.length > 20 && colors.sea.length > 20 && gap >= 18, 'land=' + land.map(Math.round) + ', sea=' + sea.map(Math.round) + ', gap=' + gap.toFixed(1))
          check(tag + '：国界与高亮颜色区别于普通陆地', colors.country && colors.border && contrast(colors.country, colors.landFill) >= 1.3 && contrast(colors.border, colors.landFill) >= 1.4)
          const backgrounds = [land, sea, colors.card, ...(colors.country ? [colors.country] : [])]
          const track = Math.min(...backgrounds.map((bg) => contrast(over(colors.track, colors.trackOpacity, bg), bg)))
          const pulse = Math.min(...backgrounds.map((bg) => contrast(colors.pulse, bg)))
          const center = Math.min(...backgrounds.map((bg) => contrast(colors.center, bg)))
          check(tag + '：主线路合成色对比度至少 3:1', track >= 3, track.toFixed(2))
          check(tag + '：移动光点对比度至少 4.5:1', pulse >= 4.5, pulse.toFixed(2))
          check(tag + '：中心标记对比度至少 3:1', center >= 3, center.toFixed(2))
          const previous = captures.get('before/' + tag)
          if (previous) check(tag + '：陆地明度低于旧版', brightness(land) < brightness(mean(previous.land)), brightness(land).toFixed(1) + ' / ' + brightness(mean(previous.land)).toFixed(1))
          await screenshot('colors-' + tag.replaceAll('/', '-'))
          await viewport(320, 844)
          await sleep(250)
          const small = await state('colors-mobile-' + tag)
          check(tag + '：手机无地图标签、引线、页面溢出或新增装饰', !small.overflow && small.nameLabels === 0 && small.stems === 0
            && await evaluate(() => !document.querySelector('.globe-flow-arrow,.globe-caption,.globe-sweep')))
          await screenshot('colors-mobile-' + tag.replaceAll('/', '-'))
          await viewport(1440, 1000)
        }
        if (!before) {
          const key = [palette, dark ? 'dark' : 'light'].join('/')
          const globe = captures.get(key + '/3d'), flat = captures.get(key + '/2d')
          check(key + '：两种地图共用底图、高亮与流动线色值', ['landFill', 'coast', 'country', 'border', 'track', 'pulse', 'center'].every((name) => JSON.stringify(globe[name]) === JSON.stringify(flat[name])))
          check(key + '：3D 中部陆地与 2D 的明度差不超过 8', Math.abs(brightness(mean(globe.land)) - brightness(mean(flat.land))) <= 8)
        }
      }
    }
  }
  flowCenterId = undefined
  gruvboxOn = false
  servingDist = DIST
}

function layoutChecks(tag, snapshot) {
  check(`${tag}：实际绘出陆地与定位点`, snapshot.paths?.some((p) => p.kind === 'globe-land' && p.d.length > 100) && snapshot.pins.length > 0)
  check(`${tag}：路径与命中坐标有限`, snapshot.paths.every((p) => !/NaN|Infinity/.test(p.d)) && snapshot.pins.every((p) => Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y))))
  check(`${tag}：控件与页面不横向溢出`, !snapshot.overflow && snapshot.controls.filter((r) => r.visible).every((r) => r.x >= -1 && r.right <= snapshot.svg.x + snapshot.svg.w + 40 && r.h >= 20))
  check(`${tag}：标签未纵向裁切或压底注，横向超限由画布裁切`, snapshot.lostLabels.length === 0 && snapshot.captionOverlap.length === 0
    && (snapshot.horizontalClipped.length === 0 || snapshot.atlasClipsLabels), [...snapshot.lostLabels, ...snapshot.captionOverlap].slice(0, 4).join(' | '))
  check(`${tag}：标签互不重叠`, snapshot.overlaps.length === 0, JSON.stringify(snapshot.overlaps.slice(0, 3)))
  renderingChecks(tag, snapshot)
  dockChecks(tag, snapshot)
}

try {
  await new Promise((resolveListen, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolveListen) })
  base = `http://127.0.0.1:${server.address().port}`
  const profile = join(OUT, 'chrome-profile')
  chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', '--remote-allow-origins=*', '--no-first-run', '--no-default-browser-check', '--disable-gpu', ...(!PAGINATION_ONLY ? ['--hide-scrollbars'] : []), '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--no-proxy-server', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' })
  chrome.on('error', (error) => { chromeError = error })
  let wsUrl
  for (let i = 0; i < 100 && !wsUrl; i++) {
    if (chromeError) throw chromeError
    try {
      const port = Number(readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0])
      wsUrl = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((page) => page.type === 'page')?.webSocketDebuggerUrl
    } catch { /* 等待 Chrome 创建调试端口。 */ }
    if (!wsUrl) await sleep(200)
  }
  if (!wsUrl) throw new Error('Chrome 未提供 CDP；临时 profile 已保留')
  ws = new WebSocket(wsUrl)
  await new Promise((resolveOpen, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP WebSocket 连接超时')), 10000)
    ws.onopen = () => { clearTimeout(timer); resolveOpen() }
    ws.onerror = () => { clearTimeout(timer); reject(new Error('CDP WebSocket 连接失败')) }
  })
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data)
    if (message.id && pending.has(message.id)) { const call = pending.get(message.id); pending.delete(message.id); call.resolve(message) }
    else if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text)
  }
  await send('Runtime.enable')
  await send('Page.enable')
  if (BASELINE_DIST && !TARGETED) {
    await viewport(1440, 1000)
    await media(false)
    await navigate()
    await motion(false)
    for (const [width, height] of [[1440, 1000], [768, 1024], [390, 844], [360, 780], [320, 720]]) {
      await viewport(width, height)
      for (const selectedMode of ['3d', '2d']) {
        await mode(selectedMode)
        await resetZoom()
        const snapshot = await state(`baseline-${selectedMode}-${width}`)
        if (!snapshot.projection || snapshot.zoom !== 100) throw new Error(`旧版尺寸基准无效：${selectedMode}/${width}`)
        baseline.set(`${selectedMode}-${width}`, snapshot)
      }
    }
    servingDist = DIST
    await preferences(null, null)
  }
  await viewport(1440, 1000)
  await media(false)
  await navigate()
  console.log(`本地夹具 ${base}；输出 ${OUT}`)
  if (PAN_ONLY) await panChecks()
  if (LINKS_ONLY) { await fullscreenChecks(); await nodeLinkChecks() }
  if (FLOW_ONLY) await flowChecks()
  if (APPEARANCE_ONLY) {
    await appearanceChecks()
    await denseMobileMapChecks()
  }
  if (GESTURES_ONLY) await gestureChecks()
  if (COLORS_ONLY) await colorChecks()
  if (COUNTRIES_ONLY) await countryChecks()
  if (COMPACT_ONLY) await compactRegionChecks()
  if (PAGINATION_ONLY) await paginationChecks()
  if (LOCATION_CONFIRMATION_ONLY) await locationConfirmationChecks()
  if (MOBILE_LAYOUT_ONLY) await mobileLayoutChecks()
  if (!TARGETED) {
  const initial = await state('first-visit')
  check('首访默认 3D、旋转开启、两个模式按钮语义明确', initial.mode === '3d' && initial.spin === 'true' && initial.spinning === 'true' && await evaluate(() => document.querySelector('[data-map-control="mode-3d"]')?.getAttribute('aria-pressed') === 'true' && document.querySelector('[data-map-control="mode-2d"]')?.getAttribute('aria-pressed') === 'false'))
  renderingChecks('首访3D', initial)
  await stable('默认旋转实际改变岸线与扫掠', true)
  await beaconMotionChecks('默认3D旋转', true)
  const configCalls = requests.filter((r) => r.path.endsWith('/config')).length
  await motion(false)
  await stable('关闭旋转后岸线与扫掠都停止')
  const beforeDrag = await state()
  await mouseDrag(65, 12)
  const afterDrag = await state()
  check('暂停期间仍可拖动3D，松手不误开节点', geometry(beforeDrag) !== geometry(afterDrag) && await evaluate(() => location.pathname === '/') && afterDrag.drag === 'false')
  await stable('暂停期间松手后无惯性或自动旋转')
  const frozen = await state()
  await media(true)
  await zoom('Home')
  check('滑条键盘缩小到50%，未抢地球拖拽', (await state()).zoom === 50 && (await state()).drag === 'false')
  await resetZoom()
  const restored = await state()
  check('暂停期间明暗与缩放重绘不推进扫掠时钟', restored.dark && restored.zoom === 100 && geometry(restored) === geometry(frozen))
  await send('Page.reload', { ignoreCache: true })
  await ready()
  check('刷新记住访客暂停偏好', (await state()).mode === '3d' && (await state()).spin === 'false')
  await stable('刷新后仍保持停止')
  await motion(true)
  await stable('重新开启后旋转实际恢复', true)

  await mode('2d')
  const flat = await state('2d-default')
  check('2D模式是真平面且无扫掠，默认自动向左移动', flat.projection && !flat.mapFrame && !flat.globeDisk && flat.spin === 'true' && !flat.spinDisabled && flat.spinning === 'true' && !flat.paths.some((p) => p.kind === 'globe-sweep'))
  renderingChecks('默认2D', flat)
  check('2D默认完整表示所有可定位成员，不画缺失国家的假针', JSON.stringify(flat.pins.flatMap((p) => expectedMembers(p).map((node) => node.id)).sort((a, b) => a - b)) === JSON.stringify(locatedIds), JSON.stringify(flat.pins.map((p) => ({ id: p.id, count: p.count }))))
  check('2D保留离线成员与地区离线提示', flat.pins.some((p) => p.id === 1 && p.count === 2 && p.offlineCount === 1 && p.markerState === 'mixed') && flat.rows.some((r) => r.code === 'JP' && r.count === 2 && r.offline && r.title.includes('1 台离线')))
  check('国家兜底显示全名、Unicode单引号城市正确、跨国城市不串落点', flat.rows.some((r) => r.code === 'FI' && r.text === 'Finland') && flat.rows.some((r) => r.code === 'CN' && r.text === "Xi'an") && flat.rows.some((r) => r.code === 'CN' && r.text === 'China') && flat.pins.some((p) => p.id === 13 && p.region === 'CN'))
  await stable('2D岸线与节点自动移动', true)
  await motion(false)
  await stable('手动暂停后2D岸线与节点位置保持静止')
  check('地图按钮不额外请求站点配置', requests.filter((r) => r.path.endsWith('/config')).length === configCalls + 1)
  await send('Page.reload', { ignoreCache: true })
  await ready()
  check('刷新恢复2D及独立暂停偏好，缩放回默认', (await state()).mode === '2d' && (await state()).spin === 'false' && (await state()).zoom === 100)
  await region('JP')
  const filtered = await state('2d-region-jp')
  check('2D地区按钮筛选同一批节点且定位标记可见', JSON.stringify(filtered.cards.sort()) === JSON.stringify(nodes.filter((n) => n.country === 'JP').map((n) => n.name).sort()) && await evaluate(() => !!document.querySelector('.globe-selected-core')))
  await mode('3d')
  check('切回3D保留地区筛选与暂停定位', (await state()).cards.length === 2 && (await state()).spinning === 'false')
  await stable('地区定位暂停包含扫掠')
  await motion(true)
  check('开始旋转解除定位暂停并保留地区筛选与标记', (await state()).spinning === 'true' && (await state()).cards.length === 2 && await evaluate(() => !!document.querySelector('.globe-selected-core')))
  await allRegions()
  await mode('2d')
  await zoom('End')
  const zoomed = await state()
  await mouseDrag(50, 18)
  const panned = await state()
  check('2D150%可鼠标平移，松手保持静止', zoomed.zoom === 150 && geometry(zoomed) !== geometry(panned) && panned.drag === 'false' && await evaluate(() => location.pathname === '/'))
  await stable('2D平移后没有惯性动画')
  await resetZoom()
  check('2D重置还原全图100%与全部地点成员', (await state()).zoom === 100 && (await state()).pins.reduce((sum, p) => sum + p.count, 0) === locatedIds.length)
  const pin = await evaluate(() => {
    const el = document.querySelector('svg[data-map-canvas] [data-node="4"]')
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  if (!pin) throw new Error('2D找不到可点击的Seattle针')
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...pin, button: 'left', clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...pin, button: 'left', clickCount: 1 })
  await waitFor(() => location.pathname === '/node/4' && document.querySelector('h2')?.textContent === 'Seattle 一号')
  check('2D真实鼠标点击针打开对应节点详情，未白屏', await evaluate(() => document.body.textContent.includes('Seattle 一号') && !!document.querySelector('main')))
  await evaluate(() => [...document.querySelectorAll('header button')].find((b) => b.textContent.trim() === '地图控件验收')?.click())
  await ready()
  check('SPA返回首页保留2D偏好', (await state()).mode === '2d')
  const offlineMarker = (await state('small-pair-live-mixed-before')).pins.find((p) => p.id === 1)
  nodes = nodes.map((n) => n.id === 2 ? { ...n, online: true } : n)
  await waitFor(() => document.querySelector('svg[data-map-canvas] [data-node="1"]')?.dataset.markerState === 'online')
  const live = await state('small-pair-live-online-after')
  const onlineMarker = live.pins.find((p) => p.id === 1)
  check('节点恢复在线后2D针与地区离线提示同步更新', !live.rows.find((r) => r.code === 'JP')?.offline)
  check('两台同地点离线成员上线后由绿芯红圈变绿圈，计数与title同步', offlineMarker?.markerState === 'mixed' && offlineMarker.count === 2 && offlineMarker.offlineCount === 1 && offlineMarker.marker?.tag === 'circle' && /离线\s*1\s*台/.test(offlineMarker.title) && onlineMarker?.markerState === 'online' && onlineMarker.count === 2 && onlineMarker.offlineCount === 0 && onlineMarker.marker?.tag === 'circle' && !onlineMarker.marker.detail && /在线\s*2\s*台/.test(onlineMarker.title) && offlineMarker.marker.ring.stroke !== onlineMarker.marker.ring.stroke)
  await evaluate(() => [...document.querySelectorAll('[role="group"][aria-label="分组"] button')].find((b) => b.textContent.startsWith('欧洲'))?.click())
  await waitFor(() => document.querySelectorAll('[data-slot="card"] h3').length === 2)
  check('2D分组筛选同步地图、地区与卡片', (await state()).pins.every((p) => p.id === 3 || p.id === 10) && (await state()).rows.filter((r) => r.code).every((r) => r.code === 'DE' || r.code === 'FI'))
  await evaluate(() => document.querySelector('[role="group"][aria-label="分组"] button')?.click())
  await waitFor((count) => document.querySelectorAll('[data-slot="card"] h3').length === count, nodes.length)

  for (const [width, height] of [[1440, 1000], [768, 1024], [390, 844], [360, 780], [320, 720]]) {
    await viewport(width, height)
    for (const selectedMode of ['3d', '2d']) {
      await mode(selectedMode)
      if (selectedMode === '3d') await motion(false)
      await resetZoom()
      await evaluate(() => scrollTo(0, 0))
      let lightColors
      for (const dark of [false, true]) {
        await media(dark)
        await resetZoom()
        const snapshot = await state(`${selectedMode}-${width}-${dark ? 'dark' : 'light'}`)
        layoutChecks(`${selectedMode}/${width}/${dark ? '暗' : '亮'}`, snapshot)
        if (!dark) growthChecks(`${selectedMode}/${width}`, snapshot, width, selectedMode)
        check(`${selectedMode}/${width}：跟随明暗且停转状态不变`, snapshot.dark === dark && snapshot.spinning === 'false')
        if (dark) check(`${selectedMode}/${width}：陆地与海岸线实际跟随主题配色`, snapshot.colors.land !== lightColors.land && snapshot.colors.coast !== lightColors.coast)
        else lightColors = snapshot.colors
        await screenshot(`${selectedMode}-${width}-${dark ? 'dark' : 'light'}`)
        for (const [key, expected] of [['Home', 50], ['End', 150]]) {
          await zoom(key)
          const snapshot = await state(`${selectedMode}-${width}-${dark ? 'dark' : 'light'}-${expected}-zoom`)
          const tag = `${selectedMode}/${width}/${dark ? '暗' : '亮'}/${expected}%`
          check(`${tag}：缩放有效且不溢出`, snapshot.zoom === expected && !snapshot.overflow && snapshot.drag === 'false' && snapshot.paths.every((p) => !/NaN|Infinity/.test(p.d)))
          renderingChecks(tag, snapshot)
          dockChecks(tag, snapshot)
          if (width <= 390) await screenshot(`${selectedMode}-${width}-${dark ? 'dark' : 'light'}-zoom-${expected}`)
        }
      }
      if (selectedMode === '2d') {
        const beforePan = await state()
        await mouseDrag(30, 12)
        const afterPan = await state(`${selectedMode}-${width}-150-pan`)
        check(`2d/${width}：铺大地图150%仍可真实鼠标平移，松手不导航`, geometry(beforePan) !== geometry(afterPan) && afterPan.drag === 'false' && await evaluate(() => location.pathname === '/'))
        renderingChecks(`2d/${width}/平移后`, afterPan)
      }
      await resetZoom()
      const hovered = await hoverNode(`${selectedMode}/${width}`)
      if (selectedMode === '2d') await openNodeAndReturn(`2d/${width}`, hovered, selectedMode)
      if (width >= 360) {
        await physicalControl('缩小地球')
        check(`${selectedMode}/${width}：底角缩小按钮真实点击有效且不拖地图`, (await state()).zoom === 90 && (await state()).drag === 'false')
        await physicalControl('放大地球')
        check(`${selectedMode}/${width}：底角放大按钮真实点击有效`, (await state()).zoom === 100)
      } else {
        await zoom('Home')
        check(`${selectedMode}/320：极窄滑条达到50%且不拖地图`, (await state()).zoom === 50 && (await state()).drag === 'false')
        await physicalControl('重置地球缩放')
        check(`${selectedMode}/320：极窄重置真实点击回100%`, (await state()).zoom === 100)
      }
      await physicalControl(selectedMode === '3d' ? 'mode-2d' : 'mode-3d')
      await physicalControl(`mode-${selectedMode}`)
      check(`${selectedMode}/${width}：左下角模式真实点击往返有效`, (await state()).mode === selectedMode && await evaluate(() => location.pathname === '/'))
      if (selectedMode === '3d') {
        await physicalControl('spin')
        check(`3d/${width}：左下角旋转真实点击可开启`, (await state()).spinning === 'true')
        await physicalControl('spin')
        check(`3d/${width}：左下角旋转真实点击可暂停`, (await state()).spinning === 'false')
      }
      if (width === 390) {
        const beforeHorizontal = await state()
        await touchDrag(55, 0)
        const afterHorizontal = await state()
        check(`${selectedMode}手机真实横向touch可拖拽且不会打开节点`, geometry(beforeHorizontal) !== geometry(afterHorizontal) && afterHorizontal.drag === 'false' && await evaluate(() => location.pathname === '/'))
        await evaluate(() => scrollTo(0, 0))
        await touchDrag(0, -85)
        check(`${selectedMode}手机真实竖向touch允许滚页且取消drag`, await evaluate(() => scrollY > 10) && (await state()).drag === 'false' && (await state()).touchAction.includes('pan-y') && await evaluate(() => location.pathname === '/'))
        await evaluate(() => scrollTo(0, 0))
      }
    }
  }

  await viewport(1440, 1000)
  await media(false)
  await mode('3d')
  await motion(true)
  await media(false, true)
  check('减弱动态效果覆盖实际动画，但保留旋转偏好', (await state()).spin === 'true' && (await state()).spinning === 'false' && (await state()).spinDisabled)
  await stable('减弱动态效果时岸线与扫掠都静止')
  await media(false)
  await waitFor(() => document.querySelector('.globe-panel')?.dataset.mapSpinning === 'true')
  await evaluate(() => { const space = document.createElement('div'); space.id = 'map-test-scroll-space'; space.style.height = '2500px'; document.body.append(space); scrollTo(0, document.documentElement.scrollHeight) })
  await waitFor(() => document.querySelector('.globe-panel')?.dataset.mapSpinning === 'false')
  await stable('滚出视口后实际动画停止')
  await evaluate(() => scrollTo(0, 0))
  await waitFor(() => document.querySelector('.globe-panel')?.dataset.mapSpinning === 'true')
  await stable('回到视口后动画恢复', true)
  for (const [modeValue, spinValue] of [['garbage', 'garbage'], ['"2d"', 'false'], ['', ''], ['3D', 'null']]) {
    await preferences(modeValue, spinValue)
    const snapshot = await state()
    check(`畸形偏好 ${JSON.stringify([modeValue, spinValue])} 回退首访默认`, snapshot.mode === '3d' && snapshot.spin === 'true' && snapshot.spinning === 'true')
  }
  await preferences('2d', '0')
  check('合法2D/暂停偏好恢复，切回3D仍暂停', (await state()).mode === '2d' && (await state()).spin === 'false')
  await mode('3d')
  await stable('从已保存2D切回3D遵循暂停偏好')
  const denied = await send('Page.addScriptToEvaluateOnNewDocument', { source: 'Object.defineProperty(window, "localStorage", { get() { throw new DOMException("Storage denied", "SecurityError") } })' })
  await navigate()
  const deniedState = await state()
  check('存储拒绝时安全回退3D与旋转默认', deniedState.mode === '3d' && deniedState.spin === 'true' && deniedState.spinning === 'true')
  await motion(false)
  await mode('2d')
  check('存储拒绝时2D独立默认开启', (await state()).spinning === 'true')
  await motion(false)
  check('存储拒绝时控件仍可在本次会话工作', (await state()).mode === '2d' && (await state()).spin === 'false')
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: denied.identifier })
  // 移除启动脚本只影响下次加载，先恢复未覆写 localStorage 的 document。
  await navigate()
  await beaconGateChecks()
  await rotationContinuity()
  await panChecks()
  await aggregateMarkerChecks()
  await flowChecks()
  }
  if (!PAN_ONLY && !LINKS_ONLY && !MOBILE_LAYOUT_ONLY && !FLOW_ONLY && !APPEARANCE_ONLY && !GESTURES_ONLY && !COLORS_ONLY && !COUNTRIES_ONLY && !COMPACT_ONLY && !PAGINATION_ONLY && !LOCATION_CONFIRMATION_ONLY) {
    if (!LOCATIONS_ONLY) await nodeInteractionChecks()
    if (!TOUCH_ONLY) await smallLocationChecks()
  }
  check('验收期间无未捕获页面异常', exceptions.length === 0, exceptions.join(' ; '))
} catch (error) {
  check('地图控件回归脚本完成', false, error.stack || String(error))
} finally {
  writeFileSync(join(OUT, 'report.json'), JSON.stringify({ output: OUT, dist: DIST, baselineDist: BASELINE_DIST, checkGroup: process.env.MAP_CHECK_GROUP || 'all', touchOnly: TOUCH_ONLY, neighborsOnly: NEIGHBORS_ONLY, base, preferences: { modeKey: MODE_KEY, spinKey: SPIN_KEY, panKey: PAN_KEY }, results, evidence, diagnostics, requests, exceptions }, null, 2))
  writeFileSync(join(OUT, 'checks.log'), results.map((r) => `${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? ' — ' + r.detail : ''}`).join('\n') + '\n')
  for (const call of pending.values()) { clearTimeout(call.timer); call.reject(new Error('CDP 已关闭')) }
  pending.clear()
  ws?.close()
  chrome?.kill('SIGTERM')
  flowSocket?.destroy()
  server.closeAllConnections()
  await new Promise((resolveClose) => server.close(resolveClose))
}
console.log(`\n结果：${results.filter((r) => r.ok).length} 通过，${results.filter((r) => !r.ok).length} 失败；报告 ${join(OUT, 'report.json')}`)
if (results.some((r) => !r.ok)) process.exitCode = 1
