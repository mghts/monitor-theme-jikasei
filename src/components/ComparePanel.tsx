import { useState, type ReactNode } from "react"
import { Country } from "@/components/NodeCard"
import { CompareHistory } from "@/components/CompareHistory"
import { Button } from "@/components/ui/button"
import type { Node } from "@/lib/api"
import { bytes, cpuName, CYCLES, machineType, money, monthUsage, osName, percent, rate } from "@/lib/format"
import { cycleMonthsOf, monthlyCostOf, recurringCurrency } from "@/lib/money"
import { expiryDaysOf } from "@/lib/summary"
import { useBillingRates } from "@/lib/use-exchange-rates"

function usage(value: number | null) {
  if (value === null) return "—"
  return (
    <div className="flex items-center gap-2">
      <span className="w-12 shrink-0">{value.toFixed(1)}%</span>
      <span className="h-1 w-20 overflow-hidden rounded-full bg-muted">
        <span className="usage-fill block h-full rounded-full bg-foreground/60" style={{ width: Math.min(100, value) + "%" }} />
      </span>
    </div>
  )
}

function expiry(node: Node) {
  const days = expiryDaysOf(node)
  if (days === null) return "—"
  if (days < 0) return <span className="text-destructive">已过期 {Math.abs(days)} 天</span>
  return days === 0 ? "今天到期" : `剩余 ${days} 天`
}

function CompareTable({ nodes, overrides }: { nodes: Node[]; overrides?: string }) {
  const { rates } = useBillingRates(nodes, overrides ?? "", overrides !== undefined)
  // 离线节点仍可核对配置与账期，忽略快照中残留的实时读数。
  type Row = [string, (node: Node, metrics: Node["metrics"]) => ReactNode]
  const groups: Row[][] = [
    [
      ["CPU 占用", (_, m) => usage(m?.cpu ?? null)],
      ["内存占用", (_, m) => usage(m && m.mem_total > 0 ? percent(m.mem_used, m.mem_total) : null)],
      ["硬盘占用", (_, m) => usage(m && m.disk_total > 0 ? percent(m.disk_used, m.disk_total) : null)],
      ["下行速率", (_, m) => m ? rate(m.net_rx) : "—"],
      ["上行速率", (_, m) => m ? rate(m.net_tx) : "—"],
      ["周期流量", (n) => n.missingUsage ? "—" : `${bytes(monthUsage(n))} / ${n.traffic_limit ? bytes(n.traffic_limit) : "∞"}`],
    ],
    [
      ["处理器", (n) => cpuName(n.cpu_name) || "—"],
      ["核心数", (n) => n.cpu_cores ? n.cpu_cores + " 核" : "—"],
      ["内存", (n, m) => (m?.mem_total || n.mem_total) ? bytes(m?.mem_total || n.mem_total) : "—"],
      ["硬盘", (n, m) => (m?.disk_total || n.disk_total) ? bytes(m?.disk_total || n.disk_total) : "—"],
      ["系统", (n) => osName(n.os) || "—"],
      ["架构", (n) => [n.arch, machineType(n.virt)].filter(Boolean).join(" · ") || "—"],
    ],
    [
      ["周期价格", (n) => {
        if (!n.price) return "—"
        const cycle = Object.hasOwn(CYCLES, n.billing_cycle) ? CYCLES[n.billing_cycle] : `${cycleMonthsOf(n.billing_cycle)} 个月`
        const price = n.currency === "CNY" ? money(n.price, "CNY") : `${n.price.toFixed(2)} ${n.currency}`
        return <>{price} <span className="whitespace-nowrap">/ {cycle}</span></>
      }],
      ["月均费用", (n) => {
        const cost = monthlyCostOf(n, rates)
        const currency = recurringCurrency(n)
        if (cost === null) return currency === null ? "—" : "缺少汇率"
        return <span className="font-medium">{currency !== "CNY" && "≈"}{money(cost, "CNY")}</span>
      }],
      ["到期时间", expiry],
    ],
  ]
  return (
    <div data-compare-scroll="" className="min-h-0 overflow-auto overscroll-contain" tabIndex={0} role="region" aria-label="节点指标对照表">
      <table className="compare-table tnum" style={{ minWidth: `calc(var(--label-width) + ${nodes.length} * var(--node-width))` }}>
        <thead>
          <tr>
            <th scope="col">指标</th>
            {nodes.map((node) => (
              <th key={node.id} scope="col" data-compare-column={node.id}>
                <div className="flex flex-col items-start gap-1 sm:flex-row sm:items-center sm:gap-2">
                  <Country node={node} />
                  <span className="line-clamp-2" title={node.name}>{node.name || "未命名"}</span>
                </div>
                <div className="mt-1 flex flex-wrap gap-x-2 text-xs font-normal text-muted-foreground">
                  <span className={node.online ? "text-[var(--globe-pin-online)]" : "text-[var(--globe-pin-offline)]"}>{node.online ? "在线" : "离线"}</span>
                  <span className="max-w-full truncate" title={node.group}>{node.group || "未分组"}</span>
                  <span>#{node.id}</span>
                </div>
              </th>
            ))}
          </tr>
        </thead>
        {groups.map((rows) => (
          <tbody key={rows[0][0]}>
            {rows.map(([label, render]) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                {nodes.map((node) => <td key={node.id}>{render(node, node.online ? node.metrics : null)}</td>)}
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  )
}

export default function ComparePanel({ nodes, overrides, historyDays }: {
  nodes: Node[]
  overrides?: string
  historyDays?: number
}) {
  const [history, setHistory] = useState(false)
  return (
    <>
      <div className="flex gap-1 border-b px-4 py-3 sm:px-6">
        <Button size="sm" aria-pressed={!history} variant={history ? "ghost" : "secondary"} onClick={() => setHistory(false)}>实时与配置</Button>
        <Button size="sm" aria-pressed={history} variant={history ? "secondary" : "ghost"} onClick={() => setHistory(true)}>历史趋势</Button>
        {!history && nodes.length > 2 && <span className="ml-auto self-center text-xs text-muted-foreground min-[560px]:hidden">左右滑动</span>}
      </div>
      {history ? <CompareHistory nodes={nodes} historyDays={historyDays} /> : <CompareTable nodes={nodes} overrides={overrides} />}
    </>
  )
}
