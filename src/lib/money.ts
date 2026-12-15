import type { Node } from "@/lib/api"
// 相对路径（而不是 `@/lib/format`）：这个文件要能被 `node src/lib/money.test.ts`
// 直接跑（见 money.test.ts），而 Node 不认 tsconfig 里的 `@` 别名。
import { daysUntil } from "./format.ts"

/**
 * 概览卡片「预算版」那两块读数：月度预算、剩余价值。
 *
 * 两个数都来自 `/api/nodes` 里本来就有的 `price` / `currency` / `billing_cycle` /
 * `expires_in`；汇率由页面统一提供，计费周期与到期口径不受汇率更新影响。
 *
 * 口径：
 *   月度预算 = Σ 价格 × 汇率 ÷ 周期月数——把每个节点的账摊到一个月上再加起来
 *     （年付 $120 就是每月 $10；一个月按 30 天、一年按 365 天，两把尺子都写在 CYCLE 里）。
 *     hub 的自定义 `<n>m` 支持 1–1200 月；已有命名周期对应的月数沿用原天数，其他每月按 30 天。
 *     一次性买断（`once`）没有「每月」可言，不计入；价格没填（0/空）的不计。
 *   剩余价值 = Σ 价格 × 汇率 × (剩余天数 ÷ 周期天数)——已经付掉、还没用掉的那一段。
 *     剩余天数取 hub 算好的 `expires_in`（它按 hub 的日历算，在线节点还会顺延到期日），
 *     旧 hub 没有这个字段时才退回按 `expires_at` 自己数。
 *     无到期日（`expires_in` 与 `expires_at` 都没有）的机器没有「剩多少价值」可说，
 *     不计入；已经过期的按 0 计（不会出现负数）。
 *   没写周期（空串 / 不认识的取值，老数据或手填）按最常见的**月付**算——它读起来
 *   最接近「这台机器一个月花多少」，也不会让那个节点整台从合计里消失。
 */
const CYCLE: Record<string, { months: number; days: number }> = {
  monthly: { months: 1, days: 30 },
  quarterly: { months: 3, days: 90 },
  semiannual: { months: 6, days: 180 },
  yearly: { months: 12, days: 365 },
  biennial: { months: 24, days: 730 },
  triennial: { months: 36, days: 1095 },
  // 一次性买断：没有「每月」也没有「剩多少天」，两块都不计入。
  once: { months: 0, days: 0 },
}

function cycleOf(cycle: string): { months: number; days: number } {
  if (Object.hasOwn(CYCLE, cycle)) return CYCLE[cycle]
  const match = /^(\d+)m$/.exec(cycle)
  const months = match && match[0] === cycle ? Number(match[1]) : NaN
  // 与 hub 的有效范围一致；无效或旧数据仍按月付，不让节点从预算中消失。
  if (!Number.isInteger(months) || months < 1 || months > 1200) return CYCLE.monthly
  // `12m` 与 `yearly` 等别名必须使用同一把天数尺子，而不是退回 360 天。
  return Object.values(CYCLE).find((period) => period.months === months) ?? { months, days: months * 30 }
}

/** 实际周期是几「月份」。没写周期（老数据 / 手填）按月付——最常见的记法。 */
export function cycleMonthsOf(cycle: string): number {
  return cycleOf(cycle).months
}

/** 实际周期是几天。用户的「剩余天数」按这把尺子折。 */
export function cycleDaysOf(cycle: string): number {
  return cycleOf(cycle).days
}

/**
 * 固定汇率：1 单位该币种 = N 人民币。
 *
 * 历史参考表保留纯函数的默认口径，供旧调用及回归使用。首页预算会传入自动更新、缓存或
 * 随主题打包的完整参考报价，不再依赖这里的 13 币种表。卡片的人民币折算仍为「≈」。
 * 原表日期为 `FX_DATE`，后补币种的日期与来源单独记录在 `FX_REFERENCES`。
 *
 * 取值：2026-09-30 的公开汇率参考价，四舍五入到四位小数。
 */
