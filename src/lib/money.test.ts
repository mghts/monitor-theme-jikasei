// 概览卡片「预算版」两个数的口径：折算、封顶、哪些机器不计入。
// 跑法同另外几个：`npm test`（Node 自己剥类型，不需要 runner）。
// 没有任何东西 import 它，所以不进 bundle。
import { budgetOf, cny, cycleDaysOf, cycleMonthsOf, fxNote, parseRateOverrides, FX_CNY, FX_REFERENCES } from "./money.ts"
import { localDay, matchesRenewal, pendingTotal, renewalCsv, renewalMonth, renewalRows } from "./renewals.ts"
import type { Node } from "./api.ts"

let failed = 0
function eq(got: unknown, want: unknown, what: string) {
  const [a, b] = [JSON.stringify(got), JSON.stringify(want)]
  if (a !== b) {
    failed++
    console.error(`✗ ${what}\n    得到 ${a}\n    期望 ${b}`)
  }
}

/** 两位小数比一比：避免浮点尾差（0.1+0.2 那类）把断言变成噪音。 */
const round = (n: number | null) => (n === null ? null : Math.round(n * 100) / 100)

function node(over: Partial<Node> = {}): Node {
  return {
    id: 1, name: "节点1", sort: 1, public: true, online: true, country: "", group: "",
    last_seen: 0, metrics: null, os: "", kernel: "", arch: "", virt: "", cpu_name: "",
    cpu_cores: 0, mem_total: 0, swap_total: 0, disk_total: 0, agent_version: "",
    price: 0, currency: "CNY", billing_cycle: "monthly", expires_at: null, expires_in: null,
    traffic_limit: 0, traffic_mode: "sum", traffic_reset_day: 1, total_rx: 0, total_tx: 0,
    month_rx: 0, month_tx: 0, month_start: "", day_rx: 0, day_tx: 0,
    ...over,
  }
}

/* 周期 → 月数 / 天数：认识的按表，一次性是 0，没写/不认识按月付。 */
eq([cycleMonthsOf("monthly"), cycleMonthsOf("quarterly"), cycleMonthsOf("semiannual"), cycleMonthsOf("yearly"), cycleMonthsOf("biennial"), cycleMonthsOf("triennial")],
  [1, 3, 6, 12, 24, 36], "周期月数表")
eq([cycleDaysOf("monthly"), cycleDaysOf("quarterly"), cycleDaysOf("semiannual"), cycleDaysOf("yearly"), cycleDaysOf("biennial"), cycleDaysOf("triennial")],
  [30, 90, 180, 365, 730, 1095], "周期天数表")
eq([cycleMonthsOf("once"), cycleMonthsOf(""), cycleMonthsOf("weird")], [0, 1, 1], "一次性 = 0；没写或不认识按月付")
eq([cycleDaysOf("once"), cycleDaysOf(""), cycleDaysOf("weird")], [0, 30, 30], "同上（天数）")
const namedAliases = ["1m", "3m", "6m", "12m", "24m", "36m"]
eq(namedAliases.map(cycleMonthsOf), [1, 3, 6, 12, 24, 36], "标准月数别名沿用命名周期的月数")
eq(namedAliases.map(cycleDaysOf), [30, 90, 180, 365, 730, 1095], "标准月数别名沿用原天数，年付不能误作360天")
eq(["2m", "18m", "60m", "1199m", "1200m"].map((cycle) => [cycleMonthsOf(cycle), cycleDaysOf(cycle)]),
  [[2, 60], [18, 540], [60, 1800], [1199, 35970], [1200, 36000]], "其余自定义周期每月按30天，支持100年上限")
eq([cycleMonthsOf("0002m"), cycleDaysOf("0002m")], [2, 60], "整月数允许前导零，按其实际月数折算")
for (const cycle of ["0m", "1201m", "-2m", "+2m", "1.5m", "1e2m", "Infinitym", "999999999999999999999m", "2M", " 2m", "2m ", "2m\n", "m", "__proto__"]) {
  eq([cycleMonthsOf(cycle), cycleDaysOf(cycle)], [1, 30], `无效周期 ${cycle} 保留月付兜底`)
}

/* 空列表：两个数都是 null（卡片显示「—」），不是 ¥0.00。 */
eq(budgetOf([]), { monthly: null, remaining: null, monthlyCount: 0, remainingCount: 0, used: [], skipped: [] }, "空列表")

