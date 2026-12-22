// 站点设置的取值与迁移：旧版本存过的值必须还能读出来。
// 跑法同另外几个：`npm test`（Node 自己剥类型，不需要 runner）。没有任何东西 import 它，不进 bundle。
//
// 重点在三处容易静默出错的迁移：
//   1. cardStyle：≤1.2.9 的 "detail" 现在叫 "latency"，1.9.0 起多了 "compact";
//   2. listTop：≤1.4.0 是两个布尔开关（showSummary / showGroupTabs），1.5.0 合成四选一；
//   3. farmUrl / showFarmEntry：1.25.0 起**连设置项一起删了**（顶栏入口改成自动探测本站
//      `/chicken/`），这里断的是「老键一律不再读、也不冒出多余字段」。
// 下面双向断「theme.json 声明了没 / DEFAULTS 兜底了没」——半截状态（字段删了、对话框还画着一格）
// 最难发现。备注不在这一层：它由 hub 按节点下发（公开备注给访客、私有备注只给管理员，见
// notes.test.ts），主题设置里那份「服务器备注」清单已删（试过一版又删掉），所以这里反过来断「它不许回来」。
// 读不出来的表现不是报错，而是「站长开着的那一项自己关了」。
import { readFileSync } from "node:fs"

import { CARD_STYLES, DEFAULTS, LATENCY_STYLES, cardStyleOf, cardStyleOrNull, hasGroupTabs, hasSummary, isBudgetLayout, latencyLineOptions, latencyStyleFromOptions, latencyStyleOf, listTopOf, normalizeConfig, readThemePreference, remarksOnCards, remarksOnDetail } from "./site-settings.ts"

let failed = 0
function eq(got: unknown, want: unknown, what: string) {
  const [a, b] = [JSON.stringify(got), JSON.stringify(want)]
  if (a !== b) {
    failed++
    console.error(`✗ ${what}\n    得到 ${a}\n    期望 ${b}`)
  }
}

eq(readThemePreference({ getItem: () => "dark" }), "dark", "有效明暗偏好保留")
eq(readThemePreference({ getItem: () => "light" }), "light", "亮色偏好保留")
eq(readThemePreference({ getItem: () => null }), null, "未保存偏好时跟随站点")
eq(readThemePreference({ getItem: () => "invalid" }), null, "无效偏好时跟随站点")
eq(readThemePreference({ getItem: () => { throw new DOMException("Storage denied", "SecurityError") } }), null, "存储访问拒绝不抛出异常")

// ── cardStyle：旧名迁移 ───────────────────────────────────────────────
eq(cardStyleOf("detail"), "latency", '旧值 "detail" 迁到 "latency"')
for (const v of ["classic", "latency", "detailed", "plain", "compact"]) eq(cardStyleOf(v), v, `cardStyle 保留 ${v}`)
eq(cardStyleOf("nope"), "detailed", "cardStyle 认不出的值回落 DEFAULTS.cardStyle（现为「详细」）")
eq(cardStyleOf(undefined), "detailed", "cardStyle 没存过回落 DEFAULTS.cardStyle（现为「详细」）")

// ── cardStyleOrNull：访客自己挑的那一档（认不出来是 null = 没挑过，不是回落默认）──
eq(CARD_STYLES, ["classic", "plain", "latency", "detailed", "compact"], "五档的顺序（顶栏菜单按它排）")
for (const v of CARD_STYLES) eq(cardStyleOrNull(v), v, `cardStyleOrNull 保留 ${v}`)
eq(cardStyleOrNull("detail"), "latency", "访客存过旧名 detail 也要迁到 latency")
// ★ 差别就在这一条：站点设置读坏了要退回一个能用的值（cardStyleOf → plain），
//   访客的偏好读坏了必须视为"没选过"（null），否则站长的默认档会被一个野值顶掉。
eq(cardStyleOrNull("nope"), null, "认不出的值 → null（跟着站长的设置走）")
eq(cardStyleOrNull(null), null, "没存过 → null")
eq(cardStyleOrNull(""), null, "空串 → null")
eq(cardStyleOrNull(3), null, "数字 → null（localStorage 里什么字符串都可能）")
eq(cardStyleOf(undefined), cardStyleOrNull(undefined) ?? DEFAULTS.cardStyle, "cardStyleOf 与 cardStyleOrNull 是同一套判据")
eq(CARD_STYLES.length, 5, "就是五种形态")
eq(DEFAULTS.cardStyle, "detailed", "默认档是「详细」")
eq(DEFAULTS.listTop, "bothBudget", "列表页顶部默认「两个都显示·概览卡片价值版」")
// ★「老站明确把两行都关掉」与「从没配过」必须是两种结果——否则改默认值会把老站的两行悄悄打开。
eq(listTopOf(undefined, { showSummary: false, showGroupTabs: false }), "none", "老配置：两个都关 ≠ 从没配过（仍是 none）")

