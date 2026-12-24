// 验收节点概览的两种模式、统计口径、筛选、主题与响应式排版。
// 用法：node tools/verify_summary.mjs [port] [--custom-only | --sort-only | --compare-only | --issues-only | --renewals-only | --privacy-only | --preview [--motion]]
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { extname, join, normalize } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { ISO_FIAT_CODES } from '../src/lib/currency-codes.ts'

const PORT = Number(process.argv[2] || 5321)
const CUSTOM_ONLY = process.argv.includes('--custom-only')
const SORT_ONLY = process.argv.includes('--sort-only')
const COMPARE_ONLY = process.argv.includes('--compare-only')
const ISSUES_ONLY = process.argv.includes('--issues-only')
const RENEWALS_ONLY = process.argv.includes('--renewals-only')
const PRIVACY_ONLY = process.argv.includes('--privacy-only')
const PREVIEW = process.argv.includes('--preview')
const MOTION_PREVIEW = PREVIEW && process.argv.includes('--motion')
const CDP_PORT = PORT + 4000
const OUTPUT = PREVIEW ? null : mkdtempSync(join(tmpdir(), 'monitor-summary-'))
const startedAt = new Date().toISOString()
if (OUTPUT) console.log(`验收证据目录：${OUTPUT}`)

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.webp': 'image/webp', '.woff2': 'font/woff2',
}

/* ------------------------------------------------------------------ 桩数据 */

const KB = 1024
const MB = 1024 ** 2
const GB = 1024 ** 3
const TB = 1024 ** 4

const metrics = (over) => ({
  uptime: 400000, cpu: 5, load: [0.1, 0.2, 0.3], mem_total: 2 * GB, mem_used: 1 * GB,
  swap_total: 0, swap_used: 0, disk_total: 40 * GB, disk_used: 10 * GB,
  net_rx: 0, net_tx: 0, total_rx: 0, total_tx: 0, month_rx: 0, month_tx: 0,
  tcp: 10, udp: 2, procs: 100, ...over,
})

const base = (id, name, over) => ({
  id, name, sort: id, public: true, online: false, country: 'JP', group: '',
  last_seen: Math.floor(Date.now() / 1000) - 5, metrics: null,
  os: 'Debian 12', kernel: '6.1.0', arch: 'x86_64', virt: 'kvm', cpu_name: 'Xeon',
  cpu_cores: 2, mem_total: 2 * GB, swap_total: 0, disk_total: 40 * GB,
  agent_version: '1.4.0', price: 0, currency: 'USD', billing_cycle: '', expires_at: null,
  expires_in: null, traffic_limit: 0, traffic_mode: 'sum', traffic_reset_day: 1,
  total_rx: 0, total_tx: 0, month_rx: 0, month_tx: 0, month_start: '', day_rx: 0, day_tx: 0,
  ...over,
})

// 四台，两两覆盖：
//   ① 在线带指标（最慢的 CPU、速率小头、今日/累计的大头）+ 月付 $12
//   ② 在线带指标（CPU 最高 → 最忙节点；速率大头）+ 年付 $120（＝每月 $10）
//   ③ 在线但还没上报指标（不计入速率，也不参与选最忙）+ 季付 €300（＝每月 €100）
//   ④ 掉线（有累计流量、不贡献速率）→「1 台离线」+ 月付 ¥30，**没有到期日**（也没分组，供分组标签行用）
//
// 月度预算使用确定性缓存夹具（USD 6.7179、EUR 7.6172）；金额独立手算。
// 真实网络更新与故障回退由 verify_exchange_rates.mjs 专项验收，不访问外网来决定本脚本结果。
//   月度预算 = 12×6.7179 + 120×6.7179÷12 + 300×7.6172÷3 + 30
//            = 80.6148 + 67.179 + 761.72 + 30 = 939.5138 → ≈¥939.51（4 台计费）
//   最近到期 = Node A，15 天。
const MIXED = {
  nodes: [
    base(1, 'Node A', {
      online: true, group: '美国', day_rx: 1 * GB, day_tx: 0.5 * GB,
      total_rx: 2 * TB, total_tx: 1 * TB,
      price: 12, currency: 'USD', billing_cycle: 'monthly', expires_in: 15,
      metrics: metrics({ cpu: 12.5, net_rx: 512 * KB, net_tx: 128 * KB }),
    }),
    base(2, 'Node B', {
      online: true, group: '欧洲', day_rx: 0.25 * GB, day_tx: 0.25 * GB,
      total_rx: 0.5 * TB, total_tx: 0.25 * TB,
      price: 120, currency: 'USD', billing_cycle: 'yearly', expires_in: 73,
      metrics: metrics({ cpu: 51.04, net_rx: 20 * MB, net_tx: 40 * MB }),
    }),
    base(3, 'Node C', {
      online: true, group: '欧洲',
      price: 300, currency: 'EUR', billing_cycle: 'quarterly', expires_in: 30,
    }),
    base(4, 'Node D', {
      online: false, total_rx: 1 * TB, total_tx: 1 * TB, day_rx: 0, day_tx: 0,
      price: 30, currency: 'CNY', billing_cycle: 'monthly', expires_in: null,
    }),
  ],
}

// 全掉线：最忙节点与速率都无从谈起。
const ALL_DOWN = { nodes: MIXED.nodes.map((n) => ({ ...n, online: false, metrics: null })) }

/** 「最忙」并列：两台同为 30%，应该留列表里先出现的那台。 */
const TIED = {
  nodes: [
    base(1, '先出现的', { online: true, metrics: metrics({ cpu: 30, net_rx: MB, net_tx: MB }) }),
    base(2, '后出现的', { online: true, metrics: metrics({ cpu: 30, net_rx: MB, net_tx: MB }) }),
  ],
}

/** 没填价格：预算为空，到期提醒仍然可用。 */
const NO_PRICE = { nodes: MIXED.nodes.map((n) => ({ ...n, price: 0 })) }

/** 汇率表里没有的币种：那台不计入，提示里点名，页面照常。 */
const EXOTIC = {
  nodes: [
    base(1, 'X 币机', { online: true, price: 10, currency: 'XYZ', billing_cycle: 'monthly', expires_in: 10 }),
    base(2, '人民币机', { online: true, price: 20, currency: 'CNY', billing_cycle: 'monthly', expires_in: 10 }),
  ],
}
const RARE_CURRENCY_FLEET = {
  nodes: [
    ...Array.from({ length: 26 }, (_, i) => base(i + 1, `已知币种节点 ${i + 1}`, { price: 20, currency: 'CNY', billing_cycle: 'monthly', expires_in: 15 })),
    base(27, '匈牙利币节点', { price: 600, currency: 'HUF', billing_cycle: 'monthly', expires_in: 18 }),
    base(28, '挪威克朗节点', { price: 72, currency: 'NOK', billing_cycle: 'yearly', expires_in: 192 }),
    base(29, '免费节点', { price: 0, currency: 'USD', billing_cycle: 'monthly' }),
  ],
}

// 独立手算，不导入 money.ts 作为判据；本场景配置明确 USD=7.5、EUR=8。
// 自定义组：120/2 + 600×7.5/60 + 1200/1200 = 136 元/月，最近30天。
// 别名组：12m 与 yearly 各 120 EUR，月摊各80，共160，最近73天。
// 排除组：今天到期60/2m与无到期日180/18m进月摊30+10；买断与零价不计预算。
// 全站月度336，7/9计费；今天到期1台（7天内1台）。
const CUSTOM_CYCLE_CONFIG = { listTop: 'bothBudget', exchangeRates: 'USD=7.5\nEUR=8' }
const CUSTOM_CYCLES = {
  nodes: [
    base(101, '两月付人民币', { group: '自定义周期', price: 120, currency: 'CNY', billing_cycle: '2m', expires_in: 30 }),
    base(102, '五年付美元', { group: '自定义周期', price: 600, currency: 'USD', billing_cycle: '60m', expires_in: 900 }),
    base(103, '百年周期上限', { group: '自定义周期', price: 1200, currency: 'CNY', billing_cycle: '1200m', expires_in: 18000 }),
    base(104, '十二月别名欧元', { group: '标准别名', price: 120, currency: 'EUR', billing_cycle: '12m', expires_in: 73 }),
    base(105, '命名年付欧元', { group: '标准别名', price: 120, currency: 'EUR', billing_cycle: 'yearly', expires_in: 73 }),
    base(106, '已到期自定义周期', { group: '排除口径', price: 60, currency: 'CNY', billing_cycle: '2m', expires_in: 0 }),
    base(107, '无到期日自定义周期', { group: '排除口径', price: 180, currency: 'CNY', billing_cycle: '18m' }),
    base(108, '一次性买断', { group: '排除口径', price: 1000, currency: 'CNY', billing_cycle: 'once', expires_in: 100 }),
    base(109, '未记录价格', { group: '排除口径', price: 0, currency: 'USD', billing_cycle: '60m', expires_in: 900 }),
  ],
}

/** 一次性买断：两块都不计入（那是「买断」，没有每月、也没有剩余天数）。 */
const ONCE_ONLY = {
  nodes: [base(1, '买断机', { online: true, price: 300, currency: 'CNY', billing_cycle: 'once', expires_in: 200 })],
}

/* 长读数夹具（第 11 组断言用）：概览行那两列数字的宽度上限 */
// 62.2 KB/s ↓ / 112.6 KB/s ↑ —— 站长截图里那份读数（四列布局下 1280 起才放得下）。
const LONG_KB = { nodes: [base(1, 'Node A', { online: true, day_rx: 1.25 * GB, day_tx: 0.75 * GB, metrics: metrics({ cpu: 12.5, net_rx: 62.2 * KB, net_tx: 112.6 * KB }) })] }
// bytes(n, 1) 在 [100, 1024) 档给一位小数 → 「1023.9 KB/s」是 KB 档最长的那串。
const MAX_KB = { nodes: [base(1, 'Node A', { online: true, metrics: metrics({ cpu: 12.5, net_rx: 1023.9 * KB, net_tx: 1023.9 * KB }) })] }
// MB 档同理：1023.9 MB/s（≈1 GB/s）。
const MAX_MB = { nodes: [base(1, 'Node A', { online: true, metrics: metrics({ cpu: 12.5, net_rx: 1023.9 * MB, net_tx: 1023.9 * MB }) })] }

/* 大额读数夹具（第 13 组断言用）：两格各占一半卡宽，在列数刚切换时检查预算和天数不截断。 */
const BIG_MONEY = { nodes: [base(1, 'Node A', { online: true, price: 3000, currency: 'CNY', billing_cycle: 'yearly', expires_in: 341, metrics: metrics({ cpu: 12.5, net_rx: KB, net_tx: KB }) })] }

const EXPIRY_NODES = [
  base(201, '已过期节点', { expires_in: -2 }),
  base(202, '七天后到期', { expires_in: 7, online: true, metrics: metrics({ cpu: 100, net_rx: 8 * MB, net_tx: 3 * MB }) }),
  base(203, '八天后到期', { expires_in: 8 }),
  base(204, '未填价格的最近到期节点名称很长 <img src=x onerror=alert(1)>', { expires_in: 2 }),
  base(205, '缺汇率节点', { price: 10, currency: 'XYZ', expires_in: 2 }),
  base(206, '买断节点', { billing_cycle: 'once', expires_in: 0 }),
  base(207, '没有到期日', {}),
]

const OVERVIEW = {
  nodes: [
    ['JP', 'Tokyo · 东京', '亚太', 'x86_64', 'kvm', 'Debian GNU/Linux 12', 'AMD EPYC 7443P', 4],
    ['SG', 'Singapore · 新加坡', '亚太', 'aarch64', 'kvm', 'Ubuntu 24.04 LTS', 'Ampere Altra', 8],
    ['HK', 'Hong Kong · 香港', '亚太', 'amd64', 'kvm', 'Debian 13', 'Intel(R) Xeon(R)', 8],
    ['TW', 'Taipei · 台北', '亚太', 'x86_64', 'lxc', 'Alpine Linux 3.22', 'Intel N100', 2],
    ['AU', 'Sydney · 悉尼', '亚太', 'arm64', 'kvm', 'Ubuntu 22.04 LTS', 'Amazon Graviton3', 4],
    ['DE', 'Frankfurt · 法兰克福', '欧洲', 'x86_64', 'physical', 'Rocky Linux 9.5', 'AMD EPYC 9354P', 16],
    ['NL', 'Amsterdam · 阿姆斯特丹', '欧洲', 'x86_64', 'kvm', 'Debian 12', 'AMD EPYC 7313', 4],
    ['GB', 'London · 伦敦', '欧洲', 'x86_64', 'vmware', 'Ubuntu 24.04 LTS', 'Intel Xeon Gold', 8],
    ['US', 'Los Angeles · 洛杉矶', '美洲', 'x86_64', 'kvm', 'Ubuntu 24.04 LTS', 'AMD EPYC 9454', 8],
    ['CA', 'Toronto · 多伦多', '美洲', 'i686', 'lxc', 'Debian 12', 'QEMU Virtual CPU', 2],
    ['BR', 'São Paulo · 圣保罗', '美洲', 'aarch64', 'kvm', 'AlmaLinux 9.5', 'Ampere Altra', 4],
    ['', '备用节点', '', '', 'unknown', '', '', 4],
  ].map(([country, name, group, arch, virt, os, cpu_name, cpu_cores], i) => {
    const online = i < 11
    const mem_total = cpu_cores * 2 * GB
    const disk_total = cpu_cores * 32 * GB
    return base(i + 601, name, {
      online, country, group, arch, virt, os, cpu_name, cpu_cores, mem_total, disk_total,
      price: i === 11 ? 0 : 33 + i * 8, currency: 'CNY', billing_cycle: 'monthly', expires_in: i === 11 ? null : 4 + i * 9,
      day_rx: (i + 2) * 4 * GB, day_tx: (i + 2) * 2 * GB,
      total_rx: (i + 2) * 280 * GB, total_tx: (i + 2) * 150 * GB,
      metrics: online ? metrics({ cpu: 16 + 4 * i, mem_total, mem_used: mem_total / 2, disk_total, disk_used: disk_total / 4,
        net_rx: (i + 1) * 2 * MB, net_tx: (i + 1) * MB }) : null,
    })
  }),
}

const RENEWALS = { nodes: OVERVIEW.nodes.map((node, index) => {
  const [price, billing_cycle, expires_in, currency = 'CNY'] = [
    [36, 'monthly', -2], [12, 'monthly', 0, 'USD'], [138, 'quarterly', 2], [348, 'yearly', 7],
    [0, 'monthly', 7], [29, 'monthly', 12], [18, 'monthly', 30], [80, 'monthly', 31],
    [120, '12m', 90], [33, 'monthly', null], [199, 'once', 3], [0, '', null],
  ][index]
  const now = new Date()
  const expires_at = expires_in === null ? null :
    new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() + expires_in)).toISOString().slice(0, 10)
  return { ...node, price, currency, billing_cycle, expires_in, expires_at }
}) }

const ISSUES = { nodes: OVERVIEW.nodes.map(node => {
  switch (node.id) {
    case 601: return { ...node, metrics: { ...node.metrics, cpu: 94, disk_used: 120 * GB } }
    case 602: return { ...node, metrics: { ...node.metrics, mem_used: 15 * GB } }
    case 603: return { ...node, traffic_limit: 1000 * GB, month_rx: 680 * GB, month_tx: 240 * GB }
    case 605: return { ...node, metrics: { ...node.metrics, disk_used: 116 * GB } }
    default: return node
  }
}) }

const VARIANTS = { mixed: MIXED, down: ALL_DOWN, tied: TIED, free: NO_PRICE, exotic: EXOTIC, rare: RARE_CURRENCY_FLEET, unknownonly: { nodes: [EXOTIC.nodes[0]] }, once: ONCE_ONLY, long: LONG_KB, maxkb: MAX_KB, maxmb: MAX_MB, bigmoney: BIG_MONEY,
  privacy: { nodes: OVERVIEW.nodes.map((node, i) => ({
    ...node, ipv4_a: 45 + i, public_remark: '演示专线', remark: '内部标签',
  })) },
  overview: OVERVIEW, compare: OVERVIEW, issues: ISSUES, renewals: RENEWALS,
  expiry: { nodes: EXPIRY_NODES }, expiredonly: { nodes: [EXPIRY_NODES[0]] }, noexpiry: { nodes: [EXPIRY_NODES[6]] },
  ...Object.fromEntries([0, 2, 3, 6, 7, 8].map((days) => [`expiry${days}`, { nodes: [base(200, '边界节点', { expires_in: days })] }])),
  customcycles: CUSTOM_CYCLES, cycle2: { nodes: [CUSTOM_CYCLES.nodes[0]] }, cycle60: { nodes: [CUSTOM_CYCLES.nodes[1]] }, cycle1200: { nodes: [CUSTOM_CYCLES.nodes[2]] }, cycle12: { nodes: [CUSTOM_CYCLES.nodes[3]] }, cycleyear: { nodes: [CUSTOM_CYCLES.nodes[4]] },
  // 分组跟随（第 12 组）：站点里**只有某一个分组那几台**——当对照用。
  // 概览卡片在「全部」档切到某个分组时的数字，必须与「站点里只有这几台」时逐字相同。
  gusa: { nodes: [MIXED.nodes[0]] }, geu: { nodes: [MIXED.nodes[1], MIXED.nodes[2]] }, gnone: { nodes: [MIXED.nodes[3]] } }

VARIANTS.longlist = { nodes: Array.from({ length: 72 }, (_, i) => {
  const node = OVERVIEW.nodes[i % OVERVIEW.nodes.length]
  return { ...node, id: 601 + i, sort: i, name: node.name + ' · ' + (i+1) }
}) }
const SORT_NODES = [
  base(501, 'Node 10', { online: true, group: '亚太日常监控', month_used: Math.round(1.2 * TB),
    price: 120, currency: 'USD', billing_cycle: 'yearly', expires_in: 2,
    metrics: metrics({ cpu: 5, mem_used: 6 * GB, mem_total: 10 * GB, disk_used: 80 * GB, disk_total: 100 * GB }) }),
  base(502, 'Node 2', { online: true, group: '亚太日常监控', month_used: 850 * GB, traffic_limit: 900 * GB,
    price: 140, currency: 'CNY', billing_cycle: '2m', expires_in: -1,
    metrics: metrics({ cpu: 80, mem_used: 8 * GB, mem_total: 10 * GB, disk_used: 10 * GB, disk_total: 100 * GB }) }),
  base(503, 'Node 30', { group: '欧洲远程备用', country: 'DE', month_rx: 3 * TB, month_tx: 200 * GB, traffic_mode: 'up',
    price: 1000, currency: 'CNY', billing_cycle: 'once', expires_in: 0, metrics: metrics({ cpu: 99 }) }),
  base(504, 'Node 4', { online: true, group: '美洲其他节点', country: 'US', price: 50, currency: 'XYZ',
    metrics: metrics({ cpu: 0, mem_used: 0, disk_used: 0, disk_total: 0 }) }),
  base(505, 'Node 5', { online: true, group: '欧洲远程备用', country: 'GB', month_rx: 20 * GB,
    price: 90, currency: 'CNY', expires_in: 0 }),
]
VARIANTS.sorting = { nodes: SORT_NODES }
VARIANTS.sortlive = { nodes: SORT_NODES.map((node) => node.id === 501 ? { ...node, metrics: { ...node.metrics, cpu: 95 } } : node) }

