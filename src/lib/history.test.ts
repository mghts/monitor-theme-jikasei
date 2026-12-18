import assert from "node:assert/strict"
import { createHistoryQueue, heatIndex, latencyCells, latestPing, linkedTime, parseHistory, rangeStats, PING_STALE_MS, timeIndexAtRatio, timeRangeIndices, withTimeGaps } from "./history.ts"
import { historyFile, historySlice } from "./history-export.ts"
import { linePath } from "./chart-path.ts"

const heat = latencyCells([9, 10, 11, 12, 13, 16, 18, 19].map((ts, i) => ({
  ts, task_id: 1, latency: [500, 0, null, 47, 95, null, 28, 550][i], loss: ts === 12 ? 25 : undefined,
})), 10000, 18000, 4)
assert.deepEqual(heat, [
  { peak: 0, time: 10000, count: 1, missed: 1, loss: 0 },
  { peak: 95, time: 13000, count: 2, missed: 0, loss: 25 },
  { peak: null, time: null, count: 0, missed: 0, loss: 0 },
  { peak: 28, time: 18000, count: 1, missed: 1, loss: 0 },
])
assert.equal(heatIndex(12000, 12000, 12000, 1), 0)
assert.equal(heatIndex(17999, 10000, 18000, 4), 3)

const series = Array.from({ length: 22 }, (_, ts) => ({ ts, value: ts - 1 }))
assert.deepEqual(rangeStats(series, [1000, 20000], p => p.value),
  { count: 20, missing: 0, min: 0, mean: 9.5, p95: 18, max: 19 })
assert.deepEqual(rangeStats([{ ts: 1 }, { ts: 3 }, { ts: 5 }], [1001, 4999], () => null),
  { count: 0, missing: 1, min: null, mean: null, p95: null, max: null })
assert.deepEqual(rangeStats(series, [0, 3000], p => p.ts === 2 ? NaN : p.value),
  { count: 2, missing: 2, min: 0, mean: 1, p95: 2, max: 2 })

for (const raw of [null, {}, { metrics: {} }, { metrics: [null, { ts: "bad" }] }]) {
  assert.throws(() => parseHistory(raw, "metrics"), /历史数据/)
}
assert.deepEqual(parseHistory({ metrics: [] }, "metrics").metrics, [])
const valid = parseHistory({ metrics: [null, { ts: 2, cpu: -1 }, { ts: 1, cpu: 0, net_rx: "x" }] }, "metrics")
assert.deepEqual(valid.metrics.map((m) => [m.ts, m.cpu, m.net_rx]), [[1, 0, null], [2, null, null]])
const probes = parseHistory({
  ping: [null, { ts: 1, task_id: 1 }, { ts: 2, task_id: 2, latency: null, loss: 100 },
    { ts: 1, task_id: 1, latency: 0, band: [4, 1], loss: 200 }],
  probes: { 1: {}, 2: "正常" }, loss: { 1: "x", 2: 100 },
}, "ping")
assert.deepEqual(probes.ping, [{ ts: 2, task_id: 2, latency: null, loss: 100 }, { ts: 1, task_id: 1, latency: 0 }])
assert.deepEqual(probes.probes, { 2: "正常" })
assert.deepEqual(probes.loss, { 2: 100 })

const source = { id: 1, name: '=SUM(1,2)', data: probes, secret: "private" }
const all = historySlice(probes, true, [1000, 2000], [])
const csv = historyFile(source, all, "csv")
assert.ok(csv.startsWith("\uFEFF节点 ID"))
assert.ok(csv.includes(`"'=SUM(1,2)"`))
assert.ok(csv.includes('"有响应",0,,,'))
assert.ok(csv.endsWith('"无响应",,,,100'))
assert.equal(historySlice(probes, true, [1001, 1999], []).rows.length, 0)
const filtered = JSON.parse(historyFile(source, historySlice(probes, true, [1000, 2000], [2]), "json"))
assert.deepEqual(filtered, { node: { id: 1, name: source.name }, step: null, probes: { 1: "探测 1" }, ping: [{ task_id: 1, ts: 1, latency: 0 }] })
const oldCsv = historyFile({ ...source, data: valid }, historySlice(valid, false, [1000, 1000], []), "csv")
assert.ok(oldCsv.endsWith(',1,,0,,,,,,,,'))

// 离线缺口占了大半画布时，光标仍必须选中它实际指着的样本。
const irregular = [0, 60, 3600, 3660].map((ts) => ({ ts }))
assert.equal(timeIndexAtRatio(irregular, 60 / 3660), 1)
assert.equal(timeIndexAtRatio(irregular, 3600 / 3660), 2)
assert.equal(timeIndexAtRatio(irregular, 0.5), 1, "缺口中按时间距离选最近样本")
assert.equal(timeIndexAtRatio(irregular, -1), 0)
assert.equal(timeIndexAtRatio(irregular, 2), 3)
assert.equal(timeIndexAtRatio([], 0.5), -1)
assert.equal(timeIndexAtRatio([{ ts: 100 }], 0.5), 0)

assert.equal(linkedTime(irregular, 0.5, null, 60), 1830, "已知桶宽，缺测处不借用前一桶")
assert.equal(linkedTime(irregular, 0.5, null), 60, "旧 Hub 无桶宽时按真实采样吸附")
assert.equal(linkedTime(irregular, 0, [120, 3600], 60), 120, "缩放不吸附到窗口之外")
assert.equal(linkedTime(irregular, 1, [120, 3600], 60), 3600, "缩放终点仍为真实样本")