// ── listTop：六选一本身就认 ───────────────────────────────────────────
const TOPS = ["none", "groups", "summary", "budget", "both", "bothBudget"] as const
for (const v of TOPS) eq(listTopOf(v), v, `listTop 保留 ${v}`)

// ── listTop：老的两个布尔开关按组合迁过来 ─────────────────────────────
eq(listTopOf(undefined, { showSummary: true, showGroupTabs: true }), "both", "老配置：两个都开 → both")
eq(listTopOf(undefined, { showSummary: true, showGroupTabs: false }), "summary", "老配置：只开概览 → summary")
eq(listTopOf(undefined, { showSummary: false, showGroupTabs: true }), "groups", "老配置：只开分组标签 → groups")
eq(listTopOf(undefined, { showSummary: false, showGroupTabs: false }), "none", "老配置：两个都关 → none")
eq(listTopOf(undefined, {}), "bothBudget", "没存过任何一项 → 跟随默认档（两个都显示·价值版）")
eq(listTopOf(undefined), "bothBudget", "连配置对象都没有 → 跟随默认档")
// 只存了其中一个（另一个键根本不存在）也要按「关」算，不能当成缺失而回落整个默认值。
eq(listTopOf(undefined, { showGroupTabs: true }), "groups", "只存了分组标签一个键 → groups")
// 不认识的 listTop（手改、别的版本）当没存过，继续按老开关迁，而不是直接掉回默认。
eq(listTopOf("weird", { showSummary: true }), "summary", "listTop 认不出时仍按老开关迁")

// ── 三个布尔是六选一的投影 ───────────────────────────────────────────
// 1.10.0 多出的 budget / bothBudget 只在「概览卡片长什么样」上有别：前两个布尔与 summary / both 一致。
eq(TOPS.map((t) => [t, hasSummary(t), hasGroupTabs(t), isBudgetLayout(t)]),
  [["none", false, false, false], ["groups", false, true, false], ["summary", true, false, false],
    ["budget", true, false, true], ["both", true, true, false], ["bothBudget", true, true, true]],
  "六档 → 三个布尔")

