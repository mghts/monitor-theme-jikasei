import { useEffect, useMemo, useState } from "react"
import { RotateCw } from "lucide-react"

import { TimeChart, type ChartRow, type ChartSeries } from "@/components/Chart"
import { ChartTooltip } from "@/components/ChartTooltip"
import { Button } from "@/components/ui/button"
import { api, type Node } from "@/lib/api"
import { axisBytes, axisTop, bytes, rate } from "@/lib/format"
import { parseHistory, withHistorySlot, type HistoryData } from "@/lib/history"
import { rangesFor } from "@/lib/ranges"
import { latencyLineOptions } from "@/lib/site-settings"
import { useLatencyStyle } from "@/lib/theme-config"

const types = {
  cpu: "CPU 占用", mem_used: "内存用量", disk_used: "硬盘用量",
  net_rx: "下行速率", net_tx: "上行速率", ping: "网络延迟",
}
type Metric = keyof typeof types
const selectClass = "min-w-0 max-w-full rounded-md border bg-card px-2 py-1.5 text-sm"

export function CompareHistory({ nodes, historyDays }: { nodes: Node[]; historyDays?: number }) {
  const [metric, setMetric] = useState<Metric>("cpu")
  const [hours, setHours] = useState(24)
  const [revision, setRevision] = useState(0)
  const ids = nodes.map((node) => node.id).join(",")
  return (
    <div className="overflow-auto overscroll-contain p-4 sm:p-6">
      <div className="flex flex-wrap items-center gap-2">
        <select className={selectClass} aria-label="对比指标" value={metric} onChange={(e) => setMetric(e.target.value as Metric)}>
          {Object.entries(types).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <select className={selectClass} aria-label="对比范围" value={hours} onChange={(e) => setHours(Number(e.target.value))}>
          {rangesFor(historyDays).map((range) => <option key={range.hours} value={range.hours}>{range.label}</option>)}
        </select>
        <Button variant="ghost" size="icon-sm" aria-label="刷新对比曲线" title="刷新对比曲线" onClick={() => setRevision(revision + 1)}><RotateCw /></Button>
      </div>
      <HistoryChart key={`${ids}:${metric === "ping"}:${hours}:${revision}`} ids={ids} nodes={nodes} metric={metric} hours={hours} />
    </div>
  )
}

function HistoryChart({ ids, nodes, metric, hours }: { ids: string; nodes: Node[]; metric: Metric; hours: number }) {
  const [data, setData] = useState<(HistoryData | null)[]>()
  const [probe, setProbe] = useState<number>()
  const { style } = useLatencyStyle()
  const ping = metric === "ping"
  // 只有节点、时间窗口、序列类别或手动刷新会重新请求。实时快照更新不重置曲线。
  useEffect(() => {
    const controller = new AbortController()
    const series = ping ? "ping" : "metrics"
    const points = Math.round(Math.min(960, innerWidth) * (devicePixelRatio || 1))
    const { signal } = controller
    void Promise.all(ids.split(",").map((id) => withHistorySlot(async () => {
      const raw = await api<unknown>(`/nodes/${id}/metrics?hours=${hours}&points=${points}&series=${series}`, { signal })
      return parseHistory(raw, series)
    }, signal).catch(() => null))).then((result) => {
      if (!signal.aborted) setData(result)
    })
    return () => controller.abort()
  }, [ids, hours, ping])

  // 同名线路未必是同一个任务。只叠加 task_id 相同的样本，时间戳不取整、不插值。
  const probes = useMemo(() => {
    const options = new Map<number, { name: string; count: number }>()
    for (const history of data ?? []) {
      if (!history) continue
      for (const id of new Set(history.ping.map((point) => point.task_id))) {
        const name = history.probes[id] || `探测 ${id}`
        options.set(id, { name, count: (options.get(id)?.count ?? 0) + 1 })
      }
    }
    return [...options].sort((a, b) => b[1].count - a[1].count)
  }, [data])
  const task = probe ?? probes[0]?.[0]
  const { rows, peak, statuses } = useMemo(() => {
    const grouped = new Map<number, ChartRow>()
    let peak = 0
    const statuses = data?.map((history, i) => {
      if (!history) return "加载失败"
      let count = 0, valid = 0
      const add = (ts: number, value: number | null, loss?: number) => {
        const time = ts * 1000
        const row: ChartRow = grouped.get(time) ?? { ts: time }
        row[i] = value
        if (loss !== undefined) row["loss" + i] = loss
        grouped.set(time, row)
        count++
        if (value !== null) {
          valid++
          peak = Math.max(peak, value)
        }
      }
      if (metric === "ping") {
        for (const sample of history.ping) {
          if (sample.task_id === task) add(sample.ts, sample.latency, sample.loss)
        }
      } else {
        for (const sample of history.metrics) add(sample.ts, sample[metric])
      }
      return valid ? "" : count && metric === "ping" ? "无响应" : "暂无数据"
    })
    return { rows: [...grouped.values()].sort((a, b) => a.ts - b.ts), peak, statuses }
  }, [data, task, metric])

  if (!data || !statuses) return <p role="status" className="py-16 text-center text-sm text-muted-foreground">正在加载历史数据…</p>
  const series: ChartSeries[] = nodes.map((node, i) => ({
    key: String(i), color: `var(--chart-${i + 1})`,
    name: nodes.some((other) => other.id !== node.id && other.name === node.name) ? `${node.name} #${node.id}` : node.name || `#${node.id}`,
    sampleStep: (data[i]?.step ?? 0) * 1000,
  }))
  const speed = metric === "net_rx" || metric === "net_tx"
  const cpu = metric === "cpu"
  const format = ping ? (v: number) => v + " ms" : cpu ? (v: number) => v.toFixed(1) + "%" : speed ? rate : bytes
  const lines = latencyLineOptions(style)
  return (
    <>
      {ping && probes.length > 0 && (
        <select className={selectClass + " mt-2"} aria-label="对比线路" value={task} onChange={(e) => setProbe(Number(e.target.value))}>
          {probes.map(([id, item]) => <option key={id} value={id}>{item.name} · #{id} · {item.count} 台</option>)}
        </select>
      )}
      <ul className="my-5 flex flex-wrap gap-x-5 gap-y-2 text-xs">
        {series.map((line, i) => (
          <li key={line.key} className="flex min-w-0 items-center gap-2">
            <span className="h-0.5 w-4 shrink-0" style={{ background: line.color }} />
            <span className="[overflow-wrap:anywhere]">{line.name}</span>
            {statuses[i] && <span className="shrink-0 text-muted-foreground">{statuses[i]}</span>}
          </li>
        ))}
      </ul>
      {statuses.includes("加载失败") && <p role="alert" className="mb-3 text-xs text-muted-foreground">部分历史数据读取失败，可点击刷新重试。</p>}
      {rows.length > 0 && (
        <div className="h-64 text-muted-foreground sm:h-80">
          <TimeChart key={metric + ":" + task} rows={rows} series={series} hours={hours} label={types[metric] + "对比"}
            domain={ping ? "auto" : "zero"} top={cpu ? axisTop(peak, 4) : axisTop(peak, 1024, 1024)}
            unit={ping ? "ms" : cpu ? "%" : speed ? "/s" : ""} yFormat={cpu || ping ? undefined : axisBytes}
            connectGaps={ping && lines.connectGaps} smoothLines={ping && lines.smooth}
            renderTooltip={(row) => <ChartTooltip active label={row.ts} format={format}
              payload={series.map((line) => ({ ...line, dataKey: line.key, value: row[line.key] as number | null | undefined }))}
              keepEmpty={() => true} emptyText={(entry) => ping && entry.value === null ? "无响应" : "缺测"}
              trailing={(entry) => {
                const loss = row["loss" + entry.dataKey]
                return typeof loss === "number" && loss > 0 ? <span className="shrink-0">丢 {loss}%</span> : null
              }} />}
          />
        </div>
      )}
    </>
  )
}
