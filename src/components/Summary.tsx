import { useLayoutEffect, useRef, type ReactNode } from "react"
import { ArrowDown, ArrowDownRight, ArrowUp, X } from "lucide-react"

import { RenewalDialog } from "@/components/RenewalDialog"
import type { Node } from "@/lib/api"
import { bytes, rate } from "@/lib/format"
import { budgetOf, cny, fxNote } from "@/lib/money"
import type { useBillingRates, useExchangeRates } from "@/lib/use-exchange-rates"
import { expirationsOf, nodeStatistics, overviewLabels, summarize, type Fleet, type OverviewFilter, type SpecificationFilter } from "@/lib/summary"
import { speedSeriesOf } from "@/lib/speed-history"

type PickOverview = (filter: OverviewFilter) => void

function QuickAction({ filter, onPick, children, hint }: {
  filter: OverviewFilter
  onPick: PickOverview
  children: ReactNode
  hint: string
}) {
  return (
    <button type="button" className="summary-quick" data-quick-filter={filter.kind}
      aria-label={hint} title={hint} onClick={() => onPick(filter)}>
      {children}<ArrowDownRight aria-hidden="true" className="size-3" />
    </button>
  )
}

export function OverviewReset({ filter, count, onClear }: {
  filter: OverviewFilter | "favorites" | { issue: string }
  count: number
  onClear: () => void
}) {
  const label = filter === "favorites" ? "只看收藏" : "issue" in filter ? filter.issue : overviewLabels[filter.kind]
  return (
    <button type="button" className="tap tap-8 inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-secondary px-2 py-1 text-xs font-medium text-secondary-foreground hover:bg-accent focus-visible:outline-2"
      data-issue-reset={typeof filter === "object" && "issue" in filter ? "" : undefined}
      aria-label={`清除概览筛选，${label} ${count} 台`} onClick={onClear}>
      {label}{filter !== "favorites" && ` · ${count} 台`}<X aria-hidden="true" className="size-3.5" />
    </button>
  )
}

function Block({ title, hint, fx, transfer, action, children }: {
  title: string
  /** 悬停提示：统计口径与完整节点名称。 */
  hint?: string
  fx?: ReturnType<typeof useExchangeRates>
  transfer?: boolean
  action?: { filter: OverviewFilter; onPick: PickOverview; name: string }
  children: ReactNode
}) {
  return (
    <div className="flex min-w-0 flex-col" data-summary-metric={title} data-network={transfer ? "" : undefined} title={hint}
      data-exchange-rate-status={fx ? "" : undefined} data-fx-origin={fx?.origin}
      data-fx-failed={fx ? String(fx.failed) : undefined} data-fx-loading={fx ? String(fx.loading) : undefined}>
      <div className="truncate text-xs text-muted-foreground">
        {action ? <QuickAction filter={action.filter} onPick={action.onPick}
          hint={`筛选${title} · ${action.name}。${hint ?? ""}`}>{title}</QuickAction> : title}
      </div>
      {children}
    </div>
  )
}