// 演示与横向对比专项使用相同的合成序列。独立的缺桶、时钟偏移及同名探测任务用于检查对齐。
const historyEnd = Math.floor(Date.now() / 1000)
let compareRequests = 0
function compareHistory(id, hours, series) {
  const step = hours * 30
  const samples = Array.from({ length: 121 }, (_, i) => {
    const ts = historyEnd - (120 - i) * step + (id === 604 ? 10 : 0)
    const wave = Math.sin(i / 9 + id) * 4 + Math.sin(i / 3 + id) * 2 + Math.sin(i * 13 + id) * 1.7
    const level = 12 + (id % 12) * 5 + wave + Math.exp(-(((i - 52 - id % 10) / 5) ** 2)) * 21
    if (series === 'ping') return { ts, task_id: id === 603 ? 2 : 1, latency: i === 60 ? null : Math.round(level * 10) / 10, loss: i === 60 ? 100 : 0 }
    return { ts, cpu: level, mem_used: level * GB / 8, disk_used: level * GB, net_rx: level * MB, net_tx: level * MB / 4 }
  }).filter((_, i) => id !== 602 || i !== 40)
  return { [series]: samples, step, probes: { 1: '上海电信', 2: '上海电信' } }
}

let config = PREVIEW && PRIVACY_ONLY ? { listTop: 'bothBudget', cardStyle: 'detailed', globeOn: true } : PREVIEW ? { listTop: 'bothBudget', exchangeRates: RENEWALS_ONLY ? 'USD=7' : '' } : {}
let variant = PREVIEW && PRIVACY_ONLY ? 'privacy' : PREVIEW ? (RENEWALS_ONLY ? 'renewals' : ISSUES_ONLY ? 'issues' : 'overview') : 'mixed'

/* ------------------------------------------------------------------ 伺服 */

const server = createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`)
  const path = url.pathname
  const json = (body) => {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(body))
  }
  if (path === '/__variant') {
    variant = url.searchParams.get('name') || 'mixed'
    return json({ variant })
  }
  if (path.startsWith('/api/')) {
    if (path === '/api/me') return json({ authed: variant === 'privacy', github: false, public_page: true, site: `http://127.0.0.1:${PORT}`, site_name: PREVIEW || variant === 'privacy' || variant === 'overview' || variant === 'compare' || variant === 'issues' || variant === 'renewals' ? 'Monitor M · 演示' : '概览校验' })
    if (path === '/api/nodes' && MOTION_PREVIEW && variant === 'overview') {
      const t = Date.now() / 4500
      return json({ nodes: OVERVIEW.nodes.map(n => !n.metrics ? n : { ...n, metrics: {
        ...n.metrics, cpu: 42 + 32 * Math.sin(t + n.id),
        mem_used: Math.round(n.mem_total * (.55 + .18 * Math.cos(t + n.id))),
      } }) })
    }
    if (path === '/api/nodes') return json(VARIANTS[variant])
    if (path.endsWith('/config')) return json(config)
    if (path === '/api/version') return json({ version: '1.4.0' })
    const history = path.match(/^\/api\/nodes\/(\d+)\/metrics$/)
    if (history && (PREVIEW || variant === 'privacy' || variant === 'compare') && url.searchParams.get('points') !== '40') {
      compareRequests++
      const id = Number(history[1])
      if (!PREVIEW && id === 605) return json({ error: 'unavailable' })
      return json(compareHistory(id, Number(url.searchParams.get('hours')), url.searchParams.get('series')))
    }
    // 从筛选结果进入详情时，资源和延迟都返回有效的空序列。
    if (/^\/api\/nodes\/\d+\/metrics/.test(path)) return json({ metrics: [], ping: [], probes: {}, loss: {} })
    return json({})
  }
  const file = path === '/' ? '/index.html' : path
  const full = join('dist', normalize(file).replace(/^(\.[/\\])+/, ''))
  if (!existsSync(full) || statSync(full).isDirectory()) {
    res.writeHead(200, { 'Content-Type': TYPES['.html'] })
    return res.end(readFileSync('dist/index.html'))
  }
  res.writeHead(200, { 'Content-Type': TYPES[extname(full)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' })
  res.end(readFileSync(full))
})
await new Promise((resolve, reject) => server.once('error', reject).listen(PORT, '127.0.0.1', resolve))

if (PREVIEW) {
  console.log(`节点概览演示：http://127.0.0.1:${PORT}/`)
  await new Promise((resolve) => server.once('close', resolve))
  process.exit(0)
}

/* ------------------------------------------------------------------ 浏览器 */

const CHROME = [
  process.env.CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
].find((p) => p && existsSync(p)) || 'chrome'

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${CDP_PORT}`, '--remote-allow-origins=*',
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
  '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding', '--no-proxy-server',
  `--user-data-dir=${join(OUTPUT, 'chrome-profile')}`,
  'about:blank',
], { stdio: 'ignore' })

let id = 0
const pending = new Map()
let wsUrl = null
for (let i = 0; i < 80 && !wsUrl; i++) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()
    wsUrl = list.find((t) => t.type === 'page')?.webSocketDebuggerUrl
  } catch { /* 等 Chrome 起来 */ }
  if (!wsUrl) await sleep(250)
}
if (!wsUrl) throw new Error('Chrome 没起来')
const ws = new WebSocket(wsUrl)
await new Promise((r) => { ws.onopen = r })
ws.onmessage = (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
  if (m.method === 'Fetch.requestPaused') void send('Fetch.failRequest', { requestId: m.params.requestId, errorReason: 'BlockedByClient' })
}
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })) })
const evalJS = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value

await send('Runtime.enable')
await send('Page.enable')
await send('Fetch.enable', { patterns: [{ urlPattern: 'https://*', requestStage: 'Request' }] })
const FIXTURE_DATE = new Date().toISOString().slice(0, 10)
const fixtureRates = { ...Object.fromEntries(ISO_FIAT_CODES.map((code) => [code, 1])), USD: 6.7179, EUR: 7.6172, HUF: 7.4992 / 365.08, NOK: 7.4992 / 10.7155 }
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `localStorage.setItem('jikasei:exchange_rates:v1', JSON.stringify({version:1,snapshot:{rates:${JSON.stringify(fixtureRates)},date:${JSON.stringify(FIXTURE_DATE)},source:'currency-api',fetchedAtMs:Date.now()}}))`,
})
const WIDE = { width: 1440, height: 1200, deviceScaleFactor: 1, mobile: false }
await send('Emulation.setDeviceMetricsOverride', WIDE)
await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] })

/* ------------------------------------------------------------------ 探测 */

const PROBE = `JSON.stringify((() => {
  const bounds = (el) => el.getBoundingClientRect()
  const gapAfter = (heading, content) => heading && content ? bounds(content).top - bounds(heading).bottom : null
  const titleSpacing = (heading, content, section, firstLine = content) => {
    if (!heading || !content || !section || !firstLine) return null
    const title = bounds(heading), body = bounds(content), panel = bounds(section)
    const style = getComputedStyle(section)
    return [title.top - panel.top - parseFloat(style.borderTopWidth), gapAfter(heading, firstLine),
      title.left - panel.left - parseFloat(style.borderLeftWidth), panel.right - body.right - parseFloat(style.borderRightWidth)]
  }
  const hasShortRule = (heading) => {
    const rule = getComputedStyle(heading, '::after')
    const width = parseFloat(rule.width)
    return getComputedStyle(heading).borderBottomWidth === '0px' && rule.content !== 'none' &&
      rule.borderTopStyle === 'solid' && rule.borderTopWidth === '1px' && width >= 24 && width <= 64 &&
      width < bounds(heading).width / 2 && parseFloat(rule.marginTop) > 0
  }
  const gridCell = (el) => {
    const r = bounds(el)
    const before = getComputedStyle(el, '::before')
    const divider = before.content === 'none' ? null : r.left + parseFloat(before.left) + parseFloat(before.borderLeftWidth) / 2
    return { x: r.left, right: r.right, top: r.top, divider }
  }
  const widthOfText = (el) => {
    const range = document.createRange()
    range.selectNodeContents(el)
    return range.getBoundingClientRect().width
  }
  const metricOf = (b) => {
    const [label, num, foot] = b.children
    const fr = bounds(foot)
    const rule = getComputedStyle(b, '::after')
    const network = b.hasAttribute('data-network')
    const cellClip = network ? [...num.children].map((val) => {
      const text = val.querySelector('.truncate')
      return Math.max(0, widthOfText(text) - bounds(text).width)
    }) : null
    const parts = network ? [label.innerText, ...[...num.children].map((val) => val.innerText)] : [label.innerText, num.innerText]
    const total = network ? foot.querySelector('.summary-network-total') : null
    if (total) parts.push(...[...total.children].map((val) => val.innerText))
    else if (foot.innerText) parts.push(...foot.innerText.split('\\n'))
    return {
      title: b.dataset.summaryMetric, text: parts.join(' | '),
      ...gridCell(b),
      readingGap: gapAfter(label, num),
      surface: getComputedStyle(b).backgroundColor,
      rowRuleWidth: rule.content !== 'none' && rule.borderTopWidth === '1px' && rule.borderTopStyle === 'solid' ? parseFloat(rule.width) : 0,
      hint: b.getAttribute('title') || '',
      clip: num.scrollWidth - num.clientWidth,
      numW: bounds(num).width, numTextW: widthOfText(num),
      numFontSize: getComputedStyle(num).fontSize,
      numTone: num.getAttribute('data-readout'), numColor: getComputedStyle(num).color,
      numH: Math.round(bounds(num).height), cellClip,
      footLines: [...foot.children].map((line) => ({
        text: line.textContent, title: line.getAttribute('title'), clip: line.scrollWidth - line.clientWidth
      })),
      foot: Math.round(fr.bottom), footClip: foot.scrollWidth - foot.clientWidth,
    }
  }
  const cards = [...document.querySelectorAll('[data-slot=card]')]
  const nodes = cards.filter((c) => c.getAttribute('role') === 'button')
  const panels = [...document.querySelectorAll('[data-summary-overview]')]
  const panel = panels[0]
  const metrics = panel ? [...panel.querySelectorAll('[data-summary-metric]')].map(metricOf) : []
  const panelBounds = panel ? bounds(panel) : null
  const top = panel?.querySelector('.summary-top')
  const metricGroup = top?.querySelector('.summary-metrics')
  const overviewHeading = top?.querySelector('#summary-overview-title')
  const systemHeading = panel?.querySelector('#summary-specifications-title')
  const systemInfo = systemHeading?.parentElement
  const resourceGroup = systemInfo?.querySelector('.summary-resources')
  const specificationGroup = systemInfo?.querySelector('.summary-specifications')
  const metricBounds = metricGroup ? bounds(metricGroup) : null
  const resourceBounds = resourceGroup ? bounds(resourceGroup) : null
  const homes = document.querySelectorAll('[data-home-panel]')
  const home = homes[0]
  const map = document.querySelector('.globe-panel')
  const atlas = map?.querySelector('.globe-atlas')
  const side = map?.querySelector('.globe-side')
  const regionList = side?.querySelector('.globe-regions')
  const regionHeading = regionList?.querySelector('.globe-side-title')
  const mapBounds = map ? bounds(map) : null
  const mapStyle = map ? getComputedStyle(map) : null
  return {
    cards: cards.length,
    nodeCards: nodes.length,
    nodeNames: nodes.map((card) => card.querySelector('h3')?.textContent),
    nodeRows: document.querySelectorAll('[data-card-style=compact] tbody tr[role=button]').length,
    panelCount: panels.length,
    panelHeight: panelBounds?.height ?? null,
    panelBottom: panelBounds?.bottom ?? null,
    headings: panel ? [...panel.querySelectorAll('h2')].map((heading) => heading.innerText) : [],
    overviewTitleAboveMetrics: !!overviewHeading && overviewHeading.closest('.summary-heading')?.nextElementSibling === metricGroup && bounds(overviewHeading).bottom <= bounds(metricGroup).top,
    headingSpacing: [
      titleSpacing(overviewHeading, metricGroup, top),
      titleSpacing(systemHeading, resourceGroup, systemInfo, resourceGroup?.querySelector('.summary-resource-reading > span')),
      titleSpacing(regionHeading, regionList?.querySelector('.globe-region-groups'), side),
    ],
    specificationTitleSpacing: [...(specificationGroup?.querySelectorAll('h3') ?? [])].map((title) => {
      const content = title.nextElementSibling
      return [gapAfter(title, content), bounds(content).left - bounds(title).left]
    }),
    regionTitleSpacing: [...(regionList?.querySelectorAll('.globe-region-group-title') ?? [])].map((title) => {
      const firstCity = title.nextElementSibling.querySelector('button')
      return [gapAfter(title, firstCity), bounds(firstCity).left - bounds(title).left, bounds(title.querySelector('button')).height]
    }),
    narrowColumnsAligned: !!metricGroup && !!specificationGroup && [0, 1].every((index) =>
      bounds(metricGroup.children[index]).left === bounds(specificationGroup.children[index]).left),
    mainHeadingsMatch: [overviewHeading, systemHeading, regionHeading].every((heading) => {
      if (!heading) return false
      const style = getComputedStyle(heading)
      return style.fontSize === '16px' && style.fontWeight === '700'
    }),
    overviewTitleWithoutRule: !!overviewHeading && getComputedStyle(overviewHeading, '::after').content === 'none' &&
      getComputedStyle(overviewHeading).borderBottomWidth === '0px',
    metrics,
    resources: [...document.querySelectorAll('[data-summary-resource]')].map((item) => item.innerText),
    resourceHints: [...document.querySelectorAll('[data-summary-resource] [role=meter]')].map((item) => item.getAttribute('aria-valuetext')),
    resourcesBelowMetrics: !!resourceBounds && !!metricBounds && resourceBounds.top > metricBounds.bottom &&
      resourceBounds.left === metricBounds.left && resourceBounds.width === metricBounds.width,
    resourcesUnderHeading: !!resourceGroup && systemHeading.nextElementSibling === resourceGroup &&
      resourceGroup.nextElementSibling === specificationGroup,
    specificationDividers: (() => {
      if (!specificationGroup || getComputedStyle(specificationGroup, '::before').content !== 'none') return false
      const headings = [...specificationGroup.querySelectorAll('h3')]
      return headings.length === 4 && headings.every((heading) =>
        Number(getComputedStyle(heading).fontWeight) >= 600 && hasShortRule(heading))
    })(),
    systemDivider: !!systemInfo && top?.nextElementSibling === systemInfo &&
      getComputedStyle(systemInfo).borderTopWidth === '1px' && getComputedStyle(systemInfo).borderTopStyle === 'solid',
    resourceRows: resourceGroup ? new Set([...resourceGroup.children].map((item) => bounds(item).top)).size : 0,
    resourceCells: resourceGroup ? [...resourceGroup.children].map(gridCell) : [],
    resourceSurface: resourceGroup ? getComputedStyle(resourceGroup).backgroundColor : null,
    resourcesInline: !!resourceGroup && [...resourceGroup.children].every((item) => {
      const [label, capacity, percent] = item.querySelector('.summary-resource-reading').children
      const [labelBox, capacityBox, railBox, percentBox] = [label, capacity, item.querySelector('.summary-rail'), percent].map(bounds)
      const mid = (box) => (box.top + box.bottom) / 2
      return labelBox.right < capacityBox.left && capacityBox.right < railBox.left && railBox.right < percentBox.left &&
        [labelBox, capacityBox, percentBox].every((box) => Math.abs(mid(box) - mid(railBox)) < 1) &&
        capacity.scrollWidth <= capacity.clientWidth && percent.scrollWidth <= percent.clientWidth
    }),
    homeCount: homes.length,
    joined: homes.length === 1 && home.firstElementChild === panel && map?.parentElement === home &&
      panelBounds.bottom === mapBounds.top && panelBounds.left === mapBounds.left && panelBounds.width === mapBounds.width &&
      parseFloat(getComputedStyle(home).borderTopWidth) > 0 && mapStyle.borderTopWidth === '1px' &&
      mapStyle.borderLeftWidth === '0px' && mapStyle.borderBottomWidth === '0px',
    mapMode: map?.dataset.mapMode,
    mapCanvas: atlas ? [bounds(atlas).width, bounds(atlas).height] : null,
    mapSidebar: regionList ? {
      width: bounds(side).width, height: bounds(side).height, total: Number(regionList.dataset.regionTotal),
      count: Number(regionList.querySelector('.globe-side-count').textContent), text: regionList.innerText,
      headerRule: getComputedStyle(regionList.querySelector('.globe-side-header')).borderBottomWidth,
      clear: !!regionList.querySelector('[aria-label="清除地区筛选"]'),
    } : null,
    specifications: [...document.querySelectorAll('[data-summary-specification]')].map((item) => item.innerText),
    polylines: panel?.querySelectorAll('svg polyline').length ?? 0,
    above: panel && nodes.length ? panelBounds.top < bounds(nodes[0]).top : null,
    // 分组标签行：位置与每一档的文案 / 台数 / 选中态（分组验收使用）
    groupRow: (() => {
      const r = document.querySelector('[role=group][aria-label=分组]')
      if (!r) return null
      const b = r.getBoundingClientRect()
      // ★ 与上下邻居的**视觉**间距（2026-10-07 站长说这一行夹在面板/概览与卡片之间空得太开）：
      //   上 = 前一个兄弟（面板或概览）的底，下 = 后一个兄弟（卡片列表）的顶。
      const prev = r.parentElement.previousElementSibling, next = r.parentElement.nextElementSibling
      return {
        top: Math.round(b.top), bottom: Math.round(b.bottom), h: Math.round(b.height),
        gapAbove: prev ? Math.round(b.top - prev.getBoundingClientRect().bottom) : null,
        gapBelow: next ? Math.round(next.getBoundingClientRect().top - b.bottom) : null,
        tabs: [...r.querySelectorAll('button')].map((x) => ({ text: x.textContent.trim(), pressed: x.getAttribute('aria-pressed') === 'true' })),
      }
    })(),
    // 走势线两条折线的首点（"x,y"）：用来判它画的是哪一条序列（第 12 组断言）
    sparkFirst: (() => {
      const t = panel?.querySelector('[data-summary-metric="实时网速"]')
      if (!t) return null
      return [...t.querySelectorAll('svg polyline')].map((p) => (p.getAttribute('points') || '').split(' ')[0])
    })(),
    scroll: [document.documentElement.scrollWidth, document.documentElement.clientWidth],
    body: document.body.innerText.replace(/\\n/g, ' | '),
  }
})())`

async function render(cfg, tag = '', v = 'mixed') {
  config = cfg
  await fetch(`http://127.0.0.1:${PORT}/__variant?name=${v}`)
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/?m=${encodeURIComponent(tag)}` })
  let dom = null
  for (let i = 0; i < 60; i++) {
    await sleep(300)
    const raw = await evalJS(PROBE)
    if (!raw) continue
    dom = JSON.parse(raw)
    // 「页面起来了」认节点卡片，不认概览卡片——开关关着那一行本来就没有（踩过这个坑：
    // 拿概览当加载条件会把「开关生效」误判成「页面没渲染」）。
    if (dom.nodeCards > 0 || dom.nodeRows > 0) break
    dom = null
  }
  if (!dom) throw new Error(`【${tag}】页面没渲染出节点列表`)
  return dom
}

/** 等到走势线画出来（桩没有 WebSocket，靠 5 秒一次的兜底轮询攒采样）。 */
async function waitForSparkline(timeoutMs = 26000) {
  const started = Date.now()
  for (;;) {
    const dom = JSON.parse(await evalJS(PROBE))
    if (dom.polylines >= 2) return { dom, waited: Date.now() - started }
    if (Date.now() - started > timeoutMs) return { dom, waited: Date.now() - started }
    await sleep(1000)
  }
}

/** 点分组标签行里的某一档，等一拍读一份探针（找不到那一档时照样回一份，让断言自己报 FAIL）。 */
async function clickGroup(label) {
  const clicked = await evalJS(`(() => {
    const row = document.querySelector('[role=group][aria-label=分组]')
    if (!row) return 'no-row'
    const b = [...row.querySelectorAll('button')].find((x) => x.textContent.trim().startsWith(${JSON.stringify(label)}))
    if (!b) return 'no-tab'
    b.click()
    return 'ok'
  })()`)
  await sleep(400)
  return { clicked, dom: JSON.parse(await evalJS(PROBE)) }
}

// 这套皮肤真的会缩号的那一档（本站 1024；换皮肤时这一档会变，第 13 组拿它量「行高不动」）
const SHRINK_W = 1024

const results = []
const evidence = []
const check = (name, ok, detail) => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`) }
async function capture(name, selector) {
  // Big 在字体就位与1200ms延迟后重新缩号；证据不能截在这段重测过程里。
  await evalJS('(async () => { await document.fonts.ready; await new Promise((r) => setTimeout(r, 1300)); await new Promise(requestAnimationFrame); return true })()')
  const dom = JSON.parse(await evalJS(PROBE))
  const clip = selector ? await evalJS(`(() => {
    const rect = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect()
    return { x: rect.left + scrollX, y: rect.top + scrollY, width: rect.width, height: rect.height, scale: 1 }
  })()`) : undefined
  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: !!clip, clip })
  if (!shot.result?.data) throw new Error(`无法保存截图 ${name}: ${JSON.stringify(shot.error)}`)
  const path = join(OUTPUT, `${name}.png`)
  writeFileSync(path, Buffer.from(shot.result.data, 'base64'))
  evidence.push({ name, path, dom })
  return dom
}
const block = (dom, title) => dom.metrics.find((metric) => metric.title === title) ??
  { title, text: '(未显示)', hint: '', footLines: [] }

