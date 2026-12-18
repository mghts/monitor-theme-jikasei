import { ISSUE_THRESHOLD } from "./node-issues.ts"
import { axisTop } from "./format.ts"

const EXTRA_METRICS = ["swap_used", "tcp", "udp", "procs"] as const
type ExtraMetric = typeof EXTRA_METRICS[number]

export type MetricPoint = {
  ts: number
  cpu: number | null
  mem_used: number | null
  disk_used: number | null
  net_rx: number | null
  net_tx: number | null
} & Partial<Record<ExtraMetric, number | null>>

/** 1.4.1 才返回这些历史字段；缺测不等于零，合法零值也表明 Hub 提供了该序列。 */
export function resourceHistory(points: readonly MetricPoint[]) {
  const available = { swap_used: false, tcp: false, udp: false, procs: false }
  const peaks = { swap_used: 0, tcp: 0, udp: 0, procs: 0 }
  const rows = points.map((point) => {
    const row = { ...point, ts: point.ts * 1_000 }
    for (const key of EXTRA_METRICS) {
      const value = point[key]
      row[key] = typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null
      if (row[key] !== null) {
        available[key] = true
        peaks[key] = Math.max(peaks[key], row[key])
      }
    }
    return row
  })
  return { rows, available, peaks }
}

/** axisTop 的十进制步长允许 1.5，计数轴的四等分刻度则必须都是整数。 */
export function countAxisTop(peak: number): number {
  return Math.ceil(axisTop(peak, 4) / 4) * 4
}

export type ResourceKey = "cpu" | "mem_used" | "disk_used"
type Incident = { start: number; end: number; peak: number; peakTime: number; count: number }

/** 使用详情图已排序的毫秒时间戳。只合并采样间隔已知、相邻且均达到阈值的读数。 */
export function resourceIncidents(rows: readonly MetricPoint[], key: ResourceKey, capacity: number,
  start: number, end: number, step?: number) {
  const events: Incident[] = []
  let current: Incident | undefined
  let valid = 0
  for (const row of rows) {
    const { ts } = row
    if (ts < start || ts > end) continue
    const used = row[key]
    const percent = used == null || !Number.isFinite(capacity) || capacity <= 0 ? NaN : used / capacity * 100
    if (Number.isFinite(percent) && percent >= 0) valid++
    if (!Number.isFinite(percent) || percent < ISSUE_THRESHOLD) {
      current = undefined
      continue
    }
    if (!current || !step || ts - current.end > step) {
      current = { start: ts, end: ts, peak: percent, peakTime: ts, count: 1 }
      events.push(current)
    } else {
      current.end = ts
      current.count++
      if (percent > current.peak) {
        current.peak = percent
        current.peakTime = ts
      }
    }
  }
  return { events, valid }
}