// 测量实际文字宽度，避免长金额在窄列出现省略号。
const BIG_BASE = 24
const BIG_MIN = 16
function Big({ children, tone, minSize = BIG_MIN }: {
  children: ReactNode
  tone?: "budget" | "online" | "cpu" | "expiry-warn" | "expiry-urgent"
  minSize?: number
}) {
  const ref = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const fit = () => {
      el.style.fontSize = ""                        // 先回到基准字号量，免得越缩越小
      el.style.lineHeight = ""
      const baseH = el.getBoundingClientRect().height
      // scrollWidth/clientWidth 都会取整，亚像素溢出也会触发浏览器的省略号。
      const cw = Math.max(0, el.getBoundingClientRect().width - 1)
      const text = document.createRange()
      text.selectNodeContents(el)
      const textWidth = () => text.getBoundingClientRect().width
      const sw = textWidth()
      if (cw > 0 && sw > cw) {
        // 行高钉在基准字号那一档：缩号只改字的大小，卡片高度零位移
        // （否则长读数那张卡会矮几像素，整行卡片跟着参差）。
        el.style.lineHeight = `${baseH}px`
        let size = Math.max(minSize, Math.floor((BIG_BASE * cw) / sw))
        el.style.fontSize = `${size}px`
        // 数字旁的单位可能有独立字号，缩号后再次实测，而非假设整串同比例缩小。
        while (size > minSize && textWidth() > cw) el.style.fontSize = `${--size}px`
      }
    }
    fit()
    const ro = new ResizeObserver(fit)              // 换列数 / 换长度都要重量
    ro.observe(el)
    // ★字体是**后到**的：先按兜底字体量会得出「装得下」，真字体一到就溢出——冷启动那次
    //   仍会被截（实测：字体已缓存时护栏全绿、冷加载时仍溢出）。所以加载完 + 头几帧各重量。
    const timers = [0, 120, 400, 1200].map((ms) => window.setTimeout(fit, ms))
    const onDone = () => fit()
    if (typeof document !== "undefined" && document.fonts) {
      document.fonts.addEventListener?.("loadingdone", onDone)
      document.fonts.ready?.then(fit).catch(() => {})
      // 最确定的一手：按这个盒子**实际的字体规格**把字体要过来，就位后再量一次。
      const cs = window.getComputedStyle(el)
      document.fonts.load?.(`${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`)?.then(fit)?.catch(() => {})
    }
    return () => {
      ro.disconnect()
      timers.forEach((t) => window.clearTimeout(t))
      document.fonts?.removeEventListener?.("loadingdone", onDone)
    }
  }, [children, minSize])
  return <div ref={ref} data-readout={tone} className="summary-value tnum truncate text-2xl font-semibold tracking-tight">{children}</div>
}

function Foot({ children }: { children: ReactNode }) {
  return <div className="summary-foot tnum mt-auto min-w-0 wrap-anywhere pt-1 text-xs text-muted-foreground">{children}</div>
}

function Val({ icon: Icon, children, tone }: {
  icon: typeof ArrowDown
  children: ReactNode
  tone?: "rx" | "tx"
}) {
  return (
    <span data-transfer={tone} className="tnum inline-flex min-w-0 items-center gap-1">
      <Icon className="size-3 shrink-0" role="img" aria-label={Icon === ArrowDown ? "下行" : "上行"} />
      <span className="truncate">{children}</span>
    </span>
  )
}

function Unit({ children }: { children: string }) {
  const m = children.match(/^([0-9.,]+)\s*(.+)$/)
  if (!m) return <>{children}</>
  return (
    <>
      {m[1]}
      <span className="text-[0.75em] font-normal text-muted-foreground"> {m[2]}</span>
    </>
  )
}

// viewBox 的横纵与卡片实际尺寸无关：下面的 preserveAspectRatio 会把它拉满整行，
// 纵轴按自己的最大值缩放。零基准——网速这种量没有上限可参照，不零基准会把
// 「一直很忙」和「偶尔抖一下」画成同一个形状。
const W = 100
const H = 28
const speedDirections = ["rx", "tx"] as const

/**
 * 实时网速下面那条走势线：下行 / 上行两条折线，无坐标轴、无填充——这一块只说
 * 「从打开页面到现在大概什么形状」，确切读数是它上面那一行。
 *
 * `preserveAspectRatio="none"` 把 viewBox 横向拉满卡片，代价是线宽也会被拉粗，
 * 所以每条线用 `vectorEffect="non-scaling-stroke"` 保持固定线宽。
 *
 * 采样点少于两个（冷启动的头几秒、或 hub 一直连不上）就只占位不画线：一个点画不出
 * 走势，画在那里会被读成「一直那么快」。高度照留，卡片不会因此跳一下。
 */
function Sparkline({ series }: { series: { rx: number; tx: number }[] }) {
  const ready = series.length > 1
  const max = Math.max(1, ...series.map((s) => Math.max(s.rx, s.tx)))
  const line = (pick: (s: { rx: number; tx: number }) => number) =>
    series
      .map((s, i) => `${((i / (series.length - 1)) * W).toFixed(2)},${(H - 1 - (pick(s) / max) * (H - 2)).toFixed(2)}`)
      .join(" ")
  return (
    <svg className="summary-sparkline mt-1 h-5 w-full" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      {ready && speedDirections.map((direction) => (
        <polyline key={direction} points={line((s) => s[direction])} data-transfer={direction}
          fill="none" stroke="currentColor" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
      ))}
    </svg>
  )
}

