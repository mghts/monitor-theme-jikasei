import { useMemo, useRef, useState } from "react"
import { ChevronRight, X } from "lucide-react"
import { Dialog } from "radix-ui"

import { useDetailTimeline } from "@/components/DetailTimeline"
import { Button } from "@/components/ui/button"
import { ISSUE_THRESHOLD } from "@/lib/node-issues"
import { resourceIncidents, type MetricPoint, type ResourceKey } from "@/lib/resource-history"

const clock = { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false } as const
const minutesOnly = new Intl.DateTimeFormat("zh-CN", clock)
const withSeconds = new Intl.DateTimeFormat("zh-CN", { ...clock, second: "2-digit" })
function interval(start: number, end: number) {
  return (start % 60000 || end % 60000 ? withSeconds : minutesOnly).formatRange(start, end)
}

const metrics = [
  { key: "cpu", label: "CPU", color: "var(--chart-1)" },
  { key: "mem_used", label: "内存", color: "var(--chart-4)" },
  { key: "disk_used", label: "硬盘", color: "var(--chart-3)" },
] as const

function duration(ms: number) {
  if (!ms) return "单点"
  const seconds = ms / 1000
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor(seconds / 3600) % 24
  const minutes = Math.floor(seconds / 60) % 60
  return [days && days + " 天", hours && hours + " 小时", minutes && minutes + " 分钟",
    seconds % 60 && seconds % 60 + " 秒"].filter(Boolean).join(" ")
}

type Props = { rows: MetricPoint[]; step?: number; memory: number; disk: number }

export function IncidentTimeline({ rows, step, memory, disk }: Props) {
  const link = useDetailTimeline()
  const [filter, setFilter] = useState<ResourceKey | null>(null)
  const [limit, setLimit] = useState(50)
  const target = useRef<ResourceKey | null>(null)
  const start = link?.zoom?.[0] ?? rows[0].ts
  const end = link?.zoom?.[1] ?? rows[rows.length - 1].ts
  const span = Math.max(1, end - start)
  const lanes = useMemo(() => {
    const capacity = { cpu: 100, mem_used: memory, disk_used: disk }
    return metrics.map(metric => ({
      ...metric, ...resourceIncidents(rows, metric.key, capacity[metric.key], start, end, step),
    }))
  }, [rows, start, end, step, memory, disk])
  const visible = lanes.filter(lane => !filter || lane.key === filter)
  const events = visible.flatMap(({ key, color, label, events }) =>
    events.map(event => ({ ...event, key, color, label }))).sort((a, b) => b.end - a.end || b.start - a.start)

  return (
    <Dialog.Content data-incidents="" className="compare-panel" style={{ maxWidth: 660 }}
      onCloseAutoFocus={e => {
        if (!target.current) return
        const chart = document.querySelector<HTMLElement>(`[data-resource-chart="${target.current}"]`)
        if (!chart) return
        e.preventDefault()
        chart.focus({ preventScroll: true })
        chart.scrollIntoView({ block: "center" })
      }}>
      <div className="flex shrink-0 items-center gap-3 border-b px-4 py-3 sm:px-6">
        <div className="mr-auto">
          <Dialog.Title className="text-base font-semibold sm:text-lg">异常时间线</Dialog.Title>
          <Dialog.Description className="tnum mt-1 text-xs text-muted-foreground">
            {link?.zoom && "选区 · "}{interval(start, end)}
          </Dialog.Description>
        </div>
        <Dialog.Close asChild><Button variant="ghost" size="icon-sm" aria-label="关闭异常时间线"><X /></Button></Dialog.Close>
      </div>
      <div className="min-h-0 overflow-y-auto overscroll-contain">
        <div className="space-y-1 border-b px-3 py-3 sm:px-5">
          {lanes.map(({ key, label, color, valid, events }) => (
            <button key={key} type="button" data-incident-lane={key} aria-pressed={filter === key}
              onClick={() => { setFilter(filter === key ? null : key); setLimit(50) }}
              className="tnum flex w-full items-center gap-3 rounded-md px-1 py-2 text-xs hover:bg-muted/60 aria-pressed:bg-muted">
              <span className="w-9 text-left font-medium">{label}</span>
              <span className="relative h-2 flex-1 overflow-hidden rounded-sm bg-foreground/8">
                {events.map((item, index) => (
                  <span key={index} className="absolute inset-y-0 min-w-0.5 rounded-sm" style={{
                    background: color, left: `min(calc(100% - 2px), ${100 * (item.start - start) / span}%)`,
                    width: (item.end - item.start) / span * 100 + "%",
                  }} />
                ))}
              </span>
              <span className="min-w-11 text-right text-muted-foreground">{valid ? events.length + " 段" : "不可用"}</span>
            </button>
          ))}
        </div>
        <div className="flex items-center justify-between gap-2 px-4 pt-3 pb-1 text-xs text-muted-foreground sm:px-6">
          <span>{filter ? visible[0].label : "全部异常"} · {events.length} 段</span>
          {filter ? <button type="button" className="tap tap-y-6 hover:text-foreground" onClick={() => { setFilter(null); setLimit(50) }}>显示全部</button>
            : <span>点按指标筛选</span>}
        </div>
        <div key={filter} className="px-2 pb-2 sm:px-4">
          {events.slice(0, limit).map(({ key, label, color, start, end, count, peak, peakTime }, index) => (
            <Dialog.Close key={index} data-incident={key}
              className="group flex w-full items-center gap-2 rounded-md px-2 text-left hover:bg-muted/60 sm:gap-4"
              onClick={e => {
                target.current = key
                const touch = "pointerType" in e.nativeEvent && e.nativeEvent.pointerType === "touch"
                link?.point({ source: "incident", ts: peakTime, locked: true, touch })
              }}>
              <span className="relative flex w-3 shrink-0 items-center justify-center self-stretch">
                <span className="absolute inset-y-0 w-px bg-border group-first:top-1/2 group-last:bottom-1/2" />
                <span className="relative size-2 rounded-full ring-4 ring-card" style={{ background: color }} />
              </span>
              <span className="tnum min-w-0 flex-1 py-3">
                <span className="block text-sm font-medium">{label}{key === "cpu" ? " 占用" : "占用"}<span className="ml-2 text-xs font-normal text-muted-foreground">{duration(end - start)}</span></span>
                <span className="mt-1 block text-xs text-muted-foreground">{interval(start, end)}</span>
              </span>
              <span className="tnum text-right text-sm font-medium">{peak.toFixed(1)}%
                <span className="mt-1 block text-xs font-normal text-muted-foreground">峰值 · {count} 点</span>
              </span>
              <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
            </Dialog.Close>
          ))}
          {events.length > limit && <button type="button" className="w-full py-3 text-xs text-muted-foreground hover:text-foreground"
            onClick={() => setLimit(limit + 50)}>查看更多（剩余 {events.length - limit} 段）</button>}
          {!events.length && <p className="py-8 text-center text-sm text-muted-foreground">
            {visible.some(l => l.valid) ? "有效读数均未达到异常阈值" : "该时段没有可用读数"}
          </p>}
        </div>
      </div>
      <p className="shrink-0 border-t px-4 py-3 text-xs leading-relaxed text-muted-foreground sm:px-6">
        占用 ≥ {ISSUE_THRESHOLD}% 计入，内存和硬盘按当前容量折算。{step ? "时长按首末异常采样计算。" : "缺少采样间隔，逐点展示。"}点按记录定位峰值。
      </p>
    </Dialog.Content>
  )
}