/* 月付人民币：月度预算就是价格本身；剩余价值按剩余天数折。 */
const monthly = budgetOf([node({ price: 8.79, currency: "CNY", billing_cycle: "monthly", expires_in: 25 })])
eq([round(monthly.monthly), round(monthly.remaining)], [8.79, 7.32], "月付 ¥8.79 / 剩 25 天 → 7.32")
eq([monthly.monthlyCount, monthly.remainingCount, monthly.used], [1, 1, ["CNY"]], "计数与用到的币种")

/* 年付摊到月：120 USD / 年 = 120 × 6.7179 ÷ 12；剩余价值按 365 天折。 */
const yearly = budgetOf([node({ price: 120, currency: "USD", billing_cycle: "yearly", expires_in: 100 })])
eq([round(yearly.monthly), round(yearly.remaining)], [round(120 * FX_CNY.USD / 12), round(120 * FX_CNY.USD * 100 / 365)],
  "年付 120 USD：月摊 + 剩 100 天")

/* 自定义周期不能误当月付：两月价120元、剩30天，两个数都应60元。 */
const twoMonths = budgetOf([node({ price: 120, billing_cycle: "2m", expires_in: 30 })])
eq([twoMonths.monthly, twoMonths.remaining, twoMonths.monthlyCount, twoMonths.remainingCount], [60, 60, 1, 1],
  "两月付120元剩30天：月摊与剩余均为60，而不是旧月付兜底的120")
const customFleet = [
  node({ id: 1, price: 600, currency: "USD", billing_cycle: "60m", expires_in: 900 }),
  node({ id: 2, price: 1200, billing_cycle: "1200m", expires_in: 18000 }),
  node({ id: 3, price: 180, billing_cycle: "18m", expires_in: 900 }),
]
const customFleetBefore = JSON.stringify(customFleet)
const longCycles = budgetOf(customFleet, { CNY: 1, USD: 7.5 })
eq([longCycles.monthly, longCycles.remaining, longCycles.monthlyCount, longCycles.remainingCount, longCycles.used],
  [86, 3030, 3, 3, ["CNY", "USD"]], "自定义长周期按实际月数摊销、折算与封顶，不把整期价计为月价")
eq(JSON.stringify(customFleet), customFleetBefore, "自定义周期统计不改写Hub节点字段")
for (const [named, alias] of [["monthly", "1m"], ["quarterly", "3m"], ["semiannual", "6m"], ["yearly", "12m"], ["biennial", "24m"], ["triennial", "36m"]]) {
  eq(budgetOf([node({ price: 360, billing_cycle: alias, expires_in: 180 })]),
    budgetOf([node({ price: 360, billing_cycle: named, expires_in: 180 })]), `预算中 ${alias} 与 ${named} 的两个金额及计数一致`)
}
const invalidCycle = budgetOf([node({ price: 120, billing_cycle: "1201m", expires_in: 15 })])
eq([invalidCycle.monthly, invalidCycle.remaining, invalidCycle.monthlyCount, invalidCycle.remainingCount], [120, 60, 1, 1],
  "超出Hub上限的周期仍按原月付兜底")

/* 混合币种：各自折成人民币后相加，`used` 按字母序（提示里要按这个顺序写汇率）。 */
const mixed = budgetOf([
  node({ id: 1, price: 12, currency: "USD", billing_cycle: "monthly", expires_in: 10 }),
  node({ id: 2, price: 12, currency: "EUR", billing_cycle: "monthly", expires_in: 10 }),
  node({ id: 3, price: 12, currency: "CNY", billing_cycle: "monthly", expires_in: 10 }),
])
eq(round(mixed.monthly), round(12 * (FX_CNY.USD + FX_CNY.EUR + FX_CNY.CNY)), "三种币种折成人民币后相加")
eq(mixed.used, ["CNY", "EUR", "USD"], "用到的币种按字母序")