function NodesBlock({ fleet, searching = false, onPick }: { fleet: Fleet; searching?: boolean; onPick?: PickOverview }) {
  const offline = fleet.total - fleet.online
  return (
    <Block title="节点">
      <Big tone={fleet.online > 0 ? "online" : undefined}>
        {fleet.online} <span className="text-base font-normal text-muted-foreground">/ {fleet.total}</span>
      </Big>
      <Foot>
        {fleet.total === 0 ? (searching ? "没有匹配的节点" : "还没有节点") : offline === 0 ? "全部在线"
          : onPick ? <QuickAction filter={{ kind: "offline" }} onPick={onPick} hint={`只看离线节点，共 ${offline} 台`}>{offline} 台离线</QuickAction>
          : `${offline} 台离线`}
      </Foot>
    </Block>
  )
}

function BusiestBlock({ fleet, onPick }: { fleet: Fleet; onPick?: PickOverview }) {
  return (
    <Block title="最忙节点" hint="在线节点中 CPU 使用率最高"
      action={fleet.busiest && onPick ? { filter: { kind: "busiest", id: fleet.busiest.id }, name: fleet.busiest.name, onPick } : undefined}>
      <Big minSize={15} tone={fleet.busiest ? "cpu" : undefined}>
        {fleet.busiest ? <><span className="summary-cpu-prefix">CPU </span>{fleet.busiest.cpu.toFixed(1)}%</> : "—"}
      </Big>
      <Foot>
        <div className="truncate" title={fleet.busiest?.name}>{fleet.busiest?.name ?? "无在线节点"}</div>
      </Foot>
    </Block>
  )
}

const specificationHeadings = { arch: "架构", virt: "虚拟化", os: "操作系统", cpu: "CPU" } as const
const specificationFields = Object.keys(specificationHeadings) as SpecificationFilter["field"][]