// ── normalizeConfig：逐项收窄 ────────────────────────────────────────
// 整对象比较按 key 排序，免得属性书写顺序不同被当成不一致。
const sorted = (o: unknown) => JSON.stringify(Object.fromEntries(Object.entries(o as Record<string, unknown>).sort()))
eq(sorted(normalizeConfig(null)), sorted(DEFAULTS), "什么都没存 → 全默认")
eq(sorted(normalizeConfig({})), sorted(DEFAULTS), "空对象 → 全默认")
for (const [key, fallback] of [["mapPanSeconds", 120], ["globeSpinSeconds", 48]] as const) {
  eq(normalizeConfig({})[key], fallback, `${key} 旧站保留原速度`)
  for (const value of [1, 37.5, 86400]) {
    eq(normalizeConfig({ [key]: value })[key], value, `${key} 支持边界与小数秒`)
  }
  for (const value of [null, "", "60", false, [60], {}, -1, 0, 0.99, 86401, NaN, Infinity]) {
    eq(normalizeConfig({ [key]: value })[key], fallback, `${key} 拒绝无效秒数 ${String(value)}`)
  }
}
const mixedPeriods = normalizeConfig({ mapPanSeconds: 150, globeSpinSeconds: 0 })
eq([mixedPeriods.mapPanSeconds, mixedPeriods.globeSpinSeconds], [150, 48], "一项无效不影响另一项")
eq(DEFAULTS.mapFlowCenterId, "", "旧配置默认不画地图流向")
eq(normalizeConfig({ mapFlowCenterId: "42" }).mapFlowMode, "manual", "旧站保留手动中心")
eq(normalizeConfig({ mapFlowMode: "auto", mapFlowCenterId: "42" }).mapFlowMode, "auto", "自动模式优先于旧手动 ID")
eq(normalizeConfig({ mapFlowMode: "off", mapFlowCenterId: "42" }).mapFlowMode, "off", "关闭模式忽略旧手动 ID")
eq(normalizeConfig({ mapFlowMode: "invalid" }).mapFlowMode, "manual", "无效模式回到默认")
eq(normalizeConfig({ mapFlowCenterId: " 0042 " }).mapFlowCenterId, "42", "中心节点按整数 ID 匹配")
for (const value of [0, 42, null, "", "-1", "0", "1.5", "1e2", "9007199254740992", "Frankfurt"]) {
  eq(normalizeConfig({ mapFlowCenterId: value }).mapFlowCenterId, "", "无效中心节点 ID 关闭流向")
}
eq(DEFAULTS.gruvboxOn, false, "Gruvbox 默认关闭，旧站保持原配色")
eq(normalizeConfig({ gruvboxOn: true, themeMode: "light" }).gruvboxOn, true, "亮色模式可启用 Gruvbox")
eq(normalizeConfig({ gruvboxOn: true, themeMode: "dark" }).gruvboxOn, true, "暗色模式可启用 Gruvbox")
eq(normalizeConfig({ gruvboxOn: false }).gruvboxOn, false, "显式关闭 Gruvbox")
for (const invalid of [undefined, null, "true", "false", 0, 1, [], {}]) {
  eq(normalizeConfig({ gruvboxOn: invalid }).gruvboxOn, false, `Gruvbox 非布尔值 ${JSON.stringify(invalid)} 不启用`)
}
// 站点图标 1.25.0 起由 hub 的面板设置管，主题侧不再有这个键 —— 老配置里留着也不该冒出多余字段。
eq(Object.keys(normalizeConfig({ siteIcon: "/x.png" })).includes("siteIcon"), false, "老配置里的 siteIcon 不再进主题配置")
// 顶栏入口（养鸡场）1.25.0 起没有设置项了：主题一律自动探测本站 `/chicken/`。
// 老配置里那几个键（farmUrl / showFarmEntry）**一律不再读**——面板上已经没有那一格，
// 页面要是还听它的，就成了「看不见的开关」（站长想关也关不掉）。与 siteIcon 同一条口径：
// 断「老键不再冒出多余字段」，而不是断它读到什么值。
for (const old of [{ farmUrl: "" }, { farmUrl: "off" }, { farmUrl: "/farm/" }, { showFarmEntry: false }, { showFarmEntry: true }]) {
  eq(Object.keys(normalizeConfig(old)).includes("farmUrl"), false, `老配置里的 ${Object.keys(old)[0]} 不再进主题配置`)
}
eq(Object.keys(DEFAULTS).includes("farmUrl"), false, "DEFAULTS 里也没有 farmUrl 了")
eq(normalizeConfig({ pingLines: "" }).pingLines, "", "延迟线路空串保留")
eq(normalizeConfig({ cardStyle: "detail" }).cardStyle, "latency", "normalizeConfig 也走 cardStyle 迁移")
eq(normalizeConfig({ showSummary: true }).listTop, "summary", "normalizeConfig 也走 listTop 迁移")
eq(normalizeConfig({ listTop: "both" }).listTop, "both", "新值优先")
eq(DEFAULTS.exchangeRates, "", "默认自动获取参考价，无需填写自定义汇率")
eq(normalizeConfig({ exchangeRates: "USD=7.1\nNOK=0.7" }).exchangeRates, "USD=7.1\nNOK=0.7", "站点自定义汇率完整保留")
for (const value of [null, 0, false, [], {}]) eq(normalizeConfig({ exchangeRates: value }).exchangeRates, "", "自定义汇率只接受文本")
const oversizedRates = "#" + "x".repeat(16376) + "\nUSD=7.1234"
eq(normalizeConfig({ exchangeRates: oversizedRates }).exchangeRates, oversizedRates, "配置不截到行中间，过长输入交由解析器拒绝")