function checkMetricLayout(where, dom, columns) {
  const rows = Map.groupBy(dom.metrics, (metric) => metric.top)
  const fit = dom.metrics.every((metric) =>
    metric.cellClip ? metric.cellClip.every((clip) => clip <= 0.1) && metric.footClip <= 0 : metric.numTextW <= metric.numW)
  const aligned = [...rows.values()].every((row) => row.every((metric, i) => !i || metric.x >= row[i - 1].right))
  check(`${where}：一张概览卡片，读数无截断或重叠，页面无横向滚动`,
    dom.panelCount === 1 && fit && aligned && dom.scroll[0] <= dom.scroll[1] &&
    [...rows.values()].map((row) => row.length).join(',') === columns.join(','),
    `读数行列 ${[...rows.values()].map((row) => row.length).join('/')} ／ 横向 ${dom.scroll.join('/')}`)

  const resourceRows = Map.groupBy(dom.resourceCells, (cell) => cell.top)
  if (dom.scroll[1] < 640) {
    const transparent = 'rgba(0, 0, 0, 0)'
    const rowRules = [...rows.values()].every(([first, second], index) =>
      second && second.rowRuleWidth === 0 && (index === 0 ? first.rowRuleWidth === 0 :
        Math.abs(first.rowRuleWidth - (second.right - first.x)) < 0.1))
    check(`${where}：手机概览以细横线分行，概览和资源不铺底色，资源条与读数横向对齐`,
      dom.metrics.every((metric) => metric.divider === null && metric.surface === transparent) && rowRules &&
      dom.resourceSurface === transparent && dom.resourceCells.every((cell) => cell.divider === null) && dom.resourcesInline)
  } else {
    const centered = (left, right) => right.divider !== null && Math.abs(right.divider - (left.right + right.x) / 2) < 0.25
    const betweenCells = [...rows.values(), ...resourceRows.values()].every((row) =>
      row.every((cell, i) => i ? centered(row[i - 1], cell) : cell.divider === null))
    check(`${where}：同排读数的竖线位于间距正中，换行后行首无竖线`, betweenCells)
  }
}

const order = () => evalJS(`[...document.querySelectorAll('[data-slot=card][role=button] h3, [data-card-style=compact] tr[role=button] td:first-child .truncate')].map((el) => el.textContent.trim().replace('Node ', '')).join(',')`)
const press = async (key, code, virtualKey) => {
  const event = { key, code, windowsVirtualKeyCode: virtualKey }
  // 原生按钮还需要 Enter 的字符事件，只有 rawKeyDown 会漏掉浏览器默认的点击。
  await send('Input.dispatchKeyEvent', { ...event, type: 'keyDown', ...(key === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}) })
  await send('Input.dispatchKeyEvent', { ...event, type: 'keyUp' })
  await sleep(160)
}
const click = async (selector, text, touch = false) => {
  const point = await evalJS(`(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((item) => ${JSON.stringify(text ?? null)} === null || item.textContent.trim() === ${JSON.stringify(text ?? null)})
    if (!el) return null
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    const r = el.getBoundingClientRect()
    const x = r.left + r.width / 2, y = r.top + r.height / 2
    const hit = document.elementFromPoint(x, y)
    return { x, y, coveredBy: el.contains(hit) ? null : hit?.outerHTML.slice(0, 220) ?? '视口之外' }
  })()`)
  if (!point) throw new Error(`找不到验收目标 ${selector} ${text ?? ''}`)
  const { x, y, coveredBy } = point
  if (coveredBy) throw new Error(`验收目标 ${selector} 被遮挡：${coveredBy}`)
  if (touch) {
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1, radiusX: 2, radiusY: 2, force: 1 }] })
    await sleep(80)
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  } else {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, x, y })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x, y })
  }
  await sleep(touch ? 320 : 160)
}

/* 概览快捷筛选：鼠标、键盘、触屏与空结果。 */
if (!PRIVACY_ONLY && !RENEWALS_ONLY && !ISSUES_ONLY && !COMPARE_ONLY && !CUSTOM_ONLY && !SORT_ONLY) try {
  const quick = (kind) => `[data-quick-filter="${kind}"]`
  const reset = '[data-overview-result] button'
  const summaryConfig = { listTop: 'bothBudget', themeMode: 'light', cardStyle: 'detailed' }
  await render(summaryConfig, 'quick-desktop', 'overview')
  await capture('quick-desktop', '.summary-top')
  await click('[data-summary-metric="最忙节点"]')
  const busy = JSON.parse(await evalJS(PROBE))
  check('概览快捷筛选：点击 CPU 读数定位最忙节点，预算和统计同步，地图范围不变',
    busy.nodeNames.join() === OVERVIEW.nodes[10].name && block(busy, '月度预算').text.includes('113.00')
    && busy.mapSidebar.total === 12 && await evalJS(`document.activeElement.matches('${reset}')`))
  await evalJS('scrollTo(0, 0)')
  await capture('quick-desktop-busiest', 'main')
  await press('Enter', 'Enter', 13)
  check('概览快捷筛选：键盘清除后恢复全部节点', JSON.parse(await evalJS(PROBE)).nodeCards === 12)
  await evalJS(`document.querySelector('${quick('offline')}').focus()`)
  await press('Enter', 'Enter', 13)
  check('概览快捷筛选：键盘选中离线节点', await order() === '备用节点')
  const empty = await clickGroup('亚太')
  check('概览快捷筛选：交集为空仍能清除', empty.dom.nodeCards === 0 && empty.dom.body.includes('当前范围内没有匹配的节点'))
  await click(reset)
  check('概览快捷筛选：清除时保留分组', JSON.parse(await evalJS(PROBE)).nodeCards === 5)
  await evalJS('scrollTo(0, 0)')
  await click(quick('next'))
  check('概览快捷筛选：最近到期定位当前分组对应节点', await order() === OVERVIEW.nodes[0].name)
  await evalJS('scrollTo(0, 0)')
  await click('.summary-heading button')
  check('概览快捷筛选：概览标题可清除，全部在线时无离线入口',
    !await evalJS(`document.querySelector('${quick('offline')}') !== null`) && JSON.parse(await evalJS(PROBE)).nodeCards === 5)
  for (const cardStyle of ['classic', 'plain', 'latency', 'compact']) {
    await render({ listTop: 'both', globeOn: false, cardStyle }, `quick-${cardStyle}`)
    const basic = await evalJS(`!document.querySelector('${quick('next')}')`)
    await click(quick('busiest'))
    check(`概览快捷筛选：基础版 ${cardStyle} 可定位，隐藏到期入口`, basic && await order() === 'B')
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
  await send('Emulation.setTouchEmulationEnabled', { enabled: true })
  await render(summaryConfig, 'quick-mobile', 'overview')
  await capture('quick-mobile', '.summary-top')
  await click(quick('next'), null, true)
  check('概览快捷筛选：手机点按最近到期，清除按钮和目标卡片可见',
    await order() === OVERVIEW.nodes[0].name && await evalJS(`document.querySelector('${reset}').getBoundingClientRect().top >
      document.querySelector('header').getBoundingClientRect().bottom && document.querySelector('[data-slot=card] h3').getBoundingClientRect().bottom < innerHeight`))
  await capture('quick-mobile-next')
  await click(reset, null, true)
  await render(summaryConfig, 'quick-expired', 'expiry')
  await click(quick('expired'), null, true)
  check('概览快捷筛选：手机点按已过期不误选最近到期', await order() === EXPIRY_NODES[0].name)
} catch (error) {
  check('概览快捷筛选执行完整', false, String(error.stack ?? error))
} finally {
  await send('Emulation.setTouchEmulationEnabled', { enabled: false })
  await send('Emulation.setDeviceMetricsOverride', WIDE)
}

if (!PRIVACY_ONLY && !RENEWALS_ONLY && !ISSUES_ONLY && !COMPARE_ONLY && !CUSTOM_ONLY && !SORT_ONLY) {
/* 1) 默认（后台没存过：GET config 回 {}）→ 出厂默认「两个都显示·概览卡片价值版」 */
{
  const dom = await render({}, 'default')
  check('默认：单张概览卡片按计费版挂载', dom.panelCount === 1, `概览 ${dom.panelCount} 张`)
  check('默认：价值版那两个标题在（月度预算 / 最近到期）',
    ['月度预算', '最近到期'].every((t) => dom.body.includes(t)),
    ['月度预算', '最近到期'].filter((t) => !dom.body.includes(t)).join('、') || '（都在）')
  check('默认：分组标签行也挂上了（两个都显示）', (dom.groupRow?.tabs ?? []).length > 0,
    `标签 ${(dom.groupRow?.tabs ?? []).map((t) => t.text).join('/') || '（一个都没有）'}`)
  check('默认：节点卡片照常四张', dom.nodeCards === 4, `节点卡片 ${dom.nodeCards} 张`)
}

/* 1b) 显式关掉（listTop: none）→ 概览行整个不挂载 */
{
  const dom = await render({ listTop: 'none' }, 'off')
  const ALL = ['月度预算', '最近到期', '节点', '最忙节点', '今日流量', '实时网速']
  const visibleLines = dom.body.split(' | ').map((line) => line.trim())
  const visibleTitles = ALL.filter((title) => visibleLines.includes(title))
  check('显式关：一张概览卡片都没有', dom.panelCount === 0 && dom.polylines === 0, `概览 ${dom.panelCount} 张 / polyline ${dom.polylines}`)
  check('显式关：没有独立的概览标题', visibleTitles.length === 0, visibleTitles.join('、') || '（都不在）')
  check('显式关：节点卡片照常四张', dom.nodeCards === 4, `节点卡片 ${dom.nodeCards} 张`)
}

/* 2) 原版（summary）：四张卡片各一块读数 + 逐个数字 */
let classicDay = null
let classicNet = null
{
  const dom = await render({ listTop: 'summary' }, 'classic')
  const titles = dom.metrics.map((metric) => metric.title)
  check('基础版：一张概览卡片，四个读数', dom.panelCount === 1 && titles.length === 4, titles.join(' / '))
  check('原版：顺序仍是 节点 / 最忙节点 / 今日流量 / 实时网速',
    titles.join(',') === '节点,最忙节点,今日流量,实时网速', titles.join(','))
  check('原版：概览行排在节点卡片之前', dom.above === true, String(dom.above))
  check('原版：节点卡「在线 / 总数 + 离线台数」', block(dom, '节点').text === '节点 | 3 / 4 | 1 台离线', block(dom, '节点').text)
  check('原版：最忙节点卡 = CPU 最高的那台（51.0% / Node B）',
    block(dom, '最忙节点').text === '最忙节点 | CPU 51.0% | Node B', block(dom, '最忙节点').text)
  check('原版：今日流量卡：今日 1.25 GB ↓ / 768 MB ↑，总流量 3.50 TB ↓ / 2.25 TB ↑',
    block(dom, '今日流量').text === '今日流量 | 1.25 GB | 768 MB | 总流量 | 3.50 TB | 2.25 TB', block(dom, '今日流量').text)
  check('原版：实时网速卡 = 在线且有指标的节点之和（20.5 → 21 MB/s ↓ / 40.125 → 40 MB/s ↑）',
    block(dom, '实时网速').text === '实时网速 | 21 MB/s | 40 MB/s', block(dom, '实时网速').text)
  checkMetricLayout('基础版 @1440', dom, [4])
  check('原版：页面上没有月度预算 / 最近到期（新功能没被顺手带出来）',
    !dom.body.includes('月度预算') && !dom.body.includes('最近到期'))
  classicDay = block(dom, '今日流量').text
  classicNet = block(dom, '实时网速').text
}

/* 3) 预算版（budget）：前两张各两块读数 + 金额 */
{
  const dom = await render({ listTop: 'budget' }, 'budget')
  const titles = dom.metrics.map((metric) => metric.title)
  check('预算版：一张概览卡片，六个读数按原顺序展示',
    dom.panelCount === 1 && titles.join(',') === '月度预算,最近到期,节点,最忙节点,今日流量,实时网速', titles.join(','))
  check('预算版：月度预算 ≈¥939.51（年付摊到月、季付摊到月、掉线那台也算）+ 4 台计费',
    block(dom, '月度预算').text === '月度预算 | ≈¥939.51 | 4 台计费', block(dom, '月度预算').text)
  check('预算版：最近到期为 Node A，15 天',
    block(dom, '最近到期').text === '最近到期 | 15 天 | Node A', block(dom, '最近到期').text)
  check('预算版：节点与最忙节点两块与基础版逐字一致',
    block(dom, '节点').text === '节点 | 3 / 4 | 1 台离线' && block(dom, '最忙节点').text === '最忙节点 | CPU 51.0% | Node B',
    `${block(dom, '节点').text} ／ ${block(dom, '最忙节点').text}`)
  check('预算版：今日流量 / 实时网速与基础版逐字一致',
    block(dom, '今日流量').text === classicDay && block(dom, '实时网速').text === classicNet,
    `${block(dom, '今日流量').text} ／ ${block(dom, '实时网速').text}`)
  check('预算版：概览排在节点列表之前', dom.above === true, String(dom.above))
  checkMetricLayout('预算版 @1440', dom, [6])

  // 悬停提示：口径与汇率都得写清（面板上看不出「≈」是怎么来的）
  const budgetHint = block(dom, '月度预算').hint
  const valueHint = block(dom, '最近到期').hint
  check('预算版：月度预算的提示写明口径（计费周期 / 一次性买断不计入）与实际用到的汇率',
    budgetHint.includes('计费周期') && budgetHint.includes('一次性买断') &&
    budgetHint.includes('1 EUR = ¥7.6172') && budgetHint.includes('1 USD = ¥6.7179') &&
    !budgetHint.includes('1 CNY'),
    budgetHint)
  check('预算版：最近到期提示包含 7 天范围和排除条件',
    valueHint.includes('7 天内到期 0 台（含今天及第 7 天）') && valueHint.includes('无到期日') && valueHint.includes('一次性买断'), valueHint)
  check('预算版：折算日期写在提示里（不写来源站点）', budgetHint.includes(FIXTURE_DATE) && !/https?:\/\/|[a-z0-9-]+\.(com|net|org|io)/.test(budgetHint), budgetHint)
}

/* 4) 一块都没有 / 一次性买断 / 没有汇率的降级 */
{
  const free = await render({ listTop: 'budget' }, 'free', 'free')
  check('没填价格：月度预算写「— / 未记录价格」，不是 ¥0.00',
    block(free, '月度预算').text === '月度预算 | — | 未记录价格', block(free, '月度预算').text)
  check('没填价格：到期提醒仍然可用',
    block(free, '最近到期').text === '最近到期 | 15 天 | Node A', block(free, '最近到期').text)
  check('没填价格：提示里只写「按参考汇率折算成人民币」（没有汇率可列）',
    block(free, '月度预算').hint === '按计费周期折算，排除一次性买断和未填价格的节点。按参考汇率折算成人民币',
    block(free, '月度预算').hint)

  const once = await render({ listTop: 'budget' }, 'once', 'once')
  check('一次性买断：两块都不计入（没有「每月」也没有「剩余天数」）',
    block(once, '月度预算').text === '月度预算 | — | 未记录价格' && block(once, '最近到期').text === '最近到期 | — | 无待到期节点',
    `${block(once, '月度预算').text} ／ ${block(once, '最近到期').text}`)

  const exotic = await render({ listTop: 'budget' }, 'exotic', 'exotic')
  check('缺汇率只影响预算，到期提醒仍包含未知币种',
    block(exotic, '月度预算').text === '月度预算 | ≈¥20.00 | 1/2 台计费' && block(exotic, '最近到期').text === '最近到期 | 10 天 | X 币机',
    `${block(exotic, '月度预算').text} ／ ${block(exotic, '最近到期').text}`)
  check('没有汇率的币种：提示里点名（XYZ 没有汇率，未计入）',
    block(exotic, '月度预算').hint.includes('XYZ 没有汇率，未计入'), block(exotic, '月度预算').hint)

  const unknownOnly = await render({ listTop: 'budget' }, 'unknown-only', 'unknownonly')
  check('全部币种未知：不把已有价格误报为未记录价格',
    block(unknownOnly, '月度预算').text === '月度预算 | — | 缺少汇率' && block(unknownOnly, '最近到期').text === '最近到期 | 10 天 | X 币机',
    `${block(unknownOnly, '月度预算').text} ／ ${block(unknownOnly, '最近到期').text}`)

  const rare = await render({ listTop: 'budget' }, 'rare-currency-29', 'rare')
  check('29节点：NOK/HUF正确折算，零价节点仍不计费，显示28/29而非监控总数',
    block(rare, '月度预算').text === '月度预算 | ≈¥536.52 | 28/29 台计费' && block(rare, '最近到期').text === '最近到期 | 15 天 | 已知币种节点 1',
    `${block(rare, '月度预算').text} ／ ${block(rare, '最近到期').text}`)
  check('参考报价提示准确标明缓存日期与币种，零价USD不出现在折算清单',
    block(rare, '月度预算').hint.includes(FIXTURE_DATE) && block(rare, '月度预算').hint.includes('HUF') && block(rare, '月度预算').hint.includes('NOK') && !block(rare, '月度预算').hint.includes('USD'),
    block(rare, '月度预算').hint)
  for (const width of [320, 390, 1024, 1440]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: width < 700 })
    const view = await render({ listTop: 'budget' }, `rare-coverage-${width}`, 'rare')
    check(`${width}px：预算覆盖比例与到期天数完整显示`,
      block(view, '月度预算').text.includes('28/29') && ['月度预算', '最近到期'].every((title) => block(view, title).footClip <= 0 && block(view, title).clip <= 0),
      ['月度预算', '最近到期'].map((title) => `${title}: ${block(view, title).text}, footClip=${block(view, title).footClip}, amountClip=${block(view, title).clip}`).join(' ／ '))
  }
  await send('Emulation.setDeviceMetricsOverride', WIDE)
}