export function NodeOverview({ nodes, specificationNodes, specification, onSpecification, filter, onFilter, onClearFavorites, issueReset, finance, searching, billingRates }: {
  nodes: Node[]
  specificationNodes: Node[]
  specification: SpecificationFilter | null
  onSpecification: (filter: SpecificationFilter | null) => void
  filter: OverviewFilter | null
  onFilter: (filter: OverviewFilter | null) => void
  onClearFavorites?: () => void
  issueReset?: ReactNode
  finance: boolean
  searching: boolean
  billingRates: ReturnType<typeof useBillingRates>
}) {
  const fleet = summarize(nodes)
  const onPick = filter ? undefined : onFilter
  const { resources, specifications } = nodeStatistics(nodes, specificationNodes)
  const { custom, needsFx, fx, rates } = billingRates
  const budget = budgetOf(nodes, rates)
  const expiry = expirationsOf(nodes)
  const next = expiry.next
  // 与上方读数使用相同节点集合，所有筛选都作用于历史快照。
  // 缓冲仍由 useNodes 维护，进详情再返回不会丢失已收集的历史。
  const series = speedSeriesOf(nodes)
  // 折算说明：只列真的用到过的币种——各站的账混着 USD / EUR / CNY 记，合起来必须说明口径。
  const note = fxNote(budget.used, budget.skipped, { rates, date: fx.snapshot.date, custom: custom.rates, label: "按参考汇率折算" })
  const monthlyCoverage = budget.monthlyCount < nodes.length ? `${budget.monthlyCount}/${nodes.length}` : `${budget.monthlyCount}`
  const showFx = finance && (budget.used.some((code) => code !== "CNY") || budget.skipped.length > 0 || custom.invalid > 0)
  const stateLabel = fx.loading ? "正在更新"
    : fx.failed ? fx.origin === "builtin" ? "更新失败，使用内置报价" : "更新失败，使用缓存报价"
    : fx.origin === "builtin" ? "内置报价" : fx.origin === "cache" ? "使用缓存" : "已自动更新"
  const oldQuote = Date.now() - Date.parse(`${fx.snapshot.date}T00:00:00Z`) >= 3 * 86_400_000
  const status = needsFx ? `每日参考价 · ${fx.snapshot.date} · ${stateLabel}${oldQuote ? "（旧报价）" : ""}` : "自定义汇率"
  const received = fx.origin === "builtin" ? "随主题提供的离线报价" : `获取于 ${new Date(fx.snapshot.fetchedAtMs).toLocaleString("zh-CN")}`
  const fxHint = showFx ? `。${status}。${needsFx ? `${received}，来源为 Currency API。` : ""}${budget.skipped.length ? `${budget.skipped.length} 种币种缺少报价，未计入。` : ""}${custom.invalid ? `忽略 ${custom.invalid} 项无效自定义汇率。` : ""}` : ""

  return (
    <section className="summary-cards" aria-labelledby="summary-overview-title" data-summary-overview="">
      <div className="summary-top">
        {finance || filter || onClearFavorites || issueReset ? (
          <div className="summary-heading flex flex-wrap items-center gap-3">
            <h2 id="summary-overview-title">节点概览</h2>
            {filter && <OverviewReset filter={filter} count={nodes.length} onClear={() => onFilter(null)} />}
            {issueReset}
            {onClearFavorites && <OverviewReset filter="favorites" count={nodes.length} onClear={onClearFavorites} />}
            {finance && <RenewalDialog nodes={nodes} rates={rates} budget={budget} fxHint={showFx ? note + fxHint : ""} />}
          </div>
        ) : <h2 id="summary-overview-title" className="summary-heading">节点概览</h2>}
        <div className="summary-metrics" data-finance={finance ? "" : undefined}>
          {finance && (
            <>
              <Block title="月度预算" fx={showFx ? fx : undefined} hint={`按计费周期折算，排除一次性买断和未填价格的节点。${note}${fxHint}`}>
                <Big tone={budget.monthly === null ? undefined : "budget"}>{budget.monthly === null ? "—" : `≈${cny(budget.monthly)}`}</Big>
                <Foot>{budget.monthlyCount ? `${monthlyCoverage} 台计费` : budget.skipped.length ? "缺少汇率" : "未记录价格"}</Foot>
              </Block>
              <Block title="最近到期" hint={`7 天内到期 ${expiry.withinWeek} 台（含今天及第 7 天），已过期 ${expiry.expired} 台。无到期日和一次性买断的节点不计入。`}
                action={next && onPick ? { filter: { kind: "next", id: next.id }, name: next.name, onPick } : undefined}>
                <Big tone={next ? next.days < 3 ? "expiry-urgent" : next.days < 7 ? "expiry-warn" : undefined : undefined}>
                  {next ? next.days === 0 ? "今天到期" : `${next.days} 天` : "—"}
                </Big>
                <Foot>
                  <div className="truncate" title={next?.name}>{next ? next.name : "无待到期节点"}</div>
                  {expiry.expired > 0 && <div data-readout="expiry-urgent">
                    {onPick ? <QuickAction filter={{ kind: "expired" }} onPick={onPick} hint={`只看已过期节点，共 ${expiry.expired} 台`}>已过期 {expiry.expired} 台</QuickAction>
                      : `已过期 ${expiry.expired} 台`}
                  </div>}
                </Foot>
              </Block>
            </>
          )}
          <NodesBlock fleet={fleet} searching={searching} onPick={onPick} />
          <BusiestBlock fleet={fleet} onPick={onPick} />
          <Block title="今日流量" transfer>
            <div className="summary-network-readings">
              <Val icon={ArrowDown} tone="rx"><Unit>{bytes(fleet.dayRx)}</Unit></Val>
              <Val icon={ArrowUp} tone="tx"><Unit>{bytes(fleet.dayTx)}</Unit></Val>
            </div>
            <Foot>
              <span className="summary-network-total">
                <span className="summary-network-total-label">总流量</span>
                <Val icon={ArrowDown}>{bytes(fleet.totalRx)}</Val>
                <Val icon={ArrowUp}>{bytes(fleet.totalTx)}</Val>
              </span>
            </Foot>
          </Block>
          <Block title="实时网速" transfer>
            <div className="summary-network-readings">
              <Val icon={ArrowDown} tone="rx"><Unit>{rate(fleet.netRx)}</Unit></Val>
              <Val icon={ArrowUp} tone="tx"><Unit>{rate(fleet.netTx)}</Unit></Val>
            </div>
            <Sparkline series={series} />
          </Block>
        </div>
      </div>
      <section className="summary-section border-t" aria-labelledby="summary-specifications-title">
        <h2 id="summary-specifications-title" className="summary-heading">系统信息</h2>
        <div className="summary-resources" role="group" aria-label="资源占用">
          <ResourceRow label="CPU" resource={resources.cpu} format={cores} />
          <ResourceRow label="内存" resource={resources.memory} format={bytes} />
          <ResourceRow label="硬盘" resource={resources.disk} format={bytes} />
        </div>
        <div className="summary-specifications">
          {specificationFields.map((field) => (
            <Specification key={field} label={specificationHeadings[field]} entries={specifications[field]}
              selected={specification?.field === field ? specification.label : null}
              onSelect={(label) => onSpecification(label === null ? null : { field, label })} />
          ))}
        </div>
      </section>
    </section>
  )
}

