import type { Node } from "./api.ts"
import { monthUsage } from "./format.ts"

export const ISSUE_THRESHOLD = 90
export const issueLabels = {
  all: "全部异常", offline: "离线", cpu: "CPU 占用", memory: "内存占用", disk: "硬盘占用", traffic: "本周期流量",
}
export type IssueFilter = keyof typeof issueLabels
type Issue = Exclude<IssueFilter, "all">

export function issueLabel(filter: IssueFilter) {
  return filter === "offline" || filter === "all" ? issueLabels[filter] : `${issueLabels[filter]} ≥ ${ISSUE_THRESHOLD}%`
}

// 只判断最新一份在线资源读数。周期流量独立于在线状态，超额时保留实际比例。
function reasonsFor(node: Node) {
  const reasons: { kind: Issue; text: string }[] = []
  function check(kind: Issue, name: string, used: number, total: number) {
    if (!(total > 0)) return
    const value = used / total * 100
    if (Number.isFinite(value) && value >= ISSUE_THRESHOLD) {
      reasons.push({ kind, text: `${name} ${value.toFixed(0)}%` })
    }
  }
  const m = node.metrics
  if (!node.online) reasons.push({ kind: "offline", text: "离线" })
  else if (m) {
    check("cpu", "CPU", m.cpu, 100)
    check("memory", "内存", m.mem_used, m.mem_total)
    check("disk", "硬盘", m.disk_used, m.disk_total)
  }
  if (!node.missingUsage) check("traffic", "流量", monthUsage(node), node.traffic_limit)
  return reasons
}

/** 每项计数基于选择异常类型之前的范围，多项命中也只算一台。 */
export function issueView(nodes: Node[], filter: IssueFilter | null) {
  const counts = { all: 0, offline: 0, cpu: 0, memory: 0, disk: 0, traffic: 0 }
  const reasons = new Map<number, string[]>()
  for (const node of nodes) {
    const hits = reasonsFor(node)
    if (!hits.length) continue
    counts.all++
    for (const hit of hits) counts[hit.kind]++
    if (filter && (filter === "all" || hits.some(hit => hit.kind === filter))) {
      reasons.set(node.id, hits.map(hit => hit.text))
    }
  }
  const shown = filter ? nodes.filter(node => reasons.has(node.id)) : nodes
  return { counts, reasons, shown }
}