/* 实际漏算的两类账单：600 HUF 月付剩18天、72 NOK 年付剩192天。 */
const huf = node({ id: 2, price: 600, currency: "HUF", billing_cycle: "monthly", expires_in: 18 })
const nok = node({ id: 20, price: 72, currency: "NOK", billing_cycle: "yearly", expires_in: 192 })
const hufBudget = budgetOf([huf])
const nokBudget = budgetOf([nok])
eq([round(hufBudget.monthly), round(hufBudget.remaining), hufBudget.monthlyCount, hufBudget.remainingCount, hufBudget.skipped], [12.32, 7.39, 1, 1, []], "HUF 月付按官方同日 EUR 交叉价计入两个金额")
eq([round(nokBudget.monthly), round(nokBudget.remaining), nokBudget.monthlyCount, nokBudget.remainingCount, nokBudget.skipped], [4.2, 26.51, 1, 1, []], "NOK 年付月摊与剩余价值按不同周期分别计算")
// 26台原本可折算 + 两台漏币种 + 一台未填价 = 29台，正确计账数为28而不是强行29。
const billingFleet = [
  ...Array.from({ length: 26 }, (_, i) => node({ id: 100 + i, price: 10, expires_in: 15 })),
  huf, nok, node({ id: 26, price: 0, currency: "USD", expires_in: null, expires_at: null }),
]
const billingBefore = JSON.stringify(billingFleet)
const billing = budgetOf(billingFleet)
eq([billingFleet.length, billing.monthlyCount, billing.remainingCount, billing.used, billing.skipped], [29, 28, 28, ["CNY", "HUF", "NOK"], []], "29台中正确统计28台，未填价节点仍正常排除")
eq([round(billing.monthly), round(billing.remaining)], [276.52, 163.9], "补币种后两个金额分别准确增加，不把年付当成月付")
eq(JSON.stringify(billingFleet), billingBefore, "折算不修改节点字段或顺序")
const normalized = budgetOf([{ ...huf, currency: " hUf \t" }, { ...nok, currency: "\nNoK " }])
eq([round(normalized.monthly), round(normalized.remaining), normalized.monthlyCount, normalized.used, normalized.skipped], [16.52, 33.9, 2, ["HUF", "NOK"], []], "币种空白和大小写不再导致有效账单漏算")
eq(budgetOf([huf, nok].map((n) => ({ ...n, online: false }))).monthlyCount, 2, "离线状态不影响已付账单统计")
eq([FX_REFERENCES.HUF.date, FX_REFERENCES.NOK.date], ["2026-10-09", "2026-10-09"], "补充币种准确记录独立官方取价日期")
eq([FX_REFERENCES.HUF.source, FX_REFERENCES.NOK.source].every((source) => source.startsWith("https://data-api.ecb.europa.eu/") && source.includes("startPeriod=2026-10-09&endPeriod=2026-10-09")), true, "补价来源可追溯到固定日期的 ECB 原始报价")
eq([FX_CNY.CNY, FX_CNY.USD, FX_CNY.EUR, FX_CNY.GBP, FX_CNY.JPY, FX_CNY.HKD, FX_CNY.TWD, FX_CNY.SGD, FX_CNY.AUD, FX_CNY.CAD, FX_CNY.RUB], [1, 6.7179, 7.6172, 8.883, 0.0427, 0.8562, 0.211, 5.2585, 4.6909, 4.7351, 0.0795], "修复仅补两个漏币种，原11种汇率保持不变")

/* 没写周期（老数据 / 手填）按月付算：这台不该整台从合计里消失。 */
const noCycle = budgetOf([node({ price: 10, currency: "USD", billing_cycle: "", expires_in: 15 })])
eq([round(noCycle.monthly), round(noCycle.remaining), noCycle.monthlyCount], [round(10 * FX_CNY.USD), round(10 * FX_CNY.USD * 15 / 30), 1],
  "没写周期按月付：月摊 = 价格本身")

/* 一次性买断：没有「每月」可言，两个数都不计入。 */
const once = budgetOf([node({ price: 300, currency: "CNY", billing_cycle: "once", expires_in: 200 })])
eq([once.monthly, once.remaining, once.monthlyCount], [null, null, 0], "一次性买断不计入")
const onceForeign = budgetOf([
  node({ price: 300, currency: "USD", billing_cycle: "once", expires_in: 200 }),
  node({ price: 100, currency: "XYZ", billing_cycle: "once", expires_in: 50 }),
])
eq([onceForeign.used, onceForeign.skipped], [[], []], "一次性外币不需要折算，也不误报缺少汇率")

/* 没填价格：不计账（不是花 0 元），两个数都因此是 null。 */
const free = budgetOf([node({ price: 0, currency: "USD", billing_cycle: "monthly", expires_in: 30 })])
eq([free.monthly, free.remaining, free.monthlyCount, free.remainingCount], [null, null, 0, 0], "价格没填的不计账")

