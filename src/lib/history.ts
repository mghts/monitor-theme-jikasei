import type { MetricPoint } from "./resource-history.ts"

export type PingPoint = {
  task_id: number
  ts: number
  /** 整桶请求超时时为 null。 */
  latency: number | null
  band?: [number, number]
  loss?: number
}

export type HistoryData = {
  metrics: MetricPoint[]
  ping: PingPoint[]
  probes: Record<string, string>
  /** Hub 按整段请求数计算的丢包率，不能用各桶的百分比求平均。 */
  loss: Record<string, number>
  step?: number
}

function reading(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null
}

/** 只接收所请求的序列。过滤坏行，整份不可用时走原有的失败与重试流程。 */
export function parseHistory(raw: unknown, series: "metrics" | "ping"): HistoryData {
  const data = raw as Partial<HistoryData> | null
  const rows = data?.[series]
  if (!data || !Array.isArray(rows)) throw new Error("历史数据格式错误")
  const result: HistoryData = { metrics: [], ping: [], probes: {}, loss: {} }
  if (reading(data.step)) result.step = data.step
  for (const row of rows) {
    if (!row || reading(row.ts) === null || row.ts > 8.64e12) continue
    if (series === "metrics") {
      const m = row as MetricPoint
      result.metrics.push({
        ts: m.ts, cpu: reading(m.cpu), mem_used: reading(m.mem_used), disk_used: reading(m.disk_used),
        net_rx: reading(m.net_rx), net_tx: reading(m.net_tx),
        swap_used: reading(m.swap_used), tcp: reading(m.tcp), udp: reading(m.udp), procs: reading(m.procs),
      })
    } else {
      const { task_id, ts, latency, band, loss } = row as PingPoint
      if (!Number.isSafeInteger(task_id) || task_id < 0 || (latency !== null && reading(latency) === null)) continue
      const point: PingPoint = { task_id, ts, latency }
      if (loss !== undefined && reading(loss) !== null && loss <= 100) point.loss = loss
      if (latency !== null && Array.isArray(band) && band.length === 2 && reading(band[0]) !== null &&
          reading(band[1]) !== null && band[0] <= band[1]) point.band = band
      const name = data.probes?.[task_id]
      const totalLoss = reading(data.loss?.[task_id])
      if (typeof name === "string") result.probes[task_id] = name
      if (totalLoss !== null && totalLoss <= 100) result.loss[task_id] = totalLoss
      result.ping.push(point)
    }
  }
  if (rows.length && !result[series].length) throw new Error("历史数据没有有效采样")
  result.metrics.sort((a, b) => a.ts - b.ts)
  return result
}

/** 最近点按真实时间查找；rows 必须按 ts 升序，ts 与 target 使用同一单位。 */
export function nearestTimeIndex(rows: { ts: number }[], target: number): number {
  if (rows.length === 0) return -1
  let lo = 0
  let hi = rows.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (rows[mid].ts < target) lo = mid + 1
    else hi = mid
  }
  if (lo === 0) return 0
  return target - rows[lo - 1].ts <= rows[lo].ts - target ? lo - 1 : lo
}

/** 绘图区的横向比例 → 时间 → 最近点，离线缺口不会被当成等距采样。 */
export function timeIndexAtRatio(rows: { ts: number }[], ratio: number): number {
  if (rows.length === 0) return -1
  const first = rows[0].ts
  const last = rows[rows.length - 1].ts
  return nearestTimeIndex(rows, first + Math.min(1, Math.max(0, ratio)) * (last - first))
}

/** 详情按实际时间定位。已知桶宽时，缺口中央只显示时间线，不借用相邻桶的值。 */
export function linkedTime(rows: { ts: number }[], ratio: number, range: [number, number] | null, step?: number) {
  const start = range?.[0] ?? rows[0].ts
  const end = range?.[1] ?? rows[rows.length - 1].ts
  const ts = start + (end - start) * Math.min(1, Math.max(0, ratio))
  const closest = rows[nearestTimeIndex(rows, ts)].ts
  return closest < start || closest > end || (step && Math.abs(ts - closest) > step / 2) ? Math.round(ts) : closest
}