// ── 延迟线形：四档互相独立，缺失或无效的老配置保留原断点折线 ─────────
eq(LATENCY_STYLES, ["broken", "connected", "smooth", "connectedSmooth"], "延迟曲线四档顺序")
eq(DEFAULTS.latencyStyle, "broken", "延迟曲线默认折线保留断点")
for (const style of LATENCY_STYLES) {
  eq(latencyStyleOf(style), style, `延迟线形保留 ${style}`)
  eq(normalizeConfig({ latencyStyle: style }).latencyStyle, style, `normalizeConfig 保留延迟线形 ${style}`)
  eq(latencyStyleFromOptions(latencyLineOptions(style)), style, `延迟线形 ${style} 的双向映射往返一致`)
}
eq(LATENCY_STYLES.map((style) => [style, latencyLineOptions(style)]), [
  ["broken", { connectGaps: false, smooth: false }],
  ["connected", { connectGaps: true, smooth: false }],
  ["smooth", { connectGaps: false, smooth: true }],
  ["connectedSmooth", { connectGaps: true, smooth: true }],
], "四档分别映射连接断点与平滑两个选项")
for (const invalid of [undefined, null, "", "invalid", "Connected", "connected-smooth", false, 0, {}, ["smooth"]]) {
  eq(latencyStyleOf(invalid), "broken", `延迟线形无效值 ${JSON.stringify(invalid)} 回落断点折线`)
  eq(normalizeConfig({ latencyStyle: invalid }).latencyStyle, "broken", `normalizeConfig 拒绝无效延迟线形 ${JSON.stringify(invalid)}`)
}
eq(normalizeConfig({ cardStyle: "detail", showSummary: true }).latencyStyle, "broken", "升级旧配置补上断点折线默认值")

// ── 护栏：设置项数别失控 ────────────────────────────────────────────
// Hub v1.11.0 的主题设置按行排布，字段较多时使用分组导航。
//
// ★ 2026-10-07 站长先要了「节点地球」与「主题模式」两项（7 个），随后**把「养鸡场入口」删掉**
//   （顶栏入口改成自动探测，不再需要设置项）→ 回到 **6 个**，面板也回到那套一页平铺的单列版式
//   （最好看的那一档）。1.29.0 用户明确新增「延迟曲线样式」→ **7 个**。
//   1.33.0 用户要求全球币种自动折算，新增「自定义汇率」作为无公开报价币种的补充 → **8 个**。
//   1.35.0 新增可选「Gruvbox 配色」→ **9 个**。
//   1.36.0 地图流向由站长指定中心节点 → **10 个**，仍使用现有分组。
//   1.45.0 新增地点更正与确认模式 → **12 个**，地图设置独立成节。
//   1.47.0 增加自动、手动和关闭流向的下拉菜单 → **13 个**。
//   1.75.0 增加 2D 平移与 3D 旋转的每圈秒数 → **15 个**。
//   后续增加仍需有对应用户需求，避免后台配置无关扩张。
const manifest = JSON.parse(readFileSync(new URL("../../theme.json", import.meta.url), "utf8"))
const fields = manifest.config.filter((f: { type: string }) => f.type !== "title")
eq(fields.length, 15, "15 个主题设置项")
eq(manifest.config.slice(0, 9).map((f: { key?: string; label: string }) => f.key ?? f.label),
  ["地图", "globeOn", "mapPanSeconds", "globeSpinSeconds", "mapFlowMode", "mapFlowCenterId", "mapNodeLocations", "mapConfirmedOnly", "列表"],
  "地图配置独立成节")
eq(normalizeConfig({ mapNodeLocations: "40|US|North Bergen|-74.01208|40.80427", mapConfirmedOnly: true }).mapConfirmedOnly, true,
  "确认模式保留站长显式设置")