/* 汇率表里没有的币种：跳过并在 skipped 里点名，不静默算成一个错数。 */
const unknown = budgetOf([
  node({ id: 1, price: 10, currency: "XYZ", billing_cycle: "monthly", expires_in: 10 }),
  node({ id: 2, price: 10, currency: "CNY", billing_cycle: "monthly", expires_in: 10 }),
])
eq([round(unknown.monthly), unknown.used, unknown.skipped, unknown.monthlyCount], [10, ["CNY"], ["XYZ"], 1], "没有汇率的币种被跳过并点名")
const noCurrency = budgetOf([node({ price: 10, currency: " \t ", expires_in: 10 })])
eq([noCurrency.monthly, noCurrency.remaining, noCurrency.skipped], [null, null, ["（空）"]], "空白币种没有汇率，金额显示未知而不是0")

/* 汇率源异常时拒绝零、负、非有限与继承值；其他有效账单仍正常计入。 */
const testRateBefore = Object.getOwnPropertyDescriptor(FX_CNY, "TST")
try {
  for (const rate of [0, -1, NaN, Infinity, -Infinity]) {
    FX_CNY.TST = rate
    const unavailable = budgetOf([node({ price: 100, currency: "TST", expires_in: 15 })])
    eq([unavailable.monthly, unavailable.remaining, unavailable.monthlyCount, unavailable.remainingCount, unavailable.used, unavailable.skipped], [null, null, 0, 0, [], ["TST"]], "失效汇率不能默认为零或污染合计")
    const partial = budgetOf([node({ price: 100, currency: "TST", expires_in: 15 }), node({ price: 10, currency: "CNY", expires_in: 15 })])
    eq([partial.monthly, partial.remaining, partial.monthlyCount, partial.remainingCount, partial.skipped], [10, 5, 1, 1, ["TST"]], "异常汇率只排除自身，不影响其他有效账单")
    eq(fxNote(["TST"]), "按固定汇率折算成人民币；TST 没有汇率，未计入", "失效汇率提示不写NaN/Infinity/零价")
  }
} finally {
  if (testRateBefore) Object.defineProperty(FX_CNY, "TST", testRateBefore)
  else delete FX_CNY.TST
}
const originalPrototype = Object.getPrototypeOf(FX_CNY)
try {
  Object.setPrototypeOf(FX_CNY, { AAA: 1 })
  const inherited = budgetOf([node({ price: 10, currency: "AAA", expires_in: 15 })])
  eq([inherited.monthly, inherited.remaining, inherited.skipped], [null, null, ["AAA"]], "币种必须在汇率表自身，不能读取继承值")
} finally {
  Object.setPrototypeOf(FX_CNY, originalPrototype)
}
const invalidPrices = budgetOf([NaN, Infinity, -Infinity, -1].map((price) => node({ price, expires_in: 15 })))
eq([invalidPrices.monthly, invalidPrices.remaining, invalidPrices.monthlyCount, invalidPrices.remainingCount], [null, null, 0, 0], "异常价格不进入金额或计账数")

/* 无到期日的机器：月度预算照算，剩余价值没有「剩多少」可说，不计入。 */
const eternal = budgetOf([
  node({ id: 1, price: 10, currency: "CNY", billing_cycle: "monthly", expires_in: null }),
  node({ id: 2, price: 20, currency: "CNY", billing_cycle: "monthly", expires_in: 30 }),
])
eq([round(eternal.monthly), round(eternal.remaining), eternal.remainingCount], [30, 20, 1], "无到期日只进月度预算")

/* 已过期：按 0 计（不出现负的剩余价值），也不写进机器数。 */
const expired = budgetOf([node({ price: 10, currency: "CNY", billing_cycle: "monthly", expires_in: -3 })])
eq([expired.monthly !== null, expired.remaining, expired.remainingCount], [true, null, 0], "已过期按 0 计")

/* 剩余天数超过一个周期（顺延 / 站长填了很远的日期）：封顶到整台价格。 */
const capped = budgetOf([node({ price: 100, currency: "CNY", billing_cycle: "yearly", expires_in: 500 })])
eq(round(capped.remaining), 100, "剩余天数超过周期时封顶为价格")