/* 5) 全掉线：最忙节点与网速的降级（两副面孔都要） */
{
  const down = await render({ listTop: 'summary' }, 'down-classic', 'down')
  check('全掉线·原版：0 / 4 + 4 台离线', block(down, '节点').text === '节点 | 0 / 4 | 4 台离线', block(down, '节点').text)
  check('全掉线·原版：最忙节点显示「— / 无在线节点」，不是 0%',
    block(down, '最忙节点').text === '最忙节点 | — | 无在线节点', block(down, '最忙节点').text)
  check('全掉线·原版：网速是 0 B/s（不是 NaN/undefined）',
    block(down, '实时网速').text === '实时网速 | 0 B/s | 0 B/s', block(down, '实时网速').text)

  const downB = await render({ listTop: 'budget' }, 'down-budget', 'down')
  check('全掉线·预算版：节点与最忙节点两块照旧降级',
    block(downB, '节点').text === '节点 | 0 / 4 | 4 台离线' &&
    block(downB, '最忙节点').text === '最忙节点 | — | 无在线节点',
    [block(downB, '节点').text, block(downB, '最忙节点').text].join(' | '))
  check('全掉线·预算版：月度预算照样算得出来（掉线的机器也在付钱）',
    block(downB, '月度预算').text === '月度预算 | ≈¥939.51 | 4 台计费', block(downB, '月度预算').text)

  const tied = await render({ listTop: 'summary' }, 'tied', 'tied')
  check('最忙并列：留列表里先出现的那台', block(tied, '最忙节点').text === '最忙节点 | CPU 30.0% | 先出现的', block(tied, '最忙节点').text)
}

/* 6) 走势线：冷启动没有（一个采样画不出走势），攒到两个点才画；卡片高度不因此变 */
{
  const first = await render({ listTop: 'budget' }, 'sparkline')
  check('走势线：刚打开时不画（采样不足两个点）', first.polylines === 0, `polyline ${first.polylines}`)
  const { dom, waited } = await waitForSparkline()
  check('走势线：采样攒够后画两条（下行 + 上行）', dom.polylines === 2, `polyline ${dom.polylines}，等待 ${(waited / 1000).toFixed(1)}s`)
  const traceStyles = await evalJS(`(() => {
    const chart = document.querySelector('[data-summary-metric="实时网速"]')
    return ['rx', 'tx'].map(key => {
      const curve = chart.querySelector('polyline[data-transfer="' + key + '"]')
      if (!curve) return null
      const style = getComputedStyle(curve)
      return { color: style.stroke, dash: style.strokeDasharray }
    })
  })()`)
  const [rx, tx] = traceStyles
  check('上下行仍用两种颜色的实线，卡片只显示速率读数', rx?.dash === 'none' &&
    tx?.dash === 'none' && rx.color !== tx.color && block(dom, '实时网速').text === block(first, '实时网速').text,
    JSON.stringify(traceStyles))
  check('走势线：画出来前后卡片高度不变（位置是预留的，不是撑开的）',
    dom.panelHeight === first.panelHeight, `${first.panelHeight}px → ${dom.panelHeight}px`)
}

/* 7) 与分组标签行共存：两种概览各自的「两个都显示」 */
{
  const coexist = await render({ listTop: 'both', cardStyle: 'latency', pingLines: '北京电信' }, 'coexist-classic')
  check('原版 + 分组标签行：该在的都在',
    coexist.panelCount === 1 && coexist.body.includes('全部') && coexist.metrics.length === 4 && coexist.nodeCards === 4,
    `概览 ${coexist.panelCount} / 卡片 ${coexist.nodeCards} / 分组行 ${coexist.body.includes('全部')}`)

  const coexistB = await render({ listTop: 'bothBudget', cardStyle: 'latency', pingLines: '北京电信' }, 'coexist-budget')
  check('预算版 + 分组标签行：该在的都在（六个读数）',
    coexistB.panelCount === 1 && coexistB.body.includes('全部') && coexistB.metrics.length === 6 && coexistB.nodeCards === 4,
    `概览 ${coexistB.panelCount} / 读数 ${coexistB.metrics.length} / 分组行 ${coexistB.body.includes('全部')}`)
  check('预算版 + 分组标签行：金额与单独显示时一致',
    block(coexistB, '月度预算').text === '月度预算 | ≈¥939.51 | 4 台计费', block(coexistB, '月度预算').text)
}

/* 8) 平板和手机：读数顺序、栏数与实际可用宽度。 */
{
  for (const [width, columns] of [[1000, [4, 2]], [390, [2, 2, 2]], [320, [2, 2, 2]]]) {
    await send('Emulation.setDeviceMetricsOverride', { ...WIDE, width, mobile: width < 640 })
    const narrow = await render({ listTop: 'budget' }, `narrow-budget-${width}`)
    checkMetricLayout(`预算版 @${width}`, narrow, columns)
  }
  const basic = await render({ listTop: 'both', cardStyle: 'detailed' }, 'narrow-basic')
  checkMetricLayout('基础版 @320', basic, [2, 2])
  await send('Emulation.setDeviceMetricsOverride', WIDE)
}

/* 9) 档位本身的读回：六选一每一档都认（认不出就会静默掉回默认「都不显示」） */
{
  for (const [value, want] of [['budget', '预算版'], ['bothBudget', '预算版 + 分组标签']]) {
    const dom = await render({ listTop: value }, `keep-${value}`)
    check(`新档位 ${value} 原样生效（${want}）`,
      dom.panelCount === 1 && dom.metrics.length === 6 && dom.body.includes('月度预算'),
      `概览 ${dom.panelCount} 张 / 读数 ${dom.metrics.length}`)
  }
}

/* 10) 旧配置迁移：≤1.4.0 存的是 showSummary / showGroupTabs 两个布尔开关 */
// 这两个键现在读不出来了（列表页顶部合成一个六选一），必须按组合迁过来——
// 不迁的表现不是报错，而是「站长开着的那一行自己关了」。1.10.0 加档位时尤其要保住：
// 老站迁过来必须落到**原版**，不能因为多了新档位就默认变成预算版。
{
  const onlySummary = await render({ showSummary: true }, 'legacy-summary')
  check('旧键迁移：只存 showSummary=true → 概览行在、且是原版（不是预算版）',
    onlySummary.panelCount === 1 && onlySummary.metrics.length === 4 && !onlySummary.body.includes('月度预算'),
    `概览 ${onlySummary.panelCount} 张 / 读数 ${onlySummary.metrics.length}`)

  const onlyTabs = await render({ showGroupTabs: true }, 'legacy-tabs')
  check('旧键迁移：只存 showGroupTabs=true → 分组标签行在、概览行不在',
    onlyTabs.panelCount === 0 && !!onlyTabs.groupRow,
    `概览 ${onlyTabs.panelCount} 张 / 分组行 ${!!onlyTabs.groupRow}`)

  const both = await render({ showSummary: true, showGroupTabs: true }, 'legacy-both')
  check('旧键迁移：两个旧键都开 → 两个都显示（原版）',
    both.panelCount === 1 && !!both.groupRow && !both.body.includes('月度预算'),
    `概览 ${both.panelCount} 张 / 分组行 ${!!both.groupRow}`)

  const none = await render({ showSummary: false, showGroupTabs: false }, 'legacy-none')
  check('旧键迁移：两个旧键都关 → 两个都不显示', none.panelCount === 0 && !none.groupRow,
    `概览 ${none.panelCount} 张 / 分组行 ${!!none.groupRow}`)
}

/* 11) 流量和网速：在栏数切换处检查实测文本宽度。 */
{
  const netRows = (dom) => ['今日流量', '实时网速'].map((n) => ({ n, clip: block(dom, n).cellClip ?? [], text: block(dom, n).text }))
  for (const [v, label] of [['long', '62.2 KB/s / 112.6 KB/s'], ['maxkb', '1023.9 KB/s ×2'], ['maxmb', '1023.9 MB/s ×2']]) {
    for (const w of [320, 640, 1080, 1440]) {
      await send('Emulation.setDeviceMetricsOverride', { width: w, height: 1000, deviceScaleFactor: 1, mobile: false })
      const dom = await render({ listTop: 'summary' }, `net-${v}-${w}`, v)
      const rows = netRows(dom)
      check(`长读数·${label} @${w}：两格里的大数都没被截断`,
        rows.every((r) => r.clip.length === 2 && r.clip.every((c) => c <= 0.1)),
        rows.map((r) => `${r.n} ${r.text} 截断${JSON.stringify(r.clip)}`).join('；'))
    }
  }
}