/** 用时间保留缩放；滚动窗口移出选区或只剩一个点时回到全图。 */
export function timeRangeIndices(rows: { ts: number }[], range: [number, number] | null): [number, number] | null {
  if (!range || rows.length < 2 || range[1] < rows[0].ts || range[0] > rows[rows.length - 1].ts) return null
  const from = nearestTimeIndex(rows, range[0])
  const to = nearestTimeIndex(rows, range[1])
  return from < to ? [from, to] : null
}

/** 仅按 Hub 给出的桶宽插入显示断点；ts 与 step 使用同一单位，不改写或补造采样。 */
export function withTimeGaps<T extends { ts: number }>(points: readonly T[], step?: number): Array<T | null> {
  if (typeof step !== "number" || !Number.isFinite(step) || step <= 0) return [...points]
  const display: Array<T | null> = []
  for (let i = 0; i < points.length; i++) {
    if (i > 0 && points[i].ts - points[i - 1].ts > step) display.push(null)
    display.push(points[i])
  }
  return display
}

/** 卡片是一小时 / 40 桶，最新桶可能落后约 90 秒；超过三分钟明确标记陈旧。 */
export const PING_STALE_MS = 180_000

export function latestPing<T extends { ts: number; latency: number | null }>(points: T[], now: number) {
  const sample = points.reduce<T | null>((last, point) => !last || point.ts > last.ts ? point : last, null)
  return { sample, stale: !sample || now - sample.ts * 1_000 > PING_STALE_MS }
}

/** 卡片与详情共用限流；排队中的取消不会占用名额，也不会迟到后再发请求。 */
export function createHistoryQueue(concurrency = 3) {
  let running = 0
  const waiting: Array<{ start: () => void }> = []
  const acquire = (signal: AbortSignal): Promise<() => void> => new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return }
    let released = false
    const release = () => {
      if (released) return
      released = true
      running--
      waiting.shift()?.start()
    }
    const ticket = {
      start: () => {
        signal.removeEventListener("abort", cancel)
        running++
        resolve(release)
      },
    }
    const cancel = () => {
      const at = waiting.indexOf(ticket)
      if (at !== -1) waiting.splice(at, 1)
      reject(signal.reason)
    }
    if (running < concurrency) ticket.start()
    else {
      waiting.push(ticket)
      signal.addEventListener("abort", cancel, { once: true })
    }
  })
  return async <T>(request: () => Promise<T>, signal: AbortSignal): Promise<T> => {
    const release = await acquire(signal)
    try {
      signal.throwIfAborted()
      return await request()
    } finally {
      release()
    }
  }
}

export const withHistorySlot = createHistoryQueue()

/** 选区两端均计入。历史时间戳为秒，图表范围为毫秒。P95 取升序第 ceil(0.95n) 个有效读数。 */
export function rangeStats<T extends { ts: number }>(points: readonly T[], [start, end]: [number, number], pick: (point: T) => number | null | undefined) {
  const values: number[] = []
  let missing = 0
  for (const point of points) {
    const time = point.ts * 1000
    if (time < start || time > end) continue
    const value = reading(pick(point))
    if (value === null) missing++
    else values.push(value)
  }
  values.sort((a, b) => a - b)
  const count = values.length
  return {
    count, missing,
    min: values[0] ?? null,
    mean: count ? values.reduce((sum, v) => sum + v, 0) / count : null,
    p95: values[Math.ceil(count * 0.95) - 1] ?? null,
    max: values[count - 1] ?? null,
  }
}

/** 按实际时间等分，右端点归入末格。输入范围为毫秒，PingPoint 为秒。 */
export function heatIndex(time: number, start: number, end: number, columns: number) {
  if (time < start || time > end) return -1
  return Math.min(columns - 1, Math.floor((time - start) * columns / Math.max(1, end - start)))
}

export function latencyCells(points: readonly PingPoint[], start: number, end: number, columns: number) {
  const cells = Array.from({ length: columns }, () => ({
    peak: null as number | null, time: null as number | null, count: 0, missed: 0, loss: 0,
  }))
  for (const { ts, latency, loss } of points) {
    const time = ts * 1000
    const cell = cells[heatIndex(time, start, end, columns)]
    if (!cell) continue
    cell.loss = Math.max(cell.loss, loss ?? 0)
    if (latency === null) {
      cell.missed++
      cell.time ??= time
    } else {
      cell.count++
      if (cell.peak === null || latency > cell.peak) {
        cell.peak = latency
        cell.time = time
      }
    }
  }
  return cells
}