// 滚动刷新删去最早样本、增加最新样本，选区应锚定原来两端的时间。
assert.deepEqual(timeRangeIndices([0, 60, 120, 180].map((ts) => ({ ts })), [60, 180]), [1, 3])
assert.deepEqual(timeRangeIndices([60, 120, 180, 240].map((ts) => ({ ts })), [60, 180]), [0, 2])
assert.deepEqual(timeRangeIndices([120, 180, 240].map((ts) => ({ ts })), [60, 180]), [0, 1])
assert.equal(timeRangeIndices([240, 300].map((ts) => ({ ts })), [60, 180]), null, "已移出窗口的选区回全图")
assert.equal(timeRangeIndices(irregular, null), null)

// Hub 会省略整个空桶。显示断点由响应 step 判定，原始时间轴、样本和丢包值不变。
const buckets = [
  { ts: 0, latency: 20, loss: 0 },
  { ts: 60, latency: 30, loss: 25 },
  { ts: 360, latency: 40, loss: 0 },
  { ts: 420, latency: 50, loss: 0 },
]
const display = withTimeGaps(buckets, 60)
assert.deepEqual(display, [buckets[0], buckets[1], null, buckets[2], buckets[3]])
assert.equal(display[3], buckets[2], "断点两侧仍引用原始样本")
const pathPoints = display.map((point) => point && ({ x: point.ts, y: point.latency }))
assert.equal((linePath(pathPoints).match(/M/g) ?? []).length, 2, "默认线形不能跨省略的空桶")
assert.equal((linePath(pathPoints, { connectGaps: true }).match(/M/g) ?? []).length, 1, "连接断点只影响路径")
assert.equal(timeIndexAtRatio(buckets, 360 / 420), 2, "tooltip 仍定位真实样本，不定位显示断点")
for (const step of [undefined, 0, -60, NaN, Infinity]) {
  assert.deepEqual(withTimeGaps(buckets, step), buckets, "没有可信桶宽时不猜测低频采样缺测")
}
assert.deepEqual(withTimeGaps(buckets, 300), buckets, "较宽汇总桶的间隔不能误判为缺测")
assert.deepEqual(withTimeGaps(buckets.map((point) => ({ ...point, ts: point.ts * 1000 })), 60_000).map((point) => point?.ts ?? null),
  [0, 60_000, null, 360_000, 420_000], "资源图毫秒轴和延迟秒轴使用同一判定")
assert.deepEqual(buckets.map((point) => [point.latency, point.loss]), [[20, 0], [30, 25], [40, 0], [50, 0]])

const now = 1_800_000_000_000
const points = [
  { ts: now / 1000 - 120, latency: 25 },
  { ts: now / 1000 - 60, latency: null },
  { ts: now / 1000, latency: null },
]
assert.equal(latestPing(points, now).sample?.latency, null, "最新连续超时不能回溯到旧的正常值")
assert.equal(latestPing([...points].reverse(), now).sample?.ts, now / 1000, "按时间认最新样本")
assert.equal(latestPing([{ ts: now / 1000 - 180, latency: 25 }], now).stale, false)
assert.equal(latestPing([{ ts: now / 1000, latency: 25 }], now + PING_STALE_MS + 1).stale, true)
assert.deepEqual(latestPing([], now), { sample: null, stale: true })

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}
const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

// 多张卡片与详情同时挂载：最多两条在飞，排队取消的请求不能迟到后执行。
{
  const queue = createHistoryQueue(2)
  const gates = Array.from({ length: 4 }, deferred)
  const controllers = Array.from({ length: 4 }, () => new AbortController())
  const started: number[] = []
  let running = 0
  let peak = 0
  const requests = gates.map((gate, i) => queue(async () => {
    started.push(i)
    running++
    peak = Math.max(peak, running)
    await gate.promise
    running--
    return i
  }, controllers[i].signal))
  const cancelled = assert.rejects(requests[2], { name: "AbortError" })
  await flush()
  assert.deepEqual(started, [0, 1])
  controllers[2].abort()
  await cancelled
  gates[0].resolve()
  await requests[0]
  await flush()
  assert.deepEqual(started, [0, 1, 3])
  gates[1].resolve()
  gates[3].resolve()
  assert.deepEqual(await Promise.all([requests[1], requests[3]]), [1, 3])
  assert.equal(peak, 2)
}

// 正在飞行的请求被取消后，释放名额让后面的详情继续读取。
{
  const queue = createHistoryQueue(1)
  const controller = new AbortController()
  const first = queue(() => new Promise<void>((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true })
  }), controller.signal)
  const aborted = assert.rejects(first, { name: "AbortError" })
  const next = queue(async () => "next", new AbortController().signal)
  await flush()
  controller.abort()
  await aborted
  assert.equal(await next, "next")
}

// 同一帧卸载（拿到名额后、真正发出前取消）也不能发请求或锁死队列。
{
  const queue = createHistoryQueue(1)
  const controller = new AbortController()
  let called = false
  const request = queue(async () => { called = true }, controller.signal)
  const aborted = assert.rejects(request, { name: "AbortError" })
  controller.abort()
  await aborted
  assert.equal(called, false)
  assert.equal(await queue(async () => 42, new AbortController().signal), 42)
}

console.log("历史数据：时间命中、缩放保持、缺桶显示断点、最新超时、陈旧状态、并发与取消全部通过")