/* 统计和地图共用外框，验收资源、系统信息、地图侧栏与筛选。 */
{
  const overviewConfig = { listTop: 'bothBudget' }
  const dom = await render(overviewConfig, 'overview-statistics', 'overview')
  const normalized = (items) => items.map((item) => item.replace(/\s+/g, ' '))
  check('节点统计：资源用量和总量在同一行，悬停提示保留在线占用率的口径',
    JSON.stringify(normalized(dom.resources)) === JSON.stringify([
      'CPU 24/72 核 35.3%',
      '内存 68.0/144 GB 50.0%',
      '硬盘 544 GB/2.25 TB 25.0%',
    ]) && dom.resourceHints[0] === '35.3%，在线采样 24/68 核', normalized(dom.resources).join(' ／ '))
  check('节点统计：桌面资源在系统信息标题正下方，三项并排',
    dom.resourcesUnderHeading && dom.resourceRows === 1)
  check('节点概览标题在读数上方，系统信息上方有分割线',
    dom.headings.join('/') === '节点概览/系统信息' && dom.overviewTitleAboveMetrics && dom.systemDivider)
  check('统计和地图共用一个外框，中间只有一道分隔线', dom.joined && dom.mapMode === '3d')
  check('地图右侧直接显示地区分组，标题右侧保留地区总数',
    dom.mapSidebar.text.startsWith('地区分布') && !dom.mapSidebar.text.includes('全部节点') &&
    !dom.mapSidebar.clear && dom.mapSidebar.total === 12 && dom.mapSidebar.count === 12)
  await evalJS(`document.querySelector('[data-map-control="mode-2d"]').click()`)
  const flat = JSON.parse(await evalJS(PROBE))
  check('地图切换到 2D 后仍在同一个外框，侧栏和画布尺寸不变',
    flat.joined && flat.mapMode === '2d' && JSON.stringify(flat.mapSidebar) === JSON.stringify(dom.mapSidebar) &&
    JSON.stringify(flat.mapCanvas) === JSON.stringify(dom.mapCanvas))
  await evalJS(`document.querySelector('[data-map-control="mode-3d"]').click()`)
  check('节点统计：架构、虚拟化、操作系统、CPU 按台数归并',
    ['x86_64 7 台', 'KVM 7 台', 'Debian 4 台', 'AMD 4 台'].every((label, index) =>
      normalized(dom.specifications)[index].includes(label)), normalized(dom.specifications).join(' ／ '))
  check('节点统计：各列从首项到末项连续可见，无额外展开控件',
    dom.specifications[2].includes('Rocky Linux') && dom.specifications[2].includes('Unknown') &&
    dom.specifications[3].startsWith('CPU\n') && !dom.body.includes('另有') &&
    await evalJS('!document.querySelector("[data-summary-specification] details")'))

  check('系统信息：每列只有一个 Unknown，CPU 合并两类节点，缺少系统的节点仍不显示图标',
    normalized(dom.specifications).every((column, index) => !column.includes('未上报') &&
      column.match(/Unknown/g)?.length === 1 && column.endsWith(index === 3 ? 'Unknown 2 台' : 'Unknown 1 台')) &&
    await evalJS(`!!document.querySelector('[data-list-node="601"] [data-node-os]') && !document.querySelector('[data-list-node="612"] [data-node-os]')`))

  const specButton = (column, name) => `[...document.querySelectorAll('[data-summary-specification="${column}"] button')]
    .find((button) => button.firstElementChild.textContent === ${JSON.stringify(name)})`
  const headingButton = (name) => `[...document.querySelectorAll('.globe-region-group-title button')]
    .find((button) => button.textContent === ${JSON.stringify(name)})`
  const press = async (button) => {
    await evalJS(`(${button}).click()`)
    return JSON.parse(await evalJS(PROBE))
  }
  const pressed = (button) => evalJS(`(${button})?.getAttribute('aria-pressed') === 'true'`)
  const sameNodes = (view, indexes) => JSON.stringify(view.nodeNames) === JSON.stringify(indexes.map((i) => OVERVIEW.nodes[i].name))
  for (const [column, label, indexes] of [
    ['虚拟化', 'KVM', [0, 1, 2, 4, 6, 8, 10]], ['架构', 'ARM64', [1, 4, 10]],
    ['操作系统', 'Debian', [0, 2, 6, 9]], ['CPU', 'Unknown', [9, 11]],
    ['CPU', 'AMD', [0, 5, 6, 8]],
  ]) {
    const button = specButton(column, label)
    const selected = await press(button)
    check(`系统条目：${label} 筛出对应节点，可直接切换条目`, sameNodes(selected, indexes) &&
      await pressed(button) && await evalJS(`document.querySelectorAll('.summary-specification-option[aria-pressed="true"]').length === 1`) &&
      selected.mapSidebar?.total === 12 && JSON.stringify(selected.specifications) === JSON.stringify(dom.specifications))
  }
  const amdButton = specButton('CPU', 'AMD')
  await evalJS(`(${amdButton}).focus({ preventScroll: true })`)
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await sleep(160)
  check('系统条目：键盘可取消选中项', JSON.parse(await evalJS(PROBE)).nodeCards === 12 &&
    !(await pressed(amdButton)))
  if (await pressed(amdButton)) await press(amdButton)

  const europeTitle = headingButton('欧洲')
  const clearRegion = `document.querySelector('[aria-label="清除地区筛选"]')`
  const europe = await press(europeTitle)
  check('地图分组标题：筛出同组的所有城市，地图仍显示全部节点', sameNodes(europe, [5, 6, 7]) &&
    europe.resources[0].includes('28 核') && europe.mapSidebar?.total === 12 && europe.mapSidebar.clear && await pressed(europeTitle))
  const europeKvm = await press(specButton('虚拟化', 'KVM'))
  check('地图分组与系统条目可叠加', sameNodes(europeKvm, [6]) && europeKvm.resources[0].includes('4 核'))
  const frankfurtButton = `document.querySelector('.globe-regions [data-region-code="DE"]')`
  const noIntersection = await press(frankfurtButton)
  check('切换到无匹配的城市时保留系统筛选的取消入口', noIntersection.nodeCards === 0 &&
    noIntersection.body.includes('没有匹配「KVM」的节点') && await pressed(specButton('虚拟化', 'KVM')))
  check('取消系统条目保留选中的城市', sameNodes(await press(specButton('虚拟化', 'KVM')), [5]) && await pressed(frankfurtButton))
  check('点击标题可从城市切换为整组，再点标题取消', sameNodes(await press(europeTitle), [5, 6, 7]) &&
    (await press(europeTitle)).nodeCards === 12 && !(await evalJS(`!!${clearRegion}`)))
  await press(europeTitle)
  check('地图标题旁的按钮可以取消整组筛选', (await press(clearRegion)).nodeCards === 12)

  const apac = await clickGroup('亚太')
  check('节点统计：切换分组后同时重算资源和规格，地图侧栏显示当前分组',
    apac.clicked === 'ok' && apac.dom.nodeCards === 5 && apac.dom.resources[0].includes('26 核') &&
    apac.dom.mapSidebar?.total === 5 && normalized(apac.dom.specifications)[2].includes('Ubuntu 2 台'))
  const clicked = await evalJS(`(() => {
    const region = document.querySelector('.globe-regions [data-region-code="JP"]')
    region?.click()
    return !!region
  })()`)
  const tokyo = JSON.parse(await evalJS(PROBE))
  check('节点统计：地区叠加分组，卡片只统计命中的东京节点',
    clicked && tokyo.nodeCards === 1 && tokyo.resources[0].includes('4 核') && tokyo.mapSidebar?.total === 5 &&
    normalized(tokyo.specifications)[2].includes('Debian 1 台'))
  const search = async (query) => {
    await evalJS(`(() => {
      const input = document.querySelector('input[type="search"]')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(query)})
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)
    return JSON.parse(await evalJS(PROBE))
  }
  const empty = await search('Ubuntu')
  check('节点统计：搜索无结果时资源为缺测，地图仍列出当前分组的全部地区',
    empty.nodeCards === 0 && block(empty, '节点').text.includes('没有匹配的节点') &&
    empty.resources.every((item) => /—\s+—$/.test(item)) && empty.resourceHints.length === 0 && empty.mapSidebar?.total === 5)
  await press(clearRegion)
  const searched = JSON.parse(await evalJS(PROBE))
  check('节点统计：清除地区后继续按当前分组和系统词统计',
    searched.nodeCards === 2 && searched.resources[0].includes('12 核') && searched.mapSidebar?.total === 5)

  const noMap = await render({ ...overviewConfig, globeOn: false }, 'overview-without-map', 'overview')
  check('地图关闭时只显示概览卡片', noMap.homeCount === 1 && noMap.panelCount === 1 && !noMap.mapMode)
  const mapOnly = await render({ listTop: 'none' }, 'map-without-summary', 'overview')
  check('概览关闭时只显示地图，侧栏和画布尺寸与共用外框时相同',
    mapOnly.homeCount === 1 && mapOnly.panelCount === 0 && mapOnly.mapMode === '3d' &&
    JSON.stringify(mapOnly.mapSidebar) === JSON.stringify(dom.mapSidebar) &&
    JSON.stringify(mapOnly.mapCanvas) === JSON.stringify(dom.mapCanvas))
  const neither = await render({ listTop: 'none', globeOn: false }, 'without-overview-and-map', 'overview')
  check('概览和地图均关闭时没有空白卡片', neither.homeCount === 0 && neither.panelCount === 0 && !neither.mapMode)

  for (const [width, rows, columns] of [
    [320, 3, [2, 2, 2]], [640, 1, [4, 2]], [1079, 1, [4, 2]], [1080, 1, [6]], [1199, 1, [6]], [1200, 1, [6]],
  ]) {
    await send('Emulation.setDeviceMetricsOverride', { ...WIDE, width, mobile: width < 640 })
    const view = await render(overviewConfig, `merged-overview-${width}`, 'overview')
    checkMetricLayout(`合并概览 @${width}`, view, columns)
    check(`合并概览 @${width}：两组标题与分割线完整，资源紧跟系统信息标题`,
      view.resourceRows === rows && view.overviewTitleAboveMetrics && view.resourcesUnderHeading && view.resourcesBelowMetrics && view.systemDivider)
    check(`首页主标题 @${width}：三个主标题同为 16px 粗体`, view.mainHeadingsMatch)
    check(`首页主标题 @${width}：三个标题的上、下、左、右边距统一`,
      view.headingSpacing.every((spacing) => JSON.stringify(spacing) === '[12,6,16,16]'), JSON.stringify(view.headingSpacing))
    check(`首页小标题 @${width}：读数标签、系统分类和地区分组的留白一致`,
      view.metrics.every((metric) => metric.readingGap === 2) &&
      view.specificationTitleSpacing.every((spacing) => JSON.stringify(spacing) === '[4,0]') &&
      view.regionTitleSpacing.every((spacing) => JSON.stringify(spacing) === '[4,8,24]') &&
      (width >= 640 || view.narrowColumnsAligned), JSON.stringify([view.specificationTitleSpacing, view.regionTitleSpacing]))
    check(`合并概览 @${width}：节点概览留白，四个系统分类标题各有短横线`,
      view.overviewTitleWithoutRule && view.specificationDividers)
    check(`地图侧栏 @${width}：地区分布标题下无横线`, view.mapSidebar?.headerRule === '0px')
  }

  for (const [name, width, gruvboxOn, themeMode] of [
    ['desktop', 1440, false, 'light'], ['desktop-dark', 1440, false, 'dark'],
    ['desktop-gruvbox', 1440, true, 'light'], ['mobile', 390, false, 'light'], ['mobile-gruvbox-dark', 390, true, 'dark'],
  ]) {
    const mobile = width < 640
    await send('Emulation.setDeviceMetricsOverride', { width, height: mobile ? 1160 : 925, deviceScaleFactor: mobile ? 2 : 1, mobile })
    await render({ ...overviewConfig, gruvboxOn, themeMode }, `overview-${name}`, 'overview')
    await waitForSparkline()
    const preview = await capture(`overview-${name}`)
    checkMetricLayout(`节点统计 ${name}`, preview, mobile ? [2, 2, 2] : [6])
    check(`节点统计 ${name}：概览读数完整，地图侧栏与统计共用外框`,
      preview.resources.length === 3 && preview.specifications.length === 4 && preview.mapSidebar?.total === 12 &&
      preview.joined && preview.polylines === 2)
    if (mobile) await capture(`home-${name}`, '[data-home-panel]')
    if (name === 'mobile') {
      await send('Emulation.setTouchEmulationEnabled', { enabled: true })
      const tap = async (button) => {
        const point = await evalJS(`(() => {
          const button = ${button}
          button.scrollIntoView({ block: 'center' })
          const box = button.getBoundingClientRect()
          const x = box.left + box.width / 2, y = box.top + box.height / 2
          return button.contains(document.elementFromPoint(x, y)) ? { x, y } : null
        })()`)
        if (!point) return false
        await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
        await sleep(80)
        await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await sleep(320)
        return pressed(button)
      }
      const mobileKvm = await tap(specButton('虚拟化', 'KVM'))
      const mobileGroup = await tap(headingButton('亚太'))
      check('触屏可点选 KVM 和地图分组，节点列表显示两者的交集',
        mobileKvm && mobileGroup && sameNodes(JSON.parse(await evalJS(PROBE)), [0, 1, 2, 4]))
      await send('Emulation.setTouchEmulationEnabled', { enabled: false })
    }
  }
  await send('Emulation.setDeviceMetricsOverride', WIDE)
}

/* 12) 切分组：概览卡片跟着当前分组重算（口径对齐参考站内置 default 主题） ----------------
   参考站的内置 default 主题里，概览四格拿的就是**筛选后**的节点（`group===null ? nodes :
   nodes.filter(...)` → `<Summary nodes={shown}/>`）。本站这一行摆在分组标签**上面**，
   更得跟着走——否则上面写着「3 / 4 · Node B」，下面却只剩某一个分组那两张卡片。
   判据不硬编码金额：另渲一个「站点里只有这个分组那几台」的页面当对照，两者必须逐字相同
   （金额口径以后改了也不会假红）。 */
{
  const soloUsa = await render({ listTop: 'budget' }, 'solo-usa', 'gusa')
  const soloEu = await render({ listTop: 'budget' }, 'solo-eu', 'geu')
  const soloNone = await render({ listTop: 'budget' }, 'solo-none', 'gnone')

  // 一行概览里六块读数的文本拼成一个签名：两副面孔都盖得住。
  const sig = (dom) => ['月度预算', '最近到期', '节点', '最忙节点', '今日流量', '实时网速'].map((t) => block(dom, t).text).join(' ‖ ')
  const labels = (dom) => (dom.groupRow?.tabs ?? []).map((t) => t.text)

  const ui = await render({ listTop: 'bothBudget', cardStyle: 'latency', pingLines: '北京电信' }, 'group-follow')
  const fleetSig = sig(ui)
  const panelBottom = ui.panelBottom
  check('分组跟随：标签行仍在概览卡片下面（这一版没顺手改位置）',
    !!ui.groupRow && ui.panelCount === 1 && ui.groupRow.top >= panelBottom - 1,
    `标签行 top ${ui.groupRow?.top} ／ 概览底 ${panelBottom}`)
  // ★ 标签行上下的留白要收住（同日要求）：原来两边各 20px（space-y-5），一行细条夹在中间像浮着；
  //   现在上 12 / 下 12。判据给到 16 的余量，既拦住"又漂回去"，也不逼死具体数值。
  check('分组标签行上下留白收紧了（各 ≤16px，原来 20）',
    !!ui.groupRow && ui.groupRow.gapAbove !== null && ui.groupRow.gapBelow !== null
    && ui.groupRow.gapAbove <= 16 && ui.groupRow.gapBelow <= 16,
    `上 ${ui.groupRow?.gapAbove}px ／ 下 ${ui.groupRow?.gapBelow}px`)
  check('分组跟随：标签是 全部4 / 美国1 / 欧洲2 / 未分组1，默认选中「全部」',
    JSON.stringify(labels(ui)) === JSON.stringify(['全部4', '美国1', '欧洲2', '未分组1']) &&
    (ui.groupRow?.tabs ?? []).every((t, i) => t.pressed === (i === 0)),
    labels(ui).join(' / '))

  const usa = await clickGroup('美国')
  check('分组跟随：点「美国」后概览六块读数 = 只放美国这一台的站点（逐字相同）',
    usa.clicked === 'ok' && sig(usa.dom) === sig(soloUsa),
    `点击 ${usa.clicked} ／ 页面上 ${sig(usa.dom)} ／ 对照 ${sig(soloUsa)}`)
  check('分组跟随：点「美国」后节点 = 1 / 1 全部在线、最忙 = Node A 12.5%',
    block(usa.dom, '节点').text === '节点 | 1 / 1 | 全部在线' && block(usa.dom, '最忙节点').text === '最忙节点 | CPU 12.5% | Node A',
    `${block(usa.dom, '节点').text} ／ ${block(usa.dom, '最忙节点').text}`)
  check('分组跟随：点「美国」后确实变了（不是原地不动）', sig(usa.dom) !== fleetSig, `先 ${fleetSig} ／ 后 ${sig(usa.dom)}`)

  const eu = await clickGroup('欧洲')
  check('分组跟随：点「欧洲」后概览 = 只放欧洲那两台的站点', sig(eu.dom) === sig(soloEu),
    `页面上 ${sig(eu.dom)} ／ 对照 ${sig(soloEu)}`)
  check('分组跟随：点「欧洲」后节点 = 2 / 2、最忙 = Node B 51.0%（没上报指标那台不参与）',
    block(eu.dom, '节点').text === '节点 | 2 / 2 | 全部在线' && block(eu.dom, '最忙节点').text === '最忙节点 | CPU 51.0% | Node B',
    `${block(eu.dom, '节点').text} ／ ${block(eu.dom, '最忙节点').text}`)

  const un = await clickGroup('未分组')
  check('分组跟随：点「未分组」后概览 = 只放未分组那一台的站点（掉线机的降级也在其中）',
    un.clicked === 'ok' && sig(un.dom) === sig(soloNone),
    `点击 ${un.clicked} ／ 页面上 ${sig(un.dom)} ／ 对照 ${sig(soloNone)}`)
  check('分组跟随：点「未分组」后最忙 = 「— / 无在线节点」、月度预算只算这一台',
    block(un.dom, '最忙节点').text === '最忙节点 | — | 无在线节点' && block(un.dom, '月度预算').text === '月度预算 | ≈¥30.00 | 1 台计费',
    `${block(un.dom, '最忙节点').text} ／ ${block(un.dom, '月度预算').text}`)

  const back = await clickGroup('全部')
  check('分组跟随：点回「全部」后概览逐字复原', sig(back.dom) === fleetSig, `复原后 ${sig(back.dom)}`)

  // 走势线取的是**当前分组**那条序列：数字跟着走、线却画全站的话，上面那些文本断言看不见。
  // 夹具里「美国」那台是 rx 512KB > tx 128KB，而全站合计是 rx 20.5MB < tx 40.125MB ——
  // 两条折线的上下关系正好相反，拿首点的 y 就能判它画的是哪一条（first point 是下行）。
  const yOf = (dom) => (dom.sparkFirst ?? []).map((pt) => Number(String(pt).split(',')[1]))
  await clickGroup('美国')
  const { dom: sparkUsa, waited: waitedUsa } = await waitForSparkline()
  check('分组跟随：实时网速的走势线也取当前分组（美国那台 下行 > 上行，两条线的上下关系与全站相反）',
    (sparkUsa.sparkFirst ?? []).length === 2 && yOf(sparkUsa)[0] < yOf(sparkUsa)[1],
    `polyline ${sparkUsa.polylines} ／ 首点 ${JSON.stringify(sparkUsa.sparkFirst)}（等 ${(waitedUsa / 1000).toFixed(1)}s）`)
  await clickGroup('全部')
  const { dom: sparkFleet } = await waitForSparkline()
  check('分组跟随：切回「全部」后走势线回到全站那条（下行 < 上行）',
    (sparkFleet.sparkFirst ?? []).length === 2 && yOf(sparkFleet)[0] > yOf(sparkFleet)[1],
    `首点 ${JSON.stringify(sparkFleet.sparkFirst)}`)

  // 基础版也要跟着走
  await render({ listTop: 'both' }, 'group-follow-plain')
  const plainEu = await clickGroup('欧洲')
  check('分组跟随·基础版：单张卡片四个读数、节点 2 / 2、最忙 Node B',
    plainEu.dom.panelCount === 1 && plainEu.dom.metrics.length === 4 &&
    block(plainEu.dom, '节点').text === '节点 | 2 / 2 | 全部在线' && block(plainEu.dom, '最忙节点').text === '最忙节点 | CPU 51.0% | Node B',
    `${plainEu.dom.metrics.map((metric) => metric.title).join(' / ')} ／ ${block(plainEu.dom, '节点').text}`)

  // 手机：切分组后概览仍显示、不横向滚
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
  await render({ listTop: 'bothBudget', cardStyle: 'latency' }, 'group-follow-phone')
  const phoneEu = await clickGroup('欧洲')
  check('分组跟随 @390：切分组后概览仍显示、无横向滚动',
    phoneEu.dom.panelCount === 1 && phoneEu.dom.scroll[0] <= phoneEu.dom.scroll[1] &&
    block(phoneEu.dom, '节点').text === '节点 | 2 / 2 | 全部在线',
    `概览 ${phoneEu.dom.panelCount} 张 ／ scrollWidth ${phoneEu.dom.scroll[0]} / clientWidth ${phoneEu.dom.scroll[1]} ／ ${block(phoneEu.dom, '节点').text}`)
  await send('Emulation.setDeviceMetricsOverride', WIDE)
}

/* 13) 大额读数：价值版那两格的大数字在窄列机位不许被截断（站长实拍 ≈¥2,803.13 变成省略号） ----
   `Big` 是 truncate + 固定字号，而价值版两格各占一半卡宽；千位数量级的数字比「≈¥277.01」
   宽 14px，640 / 1280 / 1440（列数刚换那几档）实测溢出 9~14px。判据只认
   「scrollWidth ≤ clientWidth」+「文本里确实是那串完整的金额」，不写具体字号——
   修法可以换，结果必须是「看得见完整的数」。 */
{
  for (const w of [640, 768, 1024, 1280, 1440]) {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: 1000, deviceScaleFactor: 1, mobile: w < 700 })
    const dom = await render({ listTop: 'budget' }, `money-${w}`, 'bigmoney')
    const cells = ['月度预算', '最近到期'].map((n) => ({ n, b: block(dom, n) }))
    check(`大额读数 @${w}：月度预算与最近到期两格都没被截断`,
      cells.every((c) => c.b.clip <= 0) && /≈¥[\d,]+\.\d{2}/.test(block(dom, '月度预算').text) && block(dom, '最近到期').text.includes('341 天'),
      cells.map((c) => `${c.n} ${c.b.text}（截断 ${c.b.clip}px）`).join('；'))
  }
  // 缩号不许改变**读数盒子自身**的行高：卡片高度是栅格行给的（同行卡片一起撑），量卡片量不出
  // 这件事——量盒子才对得上「钉行高」这条保证（去掉钉行高，这条就红）。
  await send('Emulation.setDeviceMetricsOverride', { width: SHRINK_W, height: 1000, deviceScaleFactor: 1, mobile: SHRINK_W < 700 })
  const shortW = await render({ listTop: 'budget' }, 'money-short-shrink')
  const bigW = await render({ listTop: 'budget' }, 'money-big-shrink', 'bigmoney')
  check('大额读数：缩号只改字号，读数盒子的行高纹丝不动',
    block(bigW, '月度预算').numH === block(shortW, '月度预算').numH &&
    block(bigW, '月度预算').clip <= 0,
    `大额 ${block(bigW, '月度预算').numH}px ／ 短读数 ${block(shortW, '月度预算').numH}px`)
  await send('Emulation.setDeviceMetricsOverride', WIDE)
}

}

/* 14) Hub 自定义月数：真实 DOM 的月摊、最近到期、标准别名与当前分组。 */
if (!PRIVACY_ONLY && !RENEWALS_ONLY && !ISSUES_ONLY && !COMPARE_ONLY && !SORT_ONLY) {
  const texts = (dom) => ['月度预算', '最近到期'].map((title) => block(dom, title).text)
  const solo = new Map()
  for (const [name, v, monthly, days, nodeName] of [
    ['2m', 'cycle2', '60.00', 30, '两月付人民币'],
    ['60m（USD=7.5）', 'cycle60', '75.00', 900, '五年付美元'],
    ['1200m上限', 'cycle1200', '1.00', 18000, '百年周期上限'],
    ['12m别名（EUR=8）', 'cycle12', '80.00', 73, '十二月别名欧元'],
    ['yearly命名周期（EUR=8）', 'cycleyear', '80.00', 73, '命名年付欧元'],
  ]) {
    const dom = await render(CUSTOM_CYCLE_CONFIG, `custom-${v}`, v)
    solo.set(v, texts(dom))
    evidence.push({ name: `custom-${v}`, dom })
    check(`自定义计费·${name}：月摊与独立手算一致，到期天数不受周期影响`,
      JSON.stringify(texts(dom)) === JSON.stringify([`月度预算 | ≈¥${monthly} | 1 台计费`, `最近到期 | ${days} 天 | ${nodeName}`]),
      texts(dom).join(' ／ '))
  }
  check('标准月数别名：12m与yearly的月摊、到期天数一致',
    solo.get('cycle12')[0] === solo.get('cycleyear')[0] && solo.get('cycle12')[1].includes('73 天') && solo.get('cycleyear')[1].includes('73 天'),
    `${solo.get('cycle12').join(' ／ ')} = ${solo.get('cycleyear').join(' ／ ')}`)

  const all = await render(CUSTOM_CYCLE_CONFIG, 'custom-all', 'customcycles')
  check('混合自定义周期：月度预算336元，9台中7台计费',
    block(all, '月度预算').text === '月度预算 | ≈¥336.00 | 7/9 台计费', block(all, '月度预算').text)
  check('混合自定义周期：今天到期优先',
    block(all, '最近到期').text === '最近到期 | 今天到期 | 已到期自定义周期', block(all, '最近到期').text)
  check('自定义周期外币：提示确认注入的USD/EUR汇率为人工值',
    block(all, '月度预算').hint.includes('1 USD = ¥7.5') && block(all, '月度预算').hint.includes('1 EUR = ¥8') && block(all, '月度预算').hint.includes('自定义'),
    block(all, '月度预算').hint)
  check('自定义周期分组：全部9 / 自定义3 / 标准别名2 / 排除口径4',
    JSON.stringify((all.groupRow?.tabs ?? []).map((t) => t.text)) === JSON.stringify(['全部9', '自定义周期3', '标准别名2', '排除口径4']),
    JSON.stringify(all.groupRow?.tabs))
  const settledDesktop = await capture('custom-cycles-desktop')
  check('自定义周期 @1440：大额数字实际文本宽度不超出盒子（含亚像素边界）',
    ['月度预算', '最近到期'].every((title) => {
      const b = block(settledDesktop, title)
      return b.numTextW !== null && b.numW !== null && b.numTextW <= b.numW
    }),
    ['月度预算', '最近到期'].map((title) => { const b = block(settledDesktop, title); return `${title}: ${b.text}, 文本${b.numTextW}px/盒子${b.numW}px,字号${b.numFontSize},整数clip${b.clip}` }).join(' ／ '))

  const custom = await clickGroup('自定义周期')
  check('自定义周期分组：2m/60m/1200m月摊136，最近30天',
    custom.clicked === 'ok' && JSON.stringify(texts(custom.dom)) === JSON.stringify(['月度预算 | ≈¥136.00 | 3 台计费', '最近到期 | 30 天 | 两月付人民币']) && custom.dom.nodeCards === 3,
    `点击 ${custom.clicked} ／ ${texts(custom.dom).join(' ／ ')} ／ 节点卡片 ${custom.dom.nodeCards}`)
  const aliases = await clickGroup('标准别名')
  check('标准别名分组：12m与yearly月摊160，最近73天',
    aliases.clicked === 'ok' && JSON.stringify(texts(aliases.dom)) === JSON.stringify(['月度预算 | ≈¥160.00 | 2 台计费', '最近到期 | 73 天 | 十二月别名欧元']) && aliases.dom.nodeCards === 2,
    `点击 ${aliases.clicked} ／ ${texts(aliases.dom).join(' ／ ')}`)
  const excluded = await clickGroup('排除口径')
  check('自定义周期计数：今天到期仍提醒，买断排除，缺价仍保留到期信息',
    excluded.clicked === 'ok' && JSON.stringify(texts(excluded.dom)) === JSON.stringify(['月度预算 | ≈¥40.00 | 2/4 台计费', '最近到期 | 今天到期 | 已到期自定义周期']) && excluded.dom.nodeCards === 4,
    `点击 ${excluded.clicked} ／ ${texts(excluded.dom).join(' ／ ')}`)
  const back = await clickGroup('全部')
  check('自定义周期分组：切回全部恢复两金额与计数',
    back.clicked === 'ok' && JSON.stringify(texts(back.dom)) === JSON.stringify(texts(all)) && back.dom.nodeCards === 9,
    texts(back.dom).join(' ／ '))

  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
  const phone = await render(CUSTOM_CYCLE_CONFIG, 'custom-mobile', 'customcycles')
  check('自定义周期 @390：金额/覆盖比例正确、无截断与横向滚动',
    JSON.stringify(texts(phone)) === JSON.stringify(texts(all)) && phone.scroll[0] <= phone.scroll[1] &&
    ['月度预算', '最近到期'].every((title) => block(phone, title).clip <= 0 && block(phone, title).footClip <= 0),
    `${texts(phone).join(' ／ ')} ／ scroll ${phone.scroll.join('/')} ／ clip ${['月度预算', '最近到期'].map((title) => `${block(phone, title).clip}/${block(phone, title).footClip}`).join(',')}`)
  await capture('custom-cycles-mobile-390')
  const phoneCustom = await clickGroup('自定义周期')
  check('自定义周期 @390：切分组继续使用实际月数与当前分组计数',
    phoneCustom.clicked === 'ok' && JSON.stringify(texts(phoneCustom.dom)) === JSON.stringify(texts(custom.dom)) && phoneCustom.dom.nodeCards === 3 && phoneCustom.dom.scroll[0] <= phoneCustom.dom.scroll[1],
    texts(phoneCustom.dom).join(' ／ '))
  await capture('custom-cycles-mobile-390-group')
  await send('Emulation.setDeviceMetricsOverride', WIDE)
}

/* 15) 到期提醒：真实边界、四套配色、价格/汇率独立、过期、长名称与搜索筛选。 */
if (!PRIVACY_ONLY && !RENEWALS_ONLY && !ISSUES_ONLY && !COMPARE_ONLY && !SORT_ONLY) {
  for (const gruvbox of [false, true]) {
    for (const dark of [false, true]) {
      const cpuColors = gruvbox ? ["rgb(80, 72, 64)", "rgb(182, 170, 145)"] : ["rgb(72, 74, 71)", "rgb(170, 166, 154)"]
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] })
      const colors = new Map()
      for (const days of [0, 2, 3, 6, 7, 8]) {
        const dom = await render({ listTop: 'budget', gruvboxOn: gruvbox }, `expiry-${gruvbox}-${dark}-${days}`, `expiry${days}`)
        const b = block(dom, '最近到期')
        const expected = days < 3 ? 'expiry-urgent' : days < 7 ? 'expiry-warn' : null
        check(`到期阈值 ${gruvbox ? 'Gruvbox' : '默认'}/${dark ? '暗' : '亮'}/${days}天`,
          b.numTone === expected && b.text === `最近到期 | ${days === 0 ? '今天到期' : days + ' 天'} | 边界节点`,
          `${b.text} ／ ${b.numTone} ／ ${b.numColor}`)
        colors.set(days, b.numColor)
      }
      check(`到期颜色 ${gruvbox ? 'Gruvbox' : '默认'}/${dark ? '暗' : '亮'}：红/橙/普通三档实际颜色不同`,
        new Set([colors.get(2), colors.get(3), colors.get(7)]).size === 3 && colors.get(0) === colors.get(2) && colors.get(3) === colors.get(6) && colors.get(7) === colors.get(8))
      for (const width of [320, 1024, 1440]) {
        await send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: width < 700 })
        await render({ listTop: 'budget', gruvboxOn: gruvbox }, `expiry-layout-${width}`, 'expiry')
        const dom = await capture(`expiry-${gruvbox ? 'gruvbox' : 'default'}-${dark ? 'dark' : 'light'}-${width}`)
        const b = block(dom, '最近到期')
        check(`到期布局 ${gruvbox}/${dark}/${width}：缺价节点优先，过期1台，长名纯文本，7天内统计仅在提示中`,
          b.text === `最近到期 | 2 天 | ${EXPIRY_NODES[3].name} | 已过期 1 台` &&
          b.hint.includes('7 天内到期 3 台') && b.footLines[0]?.title === EXPIRY_NODES[3].name && b.numTextW <= b.numW &&
          b.footLines.slice(1).every((line) => line.clip <= 0) && dom.scroll[0] <= dom.scroll[1], b.text)
        checkMetricLayout(`到期布局 ${gruvbox}/${dark}/${width}`, dom, width < 640 ? [2, 2, 2] : width < 1080 ? [4, 2] : [6])
        const busiest = block(dom, '最忙节点')
        check(`CPU 布局 ${gruvbox}/${dark}/${width}：满载读数完整显示且与在线数下沿对齐`,
          busiest.text === '最忙节点 | CPU 100.0% | 七天后到期' &&
          busiest.numTextW <= busiest.numW && busiest.foot === block(dom, '节点').foot,
          `${busiest.text}，文本/可用宽度 ${busiest.numTextW}/${busiest.numW}px`)
        check(`CPU 配色 ${gruvbox}/${dark}/${width}：整行读数使用对应的低饱和灰`,
          busiest.numColor === cpuColors[Number(dark)], busiest.numColor)
      }
      await send('Emulation.setDeviceMetricsOverride', WIDE)
    }
  }
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] })
  const expired = await render({ listTop: 'budget' }, 'expiry-only-expired', 'expiredonly')
  check('只有已过期节点：无待到期，红色过期台数单列',
    block(expired, '最近到期').text === '最近到期 | — | 无待到期节点 | 已过期 1 台', block(expired, '最近到期').text)
  const missing = await render({ listTop: 'budget' }, 'expiry-no-date', 'noexpiry')
  check('无到期信息：不虚构天数与节点',
    block(missing, '最近到期').text === '最近到期 | — | 无待到期节点', block(missing, '最近到期').text)
  await render({ listTop: 'budget' }, 'expiry-search', 'expiry')
  await evalJS(`(() => {
    const input = document.querySelector('input[type="search"]')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '七天后到期')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  await sleep(500)
  const searched = JSON.parse(await evalJS(PROBE))
  const searchedExpiry = block(searched, '最近到期')
  check('搜索后最近到期与 7 天内到期提示同步重算',
    searched.nodeCards === 1 && searchedExpiry.text === '最近到期 | 7 天 | 七天后到期' &&
    searchedExpiry.hint.includes('7 天内到期 1 台'), searchedExpiry.text)
}

/* 记录真实开关动画，避免依赖某一帧截图的透明度。 */
if (!PRIVACY_ONLY && !RENEWALS_ONLY && !ISSUES_ONLY && !COMPARE_ONLY && !CUSTOM_ONLY) try {
  for (const reduced of [false, true]) {
    const mode = reduced ? 'reduce' : 'no-preference'
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: mode }] })
    await render({ listTop: 'bothBudget', globeOn: false }, 'motion-' + mode, 'overview')
    await evalJS(`window.effects = []
      document.addEventListener('animationstart', e => {
        if (e.target.matches('[role=menu], [role=dialog]')) window.effects.push(e.animationName)
      })`)
    for (const trigger of ['.card-style-toggle', '[data-node-sort]', '[data-node-issues]', '[data-renewals]']) {
      await evalJS('window.effects = []')
      await click(trigger)
      const opened = await evalJS("!!document.querySelector('[data-state=open]:is([role=menu],[role=dialog])')")
      await press('Escape', 'Escape', 27)
      await sleep(100)
      const effects = await evalJS('window.effects.join()')
      check(`动效：${mode} ${trigger} 打开和关闭`, opened && effects === (reduced ? '' : 'surface-in,surface-out') &&
        await evalJS("!document.querySelector('[role=menu], [role=dialog]')"), effects)
    }
    check(`动效：${mode} 资源条、卡片、按钮和标记遵循系统偏好`, await evalJS(`[
      '.usage-fill', '.summary-resource-fill', '[data-list-node]', '[data-node-sort]', '[data-node-mark] svg'
    ].every(s => getComputedStyle(document.querySelector(s)).transitionDuration.split(',').every(v =>
      ${reduced} ? parseFloat(v) === 0 : parseFloat(v) >= .12 && parseFloat(v) <= .25))`))
  }
} catch (error) {
  check('动效专项执行完整', false, String(error.stack ?? error))
} finally {
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] })
}