export const FX_DATE = "2026-09-30"

/** 新增币种的官方取价证据；其余币种保留原表与原日期。 */
const ECB_REFERENCE_SOURCE = "https://data-api.ecb.europa.eu/service/data/EXR/D.CNY+HUF+NOK.EUR.SP00.A?startPeriod=2026-10-09&endPeriod=2026-10-09&format=csvdata"
export const FX_REFERENCES: Record<string, { date: string; source: string }> = {
  HUF: { date: "2026-10-09", source: ECB_REFERENCE_SOURCE },
  NOK: { date: "2026-10-09", source: ECB_REFERENCE_SOURCE },
}

export const FX_CNY: Record<string, number> = {
  CNY: 1,
  USD: 6.7179,
  EUR: 7.6172,
  GBP: 8.883,
  JPY: 0.0427,
  HKD: 0.8562,
  TWD: 0.211,
  SGD: 5.2585,
  AUD: 4.6909,
  CAD: 4.7351,
  RUB: 0.0795,
  // ECB 2026-10-09：1 EUR = 7.4992 CNY = 365.08 HUF = 10.7155 NOK。
  // 用同日 EUR 交叉价，计算保留精度，只在提示显示时四舍五入。
  HUF: 7.4992 / 365.08,
  NOK: 7.4992 / 10.7155,
}

/** 无效、零或继承来的汇率都不能拿来折算，尤其不能把未知币种当作 0 元。 */
function rateOf(currency: string, rates: Record<string, number> = FX_CNY): number | undefined {
  const rate = Object.hasOwn(rates, currency) ? rates[currency] : undefined
  return typeof rate === "number" && Number.isFinite(rate) && rate > 0 ? rate : undefined
}

export function recurringCurrency(node: Node): string | null {
  if (!Number.isFinite(node.price) || node.price <= 0 || node.billing_cycle === "once") return null
  return (node.currency || "").trim().toUpperCase()
}

function monthlyAtRate(node: Node, fx: number): number {
  return (node.price * fx) / cycleMonthsOf(node.billing_cycle)
}

/** 单个完整计费周期的参考价。续费清单不使用已摊销或显示时取整的月费反推。 */
export function periodCostOf(node: Node, rates: Record<string, number>): number | null {
  const currency = recurringCurrency(node)
  const fx = currency === null ? undefined : rateOf(currency, rates)
  return fx === undefined ? null : node.price * fx
}

export function monthlyCostOf(node: Node, rates: Record<string, number>): number | null {
  const cost = periodCostOf(node, rates)
  return cost === null ? null : cost / cycleMonthsOf(node.billing_cycle)
}

export type Budget = {
  /** 折成人民币的每月合计；一台可计的都没有时 null（卡片显示「—」而不是 ¥0.00）。 */
  monthly: number | null
  /** 折成人民币的剩余价值合计；同上。 */
  remaining: number | null
  /** 计入月度预算的机器数。 */
  monthlyCount: number
  /** 计入剩余价值的机器数（剩余天数 > 0 的）。 */
  remainingCount: number
  /** 真的折进去过的币种，按字母序（用来在提示里只列该报的那几条汇率）。 */
  used: string[]
  /** 填了价格、但汇率表里没有的那种币种（那台机器因此没计入，提示里会说明）。 */
  skipped: string[]
}

