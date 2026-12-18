// 详情资源图的原生 Chrome 验收。Monitor 1.4.1 的新增字段是可选历史数据，缺测不能伪造为零。
// 运行：CHART_DIST=/absolute/fresh/dist SHOT_DIR=/absolute/new/evidence node tools/verify_detail_charts.mjs
// 可选保留旧真站模式：node tools/verify_detail_charts.mjs <local-url> <http-upstream-hub>
// 本机夹具不访问真实 Hub；金额、断点与坐标预期不导入任何生产归一化/图表 helper。
import { existsSync, readFileSync, statSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { createServer, request } from 'node:http'
import { join, extname, normalize, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const REAL = process.argv[2] || ''
const UPSTREAM = (process.argv[3] || '').replace(/\/$/, '')
const PORT = Number(process.env.CHART_PORT || 0)
let BASE = REAL || `http://127.0.0.1:${PORT}`
const DIST = resolve(process.env.CHART_DIST || 'dist')
const SHOTS = process.env.SHOT_DIR || mkdtempSync(join(tmpdir(), 'monitor-detail-charts-'))
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2', '.ico': 'image/x-icon' }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
mkdirSync(SHOTS, { recursive: true })
let passed = 0, failed = 0
const results = [], evidence = [], historyRequests = [], errors = [], external = []
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`)
  if (ok) passed++
  else failed++
}
const EXTRA = ['swap_used', 'tcp', 'udp', 'procs']
const START = 1790300000
const node = {
  id: 1, name: '东京一号', group: '东京', country: 'JP', os: 'Debian GNU/Linux 12 (bookworm)',
  sort: 1, online: true, public: true, country_pin: '', last_seen: 1790311292,
  kernel: '6.1.0', arch: 'x86_64', virt: 'physical', cpu_name: 'AMD EPYC 7763', cpu_cores: 2, mem_total: 2147483648,
  swap_total: 2147483648, disk_total: 42949672960, traffic_limit: 536870912000, traffic_mode: 'sum', billing_cycle: 'monthly',
  currency: 'CNY', price: 349, expires_at: '2027-07-21', expires_in: 299, month_start: '2026-09-21',
  traffic_reset_day: 21, day_rx: 2140585887, day_tx: 2191393745, month_rx: 4650258264, month_tx: 4351673970,
  total_rx: 5707805336, total_tx: 5203609923,
  metrics: { cpu: 13, load: [0, 0, 0], mem_used: 431800320, mem_total: 2147483648, swap_used: 268435456, swap_total: 2147483648, disk_used: 1524510720, disk_total: 42949672960, net_rx: 867, net_tx: 465, procs: 75, tcp: 16, udp: 3, uptime: 318521, month_rx: 4650258264, month_tx: 4351673970, total_rx: 5707805336, total_tx: 5203609923 },
}
const NODES = { nodes: [node] }
const samples = Array.from({ length: 40 }, (_, i) => {
  const gap = i >= 12 && i <= 15
  return { ts: START + i * 300, cpu: gap ? null : 4 + (i % 7) * 2,
    mem_used: gap ? null : 400_000_000 + i * 5_000_000, disk_used: gap ? null : 1_500_000_000 + i * 1_000_000,
    net_rx: gap ? null : 300 + i * 10, net_tx: gap ? null : 200 + i * 8,
    swap_used: gap ? null : (i % 5) * 134217728,
    tcp: gap ? null : (i === 0 ? 0 : 20 + (i % 5)), udp: gap ? null : i % 4,
    procs: gap ? null : (i === 0 ? 0 : 48 + (i % 5) * 12) }
})
const without = (row, keys) => Object.fromEntries(Object.entries(row).filter(([key]) => !keys.includes(key)))
let fixture = 'modern'
let cardStyle = 'detailed'
const HISTORIES = {
  modern: { metrics: samples },
  'incident-legacy': { metrics: Array.from({length:55}, (_,i)=>({...samples[0],ts:START+i*60,cpu:90})) },
  legacy: { metrics: samples.map((row) => without(row, EXTRA)) },
  partial: { metrics: samples.map((row, i) => {
    const next = without(row, ['tcp'])
    if (i < 4 || i > 36 || (i >= 18 && i <= 21)) delete next.swap_used
    if (i >= 27 && i <= 29) next.udp = null
    if (i >= 18 && i <= 21) delete next.procs
    return next
  }) },
  'tcp-only': { metrics: samples.map((row) => without(row, ['swap_used', 'udp', 'procs'])) },
  zero: { metrics: samples.map((row) => ({ ...row, swap_used: 0, tcp: 0, udp: 0, procs: 0 })) },
  invalid: { metrics: samples.map((row, i) => ({ ...row, swap_used: null, tcp: i % 2 ? -1 : '12', udp: null, procs: i % 2 ? [] : null })) },
  empty: { metrics: [] },
  'capacity-off': { metrics: samples },
  'capacity-reduced': { metrics: samples, step: 300 },
  'capacity-covering': { metrics: samples, step: 300 },
  'omitted-buckets': { metrics: samples.filter((_row, i) => i < 12 || i > 15), step: 300 },
  'single-hidden': { metrics: samples, step: 300 },
  'many-probes': { metrics: samples, step: 300 },
}
const PING = {
  ping: Array.from({ length: 40 }, (_, i) => ({ task_id: 1, ts: START + i * 300, latency: 30 + (i % 5) * 3,
    band: [28 + (i % 5) * 3, 34 + (i % 5) * 3], loss: 0 })),
  probes: { 1: '北京电信' }, loss: { 1: 0.4 },
  step: 300,
}
const MANY_PROBES = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, name: i === 4 ? '华东上海电信互联网国际出口线路 05' : `探测线路 ${String(i + 1).padStart(2, '0')}` }))
function pingFor(hours) {
  if (fixture === 'many-probes') return {
    probes: Object.fromEntries(MANY_PROBES.map(({ id, name }) => [id, name])),
    loss: { 11: 25, 12: 100 }, step: 300,
    ping: MANY_PROBES.flatMap(({ id }) => PING.ping.map((point) => ({ ...point, task_id: id,
      latency: id === 12 ? null : (id - 1) * 10, band: undefined, loss: id === 12 ? 100 : id === 11 ? 25 : 0 }))),
  }
  if (fixture === 'omitted-buckets') return { ...PING, ping: PING.ping.filter((_row, i) => i < 12 || i > 15) }
  if (fixture === 'single-hidden') return {
    ...PING, probes: { 1: '线路 A', 2: '线路 B' }, loss: {},
    ping: [...PING.ping, ...(hours === '1' ? [] : PING.ping.map((point) => ({ ...point, task_id: 2, latency: 80 })))],
  }
  return PING
}
// 预览使用同一组模拟事件的资源与延迟样本。按选择的窗口生成固定数量的时间桶。
const demoEnd = Math.floor(Date.now() / 60000) * 60
function demoHistory(hours, series) {
  const step = hours * 20
  const MB = 1024 ** 2
  const metrics = Array.from({length:181}, (_,i) => {
    const load = Math.exp(-(((i-64)/9)**2)) + .72*Math.exp(-(((i-117)/14)**2))
    const jitter = Math.sin(1.6*i)+Math.cos(.39*i)+Math.sin(.17*i)
    return { ts:demoEnd-(180-i)*step, cpu:14+59*load+4*jitter, mem_used:MB*(886+i+401*load+9*jitter),
      swap_used:MB*(130+30*Math.floor(i/40)+225*load), disk_used:MB*(10520+11*i),
      net_rx:MB*(1.2+load*6+.38*jitter), net_tx:MB*(.6+load*2+.17*jitter),
      tcp:Math.round(108+156*load+8*jitter), udp:12+i%8, procs:80+Math.floor(load*15) }
  })
  if (series === 'metrics') {
    // 固定异常时段，覆盖单点、跨指标重叠和不同的峰值时刻。
    for (const [key, from, to, capacity, peak] of [
      ['mem_used', 23, 32, 2048*MB, 93.6], ['cpu', 60, 68, 100, 98.4],
      ['disk_used', 98, 126, 40960*MB, 92.2], ['mem_used', 111, 125, 2048*MB, 96.1],
      ['cpu', 157, 157, 100, 94.5],
    ]) {
      for (let i=from; i<=to; i++) metrics[i][key]=capacity*((peak-90)*Math.sin(Math.PI*(i-from+1)/(to-from+2))+90)/100
    }
    return { step, metrics }
  }
  const probes = {1:'东京电信',2:'香港联通',3:'新加坡移动'}
  return { step, probes, loss:{3:4.6}, ping:[1,2,3].flatMap(task_id => metrics.flatMap(({ts,cpu},i) => {
    if (task_id===1 && i>=90 && i<=98) return []
    const lost=task_id===3 && i>=138 && i<=145
    const peak=task_id===2 ? 156*Math.exp(-(((i-65)/6)**2)) : task_id===3 ? 76*Math.exp(-(((i-117)/11)**2)) : 0
    return [{task_id, ts, latency:lost?null:Math.round(13*task_id + cpu*.38 + 2*Math.sin(i*task_id) + peak),
      loss:lost?100:task_id===3 && i>=115 && i<=119?5:0}]
  })) }
}
const serveFile = (res, path) => {
  const file = join(DIST, normalize(path === '/' ? '/index.html' : path).replace(/^(\.\.[/\\])+/, ''))
  if (!existsSync(file) || statSync(file).isDirectory()) { res.writeHead(200, { 'Content-Type': TYPES['.html'] }); return res.end(readFileSync(join(DIST, 'index.html'))) }
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' })
  res.end(readFileSync(file))
}
const server = createServer((req, res) => {
  const url = new URL(req.url, BASE)
  const path = url.pathname, full = path + url.search
  if (path.includes('/metrics') && url.searchParams.get('series') === 'metrics') historyRequests.push({ fixture, at: Date.now(), path: full })
  if (path.startsWith('/api/')) {
    if (UPSTREAM) {
      const up = new URL(UPSTREAM + full)
      const proxied = request(up, { method: req.method, headers: { host: up.host, accept: req.headers.accept || '*/*' } }, (r) => {
        res.writeHead(r.statusCode || 502, { 'Content-Type': r.headers['content-type'] || 'application/json', 'Cache-Control': 'no-store' })
        r.pipe(res)
      })
      proxied.on('error', (e) => { res.writeHead(502, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: String(e) })) })
      return req.pipe(proxied)
    }
    const body = path === '/api/me' ? { authed: false, github: false, public_page: true, site: BASE, site_name: fixture === 'demo' ? 'Monitor M · 演示' : '图表', history_days: 7 }
      : path === '/api/nodes' ? NODES
        : path.endsWith('/config') ? { listTop: 'both', cardStyle, remarkPlacement: 'both', pingLines: '' }
          : path.includes('/metrics') && fixture === 'demo' ? demoHistory(Number(url.searchParams.get('hours')) || 6, url.searchParams.get('series'))
          : path.includes('/metrics') ? (url.searchParams.get('series') === 'metrics' ? HISTORIES[fixture] : url.searchParams.get('series') === 'ping' ? pingFor(url.searchParams.get('hours')) : { metrics: [], ping: [], probes: {}, loss: {} }) : {}
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    return res.end(JSON.stringify(body))
  }
  serveFile(res, path)
})
server.on('upgrade', (_req, socket) => socket.end('HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'))
if (!REAL) { await new Promise((r) => server.listen(PORT, '127.0.0.1', r)); BASE = `http://127.0.0.1:${server.address().port}` }
if (process.env.CHART_PREVIEW && !REAL && !UPSTREAM) {
  fixture = 'demo'
  console.log(`详情图表演示 ${BASE}/node/1`)
  await new Promise(resolve => server.once('close', resolve))
  process.exit(0)
}
const CHROME = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => existsSync(p)) || 'chrome'
const profile = join(SHOTS, 'chrome-profile')
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', '--remote-allow-origins=*', '--no-first-run',
  '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars', '--window-size=1000,1200', '--force-device-scale-factor=2',
  '--disable-background-networking', '--disable-component-update', '--disable-sync', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' })
let wsUrl = null
for (let i = 0; i < 120 && !wsUrl; i++) {
  try { const port = Number(readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]); wsUrl = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page')?.webSocketDebuggerUrl } catch { /* Chrome 尚未就绪。 */ }
  if (!wsUrl) await sleep(250)
}
if (!wsUrl) { chrome.kill(); server.close(); throw new Error('Chrome 起不来') }
let id = 0
const pending = new Map()
const ws = new WebSocket(wsUrl)
await new Promise((r) => { ws.onopen = r })
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const next = ++id
  const timer = setTimeout(() => { pending.delete(next); reject(new Error(`CDP timeout: ${method}`)) }, 15000)
  pending.set(next, (response) => { clearTimeout(timer); if (response.error) reject(new Error(JSON.stringify(response.error))); else resolve(response) })
  ws.send(JSON.stringify({ id: next, method, params }))
})
ws.onmessage = (e) => {
  const message = JSON.parse(e.data)
  if (message.id && pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id); return }
  if (message.method === 'Runtime.exceptionThrown') errors.push(message.params?.exceptionDetails?.exception?.description || '异常')
  if (message.method === 'Fetch.requestPaused') {
    external.push({ url: message.params.request.url, resourceType: message.params.resourceType })
    void send('Fetch.failRequest', { requestId: message.params.requestId, errorReason: 'BlockedByClient' }).catch((e) => errors.push(String(e)))
  }
}
const js = async (expression) => {
  const response = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (response.result?.exceptionDetails) throw new Error(response.result.exceptionDetails.text)
  return response.result?.result?.value
}
await send('Runtime.enable'); await send('Page.enable')
// 只在夹具模式拦截第三方 URL，保证隔离验收不会访问外网。
if (!REAL && !UPSTREAM) await send('Fetch.enable', { patterns: [{ urlPattern: 'https://*' }, { urlPattern: 'http://*', requestStage: 'Request' }] })
// Fetch 的本地请求需继续，外部请求才拒绝。
const originalMessage = ws.onmessage
ws.onmessage = (e) => {
  const message = JSON.parse(e.data)
  if (message.method === 'Fetch.requestPaused' && message.params.request.url.startsWith(BASE + '/')) { void send('Fetch.continueRequest', { requestId: message.params.requestId }).catch((e) => errors.push(String(e))); return }
  originalMessage(e)
}
async function viewport(width = 1000, dark = false, mobile = false, reduced = true) {
  await send('Emulation.setDeviceMetricsOverride', { width, height: 1200, deviceScaleFactor: 2, mobile })
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }, { name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }] })
}
await viewport()
const PROBE = `(() => {
  const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return {x:r.x,y:r.y,w:r.width,h:r.height,right:r.right,bottom:r.bottom} }
  const panels = [...document.querySelectorAll('h4')].filter((h) => /^(CPU|内存|网络速率|硬盘|Swap|连接数|进程数)/.test(h.textContent || ''))
  return panels.map((h) => {
    const box = h.parentElement, svg = box.querySelector('svg'), chart = box.querySelector('[data-chart]')
    const texts = svg ? [...svg.querySelectorAll('text')] : []
    const paths = svg ? [...svg.querySelectorAll('path')] : []
    return { title:h.textContent, chartH:chart?.getBoundingClientRect().height ?? 0, svg:rect(svg), panel:rect(box),
      ariaLabel:svg?.getAttribute('aria-label'), plot:rect(svg?.querySelector('rect[fill="transparent"]')),
      clip:svg ? (()=>{const clip=svg.querySelector('clipPath'),r=clip?.querySelector('rect');return {id:clip?.id,
        reference:svg.querySelector('path[data-series]')?.parentElement.getAttribute('clip-path'),
        x:+r?.getAttribute('x'),y:+r?.getAttribute('y'),w:+r?.getAttribute('width'),h:+r?.getAttribute('height')}})():null,
      plotLocal:svg ? (()=>{const r=svg.querySelector('rect[fill="transparent"]');return {x:+r.getAttribute('x'),y:+r.getAttribute('y'),w:+r.getAttribute('width'),h:+r.getAttribute('height')}})():null,
      ys:texts.filter((t)=>t.getAttribute('text-anchor')==='end').map((t)=>t.textContent),
      xs:texts.filter((t)=>t.getAttribute('text-anchor')==='middle').map((t)=>t.textContent),
      labels:texts.map((t)=>({text:t.textContent,...rect(t)})),
      area:paths.filter((p)=>getComputedStyle(p).fill!=='none').length,
      line:paths.filter((p)=>p.hasAttribute('data-series')).length,
      series:paths.filter((p)=>p.hasAttribute('data-series')).map((p)=>({key:p.getAttribute('data-series'),d:p.getAttribute('d'),moves:(p.getAttribute('d').match(/M/g)||[]).length})),
      breaks:paths.map((p)=>(p.getAttribute('d').match(/M/g)||[]).length) }
  })
})()`
const inspect = () => js(PROBE)
const chartOf = (charts, prefix) => charts.find((chart) => chart.title.startsWith(prefix))
async function pageState() {
  return js(`(() => ({missing:[...document.querySelectorAll('p')].find((p)=>p.textContent.startsWith('缺少历史数据'))?.textContent.trim()??null,
    means:[...document.querySelectorAll('p')].find((p)=>p.textContent.includes('区间均值'))?.textContent.trim()??null,
    empty:document.body.textContent.includes('这段时间没有历史数据'),width:innerWidth,scrollWidth:document.documentElement.scrollWidth,
    dark:document.documentElement.classList.contains('dark')}))()`)
}
async function open(url, expected = 7) {
  const before = historyRequests.length
  await send('Page.navigate', { url })
  let charts = []
  for (let i = 0; i < 50; i++) {
    await sleep(200)
    charts = await inspect()
    const state = await pageState()
    if (REAL || UPSTREAM) { if ([4,5,6,7].includes(charts.length) && charts.every((c) => c.svg && c.line > 0)) break }
    else if (historyRequests.length > before && (expected === 0 ? state.empty && charts.length === 0 : charts.length === expected && charts.every((c) => c.svg && c.line > 0))) break
  }
  await sleep(150)
  return inspect()
}
async function caseOpen(name, count) {
  fixture = name
  node.swap_total = name === 'capacity-off' || name === 'zero' ? 0 : 2147483648
  node.metrics.swap_total = node.swap_total
  node.mem_total = name === 'capacity-reduced' ? 134217728 : name === 'capacity-covering' ? 700_000_000 : 2147483648
  node.disk_total = name === 'capacity-reduced' ? 268435456 : name === 'capacity-covering' ? 1_800_000_000 : 42949672960
  node.metrics.mem_total = node.mem_total
  node.metrics.disk_total = node.disk_total
  const charts = await open(`${BASE}/node/1?fixture=${encodeURIComponent(name)}`, count)
  const state = await pageState()
  evidence.push({fixture:name,charts,state})
  check(`${name}: 面板数为 ${count}`, charts.length === count, charts.map((c)=>c.title).join(' / '))
  return {charts,state}
}
async function shot(name, selector) {
  const clip = await js(`(() => {
    const el=document.querySelector(${JSON.stringify(selector || 'main')});if(!el)return null
    const r=el.getBoundingClientRect();return {x:Math.max(0,r.x),y:Math.max(0,r.y+scrollY),width:Math.max(1,r.width),height:Math.max(1,r.height),scale:1}
  })()`)
  if (!clip) throw new Error(`截图目标不存在: ${selector || 'main'}`)
  const r=await send('Page.captureScreenshot',{format:'png',clip,captureBeyondViewport:true})
  writeFileSync(join(SHOTS,name+'.png'),Buffer.from(r.result.data,'base64'))
  console.log(`SHOT ${join(SHOTS,name+'.png')}`)
}
async function hover(prefix, index, fy = .5) {
  await send('Input.dispatchMouseEvent', {type:'mouseMoved',x:2,y:2})
  await js(`(() => {const h=[...document.querySelectorAll('h4')].find(h=>h.textContent.startsWith(${JSON.stringify(prefix)}));h?.parentElement.scrollIntoView({block:'center'});return !!h})()`)
  await sleep(100)
  const charts = await inspect(), plot = chartOf(charts,prefix)?.plot
  if (!plot) return null
  const x=plot.x+plot.w*index/39, y=plot.y+plot.h*fy
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y})
  await sleep(150)
  return js(`(() => {const h=[...document.querySelectorAll('h4')].find(h=>h.textContent.startsWith(${JSON.stringify(prefix)}));const el=h?.parentElement.querySelector('[data-chart] .rounded-lg');if(!el)return null;const b=el.getBoundingClientRect();return {text:el.textContent,rows:[...el.querySelectorAll('li')].map(li=>li.textContent),x:b.x,y:b.y,w:b.width,h:b.height}})()`)
}
const valid = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0
const coords = (path) => [...path.matchAll(/[ML](-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g)].map((m)=>({x:Number(m[1]),y:Number(m[2])}))
function verifySeries(name, charts, fields) {
  for (const key of fields) {
    const chart=charts.find((chart)=>chart.series.some((series)=>series.key===key)), series=chart?.series.find((series)=>series.key===key)
    const rows=HISTORIES[name].metrics, indices=rows.flatMap((row,i)=>valid(row[key])?[i]:[])
    let runs=0,previous=-2
    for(const index of indices){if(index!==previous+1 || (HISTORIES[name].step && rows[index].ts-rows[previous].ts>HISTORIES[name].step))runs++;previous=index}
    const points=coords(series?.d||'')
    check(`${name}/${key}: 有效采样逐点保留、缺测处断线`, !!series && series.moves===runs && points.length===indices.length,
      `点=${points.length}/${indices.length};段=${series?.moves}/${runs}`)
    const p=chart?.plotLocal
    check(`${name}/${key}: 使用完整时间域且线条在绘图区内`, !!p && points.length===indices.length && points.every((point,i)=>
      Math.abs(point.x-(p.x+p.w*(rows[indices[i]].ts-rows[0].ts)/(rows.at(-1).ts-rows[0].ts)))<=.11 && point.y>=p.y-.11 && point.y<=p.y+p.h+.11) && !/NaN|Infinity|[CQ]/.test(series?.d||''), series?.d?.slice(0,100))
    if (key==='tcp'||key==='udp'||key==='procs') check(`${name}/${key}: 计数刻度为不同整数`, chart.ys.length===5 && chart.ys.every((t)=>/^\d+$/.test(t)) && new Set(chart.ys).size===5,chart.ys.join('/'))
  }
}
function verifyMissing(name,state,names) {
  const actual=state.missing?.match(/^缺少历史数据（(.+)）$/)?.[1]?.split('、')||[]
  check(`${name}: 缺字段说明准确，不伪造零`, JSON.stringify(actual)===JSON.stringify(names),state.missing||'无缺字段说明')
}

async function checkTimeline() {
  const shotScreen = async name => {
    await sleep(200)
    const res = await send('Page.captureScreenshot', {format:'png'})
    writeFileSync(join(SHOTS,name+'.png'),Buffer.from(res.result.data,'base64'))
  }
  const plot = () => js(`(() => {
    const r=document.querySelector('[data-chart] rect[fill="transparent"]').getBoundingClientRect()
    return {x:r.left,y:r.top+r.height/2,w:r.width}
  })()`)
  const linked = () => js(`(() => {
    const bar=document.querySelector('[data-timeline]')
    const cursors=[...document.querySelectorAll('[data-chart-cursor]')]
    return {locked:bar?.dataset.locked==='true', time:+cursors[0]?.dataset.chartCursor,
      count:cursors.length, dots:document.querySelectorAll('[data-chart-cursor] circle').length,
      same:new Set(cursors.map(el=>el.dataset.chartCursor)).size===1, text:bar?.innerText,
      selected:document.querySelectorAll('[data-chart-selection]').length,
      reset:!!document.querySelector('[data-zoom-reset]'), fits:document.documentElement.scrollWidth<=innerWidth && (!bar || bar.scrollWidth<=bar.clientWidth)}
  })()`)
  const button = async text => {
    await js(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)}).click()`)
    await sleep(370)
  }
  const switchInPlace = async (name, text) => {
    const tops = await js(`(async () => {
      const tab=document.querySelector('[data-history-tab]')
      tab.scrollIntoView({block:'start'})
      scrollBy(0,tab.getBoundingClientRect().top-90)
      const top=()=>tab.getBoundingClientRect().top
      const start=performance.now(), positions=[top()]
      ;[...document.querySelectorAll('[data-history-tab]')].find(b=>b.textContent.trim()===${JSON.stringify(text)}).click()
      do {
        await new Promise(r=>requestAnimationFrame(r))
        positions.push(top())
      } while(performance.now()-start < 480)
      return [...new Set(positions)]
    })()`)
    check('图表切换：'+name+'加载期间及完成后页签原位',Math.abs(tops[0]-90)<=1 && Math.max(...tops)-Math.min(...tops)<=1,JSON.stringify(tops))
  }
  const mouse = async (type,ratio,pressed=false) => {
    const p=await plot()
    await send('Input.dispatchMouseEvent',{type,x:p.x+p.w*ratio,y:p.y,button:'left',buttons:pressed?1:0,clickCount:1})
    await sleep(90)
  }
  const tap = async (type,ratio,dy=0) => {
    const p=await plot()
    await send('Input.dispatchTouchEvent',{type,touchPoints:type==='touchEnd'?[]:[{x:p.x+p.w*ratio,y:p.y+dy,id:1}]})
    await sleep(100)
  }
  const escape = async () => {
    for(const type of ['keyDown','keyUp']) await send('Input.dispatchKeyEvent',{type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27})
    await sleep(100)
  }
  const pressFor=mobile=>async selector=>{
    const pt=await js(`(() => {const r=document.querySelector('${selector}').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,id:1}})()`)
    if(mobile) {
      await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[pt]})
      await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
    } else {
      for(const type of ['mousePressed','mouseReleased']) await send('Input.dispatchMouseEvent',{type,x:pt.x,y:pt.y,button:'left',clickCount:1})
    }
    await sleep(360)
  }
  const incidents = async width => {
    const mobile=width<640
    await send('Emulation.setDeviceMetricsOverride',{width,height:mobile?844:940,deviceScaleFactor:mobile?2:1,mobile})
    await send('Emulation.setTouchEmulationEnabled',{enabled:mobile})
    await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:width===390?'light':'dark'}]})
    await caseOpen('demo',7)
    await js("scrollBy(0,document.querySelector('[data-incident-trigger]').getBoundingClientRect().top-90)")
    const press=pressFor(mobile)
    const read=()=>js(`[...document.querySelectorAll('[data-incident]')].map(b=>({key:b.dataset.incident,text:b.innerText}))`)
    await press('[data-incident-trigger]')
    const list=await read()
    check('异常时间线：'+width+'px 五段倒序与持续时间',list.map(r=>r.key).join()==='cpu,disk_used,mem_used,cpu,mem_used' &&
      list[0].text.includes('单点') && list[1].text.includes('56 分钟') && list[3].text.includes('98.4%'),JSON.stringify(list))
    check('异常时间线：'+width+'px 无横向溢出',await js(`[...document.querySelectorAll('[data-incidents], [data-incident], [data-incident-lane]')].every(b=>b.scrollWidth<=b.clientWidth && b.getBoundingClientRect().right<=innerWidth)`))
    await shotScreen('incidents-'+width)
    await press('[data-incident-lane="mem_used"]')
    check('异常时间线：'+width+'px 单项筛选', (await read()).map(r=>r.key).join()==='mem_used,mem_used')
    await shotScreen('incidents-memory-'+width)
    await press('[data-incident="mem_used"]')
    const state=await linked()
    check('异常时间线：'+width+'px 精确锁定峰值并定位内存图',state.locked && state.same && state.time===(demoEnd-62*120)*1000 &&
      await js(`document.activeElement.dataset.resourceChart==='mem_used' && Math.abs(document.activeElement.getBoundingClientRect().top+92-innerHeight/2)<8`),JSON.stringify(state))
    await shotScreen('incidents-lock-'+width)
    await escape()
    await send('Emulation.setTouchEmulationEnabled',{enabled:false})
  }
  await send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:SHOTS})
  const exported = async filename => {
    const path=join(SHOTS,filename)
    for(let i=0;i<30 && !existsSync(path);i++) await sleep(100)
    return readFileSync(path,'utf8')
  }
  const verifyExport=async width=>{
    const mobile=width<640
    await send('Emulation.setDeviceMetricsOverride',{width,height:mobile?844:940,deviceScaleFactor:mobile?2:1,mobile})
    await send('Emulation.setTouchEmulationEnabled',{enabled:mobile})
    await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:width===390?'light':'dark'}]})
    await caseOpen('demo',7)
    await js("scrollBy(0,document.querySelector('[data-export-trigger]').getBoundingClientRect().top-90)")
    const press=pressFor(mobile)
    const fits=()=>js(`[...document.querySelectorAll('[data-history-export], [data-history-export] div, [data-history-export] label')].every(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth+1)`)
    const status=()=>js("document.querySelector('[data-history-export] [role=status]').textContent")
    await press('[data-export-trigger]')
    check('历史导出：'+width+'px 完整窗口 181 行且无溢出',await status()==='181 行' && await fits())
    await shotScreen('export-'+width)
    if(!mobile) {
      await press('[data-save-history]')
      const csv=await exported(`Monitor-M-1-metrics-${demoEnd-21600}-${demoEnd}.csv`)
      check('历史导出：CSV 含 BOM、单位和原始字段', csv.startsWith('\uFEFF') && csv.includes('内存 (B)') && csv.includes('下行 (B/s)') &&
        csv.split('\r\n').length===182 && csv.split('\r\n')[65].includes(','+(demoEnd-116*120)+',120,98.4,'))
    }
    await press('[data-export-range="custom"]')
    check('历史导出：'+width+'px 自定义范围控件完整',await fits())
    const setTime=async(index,ts)=>{
      await js(`(() => {
        const input=document.querySelectorAll('[data-history-export] input[type=datetime-local]')[${index}]
        const date=new Date(${ts}*1000)
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,new Date(+date-date.getTimezoneOffset()*60000).toISOString().slice(0,19))
        input.dispatchEvent(new Event('input',{bubbles:true}))
      })()`)
      await sleep(120)
    }
    await setTime(0,demoEnd-1200)
    await setTime(1,demoEnd-2400)
    check('历史导出：'+width+'px 反向区间禁用下载',await js("document.querySelector('[data-save-history]').disabled"))
    await setTime(1,demoEnd-600)
    check('历史导出：'+width+'px 自定义含首尾六行',await status()==='6 行',await status())
    await shotScreen('export-custom-'+width)
    await escape()
    check('历史导出：'+width+'px 恢复焦点',await js("document.activeElement.hasAttribute('data-export-trigger')"))
    await switchInPlace(width+'px 导出延迟','网络延迟')
    await button('香港联通')
    await press('[data-export-trigger]')
    await press('[data-export-format="json"]')
    check('历史导出：'+width+'px 默认仅导出可见线路',await status()==='2 条线路 · 353 行' && await fits(),await status())
    await shotScreen('export-ping-'+width)
    if(width===390) {
      await press('[data-save-history]')
      const payload=JSON.parse(await exported(`Monitor-M-1-ping-${demoEnd-21600}-${demoEnd}.json`))
      check('历史导出：手机 JSON 不含隐藏线路，保留无响应和丢包',payload.ping.length===353 && payload.ping.filter(p=>p.latency===null && p.loss===100).length===8 &&
        !payload.probes[2] && !payload.ping.some(p=>p.task_id===2) && Object.keys(payload.node).join()==='id,name')
    }
    await press('[data-history-export] input[type=checkbox]')
    check('历史导出：'+width+'px 可包含隐藏线路',await status()==='3 条线路 · 534 行',await status())
    await escape()
    await send('Emulation.setTouchEmulationEnabled',{enabled:false})
  }
  for(const width of [390,320,1280]) await verifyExport(width)
  for(const width of [390,320,1280]) await incidents(width)
  await caseOpen('incident-legacy',7)
  await button('异常时间线')
  check('异常时间线：无间隔时恰好 90% 逐点记录',await js(`document.querySelectorAll('[data-incident]').length===50 && document.querySelector('[data-incidents]').innerText.includes('逐点展示')`))
  await button('查看更多（剩余 5 段）')
  check('异常时间线：余下 5 条可访问',await js(`document.querySelectorAll('[data-incident]').length===55`))
  await escape()
  await send('Emulation.setDeviceMetricsOverride',{width:1280,height:940,deviceScaleFactor:1,mobile:false})
  await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]})
  await caseOpen('modern',7)
  await js("scrollBy(0,document.querySelector('h4').getBoundingClientRect().top-100)")
  await js(`window.traceCount=0; document.addEventListener('animationstart', e => {
    if (e.animationName==='trace-in' && e.target.matches('[data-detail-chart] g[clip-path]')) window.traceCount++
  })`)
  await mouse('mouseMoved',20/39)
  await sleep(350)
  const first=await linked()
  check('联动：七图同一时间，有效点和跨页签读数',first.count===7 && first.same && first.dots===9 && first.time===(START+20*300)*1000 &&
    first.text.includes('30 ms') && first.text.includes('16.0%') && first.fits,JSON.stringify(first))
  await mouse('mousePressed',20/39,true)
  await mouse('mouseReleased',20/39)
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:4,y:4})
  await sleep(150)
  const pinned=await linked()
  check('图表动效：移动和锁定光标不重播曲线',await js('window.traceCount')===0)
  check('联动：点击锁定，移出后仍保留',pinned.locked&&pinned.time===first.time)
  await shotScreen('timeline-desktop')
  await button('网络延迟')
  const cross=await linked()
  check('图表动效：切换页签只淡入新图一次',await js('window.traceCount')===1)
  check('联动：同窗口切换延迟仍保留时间和读数',cross.locked&&cross.time===first.time&&cross.text.includes('16.0%'),JSON.stringify(cross))
  check('联动：锁定时读数条不遮住延迟图例', await js(`(() => {
    const legend=document.querySelector('[data-detail-latency] button')
    return legend && legend.getBoundingClientRect().bottom < document.querySelector('[data-timeline]').getBoundingClientRect().top
  })()`))
  await shotScreen('timeline-latency')
  await button('资源')
  const beforeZoom=await js('window.traceCount')
  await mouse('mousePressed',20/39,true)
  await mouse('mouseReleased',20/39)
  check('联动：再次点击解锁',!(await linked()).locked)
  await mouse('mousePressed',30/39,true)
  await mouse('mouseMoved',16/39,true)
  check('联动：反向拖动显示七个选区',(await linked()).selected===7)
  await mouse('mouseReleased',16/39)
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:4,y:4})
  const zoomed=await inspect()
  check('图表动效：同步缩放时七张图各更新一次',await js('window.traceCount')===beforeZoom+7)
  check('联动：资源图共享缩放区间', (await linked()).reset && zoomed.every(c=>coords(c.series[0].d).length===15))
  await shotScreen('timeline-zoom')
  const openStats = async (name, touch=false) => {
    const pt=await js(`(() => {const r=document.querySelector('[data-stats-trigger]').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,id:1}})()`)
    if(touch) {
      await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[pt]})
      await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
    } else await button('区间统计')
    await sleep(300)
    const values=await js(`(() => {
      const panel=document.querySelector('[data-range-stats]')
      if(!panel) return {}
      const box=panel.getBoundingClientRect()
      const rows=[...panel.querySelectorAll('[data-stat-row]')]
      return {fits:box.x>=0 && box.right<=innerWidth && box.y>=0 && box.bottom<=innerHeight && rows.every(el=>el.scrollWidth<=el.clientWidth),
        rows:rows.map(el=>[el.dataset.statRow,...[...el.querySelectorAll('[data-stat]')].map(v=>v.textContent)])}
    })()`)
    check('区间统计：'+name+' 面板可见且无横向溢出',values.fits)
    await shotScreen('stats-'+name)
    await escape()
    await sleep(200)
    check('区间统计：'+name+' Esc 仅关闭面板并恢复焦点',await js(`!document.querySelector('[data-range-stats]') && !!document.querySelector('[data-zoom-reset]') && document.activeElement.matches('[data-stats-trigger]')`))
    return values.rows ?? []
  }
  const resources=await openStats('desktop')
  await js("document.querySelector('[data-export-selection]').click()")
  await sleep(320)
  check('历史导出：反选优先选区',await js(`document.querySelector('[data-export-range="zoom"]').ariaPressed==='true' && document.querySelector('[data-history-export] [role=status]').textContent==='15 行'`))
  await button('下载 CSV')
  const selectedCsv=await exported(`Monitor-M-1-metrics-${START+16*300}-${START+30*300}.csv`)
  check('历史导出：选区 15 点首尾时间正确',selectedCsv.split('\r\n').length===16 && selectedCsv.split('\r\n')[1].includes(','+(START+16*300)+',') && selectedCsv.split('\r\n').at(-1).includes(','+(START+30*300)+','))
  await escape()
  check('历史导出：关闭保留缩放',(await linked()).reset)
  await button('异常时间线')
  check('异常时间线：正常选区空态',await js(`document.querySelector('[data-incidents]')?.innerText.includes('均未达到')`))
  await escape()
  check('异常时间线：关闭保留选区并恢复入口焦点',(await linked()).reset && await js('document.activeElement.hasAttribute("data-incident-trigger")'))
  check('区间统计：反选 16 至 30 共 15 点，九项资源与 CPU 四个统计量',resources.length===9 && resources[0].join()==='cpu,4.0%,9.9%,16.0%,16.0%',JSON.stringify(resources[0]))
  await button('网络延迟')
  check('联动：切换延迟继承缩放', (await linked()).reset && coords(await js("document.querySelector('path[data-series]').getAttribute('d')")).length===15)
  const pingStats=await openStats('latency')
  check('区间统计：切换页签后按选区内原始延迟统计',pingStats.length===1 && pingStats[0].join()==='1,30 ms,36 ms,42 ms,42 ms',JSON.stringify(pingStats))
  await button('重置')
  check('区间统计：重置后撤下入口',await js(`!document.querySelector('[data-stats-trigger]')`))
  check('联动：一次重置恢复全图',!(await linked()).reset && coords(await js("document.querySelector('path[data-series]').getAttribute('d')")).length===40)
  await caseOpen('omitted-buckets',7)
  await mouse('mouseMoved',14/39)
  await sleep(200)
  const gap=await linked()
  check('联动：省略桶保留时间线且不借用前后读数',gap.count===7 && !gap.dots && !gap.text.includes('%') && !gap.text.includes('ms'),JSON.stringify(gap))
  await button('网络延迟')
  check('热力图：初始保留原曲线', await js("!document.querySelector('[data-heatmap]')"))
  await button('热力图')
  check('热力图：省略四桶按时间原位留空',await js(`[...document.querySelectorAll('[data-peak=missing]')].map(b=>b.dataset.heatCell).join()==='12,13,14,15'`))
  const touchHeat = async width => {
    await button('热力图')
    await sleep(200)
    const cell=await js(`(() => {
      const row=document.querySelector('[data-heat-row="2"]')
      const peak=[...row.querySelectorAll('[data-peak]')].sort((a,b)=>+b.dataset.peak- +a.dataset.peak)[0]
      const r=peak.getBoundingClientRect()
      return {x:r.x+r.width/2,y:r.y+r.height/2,id:1}
    })()`)
    await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[cell]})
    await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
    await sleep(360)
    const lock=await linked()
    check('热力图：'+width+'px 点按峰值同步锁定曲线且不溢出',lock.locked && lock.fits && lock.time===(demoEnd-116*120)*1000,JSON.stringify(lock))
    check('热力图：'+width+'px 提示框完整且避开色块',await js(`(() => {
      const tip=document.querySelector('[data-heatmap] [role=tooltip]')?.getBoundingClientRect()
      const first=document.querySelector('[data-heat-row]').getBoundingClientRect()
      return tip && tip.x>=0 && tip.right<=innerWidth && tip.bottom<=first.y
    })()`))
    await shotScreen('heat-locked-'+width)
    await escape()
    await shotScreen('heat-'+width)
    await button('热力图')
  }
  for (const width of [390,320]) {
    await viewport(width,width===320,true,false)
    await send('Emulation.setDeviceMetricsOverride',{width,height:844,deviceScaleFactor:2,mobile:true})
    await send('Emulation.setTouchEmulationEnabled',{enabled:true})
    await caseOpen('modern',7)
    await js("scrollBy(0,document.querySelector('h4').getBoundingClientRect().top-120)")
    await tap('touchStart',.5)
    check(`图表动效：${width}px 仅触摸图显示长按进度`,await js(`document.querySelectorAll('[data-chart-hold]').length===1 &&
      getComputedStyle(document.querySelector('[data-chart-hold] circle:last-child')).animationName==='hold-progress'`))
    await tap('touchEnd')
    const viewed=await linked()
    await tap('touchStart',.4)
    await tap('touchMove',.53)
    check(`图表动效：${width}px 横滑立即取消进度`,await js(`!document.querySelector('[data-chart-hold]')`))
    await tap('touchMove',.7)
    await tap('touchEnd')
    const moved=await linked()
    check(`联动：${width}px 点按及横滑查看`, viewed.count===7 && moved.time>viewed.time && !moved.locked && !moved.reset && moved.fits,JSON.stringify(moved))
    await tap('touchStart',.55)
    await sleep(500)
    check(`图表动效：${width}px 锁定后撤下进度`,await js(`!document.querySelector('[data-chart-hold]') && !!document.querySelector('[data-timeline][data-locked]')`))
    await tap('touchEnd')
    const held=await linked()
    check(`联动：${width}px 长按锁定`,held.locked && held.count===7 && held.fits,JSON.stringify(held))
    await shotScreen('timeline-'+width)
    const y=await js('scrollY')
    await tap('touchStart',.5)
    await tap('touchMove',.5,-85)
    await tap('touchEnd')
    await sleep(250)
    check(`联动：${width}px 竖向滑动浏览其他图表且不丢锁定`,await js('scrollY')>y && (await linked()).time===held.time)
    await js("scrollBy(0,document.querySelector('h4').getBoundingClientRect().top-120)")
    const selectButton = await js(`(() => {
      const b=document.querySelector('[data-timeline] button[aria-pressed]').getBoundingClientRect()
      return {x:b.left+b.width/2,y:b.top+b.height/2,id:1}
    })()`)
    await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[selectButton]})
    await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
    await sleep(220)
    await tap('touchStart',.2)
    await tap('touchMove',.5)
    await tap('touchMove',.8)
    check(`联动：${width}px 连续横拖选区`,(await linked()).selected===7)
    await tap('touchEnd')
    check(`联动：${width}px 触摸选区放大`,(await linked()).reset)
    await pressFor(true)('[data-export-selection]')
    check('历史导出：'+width+'px 底部入口导出触摸选区',await js(`document.querySelector('[data-export-range="zoom"]')?.ariaPressed==='true' && document.querySelector('[data-history-export]').scrollWidth<=innerWidth`))
    await shotScreen('export-selected-'+width)
    await escape()
    check('历史导出：'+width+'px 关闭返回选区入口',(await linked()).reset && await js("document.activeElement.hasAttribute('data-export-selection')"))
    check('历史导出：'+width+'px 退场遮罩不拦截下一次点按',await js(`(() => {
      const b=document.querySelector('[data-stats-trigger]'),r=b.getBoundingClientRect()
      return b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
    })()`))
    const mobileStats=await openStats('mobile-'+width,true)
    check('区间统计：'+width+'px 排除缺测点并保留零值',mobileStats.length===9 && mobileStats.find(row=>row[0]==='udp')?.[1]==='0')
    await escape()
    check(`联动：${width}px Esc 恢复`,!(await linked()).reset)
    await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]})
    await tap('touchStart',.6)
    check(`图表动效：${width}px 减少动态效果时只显示静态反馈`,await js(`['[data-chart-hold] circle:last-child','[data-detail-chart] g[clip-path]'].every(s=>getComputedStyle(document.querySelector(s)).animationName==='none')`))
    await send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]})
    await sleep(520)
    check(`图表动效：${width}px 系统取消手势不残留进度或锁定`,await js(`!document.querySelector('[data-chart-hold], [data-timeline][data-locked]')`))
    await send('Emulation.setEmulatedMedia',{features:[]})
    await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:width===390?'light':'dark'}]})
    await caseOpen('demo',7)
    await js("scrollBy(0,document.querySelector('h4').getBoundingClientRect().top-120)")
    await tap('touchStart',.36)
    await sleep(500)
    await tap('touchEnd')
    await switchInPlace(width+'px 延迟','网络延迟')
    check(`联动：${width}px 长按锁定切换到延迟后图例完整露出`,await js(`(() => {
      const legend=[...document.querySelectorAll('[data-detail-latency] button')]
      const bar=document.querySelector('[data-timeline][data-locked]')
      return bar && legend.length===3 && legend.every(el=>el.getBoundingClientRect().bottom < bar.getBoundingClientRect().top)
    })()`))
    await js("document.querySelector('[data-timeline] button[aria-pressed]').click()")
    await sleep(100)
    await tap('touchStart',.22)
    await tap('touchMove',.55)
    await tap('touchMove',.79)
    await tap('touchEnd')
    const visible=await openStats('probes-'+width,true)
    check('区间统计：'+width+'px 三条线路独立计算',visible.length===3 && visible[0][2]!==visible[1][2])
    await button('香港联通')
    const filtered=await openStats('hidden-'+width,true)
    check('区间统计：'+width+'px 隐藏线路后其余结果不变',JSON.stringify(filtered)===JSON.stringify([visible[0],visible[2]]))
    await button('热力图')
    check('热力图：'+width+'px 同步隐藏且保留选区', (await linked()).reset && await js(`[...document.querySelectorAll('[data-heat-row]')].map(el=>el.dataset.heatRow).join()==='1,3'`))
    await button('热力图')
    await button('香港联通')
    await button('重置')
    await touchHeat(width)
    await switchInPlace(width+'px 时间范围','1 小时')
    await switchInPlace(width+'px 资源','资源')
    await send('Emulation.setTouchEmulationEnabled',{enabled:false})
  }
  await send('Emulation.setDeviceMetricsOverride',{width:1280,height:940,deviceScaleFactor:1,mobile:false})
  await caseOpen('demo',7)
  await js("scrollBy(0,document.querySelector('h4').getBoundingClientRect().top-100)")
  await mouse('mouseMoved',.36)
  await mouse('mousePressed',.36,true)
  await mouse('mouseReleased',.36)
  await shotScreen('timeline-preview')
  await switchInPlace('桌面延迟','网络延迟')
  await shotScreen('timeline-preview-latency')
  await escape()
  await button('热力图')
  await shotScreen('heat-desktop')
  const heatValues=()=>js(`[...document.querySelectorAll('[data-heat-cell]')].map(b=>b.dataset.peak).join()`)
  const rawHeat=await heatValues()
  await js("document.querySelector('label input[type=checkbox]:not([data-latency-option])').click()")
  await sleep(200)
  check('热力图：削峰不改变原始读数',rawHeat===await heatValues() && rawHeat.includes('208'))
  await js("document.querySelector('label input[type=checkbox]:not([data-latency-option])').click()")
  await sleep(160)
  check('热力图：三线路分别呈现缺测、峰值和无响应', await js(`!!document.querySelector('[data-heat-row="1"] [data-peak=missing]') && !!document.querySelector('[data-heat-row="3"] [data-peak=timeout]') && document.querySelectorAll('[data-heat-row]').length===3`))
  await js(`[...document.querySelectorAll('[data-heat-row="2"] button')].sort((a,b)=>+b.dataset.peak- +a.dataset.peak)[0].click()`)
  await sleep(320)
  await shotScreen('heat-locked')
  check('热力图：点击定位原始峰值', (await linked()).time===(demoEnd-116*120)*1000)
  await escape()
  await mouse('mousePressed',.21,true)
  await mouse('mouseMoved',.68,true)
  await mouse('mouseReleased',.68)
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:5,y:5})
  await sleep(300)
  await shotScreen('stats-entry')
  check('热力图：拖选后不展示区间外无响应',await js(`!!document.querySelector('[data-heatmap]') && !document.querySelector('[data-peak=timeout]')`))
  await openStats('demo-latency')
  await button('资源')
  await openStats('demo-resources')
  await js("document.querySelector('[data-export-selection]').click()")
  await sleep(300)
  await shotScreen('export-zoom')
  await escape()
  await button('异常时间线')
  check('异常时间线：按选区裁剪并排除选区外异常',await js(`document.querySelectorAll('[data-incident]').length===3 && document.querySelector('[data-incident="disk_used"]').innerText.includes("48 分钟")`))
  await shotScreen('incidents-zoom')
  await escape()
  await button('网络延迟')
  await button('1 小时')
  check('联动：切换时间范围清除旧时间点', !(await linked()).locked)
  await caseOpen('many-probes',7)
  await button('网络延迟')
  await mouse('mousePressed',.22,true)
  await mouse('mouseMoved',.8,true)
  await mouse('mouseReleased',.8)
  const many=await openStats('many')
  check('区间统计：全程无响应线路保留且四项为空',many.length===12 && many.at(-1).join()==='12,—,—,—,—')
  await button('热力图')
  check('热力图：12 条长名称线路，零值与无响应独立显示',await js(`document.querySelectorAll('[data-heat-row]').length===12 && !!document.querySelector('[data-peak="0"]') && !!document.querySelector('[data-peak=timeout]') && document.documentElement.scrollWidth<=innerWidth`))
  await viewport()
  fixture='modern'
}

try {
  console.log(`DETAIL dist=${DIST} evidence=${SHOTS}`)
  if (!REAL && !UPSTREAM) await checkTimeline()
  const initial=await open(`${BASE}/node/1`,7)
  if (!REAL && !UPSTREAM) {
    check('架构显示物理机与进程数', await js('document.body.innerText.includes("x86_64 · Bare Metal · 75 processes")'))
  }
  const charts=initial
  const count=REAL||UPSTREAM?charts.length:7
  check('资源面板完整（旧四图及可用新增三图）', charts.length===count && ([4,5,6,7].includes(count)),charts.map(c=>c.title).join('/'))
  check('每块 SVG 撑满 160px 图表容器',charts.length===count && charts.every(c=>c.svg&&Math.abs(c.svg.h-c.chartH)<=2&&c.chartH===160))
  check('每张 SVG 都有 aria-label',charts.length>0&&charts.every(c=>!!c.ariaLabel))
  check('数据路径由每图独立的绘图区 clipPath 裁剪，坐标轴仍在其外',charts.length>0&&new Set(charts.map(c=>c.clip?.id)).size===charts.length&&charts.every(c=>
    c.clip?.id&&c.clip.reference===`url(#${c.clip.id})`&&['x','y','w','h'].every(key=>c.clip[key]===c.plotLocal[key])))
  check('五条 Y 刻度和真实 HH:MM 时间轴',charts.length>0&&charts.every(c=>c.ys.length===5&&c.xs.length>=3&&c.xs.every(s=>/^\d{2}:\d{2}$/.test(s))))
  const cpu=chartOf(charts,'CPU'), memory=chartOf(charts,'内存'), network=chartOf(charts,'网络速率'), disk=chartOf(charts,'硬盘')
  check('旧 CPU/内存/硬盘面积填充及网络双折线保留',cpu?.area>=1&&memory?.area>=1&&disk?.area>=1&&network?.area===0&&network?.line===2)
  if (!REAL&&!UPSTREAM) {
    check('旧 CPU 五刻度保持准确',JSON.stringify(cpu?.ys)===JSON.stringify(['0%','4%','8%','12%','16%']),JSON.stringify(cpu?.ys))
    check('旧网络速率/字节单位保留',network.ys.every(s=>s.endsWith('/s'))&&memory.ys.every(s=>s.endsWith('B'))&&disk.ys.every(s=>s.endsWith('B')))
    check('旧字段空采样仍为断点',charts.every(c=>c.breaks.some(n=>n===2)))
    verifySeries('modern',charts,EXTRA)
    const state=await pageState()
    verifyMissing('modern',state,[])
    check('注明区间均值和计数取整',!!state.means&&state.means.includes('区间均值')&&state.means.includes('计数取整'),state.means||'')
  }
  const tip=await hover('CPU',20,.5)
  check('真实鼠标悬停显示 CPU 名称和百分比',!!tip&&tip.text.includes('CPU')&&tip.text.includes('%'),JSON.stringify(tip))
  const up=await hover('CPU',20,.15), down=await hover('CPU',20,.85)
  const cpuPlot=chartOf(await inspect(),'CPU')?.plot
  check('Tooltip 随鼠标上下移动且不越绘图区',!!up&&!!down&&down.y-up.y>20&&up.y>=cpuPlot.y-2&&down.y+down.h<=cpuPlot.bottom+2,JSON.stringify({up,down,plot:cpuPlot}))
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:2,y:2})
  await shot('01-modern-desktop')
  if (!REAL&&!UPSTREAM) {
    for(const [prefix,expect] of [['Swap','Swap0 B'],['连接数','TCP0'],['进程数','进程0']]) {
      const zeroTip=await hover(prefix,0)
      check(`modern/${prefix}: 合法零采样 tooltip 保留`,!!zeroTip&&zeroTip.rows.some(row=>row.replace(/\s/g,'')===expect.replace(/\s/g,'')),JSON.stringify(zeroTip))
    }
    const legacy=await caseOpen('legacy',4)
    verifyMissing('legacy',legacy.state,['Swap','TCP','UDP','进程数'])
    check('旧 Hub 不显示新增面板/均值注记',legacy.charts.every(c=>!c.series.some(s=>EXTRA.includes(s.key)))&&legacy.state.means===null)
    await shot('02-legacy-desktop')
    const partial=await caseOpen('partial',7)
    verifyMissing('partial',partial.state,['TCP'])
    check('TCP 全缺时连接数仅绘制 UDP',JSON.stringify(chartOf(partial.charts,'连接数')?.series.map(s=>s.key))===JSON.stringify(['udp']))
    verifySeries('partial',partial.charts,['swap_used','udp','procs'])
    const missingTip=await hover('Swap',20)
    check('局部缺采样 Tooltip 不报零 Swap',missingTip===null,JSON.stringify(missingTip))
    const connectionsTip=await hover('连接数',20)
    check('缺 TCP Tooltip 只显示真实 UDP',connectionsTip?.rows.length===1&&connectionsTip.rows[0]==='UDP0',JSON.stringify(connectionsTip))
    await shot('03-partial-desktop')
    const one=await caseOpen('tcp-only',5)
    verifyMissing('tcp-only',one.state,['Swap','UDP','进程数'])
    check('UDP 全缺时仅绘制 TCP 且旧四图保留',JSON.stringify(chartOf(one.charts,'连接数')?.series.map(s=>s.key))===JSON.stringify(['tcp']))
    verifySeries('tcp-only',one.charts,['tcp'])
    const zero=await caseOpen('zero',7)
    verifyMissing('zero',zero.state,[])
    verifySeries('zero',zero.charts,EXTRA)
    check('零值新增四序列沿零基线绘制',zero.charts.flatMap(c=>c.series.filter(s=>EXTRA.includes(s.key)).map(s=>coords(s.d).every(point=>Math.abs(point.y-c.plotLocal.y-c.plotLocal.h)<.11))).every(Boolean))
    for(const [prefix,expectedRows] of [['Swap',['Swap0 B']],['连接数',['TCP0','UDP0']],['进程数',['进程0']]]) {
      const value=await hover(prefix,20)
      check(`zero/${prefix}: 全零 tooltip 准确`,!!value&&JSON.stringify(value.rows)===JSON.stringify(expectedRows),JSON.stringify(value))
    }
    const invalid=await caseOpen('invalid',4)
    verifyMissing('invalid',invalid.state,['Swap','TCP','UDP','进程数'])
    check('全 null / 非数值 / 负值不会显示伪造新增图',invalid.charts.every(c=>c.series.every(s=>!EXTRA.includes(s.key))))
    const empty=await caseOpen('empty',0)
    check('全部无历史时使用全局空态，无新增缺字段误导',empty.state.empty&&empty.state.missing===null&&empty.state.means===null)
    const disabled=await caseOpen('capacity-off',7)
    verifySeries('capacity-off',disabled.charts,['swap_used'])
    check('当前 Swap 容量为零但正历史仍完整显示',chartOf(disabled.charts,'Swap').ys.some(t=>t!=='0 B'))
    const reduced=await caseOpen('capacity-reduced',7)
    verifySeries('capacity-reduced',reduced.charts,['mem_used','disk_used'])
    await shot('capacity-reduced-resources')
    const covering=await caseOpen('capacity-covering',7)
    for(const [prefix,key,total] of [['内存','mem_used',node.mem_total],['硬盘','disk_used',node.disk_total]]) {
      const chart=chartOf(covering.charts,prefix),p=chart.plotLocal
      const actual=coords(chart.series.find(series=>series.key===key).d),validRows=samples.filter(row=>valid(row[key]))
      check(`容量覆盖历史时 ${prefix} 仍固定当前容量`,actual.length===validRows.length&&actual.every((point,i)=>Math.abs(point.y-(p.y+p.h-validRows[i][key]/total*p.h))<=.11))
    }
    const omitted=await caseOpen('omitted-buckets',7)
    verifySeries('omitted-buckets',omitted.charts,['cpu','mem_used','disk_used','net_rx','net_tx',...EXTRA])
    await shot('omitted-buckets-resources')
    for(const width of [320,390]) for(const dark of [false,true]) {
      await viewport(width,dark,true)
      const phone=await caseOpen('modern',7)
      const name=`mobile-${width}-${dark?'dark':'light'}`
      check(`${name}: 实际视口与明暗匹配`,phone.state.width===width&&phone.state.dark===dark,JSON.stringify(phone.state))
      check(`${name}: 图表、刻度无水平裁切/页面溢出`,phone.state.scrollWidth<=width&&phone.charts.every(c=>
        c.svg.x>=-.5&&c.svg.right<=width+.5&&c.labels.every(t=>t.x>=-.5&&t.right<=width+.5)),JSON.stringify(phone.charts.map(c=>({title:c.title,svgRight:c.svg.right,labelLeft:Math.min(...c.labels.map(t=>t.x)),labelRight:Math.max(...c.labels.map(t=>t.right))}))))
      check(`${name}: 七图垂直分隔且各为160px`,phone.charts.length===7&&phone.charts.every((c,i)=>c.chartH===160&&(!i||c.panel.y>=phone.charts[i-1].panel.bottom+1)))
      await sleep(400)
      const stable=await inspect()
      check(`${name}: ResizeObserver 后尺寸/路径稳定`,JSON.stringify(stable.map(c=>({w:c.svg.w,h:c.svg.h,series:c.series})))===JSON.stringify(phone.charts.map(c=>({w:c.svg.w,h:c.svg.h,series:c.series}))))
      await shot(`${name}-resources`)
    }
    await viewport(1000,false,false)
    await caseOpen('modern',7)
    await js('window.scrollTo(0,0)')
  }