/* 列表重排与路由复位：走真实点击、键盘和浏览器历史，包含超过首批 24 台的节点。 */
if (!PRIVACY_ONLY && !RENEWALS_ONLY && !ISSUES_ONLY && !COMPARE_ONLY && !CUSTOM_ONLY) try {
  const row = '[data-list-node="637"]'
  const top = () => evalJS(`document.querySelector('${row}')?.getBoundingClientRect().top`)
  const waitUntil = async (expression) => {
    for (let i = 0; i < 80; i++) {
      if (await evalJS(expression)) return true
      await sleep(50)
    }
    return false
  }
  const selectStyle = async (style, touch) => {
    await click('.card-style-toggle', null, touch)
    await click(`[data-style-option="${style}"]`, null, touch)
    await sleep(120)
  }
  for (const [width, reduced] of [[1240,false],[390,false],[320,true]]) {
    const touch = width < 640
    const label = `列表过渡 ${width}px`
    await send('Emulation.setDeviceMetricsOverride', { width, height: 810, deviceScaleFactor: 1, mobile: touch })
    await send('Emulation.setTouchEmulationEnabled', { enabled: touch })
    await send('Emulation.setEmulatedMedia', { features: [{ name:'prefers-reduced-motion', value:reduced?'reduce':'no-preference' }] })
    await render({ listTop: 'bothBudget', cardStyle: 'detailed' }, 'return-' + width, 'longlist')
    await waitUntil("document.querySelectorAll('[data-list-node]').length === 72")
    await evalJS(`window.moves = []
      const animate = Element.prototype.animate
      Element.prototype.animate = function (frames, timing) {
        const motion = animate.call(this, frames, timing)
        if (motion.id.startsWith('node-')) window.moves.push(motion.id)
        return motion
      }
      scrollBy(0,document.querySelector('[data-node-toolbar]').getBoundingClientRect().top-84)`)
    await click('[data-node-id="602"][data-node-mark="pin"]', null, touch)
    check(label+' 置顶移动且无横向溢出', await evalJS(`document.querySelector('[data-list-node]').dataset.listNode==='602' &&
      moves.includes('node-move')===${!reduced} && document.documentElement.scrollWidth<=innerWidth`))
    await click('[data-node-id="602"][data-node-mark="pin"]', null, touch)
    await evalJS('moves.length=0')
    check(label+' 连续切换只保留最终顺序', await evalJS(`(async()=>{
      const pin = document.querySelector('[data-node-id="603"][data-node-mark="pin"]')
      pin.click()
      await new Promise(requestAnimationFrame)
      pin.click()
      await new Promise(r=>setTimeout(r,300))
      return document.querySelector('[data-list-node]').dataset.listNode==='601' &&
        !document.getAnimations().some(a=>a.id.startsWith('node-'))
    })()`))
    await evalJS('moves.length=0')
    await click('[data-node-sort]', null, touch)
    await click('[role=menuitemradio]', '节点名称', touch)
    check(label+' 排序',await evalJS(`moves.includes('node-move')===${!reduced}`))
    await click('[data-node-sort]', null, touch)
    await click('[role=menuitemradio]', '后台顺序', touch)
    await evalJS('moves.length=0')
    await click('[data-node-issues]', null, touch)
    await click('[data-issue-option="offline"]',null,touch)
    check(label+' 离线筛选',await evalJS(`document.querySelectorAll('[data-list-node]').length===6 && moves.includes('node-move')===${!reduced}`))
    await click('[data-node-issues]', null, touch)
    await click('[role=menuitem]',null,touch)
    await waitUntil("document.querySelectorAll('[data-list-node]').length === 72")
    await evalJS(`scrollBy(0,document.querySelector('${row}').getBoundingClientRect().top-100)`)
    await sleep(250)
    await selectStyle('plain', touch)
    check(label+' 切换布局保留可见节点',Math.abs(await top()-100)<3 && await evalJS(`moves.includes('node-layout')===${!reduced}`),String(await top()))
    const at = await top()
    await evalJS(`window.sawSkeleton = false
      const observeDetail = new MutationObserver(() => {
        if (document.querySelector('.detail-skeleton')) window.sawSkeleton = true
      })
      observeDetail.observe(document.querySelector('main'), { childList: true, subtree: true })`)
    if (touch) await click(row+' h3',null,true)
    else {
      await evalJS(`document.querySelector('${row}').focus({preventScroll:true})`)
      await press('Enter','Enter',13)
    }
    check(label+' 详情从顶部进入',await waitUntil("location.pathname==='/node/637' && !!document.querySelector('main h2') && scrollY===0"))
    check(label+' 预热完成后直接进入详情',await evalJS('observeDetail.disconnect(); !window.sawSkeleton'))
    await evalJS('history.back()')
    await waitUntil(`!!document.querySelector('${row}')`)
    await sleep(450)
    check(label+' 浏览器后退恢复第 37 台的位置及页面动效偏好',Math.abs(await top()-at)<3 &&
      await evalJS(`moves.filter(id=>id==='node-page').length===${reduced?0:2}`),String(await top()))
    if (!touch) check(label+' 键盘焦点回到原节点',await evalJS(`document.activeElement.matches('${row}')`))
    await selectStyle('compact', touch)
    await click(row+' td:first-child .truncate',null,touch)
    const full = row+' + tr button'
    if (!await waitUntil(`[...document.querySelectorAll('${full}')].some(b=>b.textContent.trim()==='完整详情 ›')`)) throw new Error('紧凑展开没有完整详情入口')
    const compactTop = await top()
    await click(full,'完整详情 ›',touch)
    await waitUntil("location.pathname==='/node/637'")
    await click('header button',null,touch)
    await waitUntil(`!!document.querySelector('${full}')`)
    await sleep(400)
    check(label+' 站名返回保留紧凑展开及位置',Math.abs(await top()-compactTop)<3 &&
      await evalJS(`document.querySelector('${row}').getAttribute('aria-expanded')==='true'`),String(await top()))
    await selectStyle('detailed',touch)
  }
} catch (error) {
  check('列表过渡与路由专项执行完整', false, String(error.stack ?? error))
} finally {
  await send('Emulation.setTouchEmulationEnabled', { enabled:false })
  await send('Emulation.setDeviceMetricsOverride', WIDE)
  await send('Emulation.setEmulatedMedia', { features: [{ name:'prefers-color-scheme', value:'light' }] })
}

/* 节点收藏与置顶共用列表工具栏。测试只改当前临时浏览器的偏好。 */
if (!PRIVACY_ONLY && !RENEWALS_ONLY && !ISSUES_ONLY && !COMPARE_ONLY && !CUSTOM_ONLY) try {
  const mark = (id, key) => `[data-node-id="${id}"][data-node-mark="${key}"]`
  const only = '[data-favorites-only]'
  const active = (selector) => evalJS(`document.querySelector('${selector}')?.getAttribute('aria-pressed') === 'true'`)
  const showList = () => evalJS(`window.scrollBy(0, document.querySelector('[data-node-toolbar]').getBoundingClientRect().top - 78)`)
  const suite = { listTop: 'bothBudget', cardStyle: 'detailed', themeMode: 'light' }
  await send('Emulation.setDeviceMetricsOverride', { ...WIDE, width: 1280, height: 790 })
  await render(suite, 'marks', 'overview')
  await showList()
  await click(mark(602, 'favorite'))
  await evalJS(`document.querySelector('${mark(601, 'favorite')}').focus()`)
  await press('Enter', 'Enter', 13)
  const names = OVERVIEW.nodes.map((n) => n.name)
  check('收藏：鼠标和键盘标星均不打开详情、不改变顺序', await order() === names.join() &&
    await active(mark(601, 'favorite')) && await active(mark(602, 'favorite')))
  await click(mark(603, 'pin'))
  await click(mark(602, 'pin'))
  check('置顶：可独立标记，多台置顶沿用已有顺序', await order() === [names[1], names[2], names[0], ...names.slice(3)].join()
    && !await active(mark(603, 'favorite')) && await active(mark(602, 'favorite')))
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 })
  await capture('marks-desktop')
  await click(only)
  const filtered = JSON.parse(await evalJS(PROBE))
  check('收藏：只看收藏同步预算，保留地图范围，排除未收藏的置顶节点', await order() === [names[1], names[0]].join()
    && block(filtered, '月度预算').text.includes('74.00') && filtered.mapSidebar.total === 12)
  await capture('marks-only')
  await evalJS('scrollTo(0, 0)')
  await click('[data-quick-filter="busiest"]')
  check('收藏：快捷筛选在收藏范围内定位最忙节点', await order() === names[1])
  await evalJS('scrollTo(0, 0)')
  await click('.summary-heading button', '只看收藏')
  check('收藏：从概览取消只看收藏保留快捷筛选', !await active(only) && await order() === names[1])
  await click('.summary-heading button')
  await showList()
  await click(only)
  await clickGroup('欧洲')
  check('收藏：跨分组交集为空时可退出', await order() === '' && await active(only))
  await click('main button', '取消只看收藏')
  check('收藏：退出后仍在原分组', await order() === names.slice(5, 8).join())
  for (const cardStyle of ['classic', 'plain', 'latency', 'compact']) {
    await render({ ...suite, globeOn: false, listTop: 'none', cardStyle }, 'marks-' + cardStyle, 'overview')
    await click(mark(603, 'favorite'))
    check(`收藏：刷新保留标记，${cardStyle} 可独立收藏且不误展开`, await active(mark(603, 'favorite'))
      && await active(mark(602, 'favorite')) && await active(mark(603, 'pin')) && !await active(only)
      && await evalJS(`!document.querySelector('tr[aria-expanded=true]') && location.pathname === '/'`))
    await click(mark(603, 'favorite'))
  }
  await click('[data-node-sort]')
  await click('[role=menuitemradio]', 'CPU占用')
  check('置顶：置顶区与普通区各自按 CPU 排序', (await order()).startsWith([names[2], names[1], names[10]].join()))
  await click('[data-node-sort]')
  await click('[role=menuitemradio]', '后台顺序')
  for (const [width, cardStyle] of [[390, 'detailed'], [320, 'compact']]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 844, mobile: true, deviceScaleFactor: 2 })
    await send('Emulation.setTouchEmulationEnabled', { enabled: true })
    await render({ ...suite, cardStyle, themeMode: 'dark', gruvboxOn: width === 320 }, 'marks-' + width, 'overview')
    await showList()
    await capture('marks-' + width)
    if (cardStyle === 'compact') {
      check('收藏：320px 紧凑布局名称可读，标记与系统图标分开', await evalJS(`(() => {
        const cell = document.querySelector('tbody td')
        const bounds = (s) => cell.querySelector(s).getBoundingClientRect()
        return bounds('.truncate').width >= 76 && bounds('[data-node-os]').right <= bounds('[data-node-mark]').left
      })()`))
    }
    await click(mark(602, 'pin'), null, true)
    check(`置顶：${width}px 触摸取消置顶保留收藏，无横向溢出`, !await active(mark(602, 'pin'))
      && await active(mark(602, 'favorite')) && await evalJS(`document.documentElement.scrollWidth <= innerWidth && !document.querySelector('tr[aria-expanded=true]')`))
    await click(mark(602, 'pin'), null, true)
    await click(only, null, true)
    check(`收藏：${width}px 触摸筛选`, await order() === [names[1], names[0]].join())
  }
  await click(mark(602, 'favorite'), null, true)
  await click(mark(601, 'favorite'), null, true)
  check('收藏：取消最后一个收藏时保留退出入口', await active(only) && await order() === '')
  await click(only, null, true)
  check('收藏：取消收藏保留置顶', await active(mark(602, 'pin')) && !await active(mark(602, 'favorite')))
  await evalJS(`localStorage.setItem('jikasei:favorite_nodes', 'bad'); localStorage.setItem('jikasei:pinned_nodes', '[0,"602",null,-2]')`)
  await render({ listTop: 'none', globeOn: false }, 'marks-invalid', 'overview')
  await evalJS(`Storage.prototype.setItem = () => { throw Error('denied') }`)
  await click(mark(603, 'pin'), null, true)
  await click(mark(603, 'favorite'), null, true)
  check('收藏：损坏存值和禁止写入时当前会话可用', await active(mark(603, 'pin')) && await active(mark(603, 'favorite'))
    && !await active(mark(602, 'pin')) && (await order()).startsWith(names[2]))
} catch (error) {
  check('收藏与置顶专项执行完整', false, String(error.stack ?? error))
} finally {
  await evalJS(`for (const key of ['favorite_nodes', 'pinned_nodes', 'node_sort']) localStorage.removeItem('jikasei:' + key)`)
  await send('Emulation.setTouchEmulationEnabled', { enabled: false })
  await send('Emulation.setDeviceMetricsOverride', WIDE)
}

