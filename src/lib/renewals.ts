import type { Node } from "./api.ts"
import { CYCLES, daysUntil } from "./format.ts"
import { cycleMonthsOf, periodCostOf } from "./money.ts"
import { expiryDaysOf } from "./summary.ts"

export const renewalLabels = {
  all: "全部", week: "7 天内", month: "30 天内", expired: "已过期", done: "已处理",
}
export type RenewalFilter = keyof typeof renewalLabels

// 有明确到期日时按 Hub 日期记本期。只有剩余天数时按本地日历估算，不能用每天变化的倒计时做键。
function dueDate(node: Node, days: number | null, now: Date) {
  if (days === null) return null
  if (node.expires_at && daysUntil(node.expires_at, now) !== null) return node.expires_at
  const date = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() + days))
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : null
}

export function renewalRows(nodes: Node[], rates: Record<string, number>, marks: ReadonlyMap<number, string>, now = new Date()) {
  return nodes.map(node => {
    const days = expiryDaysOf(node)
    const date = dueDate(node, days, now)
    const done = date !== null && marks.get(node.id) === date
    const period = periodCostOf(node, rates)
    const months = cycleMonthsOf(node.billing_cycle)
    const cycle = Object.hasOwn(CYCLES, node.billing_cycle) ? CYCLES[node.billing_cycle] : `${months} 个月`
    const currency = node.currency.trim().toUpperCase()
    const monthly = period === null ? null : period / months
    const renewal = days === null ? null : period
    const reason = !months ? "一次性" : !node.price ? "未填价格" : monthly === null ? "缺少汇率" : ""
    return { node, currency, cycle, monthly, renewal, reason, days, date, done }
  }).sort((a, b) => (a.days ?? Infinity) - (b.days ?? Infinity))
}

export type RenewalRow = ReturnType<typeof renewalRows>[number]

export function matchesRenewal(row: RenewalRow, filter: RenewalFilter) {
  if (filter === "all") return true
  if (filter === "done") return row.done
  if (row.done || row.days === null) return false
  if (filter === "expired") return row.days < 0
  return row.days >= 0 && row.days <= (filter === "week" ? 7 : 30)
}

/** 每台只计下一期的整笔金额，未定价也保留在台数中。 */
export function pendingTotal(rows: RenewalRow[], filter: "week" | "month") {
  const pending = rows.filter(row => matchesRenewal(row, filter))
  let amount = 0
  let omitted = 0
  for (const row of pending) {
    if (row.renewal === null) omitted++
    else amount += row.renewal
  }
  return { count: pending.length, omitted, amount: omitted && omitted === pending.length ? null : amount }
}

function csvCell(value: string | number | null) {
  if (value === null) return ""
  if (typeof value === "number") return String(value)
  // 节点名、分组和币种均为外部文本，阻止表格软件将它们解释为公式。
  const safe = /^\s*[=+@\-＝＋＠－]|^[\t\r\n]/u.test(value) ? "'" + value : value
  return '"' + safe.replaceAll('"', '""') + '"'
}

export function renewalCsv(rows: RenewalRow[]) {
  const fields = ["节点 ID", "节点", "分组", "周期", "原价", "币种", "月均费用 (CNY)", "下期估算 (CNY)", "到期日", "日期来源", "剩余天数", "本期处理", "备注"]
  const lines = rows.map(({ node, currency, cycle, monthly, renewal, date, days, done, reason }) => [
    node.id, node.name, node.group ?? "", cycle, node.price || null, currency,
    monthly?.toFixed(2) ?? null, renewal?.toFixed(2) ?? null, date,
    date ? date === node.expires_at ? "Hub" : "估算" : "", days, date ? done ? "已处理" : "未处理" : "", reason,
  ].map(csvCell).join(","))
  return "\uFEFF" + [fields.join(","), ...lines].join("\r\n")
}