type Statistics = ReturnType<typeof nodeStatistics>

const coreFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 })
const countFormat = new Intl.NumberFormat("zh-CN")
const cores = (value: number) => `${coreFormat.format(value)} 核`

function resourcePair(used: number | null, capacity: number, format: (value: number) => string): string {
  if (capacity <= 0) return "—"
  const total = format(capacity)
  if (used === null) return `—/${total}`
  if (used === 0) return `0/${total}`
  const unit = total.slice(total.lastIndexOf(" "))
  const usedText = format(used)
  return `${usedText.endsWith(unit) ? usedText.slice(0, -unit.length) : usedText}/${total}`
}

function ResourceRow({ label, resource, format }: {
  label: string
  resource: Statistics["resources"]["cpu"]
  format: (value: number) => string
}) {
  const { capacity, sampledCapacity, used } = resource
  const percentage = sampledCapacity > 0 ? used / sampledCapacity * 100 : null
  const reading = percentage === null ? "—" : `${percentage.toFixed(1)}%`
  const sampleHint = percentage === null || sampledCapacity === capacity ? undefined
    : `在线采样 ${resourcePair(used, sampledCapacity, format)}`

  return (
    <div data-summary-resource={label}>
      <div className="summary-resource-reading tnum text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className="min-w-0 wrap-anywhere font-semibold" title="已用/总量">{resourcePair(percentage === null ? null : used, capacity, format)}</span>
        <span className="summary-resource-percent font-semibold text-summary-usage" title={sampleHint}>{reading}</span>
      </div>
      <div className="summary-rail mt-1" role={percentage === null ? undefined : "meter"}
        aria-label={`${label}占用率`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percentage ?? undefined}
        aria-valuetext={sampleHint ? `${reading}，${sampleHint}` : reading}>
        {percentage !== null && <div className="summary-resource-fill" style={{ width: `${percentage}%` }} />}
      </div>
    </div>
  )
}

function Specification({ label, entries, selected, onSelect }: {
  label: string
  entries: Statistics["specifications"]["arch"]
  selected: string | null
  onSelect: (label: string | null) => void
}) {
  const active = (name: string) => name.toLowerCase() === selected?.toLowerCase()
  // 其他筛选暂时排除选中项时，仍留一个可取消的入口。
  const choices = selected !== null && !entries.some(({ label }) => active(label))
    ? [...entries, { label: selected, count: 0 }] : entries
  return (
    <div data-summary-specification={label} className="min-w-0">
      <h3>{label}</h3>
      {choices.length ? (
        <ul>
          {choices.map(({ label: name, count }) => (
            <li key={name.toLowerCase()}>
              <button type="button" className="summary-specification-option flex w-full items-baseline justify-between gap-2 text-start text-xs"
                aria-pressed={active(name)} onClick={() => onSelect(active(name) ? null : name)}>
                <span className="min-w-0 wrap-anywhere">{name}</span>
                <span className="tnum shrink-0 text-muted-foreground">{countFormat.format(count)} 台</span>
              </button>
            </li>
          ))}
        </ul>
      ) : <p className="text-xs text-muted-foreground">—</p>}
    </div>
  )
}
