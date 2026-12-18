import { csvCell } from "./csv.ts"
import type { HistoryData } from "./history.ts"

type Window = [number, number]

/** 图表范围使用毫秒，导出保留 Hub 的秒级时间戳。只挑选历史字段，不序列化整个节点。 */
export function historySlice(data: HistoryData, latency: boolean, [start, end]: Window, hidden: number[]) {
  const inside = (p: { ts: number }) => p.ts * 1000 >= start && p.ts * 1000 <= end
  if (!latency) return { series: "metrics" as const, rows: data.metrics.filter(inside) }
  const excluded = new Set(hidden)
  const rows = data.ping.filter(p => inside(p) && !excluded.has(p.task_id))
    .sort((a, b) => a.ts - b.ts || a.task_id - b.task_id)
  return { series: "ping" as const, rows }
}

type Slice = ReturnType<typeof historySlice>
type Source = { id: number; name: string; data: HistoryData }

export function historyFile({ id, name, data }: Source, slice: Slice, format: "csv" | "json") {
  const probe = (task: number) => data.probes[task] ?? "探测 " + task
  if (format === "json") {
    const series = slice.series === "ping"
      ? { probes: Object.fromEntries([...new Set(slice.rows.map(p => p.task_id))].map(task => [task, probe(task)])), ping: slice.rows }
      : { metrics: slice.rows }
    return JSON.stringify({ node: { id, name }, step: data.step ?? null, ...series }, null, 2)
  }
  const header = ["节点 ID", "节点", "时间 (UTC)", "Unix 时间戳 (s)", "采样间隔 (s)"]
  const lines = [header.concat(slice.series === "ping"
    ? ["任务 ID", "线路", "状态", "延迟 (ms)", "下界 (ms)", "上界 (ms)", "丢包率 (%)"]
    : ["CPU (%)", "内存 (B)", "Swap (B)", "下行 (B/s)", "上行 (B/s)", "硬盘 (B)", "TCP", "UDP", "进程数"]).join(",")]
  for (const p of slice.rows) {
    const values = "task_id" in p
      ? [p.task_id, probe(p.task_id), p.latency === null ? "无响应" : "有响应", p.latency, p.band?.[0], p.band?.[1], p.loss]
      : [p.cpu, p.mem_used, p.swap_used, p.net_rx, p.net_tx, p.disk_used, p.tcp, p.udp, p.procs]
    lines.push([id, name, new Date(p.ts * 1000).toISOString(), p.ts, data.step, ...values].map(v => csvCell(v ?? null)).join(","))
  }
  return "\uFEFF" + lines.join("\r\n")
}