eq(normalizeConfig({ mapNodeLocations: [], mapConfirmedOnly: "true" }).mapNodeLocations, "", "无效的更正类型回退空设置")
// 两边的 key 必须一一对上：面板按 theme.json 画表单，页面按 DEFAULTS 兜底。
const keys = fields.map((f: { key: string }) => f.key).sort()
eq(keys, Object.keys(DEFAULTS).sort(), "theme.json 的字段与 DEFAULTS 的键一致")
for (const key of ["mapPanSeconds", "globeSpinSeconds"] as const) {
  const field = fields.find((f: { key: string }) => f.key === key)
  eq([field?.type, field?.default, field?.min, field?.max], ["number", DEFAULTS[key], 1, 86400], `${key} 数值控件与前台约束一致`)
}
const flowField = fields.find((f: { key: string }) => f.key === "mapFlowCenterId")
const flowModeField = fields.find((f: { key: string }) => f.key === "mapFlowMode")
eq(flowModeField?.options?.map((option: { value: string }) => option.value), ["auto", "manual", "off"], "地图流向有三种模式")
eq(flowField?.type, "string", "中心节点 ID 使用单行输入框")
eq(flowField?.default, DEFAULTS.mapFlowCenterId, "旧站不启用流向示意")
const gruvboxField = fields.find((f: { key: string }) => f.key === "gruvboxOn")
eq(gruvboxField?.type, "boolean", "Gruvbox 在主题设置中使用独立开关")
eq(gruvboxField?.default, false, "后台 Gruvbox 开关默认关闭")
eq(fields.some((f: { key: string }) => f.key === "customCss"), false, "自定义 CSS 由 Hub 站点设置提供")
const css = "body {\n  font-size: 15px;\n}"
eq(normalizeConfig({ customCss: css }).customCss, css, "保存的 CSS 保留换行及内容")
eq(normalizeConfig({ customCss: [css] }).customCss, undefined, "无效的 CSS 字段忽略")
const latencyField = fields.find((f: { key: string }) => f.key === "latencyStyle")
eq(latencyField?.type, "select", "延迟曲线样式是单个下拉字段")
eq(latencyField?.default, DEFAULTS.latencyStyle, "延迟曲线 manifest 默认与页面一致")
eq(latencyField?.options?.map((option: { value: string }) => option.value), LATENCY_STYLES, "延迟曲线 manifest 四档取值与顺序一致")

// 「服务器备注」（serverNotes）：1.15.x 起、1.16.0 删过、1.17.0 请回来、1.18.0 删掉、1.19.0 试过又删掉
// ——备注只读 hub 后台按节点填的「公开备注」与「私有备注」（见 @/lib/notes）。两个方向都断：manifest
// 不许再声明、DEFAULTS 不许再有兜底值。只断一边会漏掉「字段删了、对话框还画着一格」这种半截状态。
eq(keys.includes("serverNotes"), false, "theme.json 里不再声明 serverNotes（服务器备注）")
eq(Object.keys(DEFAULTS).includes("serverNotes"), false, "DEFAULTS 里也没有 serverNotes 的兜底值")

// 「备注显示位置」（1.19.0 新增，用户拍板）：给「备注」那一节配一个真实设置项——说明才有地方挂
// （hub 只画「后面跟着字段」的标题）。三档取值 + 两个判据函数都要断，且**卡片侧 + 详情侧合起来
// 必须恰好覆盖三档**（漏一档就会出现「选了只在卡片、详情页还摊着」这种半截状态）。
eq(keys.includes("remarkPlacement"), true, "theme.json 里声明了 remarkPlacement（备注显示位置）")
eq(DEFAULTS.remarkPlacement, "both", "默认两边都摊")
eq(normalizeConfig({ remarkPlacement: "card" }).remarkPlacement, "card", "只在卡片：原样读回")
eq(normalizeConfig({ remarkPlacement: "detail" }).remarkPlacement, "detail", "只在详情页：原样读回")
eq(normalizeConfig({ remarkPlacement: "everywhere" }).remarkPlacement, "both", "不认识的取值 → 回落两边都摊")
eq(normalizeConfig({}).remarkPlacement, "both", "老站点配置里没这个键 → 两边都摊")
eq([remarksOnCards("both"), remarksOnDetail("both")], [true, true], "both：卡片 + 详情都摊")
eq([remarksOnCards("card"), remarksOnDetail("card")], [true, false], "card：卡片摊、详情页不摊")
eq([remarksOnCards("detail"), remarksOnDetail("detail")], [false, true], "detail：卡片不摊、详情页摊")
eq(normalizeConfig({ remarkPlacement: "none" }).remarkPlacement, "none", "都不显示：原样读回")
eq([remarksOnCards("none"), remarksOnDetail("none")], [false, false], "none：两处都不摊（备注整个关掉）")

if (failed) {
  console.error(`\n站点设置：${failed} 条不通过`)
  process.exit(1)
}
console.log(`站点设置：全部通过（含 ${fields.length} 个设置项的阈值护栏）`)
