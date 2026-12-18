import { useMemo } from "react"
import { X } from "lucide-react"
import { Dialog } from "radix-ui"

import { Button } from "@/components/ui/button"
import { bytes, rate } from "@/lib/format"
import { rangeStats, type HistoryData } from "@/lib/history"
import type { MetricPoint } from "@/lib/resource-history"

const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 })
const resources: [Exclude<keyof MetricPoint, "ts">, string, string, (n: number) => string][] = [
  ["cpu", "CPU", "chart-1", n => n.toFixed(1) + "%"],
  ["mem_used", "内存", "chart-4", bytes],
  ["swap_used", "Swap", "chart-5", bytes],
  ["net_rx", "下行", "ok", rate],
  ["net_tx", "上行", "chart-2", rate],
  ["disk_used", "硬盘", "chart-3", bytes],
  ["tcp", "TCP", "chart-6", number.format],
  ["udp", "UDP", "chart-7", number.format],
  ["procs", "进程", "chart-8", number.format],
]
const columns = [["min", "最小值"], ["mean", "平均值"], ["p95", "P95"], ["max", "最大值"]] as const
type Props = { data: HistoryData; range: [number, number]; latency: boolean; hidden: number[] }

function summarize({ data, range, latency, hidden }: Props) {
  if (!latency) return resources
    .filter(([key]) => !["swap_used", "tcp", "udp", "procs"].includes(key) || data.metrics.some(row => row[key] != null))
    .map(([key, name, color, format]) => ({
      key, name, color, format, stats: rangeStats(data.metrics, range, row => row[key]),
    }))

  // 与图例共用任务顺序，隐藏线路不改变其他线路颜色。始终读取削峰前的延迟。
  const groups = new Map<number, HistoryData["ping"]>()
  for (const point of data.ping) {
    if (!groups.has(point.task_id)) groups.set(point.task_id, [])
    groups.get(point.task_id)!.push(point)
  }
  return [...groups].flatMap(([id, points], index) => hidden.includes(id) ? [] : [{
    key: String(id), name: data.probes[id] ?? "探测 " + id, color: "chart-" + (index % 9 + 1),
    format: (v: number) => number.format(v) + " ms", stats: rangeStats(points, range, p => p.latency),
  }])
}

export function RangeStats({ data, range, latency, hidden }: Props) {
  const rows = useMemo(() => summarize({ data, range, latency, hidden }), [data, range, latency, hidden])
  const time = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })
  return (
    <Dialog.Content data-range-stats="" className="compare-panel" style={{ maxWidth: 740 }}>
      <div className="flex shrink-0 items-center gap-3 border-b px-4 py-3 sm:px-6">
        <div className="mr-auto">
          <Dialog.Title className="text-base font-semibold sm:text-lg">区间统计</Dialog.Title>
          <Dialog.Description className="tnum mt-1 text-xs text-muted-foreground">{time.formatRange(...range)}</Dialog.Description>
        </div>
        <Dialog.Close asChild><Button variant="ghost" size="icon-sm" aria-label="关闭区间统计"><X /></Button></Dialog.Close>
      </div>
      <div className="min-h-0 overflow-y-auto overscroll-contain text-sm">
        <div className="sticky top-0 z-10 hidden grid-cols-6 border-b bg-card px-6 py-2 text-right text-xs text-muted-foreground sm:grid">
          <span className="col-span-2 text-left">{latency ? "网络延迟" : "资源指标"}</span>
          {columns.map(([key, label]) => <span key={key}>{label}</span>)}
        </div>
        {rows.map(({ key, name, color, format, stats }) => (
          <div key={key} data-stat-row={key} className="grid grid-cols-2 items-center gap-y-2 border-b px-4 py-3 last:border-0 sm:grid-cols-6 sm:px-6">
            <div className="col-span-2 flex items-center gap-2 sm:pr-3">
              <span className="h-0.5 w-4 shrink-0" style={{ background: "var(--" + color + ")" }} />
              <div className="min-w-0 max-sm:flex max-sm:flex-1 max-sm:flex-wrap max-sm:items-center max-sm:justify-between max-sm:gap-x-2">
                <div className="font-medium [overflow-wrap:anywhere]">{name}</div>
                <div className="tnum text-xs text-muted-foreground">{stats.count} 个有效点{stats.missing > 0 && (" · " + stats.missing + (latency ? " 个无响应点" : " 个缺测点"))}</div>
              </div>
            </div>
            {columns.map(([field, label]) => (
              <div key={field} className="tnum min-w-0 text-right max-sm:flex max-sm:flex-col max-sm:text-left">
                <span className="text-xs text-muted-foreground sm:sr-only">{label}</span>
                <span data-stat={field} className="tabular-nums [overflow-wrap:anywhere]">{stats[field] === null ? "—" : format(stats[field])}</span>
              </div>
            ))}
          </div>
        ))}
        {!rows.length && <p className="py-8 text-center text-muted-foreground">{latency ? "没有可统计的可见线路" : "该区间没有历史数据"}</p>}
      </div>
      <p className="shrink-0 border-t px-4 py-3 text-xs leading-relaxed text-muted-foreground sm:px-6">
        {latency ? "按可见线路的原始延迟统计，无响应不计入。" : "按有效历史读数等权统计，缺测不计入。"}P95 取从小到大排列后累计达到 95% 的读数。
      </p>
    </Dialog.Content>
  )
}