/* 16) 列表排序：各条件、实时数据、筛选、持久化及触屏菜单。 */
if (!PRIVACY_ONLY && !RENEWALS_ONLY && !ISSUES_ONLY && !COMPARE_ONLY && !CUSTOM_ONLY) try {
  const label = () => evalJS(`document.querySelector('[data-node-sort]')?.getAttribute('aria-label')`)
  const openMenu = () => evalJS(`document.querySelector('[data-node-sort]')?.getAttribute('aria-expanded') === 'true'`)
  const pick = async (text) => {
    if (!await openMenu()) await click('[data-node-sort]')
    await click('[role=menuitemradio]', text)
  }
  const reverse = async (text, touch = false) => {
    if (!await openMenu()) await click('[data-node-sort]', null, touch)
    await click('[data-node-sort-direction]', text, touch)
  }
  const suite = { listTop: 'bothBudget', exchangeRates: 'USD=7.5' }
  const defaultOrder = '10,2,30,4,5'
  await send('Emulation.setDeviceMetricsOverride', WIDE)
  const first = await render(suite, 'sort-default', 'sorting')
  check('节点排序：首次沿用后台顺序', await order() === defaultOrder && (await label()).endsWith('后台顺序'))
  await evalJS(`document.querySelector('[data-node-sort]').focus()`)
  await press('Enter', 'Enter', 13)
  check('节点排序：键盘打开菜单并聚焦选项，后台顺序隐藏方向切换', await openMenu() &&
    await evalJS(`document.activeElement.matches('[role=menuitemradio]') && !document.querySelector('[data-node-sort-direction]')`))
  await press('Escape', 'Escape', 27)
  check('节点排序：Esc 关菜单并还原焦点', !await openMenu() && await evalJS(`document.activeElement.matches('[data-node-sort]')`))
  for (const [text, expected, action, reversed] of [
    ['节点名称', '2,4,5,10,30', '降序', '30,10,5,4,2'],
    ['离线优先', '30,10,2,4,5', '在线优先', '10,2,4,5,30'],
    ['到期优先', '2,5,10,30,4', '降序', '10,5,2,30,4'],
    ['CPU占用', '2,10,4,30,5', '升序', '4,10,2,30,5'],
    ['内存占用', '2,10,4,30,5', '升序', '4,10,2,30,5'],
    ['磁盘占用', defaultOrder, '升序', '2,10,30,4,5'],
    ['流量使用', '10,2,30,5,4', '升序', '4,5,30,2,10'],
    ['月均费用', '5,10,2,30,4', '升序', '2,10,5,30,4'],
  ]) {
    await pick(text)
    const actual = await order()
    check(`节点排序：${text}默认方向`, actual === expected && (await label()).includes(text), actual)
    await reverse('切换为' + action)
    const flipped = await order()
    check(`节点排序：${text}切换为${action}，缺值置底且并列稳定`, flipped === reversed && (await label()).endsWith(action), flipped)
  }
  const sorted = JSON.parse(await evalJS(PROBE))
  check('节点排序：预算、到期提醒、地图地区和分组统计仍使用原口径',
    block(first, '月度预算').text === block(sorted, '月度预算').text &&
    block(first, '最近到期').text === block(sorted, '最近到期').text &&
    JSON.stringify(sorted.groupRow.tabs) === JSON.stringify(first.groupRow.tabs) &&
    await evalJS(`document.querySelector('.globe-regions').dataset.regionTotal === '4'`))
  await render({ listTop: 'none', globeOn: false }, 'sort-monthly-no-summary', 'sorting')
  check('节点排序：刷新保留月均费用升序，关闭概览后仍用参考汇率',
    await order() === '10,2,5,30,4' && (await label()).endsWith('月均费用，升序'))
  await pick('后台顺序')
  check('节点排序：还原后台顺序并清除偏好', await order() === defaultOrder &&
    await evalJS(`localStorage.getItem('jikasei:node_sort') === null`))
  await evalJS(`localStorage.setItem('jikasei:node_sort', 'expiry')`)
  await render(suite, 'sort-legacy', 'sorting')
  check('节点排序：从旧版升级保留原条件与原方向', await order() === '2,5,10,30,4' && (await label()).endsWith('到期优先，升序'))
  await send('Emulation.setEmulatedMedia', { features: [
    { name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-reduced-motion', value: 'no-preference' },
  ] })
  await render(suite, 'sort-live', 'sorting')
  await pick('CPU占用')
  await evalJS(`window.meterUpdates = []
    window.listMoved = false
    const animate = Element.prototype.animate
    Element.prototype.animate = function (frames, timing) {
      if (timing?.id === 'node-move') window.listMoved = true
      return animate.call(this, frames, timing)
    }
    document.addEventListener('transitionend', e => {
      if (e.propertyName === 'width' && e.target.matches('[data-list-node="501"] .usage-fill')) {
        window.meterUpdates.push([e.elapsedTime, e.target.style.width])
      }
    })`)
  await fetch(`http://127.0.0.1:${PORT}/__variant?name=sortlive`)
  const deadline = Date.now() + 18000
  let updated = false
  while (!updated && Date.now() < deadline) {
    const dom = JSON.parse(await evalJS(PROBE))
    updated = block(dom, '最忙节点').text.includes('CPU 95.0%')
    if (!updated) await sleep(350)
  }
  check('节点排序：实时读数更新时 CPU 名次保持稳定', updated && await order() === '2,10,4,30,5')
  await sleep(350)
  check('动效：CPU 进度条在 240ms 到达最新读数', await evalJS("window.meterUpdates.some(([time,value]) => time === .24 && value === '95%')"))
  check('动效：实时刷新不触发列表过渡', await evalJS('window.listMoved === false'))
  await reverse('切换为升序')
  check('节点排序：切换 CPU 方向沿用旧读数', await order() === '4,10,2,30,5')
  await click('[data-node-sort]')
  await click('[role=menuitem]', '重新排序')
  check('节点排序：手动刷新 CPU 读数并保留升序', await order() === '4,2,10,30,5' && (await label()).endsWith('CPU占用，升序'))
  await reverse('切换为降序')
  check('节点排序：CPU 可切回降序', await order() === '10,2,4,30,5')
  await pick('节点名称')
  await click('[data-region-code=JP]')
  check('节点排序：地区筛选后只在结果中排序', await order() === '2,10')
  await click('[aria-label="清除地区筛选"]')
  await clickGroup('亚太')
  check('节点排序：分组筛选后只在结果中排序', await order() === '2,10')
  await evalJS(`(() => {
    const input = document.querySelector('input[type=search]')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '10')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  await sleep(400)
  check('节点排序：搜索与分组叠加', await order() === '10' && (await label()).endsWith('节点名称，升序'))
  await click('[data-slot=card][role=button]')
  check('节点排序：详情页隐藏列表工具', await evalJS(`location.pathname === '/node/501' && !document.querySelector('[data-node-sort]')`))
  await click('header button', '概览校验')
  check('节点排序：详情返回保留排序与筛选', await order() === '10' && (await label()).endsWith('节点名称，升序'))

  for (const [width, gruvbox, dark] of [[1440, false, false], [1440, true, false], [390, false, true], [320, true, true]]) {
    const mobile = width < 640
    await send('Emulation.setDeviceMetricsOverride', { ...WIDE, width, height: mobile ? 950 : 1200, mobile })
    await send('Emulation.setTouchEmulationEnabled', { enabled: mobile })
    await render({ ...suite, gruvboxOn: gruvbox, themeMode: dark ? 'dark' : 'light', cardStyle: mobile ? 'compact' : 'detailed' },
      `sort-layout-${width}-${gruvbox}`, 'sorting')
    await evalJS(`document.querySelector('[data-node-sort]').scrollIntoView({block:'center'})`)
    await click('[data-node-sort]', null, mobile)
    const layout = await evalJS(`(() => {
      const button = document.querySelector('[data-node-sort]'), bar = button.closest('[data-node-toolbar]')
      const group = bar.querySelector('[role=group]'), menu = document.querySelector('[role=menu]')
      const b = button.getBoundingClientRect(), p = menu.getBoundingClientRect(), g = group.getBoundingClientRect()
      return { fixedRight: Math.abs(b.right - bar.getBoundingClientRect().right) < 1 && g.right < b.left,
        inside: p.left >= 0 && p.top >= 0 && p.right <= innerWidth && p.bottom <= innerHeight,
        tabsScroll: group.scrollWidth > group.clientWidth, pageFits: document.documentElement.scrollWidth <= innerWidth,
        active: menu.querySelector('[aria-checked=true]')?.textContent.trim(),
        directionAction: menu.querySelector('[data-node-sort-direction]')?.textContent.trim(),
        labels: [...menu.querySelectorAll('[role=menuitemradio]')].map((item) => item.textContent.trim()).join('/'),
        compact: !!document.querySelector('[data-card-style=compact]') }
    })()`)
    const tag = `sort-${width}-${gruvbox ? 'gruvbox' : 'default'}-${dark ? 'dark' : 'light'}`
    check(`节点排序：${tag} 菜单可用、同排右对齐，无横向溢出`,
      layout?.fixedRight && layout.inside && layout.pageFits && layout.compact === mobile &&
      (!mobile || layout.tabsScroll) && layout.active === '节点名称' && layout.directionAction === '切换为降序' &&
      layout.labels === '后台顺序/节点名称/离线优先/到期优先/CPU占用/内存占用/磁盘占用/流量使用/月均费用',
      JSON.stringify(layout))
    await capture(tag)
    await click('[role=menuitemradio]', '流量使用', mobile)
    check(`节点排序：${tag} 选项可操作并作用于对应列表`, !await openMenu() && await order() === '10,2,30,5,4')
    await reverse('切换为升序', mobile)
    check(`节点排序：${tag} 可切换流量方向`, !await openMenu() && await order() === '4,5,30,2,10')
    await pick('节点名称')
  }
} catch (error) {
  check('节点排序专项执行完整', false, String(error.stack ?? error))
} finally {
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] })
}

/* 横向对比：先验收选择、跨分组和实时读数，再检查独立时间桶与触屏滚动。 */
if (!PRIVACY_ONLY && !RENEWALS_ONLY && !ISSUES_ONLY && !CUSTOM_ONLY && !SORT_ONLY) try {
  const suite = { listTop: 'bothBudget', cardStyle: 'detailed', themeMode: 'light', exchangeRates: 'USD=7.5' }
  const toggle = '[data-compare-mode]'
  const view = '[data-compare-view]'
  const panel = '[data-compare-panel]'
  const columns = () => evalJS(`[...document.querySelectorAll('[data-compare-column]')].map(el => el.dataset.compareColumn).join()`)
  const chosen = () => evalJS(`[...document.querySelectorAll('[data-compare-remove]')].map(el => el.dataset.compareRemove).join()`)
  const showList = () => evalJS(`window.scrollBy(0, document.querySelector('[data-node-toolbar]').getBoundingClientRect().top - 85)`)
  const pick = async (id, touch = false) => {
    const sel = `[data-list-node="${id}"]`
    await evalJS(`document.querySelector('${sel}').scrollIntoView({block:'center'})`)
    await click(sel, null, touch)
  }
  const metric = async (key) => {
    await evalJS(`(() => {const el = document.querySelector('select[aria-label="对比指标"]'); el.value='${key}'; el.dispatchEvent(new Event('change',{bubbles:true}))})()`)
    await sleep(350)
  }
  const ready = async (selector) => {
    for (let attempt = 0; attempt < 50; attempt++) {
      if (await evalJS(`!!document.querySelector('${selector}')`)) return
      await sleep(100)
    }
    throw new Error('对比超时 ' + selector)
  }
  await send('Emulation.setDeviceMetricsOverride', { ...WIDE, width: 1280, height: 980 })
  if (!COMPARE_ONLY) await evalJS("localStorage.removeItem('jikasei:node_sort')")
  await render(suite, 'compare', 'compare')
  await showList()
  await click(toggle)
  await pick(601)
  check('对比：选一台时不能打开', await chosen() === '601' && await evalJS(`document.querySelector('${view}').disabled`))
  await evalJS(`document.querySelector('[data-list-node="602"]').focus()`)
  await press('Enter','Enter',13)
  await clickGroup('欧洲')
  await pick(606)
  check('对比：键盘和跨分组选取按点击顺序保留', await chosen() === '601,602,606')
  await clickGroup('全部')
  await pick(603)
  await pick(604)
  check('对比：最多四台，未跳转详情', await chosen() === '601,602,606,603' && await evalJS("location.pathname === '/'"))
  await click('[data-compare-remove="606"]')
  await showList()
  await capture('compare-select')
  const before = compareRequests
  await click(view)
  await ready('[data-compare-column]')
  check('对比：实时表不额外加载历史，移除后保持列序', await columns() === '601,602,603' && before === compareRequests)
  await capture('compare-desktop')
  await click(panel + ' button','历史趋势')
  await ready('[data-series="0"]')
  const paths = () => evalJS(`[...document.querySelectorAll('${panel} [data-series]')].map(el=>el.getAttribute('d'))`)
  const cpu = await paths()
  check('对比：CPU 三台三条线，单节点整桶缺口独立断开', cpu.length === 3 && cpu.map(d => d.split('M').length - 1).join() === '1,2,1')
  await capture('compare-history')
  const loaded = compareRequests
  await metric('net_rx')
  check('对比：切换资源复用历史请求', compareRequests === loaded && (await paths())[0] !== cpu[0])
  await metric('ping')
  await ready('select[aria-label="对比线路"]')
  check('对比：同名不同任务不混合，超时留空', await evalJS(`document.querySelector('select[aria-label="对比线路"]').options.length === 2`)
    && (await paths()).map(d => d.split('M').length - 1).join() === '2,3,0')
  await press('Escape','Escape',27)
  check('对比：Esc 关闭后保留选择并还原焦点', await chosen() === '601,602,603' && await evalJS(`document.activeElement.matches('${view}')`))
  await click('[data-compare-remove="603"]')
  await pick(604)
  await pick(605)
  await click(view)
  await click(panel + ' button','历史趋势')
  await ready('[data-series="0"]')
  check('对比：时间错开的节点连线正常，部分请求失败保留其余序列', (await paths()).map(d => d.split('M').length - 1).join() === '1,2,1,0'
    && await evalJS(`document.querySelector('${panel}').innerText.includes('加载失败')`))
  await press('Escape','Escape',27)
  await click('[data-compare-exit]')
  check('对比：退出清空选择，原排序和收藏不变', await chosen() === '' && await order() === OVERVIEW.nodes.map(n=>n.name).join()
    && await evalJS(`!document.querySelector('[data-node-mark][aria-pressed=true]')`))
  await render(suite, 'compare-money', 'sorting')
  await showList()
  await click(toggle)
  for (const id of [501,502,503,504]) await pick(id)
  await click(view)
  await ready('[data-compare-column]')
  const values = (label) => evalJS(`[...[...document.querySelectorAll('.compare-table tbody tr')].find(tr=>tr.firstChild.textContent==='${label}').querySelectorAll('td')].map(td=>td.textContent).join()`)
  check('对比：年付和自定义周期、一次性和缺价', await values('月均费用') === '≈¥75.00,¥70.00,—,缺少汇率', await values('月均费用'))
  check('对比：离线旧值隐藏，零读数与缺容量分开', await values('CPU 占用') === '5.0%,80.0%,—,0.0%' && (await values('硬盘占用')).endsWith(',—,—'))
  await fetch(`http://127.0.0.1:${PORT}/__variant?name=sortlive`)
  const deadline = Date.now() + 18000
  while (Date.now() < deadline && !(await values('CPU 占用'))?.startsWith('95.0%')) await sleep(300)
  check('对比：实时读数更新，列顺序稳定', (await values('CPU 占用'))?.startsWith('95.0%') && await columns() === '501,502,503,504')
  await fetch(`http://127.0.0.1:${PORT}/__variant?name=overview`)
  const removed = Date.now() + 18000
  while (Date.now() < removed && await chosen()) await sleep(300)
  check('对比：节点撤回时清空失效选择和面板', await chosen() === '' && !await evalJS(`!!document.querySelector('${panel}')`))
  for (const [width,cardStyle] of [[1024,'classic'],[768,'plain'],[390,'latency'],[320,'compact']]) {
    const touch = width < 600
    await send('Emulation.setDeviceMetricsOverride', {width,height:844,mobile:touch,deviceScaleFactor:touch ? 2 : 1})
    await send('Emulation.setTouchEmulationEnabled',{enabled:touch})
    await render({ ...suite, cardStyle, themeMode:'dark', gruvboxOn:width===320 },'compare-'+width,'compare')
    await showList()
    await click(toggle,null,touch)
    for (const id of [601,602,603,604]) await pick(id,touch)
    check(`对比：${cardStyle} 可选四台且不误展开，页面无横向溢出`,await chosen()==='601,602,603,604' && await evalJS(`!document.querySelector('tr[aria-expanded=true]') && document.documentElement.scrollWidth <= innerWidth`))
    await click(view,null,touch)
    await ready('[data-compare-column]')
    if (touch) {
      check(`对比：${width}px 并排可看两台`, await evalJS(`document.querySelectorAll('[data-compare-column]')[1].getBoundingClientRect().right <= document.querySelector('[data-compare-scroll]').getBoundingClientRect().right + 1`))
      await capture('compare-'+width)
      check(`对比：${width}px 表内横滑，指标列固定，最后一台可达`,await evalJS(`(() => {
        const el=document.querySelector('[data-compare-scroll]'), label=el.querySelector('th')
        const start=label.getBoundingClientRect().left
        el.scrollLeft=el.scrollWidth
        return el.scrollLeft>0 && label.getBoundingClientRect().left===start &&
          el.querySelector('thead th:last-child').getBoundingClientRect().right <= innerWidth && document.documentElement.scrollWidth <= innerWidth
      })()`))
    }
    if (width === 390) {
      await click(panel + ' button','历史趋势',true)
      await ready('[data-series="0"]')
      await capture('compare-history-mobile')
    }
    await click('[aria-label="关闭节点对比"]',null,touch)
    await click('[data-compare-exit]',null,touch)
  }
} catch (error) {
  check('对比专项执行完整', false, String(error.stack ?? error))
} finally {
  await send('Emulation.setTouchEmulationEnabled', { enabled: false })
  await send('Emulation.setDeviceMetricsOverride', WIDE)
}

if (!PRIVACY_ONLY && !RENEWALS_ONLY && !CUSTOM_ONLY && !SORT_ONLY && !COMPARE_ONLY) try {
  const suite = { listTop: 'bothBudget', cardStyle: 'detailed', themeMode: 'light' }
  const showList = () => evalJS("window.scrollBy(0, document.querySelector('[data-node-toolbar]').getBoundingClientRect().top - 82)")
  const pick = async (kind, touch = false) => {
    await showList()
    await click('[data-node-issues]', null, touch)
    await click(`[data-issue-option="${kind}"]`, null, touch)
  }
  const names = (...indexes) => indexes.map(i => ISSUES.nodes[i].name).join()
  const reset = 'main [data-node-toolbar] + div [data-issue-reset]'
  await send('Emulation.setDeviceMetricsOverride', { ...WIDE, width: 1280, height: 880 })
  await render(suite, 'issues', 'issues')
  await showList()
  check('异常：默认不改变列表与节点卡片', await order() === ISSUES.nodes.map(n => n.name).join()
    && await evalJS("!document.querySelector('[data-issue-reasons]')"))
  await click('[data-node-issues]')
  check('异常：分类独立计数，全部异常按台数去重', await evalJS(`[...document.querySelectorAll('[data-issue-option]')].map(el=>el.lastElementChild.textContent).join() === '5,1,1,1,2,1'`))
  await capture('issues-menu')
  await press('Escape', 'Escape', 27)
  check('异常：Esc 关闭菜单并返回工具栏', await evalJS("document.activeElement.matches('[data-node-issues]') && !document.querySelector('[role=menu]')"))
  await press('Enter', 'Enter', 13)
  await click('[data-issue-option=all]')
  const dom = JSON.parse(await evalJS(PROBE))
  check('异常：筛选同步概览预算，保留地图，标注全部原因', await order() === names(0,1,2,4,11)
    && block(dom, '月度预算').text.includes('188.00') && dom.mapSidebar.total === 12
    && await evalJS(`document.querySelectorAll('[data-issue-reasons]').length === 5 && document.querySelector('[data-issue-reasons]').textContent.includes('硬盘 94%')`))
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 4, y: 4 })
  await showList()
  await capture('issues-desktop')
  await click('[data-list-node="601"]')
  await click('header button', 'Monitor M · 演示')
  check('异常：详情返回后保留筛选', await order() === names(0,1,2,4,11))
  await showList()
  await click('[data-node-id="601"][data-node-mark="favorite"]')
  await click('[data-favorites-only]')
  check('异常：叠加收藏', await order() === names(0))
  await pick('memory')
  check('异常：空结果保留退出入口', await order() === '' && await evalJS(`!!document.querySelector('${reset}')`))
  await click(reset)
  check('异常：清除保留只看收藏', await order() === names(0))
  await click('[data-favorites-only]')
  await click('[data-node-id="601"][data-node-mark="favorite"]')
  await pick('disk')
  check('异常：硬盘占用', await order() === names(0,4))
  await clickGroup('欧洲')
  check('异常：分组收窄后为空', await order() === '')
  await clickGroup('全部')
  await pick('traffic')
  check('异常：本周期计费流量', await order() === names(2))
  await pick('offline')
  check('异常：离线', await order() === names(11))
  await evalJS('scrollTo(0,0)')
  await click('.summary-heading [data-issue-reset]')
  check('异常：从概览清除', JSON.parse(await evalJS(PROBE)).nodeCards === 12)
  await pick('cpu')
  check('异常：CPU 占用', await order() === names(0))
  await fetch(`http://127.0.0.1:${PORT}/__variant?name=overview`)
  for (let i = 0; i < 60 && await order(); i++) await sleep(300)
  check('异常：读数恢复自动移出，筛选可清除', await order() === '' && await evalJS(`!!document.querySelector('${reset}')`))
  for (const [width, cardStyle] of [[1280,'plain'], [1024,'classic'], [390,'detailed'], [375,'latency'], [320,'compact']]) {
    const mobile = width < 640
    await send('Emulation.setDeviceMetricsOverride', { width, height: 844, mobile, deviceScaleFactor: mobile ? 2 : 1 })
    await send('Emulation.setTouchEmulationEnabled', { enabled: mobile })
    await render({ ...suite, cardStyle, ...(width === 1024 ? { listTop: 'none', globeOn: false } : {}), gruvboxOn: width === 320, themeMode: width === 320 || width === 1024 ? 'dark' : 'light' }, 'issues-'+width, 'issues')
    await showList()
    await click('[data-node-issues]', null, mobile)
    const fits = await evalJS(`(() => {
      const rect = document.querySelector('[role=menu]').getBoundingClientRect()
      const group = document.querySelector('[data-node-toolbar] [role=group]')
      const tabsFit = ${width === 1024} ? !group && !document.querySelector('[data-home-panel]')
        : group && group.clientWidth >= group.querySelector("button").offsetWidth + 4
      return rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight && tabsFit
    })()`)
    if (width === 390) await capture('issues-mobile-menu')
    await click('[data-issue-option=all]', null, mobile)
    await showList()
    check(`异常：${width}px ${cardStyle} 可操作，无横向溢出`, fits && await order() === names(0,1,2,4,11) &&
      await evalJS(`document.querySelectorAll('[data-issue-reasons]').length === 5 && document.documentElement.scrollWidth <= innerWidth`))
    if (width === 390 || width === 320) await capture(width === 390 ? 'issues-mobile' : 'issues-compact')
    await pick('memory', mobile)
    check(`异常：${width}px ${cardStyle} 切换内存占用`, await order() === names(1))
    await click(reset, null, mobile)
  }
} catch (error) {
  check('异常专项执行完整', false, String(error.stack ?? error))
} finally {
  await send('Emulation.setTouchEmulationEnabled', { enabled: false })
  await send('Emulation.setDeviceMetricsOverride', WIDE)
}