export function budgetOf(nodes: Node[], rates: Record<string, number> = FX_CNY): Budget {
  let monthly = 0
  let remaining = 0
  let monthlyCount = 0
  let remainingCount = 0
  const used = new Set<string>()
  const skipped = new Set<string>()

  for (const node of nodes) {
    // 没填价格（0 / 空）＝这台不计账，不是「花 0 元」。
    const currency = recurringCurrency(node)
    if (currency === null) continue
    const fx = rateOf(currency, rates)
    if (fx === undefined) {
      skipped.add(currency || "（空）")
      continue
    }
    used.add(currency)
    const days = cycleDaysOf(node.billing_cycle)
    monthly += monthlyAtRate(node, fx)
    monthlyCount++
    if (days <= 0) continue
    // `expires_in` 是数字（含 0、负数）就用它；null / 缺字段才按 `expires_at` 自己数。
    const left = typeof node.expires_in === "number" ? node.expires_in : daysUntil(node.expires_at)
    if (typeof left === "number" && left > 0) {
      // 剩余天数超过一个周期（顺延、或站长填了个很远的日期）时按整期封顶：
      // 剩余价值不可能比这台机器买价还贵。
      remaining += node.price * fx * (Math.min(left, days) / days)
      remainingCount++
    }
  }

  return {
    monthly: monthlyCount ? monthly : null,
    remaining: remainingCount ? remaining : null,
    monthlyCount,
    remainingCount,
    used: [...used].sort(),
    skipped: [...skipped].sort(),
  }
}

/**
 * 人民币金额。三位一节的逗号是必要的：这是合计，几千块的时候没有分隔符要一位位去数。
 * 两位小数与卡片上单机的「价格」一致（`money()`）。
 */
export function cny(amount: number): string {
  return `¥${amount.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

/** 提示里那句汇率说明。只列真的用到的币种（人民币自身不必写「1 CNY = ¥1」）。 */
export type RateReference = {
  rates: Record<string, number>
  date: string
  /** 管理员的自定义汇率独立标记，不能冒用自动报价的日期。 */
  custom?: Record<string, number>
  label: string
}

export function fxNote(used: string[], skipped: string[] = [], reference?: RateReference): string {
  const table = reference?.rates ?? FX_CNY
  const dates = new Map<string, string[]>()
  const missing = new Set(skipped)
  for (const code of new Set(used.map((currency) => currency.trim().toUpperCase()))) {
    const rate = rateOf(code, table)
    if (rate === undefined) {
      missing.add(code || "（空）")
      continue
    }
    if (code === "CNY") continue
    const date = reference
      ? reference.custom && Object.hasOwn(reference.custom, code) ? "自定义" : reference.date
      : Object.hasOwn(FX_REFERENCES, code) ? FX_REFERENCES[code].date : FX_DATE
    const group = dates.get(date) ?? []
    group.push(`1 ${code} = ¥${trimRate(rate)}`)
    dates.set(date, group)
  }
  const rates = [...dates].map(([date, group]) => `${group.join("，")}，${date}`)
  const label = reference?.label ?? "按固定汇率折算"
  const head = rates.length ? `${label}（${rates.join("；")}）` : `${label}成人民币`
  const miss = missing.size ? `；${[...missing].sort().join("、")} 没有汇率，未计入` : ""
  return head + miss
}

/** 任意三字母币种可人工补价；1 单位该币种 = N 人民币。格式不明的行直接拒绝。 */
export function parseRateOverrides(text: string): { rates: Record<string, number>; invalid: number } {
  const rates: Record<string, number> = Object.create(null)
  // 拒绝整项，避免截到行中间后把 USD=7.1234 误读为 USD=7。
  if (text.length > 16_384) return { rates, invalid: 1 }
  let invalid = 0
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith("#")) continue
    const match = /^([A-Za-z]{3})\s*=\s*((?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?)$/.exec(line)
    const code = match?.[1].toUpperCase()
    const value = match ? Number(match[2]) : NaN
    if (!code || !Number.isFinite(value) || value < 1e-12 || value > 1e12 || (code === "CNY" && value !== 1)) {
      invalid++
      continue
    }
    rates[code] = value
  }
  return { rates, invalid }
}

/** 最多八位小数，避免小币值交叉汇率过早取整；原表去掉尾零后仍显示原值。 */
function trimRate(rate: number): string {
  if (rate > 0 && rate < 1e-8) return rate.toPrecision(8)
  return rate.toFixed(8).replace(/\.?0+$/, "")
}