// ── 二、延迟页签：拖选缩放（原来 recharts 的 Brush，现在是在图上横向拖一段 + 一枚重置） ──
if (!REAL) {
  console.log('\n二、延迟页签（拖选缩放 / 重置）:')
  await js(`(() => { window.scrollTo(0,0); const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').trim() === '网络延迟'); b && b.click(); return !!b })()`)
  let latency = null
  for (let i = 0; i < 30; i++) {
    await sleep(300)
    latency = JSON.parse(await js(`(() => {
      const svg = document.querySelector('svg[aria-label="节点延迟走势"]')
      if (!svg) return 'null'
      const rect = svg.querySelector('rect[fill="transparent"]')
      const r = rect ? rect.getBoundingClientRect() : null
      const xs = [...svg.querySelectorAll('text')].filter((t) => t.getAttribute('text-anchor') === 'middle').map((t) => t.textContent)
      return JSON.stringify({
        xs,
        rect: r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } : null,
        lines: svg.querySelectorAll('path[stroke-width="1.5"]').length,
        lineInfo: [...svg.querySelectorAll('path[stroke-width="1.5"]')].map((p) => (p.getAttribute('d') || '').slice(0, 24) + ' | ' + p.getAttribute('stroke')),
        bands: svg.querySelectorAll('path[fill-opacity="0.16"]').length,
      })
    })()`))
    if (latency && latency.rect) break
  }
  check('延迟图画出来了（一条线路 + 那块区间 band）', !!latency && latency.lines === 1 && latency.bands === 1,
    JSON.stringify(latency && { lines: latency.lines, bands: latency.bands, lineInfo: latency.lineInfo }))
  const before = latency?.xs ?? []
  const r = latency?.rect
  if (r) {
    // 用**真鼠标事件**：合成的 PointerEvent 没有有效 pointerId，setPointerCapture 会抛。
    const y = r.y + Math.round(r.h / 2)
    const from = r.x + Math.round(r.w * 0.3)
    const to = r.x + Math.round(r.w * 0.6)
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from, y, button: 'left', buttons: 1, clickCount: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: to, y, button: 'left', buttons: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to, y, button: 'left', buttons: 0, clickCount: 1 })
    await sleep(450)
    const after = JSON.parse(await js(`(() => {
      const svg = document.querySelector('svg[aria-label="节点延迟走势"]')
      return JSON.stringify({
        xs: [...svg.querySelectorAll('text')].filter((t) => t.getAttribute('text-anchor') === 'middle').map((t) => t.textContent),
        reset: !![...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '重置'),
      })
    })()`))
    check('横向拖选一段之后窗口收窄了（X 轴刻度变了）', JSON.stringify(after.xs) !== JSON.stringify(before),
      `前 ${JSON.stringify(before)} → 后 ${JSON.stringify(after.xs)}`)
    check('缩放之后出现「重置」', after.reset === true, `reset=${after.reset}`)
    await js(`(() => { const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').trim() === '重置'); b && b.click(); return true })()`)
    await sleep(450)
    const back = JSON.parse(await js(`(() => { const svg = document.querySelector('svg[aria-label="节点延迟走势"]'); return JSON.stringify([...svg.querySelectorAll('text')].filter((t) => t.getAttribute('text-anchor') === 'middle').map((t) => t.textContent)) })()`))
    check('点「重置」回到整段窗口', JSON.stringify(back) === JSON.stringify(before), JSON.stringify(back))
    const gone = await js(`(() => ![...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '重置'))()`)
    check('重置之后那枚按钮自己收掉', gone === true, `gone=${gone}`)
    // 悬停：那枚自绘 tooltip 走的是 PingTooltip（最慢的排最前、超时标「无响应」、带丢包率），
    // 这条断言专门盯「换图之后它还接得上」。
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x + Math.round(r.w * 0.5), y: r.y + Math.round(r.h / 2) })
    await sleep(300)
    const tip = await js(`(() => {
      const el = [...document.querySelectorAll('div')].find((d) => (d.textContent || '').includes('北京电信') && (d.className || '').includes('rounded-lg'))
      return el ? el.textContent : null
    })()`)
    check('延迟图悬停出 tooltip（线路名 + 毫秒值）', !!tip && /北京电信/.test(tip) && /ms/.test(tip), JSON.stringify(tip))
    await shot('latency-chart', 'svg[aria-label="节点延迟走势"]')
  } else {
    check('拿到延迟图的绘图区（拖选的前提）', false, '没找到 rect')
  }
}