if (!PRIVACY_ONLY && !CUSTOM_ONLY && !SORT_ONLY && !COMPARE_ONLY && !ISSUES_ONLY) try {
  const suite = { listTop: 'bothBudget', themeMode: 'light', exchangeRates: 'USD=7' }
  const open = '[data-renewals]'
  const close = '[aria-label="关闭费用与续费"]'
  const toggle = '[data-renewal-node="602"] button'
  const rowIds = () => evalJS(`[...document.querySelectorAll('[data-renewal-node]')].map(row => row.dataset.renewalNode).join()`)
  const totals = () => evalJS(`[...document.querySelectorAll('[data-renewal-metric]')].map(m => m.children[1].textContent).join('|')`)
  const pick = (key, touch = false) => click(`[data-renewal-filter="${key}"]`, null, touch)
  const wide = { ...WIDE, width: 1320, height: 920 }
  await send('Emulation.setDeviceMetricsOverride', wide)
  await render(suite, 'renewals', 'renewals')
  await capture('renewals-entry', '.summary-top')
  await click(open)
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 4, y: 4 })
  await capture('renewals-desktop')
  check('续费：月度、年化与两档整期续费估算', await totals() === '≈¥365.00|≈¥4,380.00|≈¥570.00|≈¥617.00', await totals())
  check('续费：一次性不提供处理按钮，未填价格仍可处理', await evalJS(`!document.querySelector('[data-renewal-node="611"] button') &&
    !!document.querySelector('[data-renewal-node="605"] button') && document.querySelector('[data-renewal-metric="7 天内待续费"]').textContent.includes('1 台未计价')`))
  await pick('expired')
  check('续费：过期单列', await rowIds() === '601')
  await pick('month')
  check('续费：30 天内含边界，排除一次性、已过期和未定日期', await rowIds() === '602,603,604,605,606,607')
  await pick('week')
  check('续费：今天到第七天，含缺价与同日到期', await rowIds() === '602,603,604,605')
  await click(toggle)
  check('续费：标记后从待续费移出，预算不变', await rowIds() === '603,604,605' && await totals() === '≈¥365.00|≈¥4,380.00|≈¥486.00|≈¥533.00')
  await press('Escape','Escape',27)
  check('续费：Esc 关闭，焦点回到入口', await evalJS(`document.activeElement.matches('${open}')`))
  await render(suite, 'renewals-saved', 'renewals')
  await click(open)
  await pick('done')
  check('续费：刷新保留已处理记录', await rowIds() === '602')
  await click(toggle)
  check('续费：撤销恢复待处理，空清单禁用导出', await rowIds() === '' && await evalJS("document.querySelector('[data-renewal-export]').disabled"))
  await pick('all')
  await click('[aria-label="搜索节点或分组"]')
  await send('Input.insertText', { text: '欧洲' })
  await sleep(180)
  check('续费：面板搜索不改变首页预算范围', await rowIds() === '606,607,608' && (await totals()).startsWith('≈¥365.00|'))
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: OUTPUT })
  await click('[data-renewal-export]')
  const csvPath = join(OUTPUT, 'Monitor-M-费用与续费.csv')
  for (let i = 0; i < 20 && !existsSync(csvPath); i++) await sleep(100)
  const csv = readFileSync(csvPath, 'utf8')
  check('续费：CSV 仅导出匹配条目', csv.startsWith('\uFEFF') && csv.split('\r\n').length === 4 && csv.includes('Frankfurt') && !csv.includes('Tokyo'))
  await click(close)
  await clickGroup('亚太')
  await click(open)
  check('续费：跟随首页筛选范围', await rowIds() === '601,602,603,604,605' && (await totals()).startsWith('≈¥195.00|'))
  await click(close)
  const calendar = '[data-renewal-view="calendar"]'
  const list = '[data-renewal-view="list"]'
  const today = RENEWALS.nodes[1].expires_at
  const due = RENEWALS.nodes[3].expires_at
  const dateButton = date => '[data-renewal-date="' + date + '"]'
  const amount = () => evalJS("document.querySelector('[data-calendar-amount]').textContent")
  const selectDue = async touch => {
    if (today.slice(0, 7) !== due.slice(0, 7)) await click('[aria-label="下个月"]', null, touch)
    await click(dateButton(due), null, touch)
  }
  await render(suite, 'renewal-calendar', 'renewals')
  await click(open)
  await click(calendar)
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 4, y: 4 })
  await capture('calendar-desktop')
  const calendarTop = () => evalJS("document.querySelector('[data-renewal-calendar]').getBoundingClientRect().top")
  const beforeSelection = await calendarTop()
  const monthlyRows = RENEWALS.nodes.filter(node => node.billing_cycle !== 'once' && node.expires_at?.startsWith(today.slice(0, 7)))
  check('日历：本月全量日期，不含买断及无日期节点', await rowIds() === monthlyRows.map(node => node.id).join() &&
    await evalJS("document.querySelector('[aria-current=date]').dataset.renewalDate") === today)
  await click('[aria-label="下个月"]')
  await click('[aria-label="上个月"]')
  check('日历：前后翻月后回到本月', await evalJS("document.querySelector('[aria-label=跳转到期月份]').value") === today.slice(0, 7))
  await selectDue(false)
  check('日历：选中日期时桌面弹窗位置稳定', Math.abs(await calendarTop() - beforeSelection) < 1)
  check('日历：单日多台，未填价格仍展示', await rowIds() === '604,605' && await amount() === '≈¥348.00' &&
    await evalJS("document.querySelector('[data-renewal-calendar]').innerText.includes('1 台未计价')"))
  await click('[data-renewal-node="604"] button')
  check('日历：同日处理保留明细，余下全缺价不显示零元', await rowIds() === '604,605' && await amount() === '—')
  await capture('calendar-day')
  await click(list)
  await pick('done')
  check('日历：与清单共用处理标记', await rowIds() === '604')
  await click('[data-renewal-node="604"] button')
  await click(calendar)
  await selectDue(false)
  await click('[aria-label="搜索节点或分组"]')
  await send('Input.insertText', { text: 'Taipei' })
  await sleep(150)
  check('日历：搜索只保留选定日期内的匹配节点', await rowIds() === '604' && await amount() === '≈¥348.00')
  await evalJS(`HTMLAnchorElement.prototype.click = function () { window.savedCalendar = fetch(this.href).then(r => r.text()) }`)
  await click('[data-renewal-export]')
  const dayCsv = await evalJS('window.savedCalendar')
  check('日历：导出选定日期与搜索的交集', dayCsv?.includes('Taipei') && dayCsv.split('\r\n').length === 2 && dayCsv.includes(due))
  await click('[aria-label="下个月"]')
  check('日历：切换月份清除选中日，空结果禁用导出', await rowIds() === '' &&
    await evalJS("document.querySelector('[data-renewal-export]').disabled && !document.querySelector('[data-renewal-date][aria-pressed=true]')"))
  await click(close)
  await render({listTop:'both'}, 'renewals-basic', 'renewals')
  check('续费：非预算版隐藏入口', await evalJS(`!document.querySelector('${open}')`))
  for (const width of [1024, 390, 320]) {
    const mobile = width < 640
    await send('Emulation.setDeviceMetricsOverride', { width, height: 844, mobile, deviceScaleFactor: mobile ? 2 : 1 })
    await send('Emulation.setTouchEmulationEnabled', { enabled: mobile })
    await render({ ...suite, gruvboxOn: width === 320, themeMode: width === 390 ? 'light' : 'dark' }, 'renewals-'+width, 'renewals')
    await click(open, null, mobile)
    await pick('week', mobile)
    await capture('renewals-'+width)
    check(`续费：${width}px 读数、条目和操作完整`, await evalJS(`(() => {
      const panel = document.querySelector('[data-renewal-panel]')
      const r = panel.getBoundingClientRect()
      const tabs = panel.querySelector('[aria-label="续费筛选"]')
      return tabs.scrollWidth <= tabs.clientWidth && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth &&
        [...panel.querySelectorAll('[data-renewal-metric], [data-renewal-node], [data-renewal-node] button')].every(el=>el.scrollWidth <= el.clientWidth) &&
        panel.scrollWidth <= panel.clientWidth && panel.children[1].scrollWidth <= panel.children[1].clientWidth
    })()`))
    await click(toggle, null, mobile)
    await pick('done', mobile)
    check(`续费：${width}px 处理与切换`, await rowIds() === '602')
    await click(toggle, null, mobile)
    await click(calendar, null, mobile)
    await selectDue(mobile)
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 4, y: 4 })
    await capture('calendar-'+width)
    check(`日历：${width}px 单日选择和内容完整`, await rowIds() === '604,605' && await evalJS(`[...document.querySelectorAll(
      '[data-renewal-panel], [data-renewal-panel] > div, [data-renewal-calendar] section, [data-renewal-node], [data-renewal-date]'
    )].every(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().width > 0)`))
    await click('[data-renewal-node="604"] button', null, mobile)
    check(`日历：${width}px 标记后剩余缺价`, await amount() === '—')
    await click('[data-renewal-node="604"] button', null, mobile)
    await click(dateButton(due), null, mobile)
    check(`日历：${width}px 再次选择返回全月`, await evalJS("!document.querySelector('[data-renewal-date][aria-pressed=true]')"))
    await click(close, null, mobile)
  }
} catch (error) {
  check('续费专项执行完整', false, String(error.stack ?? error))
} finally {
  await send('Emulation.setTouchEmulationEnabled', { enabled: false })
  await send('Emulation.setDeviceMetricsOverride', WIDE)
}

if (!CUSTOM_ONLY && !SORT_ONLY && !COMPARE_ONLY && !ISSUES_ONLY && !RENEWALS_ONLY) try {
  const toggle = '[data-privacy-toggle]'
  const suite = { listTop: 'bothBudget', cardStyle: 'detailed', globeOn: true, themeMode: 'light' }
  const masked = () => evalJS(`document.body.innerText.includes('节点 601') &&
    !/Tokyo · 东京|演示专线|内部标签|剩余 4 天|无期限|¥|￥/.test(document.body.outerHTML) &&
    !document.querySelector('[data-node-ipv4-a],[data-renewals],[data-finance]')`)
  const ready = async selector => {
    for (let i = 0; i < 50; i++) {
      if (await evalJS(`!!document.querySelector('${selector}')`)) return
      await sleep(100)
    }
    throw new Error('未加载 ' + selector)
  }
  await send('Emulation.setDeviceMetricsOverride', { ...WIDE, width: 1280, height: 1000 })
  await render(suite, 'privacy-default', 'privacy')
  await evalJS(`for (const key of ['jikasei:privacy', 'jikasei:globe', 'jikasei:card_style', 'theme']) localStorage.removeItem(key)
    localStorage.setItem('jikasei:node_sort','monthly')`)
  await render(suite, 'privacy-before', 'privacy')
  await capture('privacy-before')
  check('默认保留原名、地址、备注和费用', await evalJS(`document.body.innerText.includes('Tokyo · 东京') &&
    document.body.innerText.includes('演示专线') && document.body.innerText.includes('内部标签') &&
    !!document.querySelector('[data-node-ipv4-a]') && !!document.querySelector('[data-renewals]')`))
  const regions = () => evalJS(`[...document.querySelectorAll('.hit[data-region]')].map(el => el.dataset.region).sort().join()`)
  const before = await regions()
  const showCards = () => evalJS("scrollBy(0, document.querySelector('[data-node-toolbar]').getBoundingClientRect().top - 90)")
  await evalJS(`(() => {
    const search = document.querySelector('input[type=search]')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(search, 'Tokyo · 东京')
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  await sleep(250)
  check('开启前可以按原名搜索', await evalJS("document.querySelectorAll('[data-list-node]').length === 1"))
  await click(toggle)
  await capture('privacy-desktop')
  check('隐藏敏感内容，保留城市和编号', await masked() && !!before && before === await regions(), before)
  check('开启时清除原名搜索', await evalJS("document.querySelector('input[type=search]').value === '' && document.querySelectorAll('[data-list-node]').length === 12"))
  await showCards()
  await capture('privacy-cards')
  check('暂停费用排序', await evalJS("document.querySelector('[data-node-sort]').title === '后台顺序'"))
  await click(toggle)
  check('关闭后恢复原排序和计费', await evalJS(`document.querySelector('[data-node-sort]').title.includes('月均费用') &&
    !!document.querySelector('[data-finance]')`))
  await click(toggle)
  for (const cardStyle of ['classic', 'latency', 'plain', 'compact', 'detailed']) {
    await render({ ...suite, globeOn: false, cardStyle }, 'privacy-' + cardStyle, 'privacy')
    check(cardStyle + ' 刷新保留隐私模式', await masked())
  }
  await click('[data-compare-mode]')
  await click('[data-list-node="601"]')
  await click('[data-list-node="602"]')
  await click('[data-compare-view]')
  await ready('[data-compare-column]')
  check('对比表仅显示编号', await masked() && await evalJS("document.querySelector('[data-compare-panel]').innerText.includes('节点 602')"))
  await render({ ...suite, globeOn: false }, 'privacy-detail', 'privacy')
  await click('[data-list-node="601"]')
  await ready('[data-export-trigger]:enabled')
  check('详情和页面标题使用编号', await masked() && await evalJS("document.title.startsWith('节点 601')"))
  await click('[data-export-trigger]')
  await ready('[data-history-export]')
  await evalJS(`HTMLAnchorElement.prototype.click = function () { window.savedFile = fetch(this.href).then(r => r.text()) }`)
  for (const ext of ['csv', 'json']) {
    await click('[data-export-format="' + ext + '"]')
    await evalJS("window.savedFile = null; document.querySelector('[data-save-history]').click()")
    const file = await evalJS('window.savedFile')
    check(ext + ' 导出使用编号', file?.includes('节点 601') && !file.includes('Tokyo'))
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
  await send('Emulation.setTouchEmulationEnabled', { enabled: true })
  await render({ ...suite, globeOn: false, themeMode: 'dark' }, 'privacy-phone', 'privacy')
  await click(toggle, null, true)
  check('手机触摸恢复原名', await evalJS("document.body.innerText.includes('Tokyo · 东京')"))
  await click(toggle, null, true)
  await showCards()
  await capture('privacy-mobile')
  check('手机触摸隐藏且无横向溢出', await masked() && await evalJS("document.documentElement.scrollWidth <= innerWidth"))
} catch (error) {
  check('隐私模式', false, String(error))
}

ws.close()
chrome.kill()
server.close()

const failed = results.filter((r) => !r.ok)
const reportPath = join(OUTPUT, 'report.json')
writeFileSync(reportPath, JSON.stringify({
  startedAt, finishedAt: new Date().toISOString(), workspace: process.cwd(), port: PORT, customOnly: CUSTOM_ONLY, sortOnly: SORT_ONLY, compareOnly: COMPARE_ONLY, issuesOnly: ISSUES_ONLY, renewalsOnly: RENEWALS_ONLY, privacyOnly: PRIVACY_ONLY,
  fixtureDate: FIXTURE_DATE, customCycleConfig: CUSTOM_CYCLE_CONFIG, customCycleNodes: CUSTOM_CYCLES.nodes,
  passed: results.length - failed.length, failed: failed.length, results, evidence,
}, null, 2))
console.log(`验收报告：${reportPath}`)
console.log(`\n${results.length - failed.length} PASS / ${failed.length} FAIL`)
process.exit(failed.length ? 1 : 0)