/* 旧 hub 没有 expires_in：退回按 expires_at 自己数（与卡片上的到期同一条路）。 */
// ★这个日期要按**本地**日历算（与 @/lib/money 里数天数的口径一致）。原来用 toISOString() 取的是
//   UTC 那天：本地 0–8 点之间它会比本地日期早一天，于是「剩 15 天」被数成 14 天——夹具自己的坑，
//   与运行时无关（每天凌晨必红，白天又自己变绿）。
const iso = (days: number) => {
  const d = new Date()
  d.setDate(d.getDate() + days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}
const legacy = budgetOf([{ ...node({ price: 30, currency: "CNY", billing_cycle: "monthly" }), expires_in: undefined, expires_at: iso(15) } as unknown as Node])
eq(round(legacy.remaining), 15, "旧 hub 按 expires_at 自己数（剩 15 天 → 一半）")

/* 金额与提示文案。 */
eq(cny(1234.5), "¥1,234.50", "人民币金额带千分位")
eq(cny(0), "¥0.00", "零也写两位小数")
eq(fxNote(["CNY"]), "按固定汇率折算成人民币", "只用人民币时不列汇率")
eq(fxNote(["CNY", "USD"]), `按固定汇率折算（1 USD = ¥${FX_CNY.USD}，2026-09-30）`, "列用到的汇率与取价日期")
eq(fxNote(["CNY"], ["XYZ"]), "按固定汇率折算成人民币；XYZ 没有汇率，未计入", "没有汇率的币种要点名")
eq(fxNote(["CNY", "HUF", "NOK"]), "按固定汇率折算（1 HUF = ¥0.02054125，1 NOK = ¥0.69984602，2026-10-09）", "补充币种保留八位小数并准确显示新取价日期")
eq(fxNote(["HUF", "NOK", "USD"]), "按固定汇率折算（1 HUF = ¥0.02054125，1 NOK = ¥0.69984602，2026-10-09；1 USD = ¥6.7179，2026-09-30）", "混合不同取价日时分别说明，不能统一假报日期")
eq(fxNote(["XYZ"]), "按固定汇率折算成人民币；XYZ 没有汇率，未计入", "提示单独收到未知币种时也不崩溃")

/* 网络报价作为参数注入：方向已经归一为1币=CNY，两个预算必须使用同一张表。 */
const latest = { CNY: 1, USD: 7.5, AED: 2 }
const latestBudget = budgetOf([
  node({ price: 10, currency: "USD", expires_in: 15 }),
  node({ price: 10, currency: "AED", expires_in: 30 }),
], latest)
eq([latestBudget.monthly, latestBudget.remaining, latestBudget.monthlyCount, latestBudget.remainingCount], [95, 57.5, 2, 2], "自动报价注入后两金额同步重算，并支持原表没有的AED")
eq(budgetOf([node({ price: 10, currency: "USD" })], { CNY: 1 }).skipped, ["USD"], "当前报价缺失时不能悄悄补入不同日期的旧USD价格")
const overrides = parseRateOverrides("# 1币=人民币\n usd = 7.1\nNOK=.7\nHUF=2e-2\nCNY=1\nXAD=5\nUSD=7.3")
eq({ ...overrides.rates }, { USD: 7.3, NOK: 0.7, HUF: 0.02, CNY: 1, XAD: 5 }, "自定义支持小数、科学计数、大小写与未公开计价单位，最后有效行优先")
eq(overrides.invalid, 0, "空行和注释不算无效配置")
const customBudget = budgetOf([node({ price: 10, currency: "USD", expires_in: 15 })], { ...latest, ...overrides.rates })
eq([customBudget.monthly, customBudget.remaining], [73, 36.5], "管理员自定义汇率优先于网络报价")
eq(fxNote(["AED", "USD"], [], { rates: { ...latest, ...overrides.rates }, custom: overrides.rates, date: "2026-10-10", label: "按参考汇率折算" }), "按参考汇率折算（1 AED = ¥2，2026-10-10；1 USD = ¥7.3，自定义）", "自动报价和人工值分别标日期，不冒用同日报价")
for (const invalid of ["USD=0", "USD=-1", "USD=Infinity", "USD=NaN", "USD=0x10", "USD=1e999", "USD=1e-999", "USD=1e13", "CNY=2", "__proto__=1", "BTC<script>=1", "US=1", "USD=7,1"]) {
  const parsed = parseRateOverrides(invalid)
  eq([Object.keys(parsed.rates).length, parsed.invalid], [0, 1], `拒绝无效自定义汇率 ${invalid}`)
}
const longOverride = "#" + "x".repeat(16376) + "\nUSD=7.1234"
eq([Object.keys(parseRateOverrides(longOverride).rates).length, parseRateOverrides(longOverride).invalid], [0, 1], "超长配置整项拒绝，不能截出错误的USD=7")
eq(Object.getPrototypeOf(overrides.rates), null, "自定义表不读取继承键")

// 待续费按单次整期价格估算。与月度预算和到期提醒共用口径，但本地处理状态只影响待办。
const renewalNodes = [
  node({ id: 1, expires_in: 0, price: 120, currency: "USD", billing_cycle: "yearly" }),
  node({ id: 2, expires_in: 7, price: 75, billing_cycle: "5m" }),
  node({ id: 3, expires_in: 30, price: 1, currency: "XYZ" }),
  node({ id: 4, expires_in: -1, price: 16 }),
  node({ id: 5, expires_in: 2, billing_cycle: "once", price: 89 }),
  node({ id: 6, expires_in: 3, price: 0 }),
  node({ id: 7, expires_in: 31, price: 20 }),
  node({ id: 8, expires_in: null, price: 11, name: '=SUM(2,3)', group: 'a"b' }),
]
const renewalRates = { CNY: 1, USD: 7 }
const renewals = renewalRows(renewalNodes, renewalRates, new Map(), new Date(2026, 11, 30))
eq(renewals.map(r => r.node.id), [4, 1, 6, 2, 3, 7, 5, 8], "按到期排序，买断和无到期日置底")
eq(renewals.map(r => r.monthly), [16, 70, null, 15, null, 20, null, 11], "月费与整期价格分开，缺汇率不补零")
eq(pendingTotal(renewals, "week"), { count: 3, omitted: 1, amount: 915 }, "今天和第七天按整期计入")
eq(pendingTotal(renewals, "month"), { count: 4, omitted: 2, amount: 915 }, "第 30 天含缺汇率，排除过期、无日期、买断和第 31 天")
eq(pendingTotal([renewals[2]], "week"), { count: 1, omitted: 1, amount: null }, "全部缺价不显示零元")
eq(renewals[3].date, "2027-01-06", "仅有天数时按本地日历跨年估算")
const processed = new Map([[2, "2027-01-06"]])
const nextDay = renewalRows([node({id: 2, expires_in: 6}), node({id: 9, expires_in: 6})], renewalRates, processed, new Date(2026, 11, 31))
eq(nextDay.map(r => matchesRenewal(r, "week")), [false, true], "同一到期日跨日保留处理状态，同名节点互不影响")
eq(renewalRows([node({id: 2, expires_at: "2027-02-06", expires_in: 37})], renewalRates, processed)[0].done, false, "换期后自动恢复未处理")
const jan = renewalMonth(renewals, "2027-01")
eq([jan.previous, jan.next, jan.offset, jan.dates.length], ["2026-12", "2027-02", 4, 31], "一月周一开头，正确跨年")
eq(jan.entries.map(row => row.node.id), [6, 2, 3, 7], "自然月包含第 31 天，排除无期、买断和其他月")
eq(pendingTotal(jan.entries, "calendar"), { count: 4, omitted: 2, amount: 95 }, "选月整期估算独立于滚动的 30 天窗口")
eq(pendingTotal(renewalMonth(renewals, "2026-12").entries, "calendar"), { count: 1, omitted: 0, amount: 840 }, "保留过期记录但不计为待续费")
const leap = renewalMonth([], "2028-02")
eq([leap.offset, leap.dates.at(-1), leap.next], [1, "2028-02-29", "2028-03"], "闰年二月")
eq(localDay(new Date(2027, 0, 1, 0, 1)), "2027-01-01", "使用浏览器本地日期")
const sameDay = renewalMonth(nextDay, "2027-01").byDate.get("2027-01-06") ?? []
eq(sameDay.map(r => r.node.id), [2, 9], "同一天保留多台节点与已处理记录")
eq(pendingTotal(sameDay, "calendar"), { count: 1, omitted: 1, amount: null }, "已处理不计，缺价不补零")
const exported = renewalCsv(renewals)
eq(exported.includes(String.raw`"'=SUM(2,3)","a""b"`), true, "导出时文本防公式并转义双引号")

if (failed) {
  console.error(`\n${failed} 处不符`)
  process.exit(1)
}
console.log("预算两个数的口径：全部通过")