if (!REAL && !UPSTREAM) {
  const openLatency = async (name) => {
    await caseOpen(name, 7)
    await js(`(() => { [...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='网络延迟').click() })()`)
    for (let i = 0; i < 30; i++) {
      if (await js(`!!document.querySelector('svg[aria-label="节点延迟走势"] path[data-series]')`)) return
      await sleep(100)
    }
    throw new Error('延迟夹具没有就绪')
  }
  const latencyState = () => js(`(() => {
    const svg=document.querySelector('svg[aria-label="节点延迟走势"]');return {
      paths:[...(svg?.querySelectorAll('path[data-series]')||[])].map(p=>({key:p.dataset.series,d:p.getAttribute('d'),moves:(p.getAttribute('d').match(/M/g)||[]).length})),
      bands:svg?.querySelectorAll('path[fill-opacity="0.16"]').length??0,
      connect:document.querySelector('[data-latency-option="connect-gaps"]')?.checked,
      empty:document.body.textContent.includes('未选择探测线路'),
      legend:[...document.querySelectorAll('button')].filter(b=>/^线路 [AB]$/.test(b.textContent.trim())).map(b=>b.textContent.trim())}
  })()`)
  await openLatency('omitted-buckets')
  const broken=await latencyState()
  check('整桶省略时默认延迟线和 band 保留缺口',broken.connect===false&&broken.paths[0]?.moves===2&&coords(broken.paths[0].d).length===36&&broken.bands===2,JSON.stringify(broken))
  await js(`document.querySelector('[data-latency-option="connect-gaps"]').click()`)
  await sleep(150)
  const connected=await latencyState()
  check('仅开启连接断点时主线跨空桶，band 与真实采样保持',connected.connect===true&&connected.paths[0]?.moves===1&&coords(connected.paths[0].d).length===36&&connected.bands===2,JSON.stringify(connected))
  await shot('omitted-buckets-latency')
  await openLatency('single-hidden')
  await js(`(() => { [...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='线路 A').click() })()`)
  await sleep(150)
  await js(`(() => { [...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='1 小时').click() })()`)
  let hidden
  for (let i = 0; i < 30; i++) {
    await sleep(100)
    hidden=await latencyState()
    if(hidden.empty) break
  }
  check('隐藏线路成为唯一健康线路时仍有图例恢复入口',hidden.empty&&hidden.paths.length===0&&JSON.stringify(hidden.legend)===JSON.stringify(['线路 A']),JSON.stringify(hidden))
  await shot('hidden-single-probe-recovery')
  await js(`(() => { [...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='线路 A').click() })()`)
  await sleep(200)
  const restored=await latencyState()
  check('点击保留的单线路图例恢复真实曲线',!restored.empty&&restored.paths.length===1&&restored.paths[0].key==='t1'&&restored.paths[0].d.length>0,JSON.stringify(restored))
  evidence.push({fixture:'omitted-buckets-ping',broken,connected},{fixture:'hidden-single-probe',hidden,restored})

  // 用真实触屏点按验证超过五条的读数，避免只在 DOM 中移除上限却仍把后面的行裁掉。
  console.log('\n三、多线路延迟提示（手机点按 / 紧凑展开）:')
  const tapLatency = async (ratio, mobile) => {
    await js(`document.querySelector('svg[aria-label="节点延迟走势"]').scrollIntoView({block:'center'})`)
    await sleep(100)
    const plot = await js(`(() => {const r=document.querySelector('svg[aria-label="节点延迟走势"] rect[fill="transparent"]').getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}})()`)
    const x = plot.x + plot.w * ratio, y = plot.y + plot.h / 2
    if (mobile) {
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] })
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    } else await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    await sleep(150)
    return js(`(() => {
      const tip=document.querySelector('svg[aria-label="节点延迟走势"]').closest('[data-chart]').querySelector('.rounded-lg');if(!tip)return null
      const rect=el=>{const r=el.getBoundingClientRect();return {x:r.x,y:r.y,right:r.right,bottom:r.bottom}}
      const ink=[...tip.querySelectorAll('li span')].filter(el=>el.textContent).map(el=>{const range=document.createRange();range.selectNodeContents(el);return rect(range)})
      return {text:tip.textContent,box:rect(tip),rows:[...tip.querySelectorAll('li')].map(li=>({text:li.textContent,box:rect(li)})),ink,width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth}
    })()`)
  }
  for (const width of [320,390,1000]) for (const dark of [false,true]) for (const context of ['detail','compact']) {
    const mobile=width<640
    await viewport(width,dark,mobile)
    if(mobile) await send('Emulation.setDeviceMetricsOverride',{width,height:844,deviceScaleFactor:2,mobile:true})
    await send('Emulation.setTouchEmulationEnabled',{enabled:mobile})
    cardStyle=context==='compact'?'compact':'detailed'
    if(context==='detail') await openLatency('many-probes')
    else {
      fixture='many-probes'
      await send('Page.navigate',{url:`${BASE}/?many-probes=${width}-${dark}`})
      for(let i=0;i<50;i++) { if(await js(`!!document.querySelector('tbody tr[role="button"]')`)) break;await sleep(100) }
      await js(`document.querySelector('tbody tr[role="button"]').click()`)
      for(let i=0;i<50;i++) { if(await js(`document.querySelectorAll('svg[aria-label="节点延迟走势"] path[data-series]').length===12`)) break;await sleep(100) }
    }
    const name=`many-probes/${context}/${width}/${dark?'dark':'light'}`
    for(const ratio of [.05,.5,.95]) {
      const tip=await tapLatency(ratio,mobile)
      const expected=[...MANY_PROBES].reverse().map(({id,name})=>name+(id===12?'无响应丢 100%':`${(id-1)*10} ms${id===11?'丢 25%':''}`))
      check(`${name}/${ratio}: 全部12条、排序、零值与丢包准确，无折叠提示`,!!tip&&JSON.stringify(tip.rows.map(row=>row.text))===JSON.stringify(expected)&&!tip.text.includes('另有'),JSON.stringify(tip))
      check(`${name}/${ratio}: 长名称及全部读数位于提示框和视口内`,!!tip&&tip.scrollWidth<=width&&tip.box.x>=-.5&&tip.box.right<=width+.5&&tip.box.y>=0&&tip.box.bottom<=tip.height+.5&&tip.rows.every(row=>row.box.x>=tip.box.x-.5&&row.box.right<=tip.box.right+.5&&row.box.y>=tip.box.y&&row.box.bottom<=tip.box.bottom)&&tip.ink.every(ink=>ink.x>=tip.box.x-.5&&ink.right<=tip.box.right+.5&&ink.y>=tip.box.y-.5&&ink.bottom<=tip.box.bottom+.5))
    }
    if(width===390) await shot(`many-probes-${context}-${width}-${dark?'dark':'light'}`)
    await js(`(() => {[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='探测线路 03').click()})()`)
    const hiddenTip=await tapLatency(.5,mobile)
    check(`${name}: 图例隐藏后完整显示其余11条`,hiddenTip?.rows.length===11&&!hiddenTip.text.includes('探测线路 03'))
    await js(`(() => {[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='探测线路 03').click()})()`)
    const restoredTip=await tapLatency(.5,mobile)
    check(`${name}: 恢复图例重新显示12条`,restoredTip?.rows.length===12&&restoredTip.text.includes('探测线路 03'))
    evidence.push({fixture:'many-probes',context,width,dark,hiddenTip,restoredTip})
  }
}

  check('没有页面 JavaScript 异常',errors.length===0,JSON.stringify(errors))
  if(!REAL&&!UPSTREAM) check('隔离 CNY 夹具没有第三方请求',external.length===0,JSON.stringify(external))
} catch(error) {
  check('浏览器验收执行完成',false,error.stack||String(error))
} finally {
  const report={dist:DIST,base:BASE,passed,failed,results,evidence,historyRequests,exceptions:errors,external,screenshots:SHOTS}
  writeFileSync(join(SHOTS,'report.json'),JSON.stringify(report,null,2)+'\n')
  console.log(`\n结果: PASS ${passed} / FAIL ${failed}; REPORT ${join(SHOTS,'report.json')}`)
  ws.close()
  chrome.kill()
  server.close()
}
process.exit(failed?1:0)
