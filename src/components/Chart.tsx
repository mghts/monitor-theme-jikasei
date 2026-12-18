import { memo, useId, useLayoutEffect, useMemo, useRef, useState, type SVGProps } from "react"

import { useLinkedChart } from "@/components/DetailTimeline"
import { ChartTooltip } from "@/components/ChartTooltip"
import { linePath } from "@/lib/chart-path"
import { clockFor, quarters, timeTicks } from "@/lib/format"
import { nearestTimeIndex, timeIndexAtRatio, withTimeGaps } from "@/lib/history"

/**
 * 零依赖的时间序列图：替掉 recharts（它给详情页背了 384KB 原始 / 110KB gzip 的包，
 * 而这里要画的只是「坐标轴 + 网格 + 几条折线/面积 + 一枚悬停 tooltip」）。
 *
 * 口径与原来那套**逐项对齐**，不是重新设计：
 *   · Y 轴从 0 起、刻度就是 `quarters(top)`（top 由 `axisTop` 定，所以四格是整数）；
 *   · X 轴是**真时间轴**（`timeTicks` 给的显式刻度），不是按序号排的类别轴 ——
 *     否则 agent 掉线那段时间会被压成 0 宽，看着像什么都没发生；
 *   · 默认保留 null 断点与折线；延迟图可选择连接断点或平滑，仅改变路径；
 *   · 折线不带点、1.5px、无入场动画（`SERIES` 那三条注释说的就是这些）；
 *   · 悬停时画一条竖线 + 那枚自绘 tooltip（`ChartTooltip`，本来就跟 recharts 解耦，
 *     只是 props 恰好同形）。
 *
 * 尺寸跟着父容器走（`ResizeObserver`）：四张资源图挂在 `Panel` 的 `h-40` 里，
 * 延迟图挂在 `flex-1` 里，两条路都得撑满。
 */
export type ChartSeries = {
  key: string
  name: string
  color: string
  /** 面积图：线下面填一层同色淡色；折线图不填。 */
  area?: boolean
  /** 区间（band）：这一列的值是 `[低, 高]`，画成两条边之间的一块淡色（Smokeping 那种「烟」）。 */
  band?: boolean
  dash?: string
  /** 跨节点对比时使用各自的桶宽。0 表示 Hub 未返回桶宽。 */
  sampleStep?: number
}

export type ChartRow = { ts: number } & Record<string, number | [number, number] | null | undefined>

/** 左边留给 Y 轴刻度的宽度，与四张资源图原来的 `Y_WIDTH` 一致（否则各图 x 会错位）。 */
const LEFT = 68
const RIGHT = 8
const TOP = 6
const BOTTOM = 24
/** 刻度字号（与原来 `AXIS.fontSize` 一致）。 */
const FONT = 11
/** 11px 下大约的字符宽，用来判两个 X 刻度标签会不会撞上。 */
const CHAR = 6.2

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null)

/** 取值域（band 那一列是 [低, 高]，两条边都要算进去）。 */
function extentOf(view: ChartRow[], keys: string[]): [number, number] | null {
  let lo = Infinity
  let hi = -Infinity
  for (const row of view) {
    for (const key of keys) {
      const v = row[key]
      const pair = Array.isArray(v) ? v : [v]
      for (const one of pair) {
        const n = num(one)
        if (n === null) continue
        if (n < lo) lo = n
        if (n > hi) hi = n
      }
    }
  }
  return lo === Infinity ? null : [lo, hi]
}

/**
 * 自动刻度的整齐步长：把量程摊成 count 格，每格取「1 / 2 / 2.5 / 5 / 10 × 10^k」里第一个够大的，
 * 再把上下沿各向外扩到步长的整数倍 —— 就是原来 recharts `domain={["auto","auto"]}` 那套效果
 * （延迟轴不从 0 起：这些线路活在一条窄带里，锚到 0 会把起伏压平）。
 */
function niceScale(lo: number, hi: number, count = 4): { lo: number; hi: number; ticks: number[] } {
  if (!(hi > lo)) {
    const pad = Math.abs(hi) > 1 ? Math.abs(hi) * 0.1 : 1
    lo -= pad
    hi += pad
  }
  const raw = (hi - lo) / count
  const mag = 10 ** Math.floor(Math.log10(Math.max(raw, Number.MIN_VALUE)))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((n) => n >= raw) ?? raw
  const low = Math.floor(lo / step) * step
  const high = Math.ceil(hi / step) * step
  const ticks: number[] = []
  for (let v = low; v <= high + step / 2; v += step) ticks.push(Math.round(v * 1e6) / 1e6)
  return { lo: low, hi: high, ticks }
}

export function TimeChart({
  rows,
  series,
  hours,
  step,
  top = 0,
  unit = "",
  format,
  yFormat,
  from = 0,
  to,
  label,
  domain = "zero",
  left = LEFT,
  connectGaps = false,
  smoothLines = false,
  onZoom,
  renderTooltip,
}: {
  rows: ChartRow[]
  series: ChartSeries[]
  /** 窗口宽度，决定 X 轴标签的粒度（`clockFor`）。 */
  hours: number
  /** Hub 给出的桶宽，单位与 rows.ts 相同；缺字段时不推测缺桶。 */
  step?: number
  /** `domain="zero"` 时的 Y 轴顶端；刻度是它的四等分。 */
  top?: number
  /** 拼在 Y 轴刻度后面的单位（`%` / `/s` / `ms`），空字符串就不拼。 */
  unit?: string
  /** 悬停 tooltip 里那个值怎么印（用自绘 tooltip 时可以不传）。 */
  format?: (value: number) => string
  /** Y 轴刻度怎么印，默认按原样（最多一位小数）。 */
  yFormat?: (value: number) => string
  /** 只看 `rows[from..to]` 这一段（缩放窗口用，索引是**全量数组**里的下标）。 */
  from?: number
  to?: number
  /** 给读屏用的一句话（这张图画的是什么）。 */
  label?: string
  /**
   * `zero`：Y 轴从 0 起、刻度是 `quarters(top)`（四张资源图）。
   * `auto`：Y 轴按数据自身的量程取整齐刻度（延迟轴 —— 那些线路活在一条窄带里，
   *         锚到 0 会把抖动压平；这就是原来 `domain={["auto","auto"]}` 的意思）。
   */
  domain?: "zero" | "auto"
  /** 左边留给 Y 轴刻度的宽度（四张资源图 68，延迟图 52，与原来逐像素一致）。 */
  left?: number
  /** 只连接曲线中的有效样本；原始空值、悬停提示与区间填充仍保留。 */
  connectGaps?: boolean
  /** 保留采样端点的平滑曲线，不改变数据或 Y 轴量程。 */
  smoothLines?: boolean
  /** 给了它就能**在图上横向拖选一段缩放**（索引是全量数组里的下标）。 */
  onZoom?: (from: number, to: number) => void
  /** 自定义悬停内容（延迟图用它接 `PingTooltip`）。 */
  renderTooltip?: (row: ChartRow) => React.ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  const clipId = useId()
  const tip = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [hover, setHover] = useState<number | null>(null)
  const [pointerY, setPointerY] = useState<number | null>(null)
  const [tipSize, setTipSize] = useState({ w: 0, h: 0 })
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null)

  // 用提示框的实际尺寸防止越界；线路显示状态或屏宽变化时也要重新测量。
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const read = () => setSize({ w: el.clientWidth, h: el.clientHeight })
    const ro = new ResizeObserver(read)
    ro.observe(el)
    read()
    return () => ro.disconnect()
  }, [])

  const last = Math.max(0, rows.length - 1)
  const a = Math.min(Math.max(Math.round(from), 0), last)
  const b = Math.min(Math.max(to ?? last, a), last)
  const link = useLinkedChart(clipId, rows, setPointerY, step)
  const range = link?.zoom
  const view = useMemo(() => range ? rows.filter(row => row.ts >= range[0] && row.ts <= range[1])
    : rows.slice(a, b + 1), [rows, a, b, range])

  const w = size.w
  const h = size.h
  const plotW = Math.max(1, w - left - RIGHT)
  const plotH = Math.max(1, h - TOP - BOTTOM)
  const t0 = range?.[0] ?? (view.length ? view[0].ts : 0)
  const t1 = range?.[1] ?? (view.length ? view[view.length - 1].ts : 1)
  const span = Math.max(1, t1 - t0)

  // 刻度：零起点用 quarters(top)，自动档用数据量程取整齐步长。
  const scale = useMemo(() =>
    domain === "auto"
      ? niceScale(...(extentOf(view, series.map((s) => s.key)) ?? [0, 1]))
      : { lo: 0, hi: top > 0 ? top : 1, ticks: quarters(top) }, [domain, view, series, top])
  const yRange = Math.max(1e-9, scale.hi - scale.lo)

  const x = (ts: number) => left + ((ts - t0) / span) * plotW
  const y = (value: number) => TOP + plotH - ((value - scale.lo) / yRange) * plotH

  const yLabel = yFormat ?? ((value: number) => String(Math.round(value * 10) / 10))
  const xTicks = view.length > 1 ? timeTicks(t0, t1).filter((t) => t >= t0 && t <= t1) : []
  const clock = clockFor(range ? span / 3_600_000 : hours)
  // 撞在一起的刻度标签直接丢掉（原来靠 recharts 的 minTickGap，这里自己算）：
  // 按 11px 的近似字宽排一遍，与前一个标签的右沿重叠就不画。
  const keptX: number[] = []
  let edge = -Infinity
  for (const t of xTicks) {
    const half = (clock(t).length * CHAR) / 2
    const cx = x(t)
    if (cx - half < edge + 6) continue
    keptX.push(t)
    edge = cx + half
  }

  const indexAt = (clientX: number, el: Element) => {
    const rect = el.getBoundingClientRect()
    const ratio = (clientX - rect.left) / Math.max(1, rect.width)
    return timeIndexAtRatio(view, ratio)
  }

  // 悬停和正在拖选的两端也记时间；后台刷新替换数组时不会跳桶或越界。
  const time = link ? link.cursor?.ts ?? null : hover
  const sample = time === null || !view.length ? null : view[nearestTimeIndex(view, time)]
  const hovered = link && sample?.ts !== time ? null : sample
  const active = !link || link.cursor?.source === clipId || !!renderTooltip
  const showTip = active && hovered && !link?.brush
  useLayoutEffect(() => {
    const el = tip.current
    if (!el) return
    const read = () => {
      const next = { w: el.offsetWidth, h: el.offsetHeight }
      setTipSize((previous) => previous.w === next.w && previous.h === next.h ? previous : next)
    }
    const ro = new ResizeObserver(read)
    ro.observe(el)
    read()
    return () => ro.disconnect()
  }, [showTip])


  const payload = hovered
    ? series.map((s) => ({
        dataKey: s.key,
        name: s.name,
        color: s.color,
        value: num(Array.isArray(hovered[s.key]) ? null : hovered[s.key]),
        payload: hovered as unknown as Record<string, unknown>,
      }))
    : []
  const zoomed = !!onZoom && (a > 0 || b < last)
  const sel = link?.brush ?? (drag ? [Math.min(drag.from, drag.to), Math.max(drag.from, drag.to)] : null)

  const localHandlers: SVGProps<SVGRectElement> = {
    // `pan-y`：手机上竖着划仍然滚页面，只有横向拖才被这里接走。
    style: onZoom ? { touchAction: "pan-y" } : undefined,
    onMouseMove: (e) => {
      if (view.length === 0) return
      setHover(view[indexAt(e.clientX, e.currentTarget)].ts)
      // 卡片要跟着鼠标走，所以纵坐标也记下来（原来是钉在图表顶端的）。
      const rect = (e.currentTarget as SVGRectElement).getBoundingClientRect()
      setPointerY(Math.min(Math.max(e.clientY - rect.top, 0), rect.height))
    },
    onMouseLeave: () => {
      setHover(null)
      setPointerY(null)
    },
    onPointerDown: (e) => {
      if (!onZoom || view.length < 3) return
      // 捕获失败不该让整段拖选失效（指针已经消失、或合成事件没有有效 id 时会抛）。
      try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* 无所谓 */ }
      const at = view[indexAt(e.clientX, e.currentTarget)].ts
      setDrag({ from: at, to: at })
    },
    onPointerMove: (e) => {
      if (!drag || view.length === 0) return
      setDrag({ ...drag, to: view[indexAt(e.clientX, e.currentTarget)].ts })
    },
    onPointerUp: () => {
      if (!drag || !onZoom) return
      const lo = nearestTimeIndex(view, Math.min(drag.from, drag.to))
      const hi = nearestTimeIndex(view, Math.max(drag.from, drag.to))
      setDrag(null)
      // 只是点了一下（没拖开）就不动：重置交给那枚「重置」。
      if (hi - lo >= 2) onZoom(a + lo, a + hi)
    },
    onPointerCancel: () => setDrag(null),
  }

  return (
    // `data-chart`：给护栏一个稳定锚点（仓库里 `data-latency` / `data-card-style` 同一套做法）。
    // 换实现（recharts → 自绘）时，按 `.recharts-surface` 那种类名找的判据会静默变成 0。
    <div ref={box} data-chart="" data-detail-chart={link ? "" : undefined} data-connect-gaps={connectGaps} data-smooth-lines={smoothLines}
      style={link ? { touchAction: "pan-y pinch-zoom" } : undefined} className="relative h-full w-full">
      {w > 0 && h > 0 && (
        <svg width={w} height={h} role="img" aria-label={label} className="overflow-visible">
          <defs>
            <clipPath id={clipId}>
              <rect x={left} y={TOP} width={plotW} height={plotH} />
            </clipPath>
          </defs>
          {/* 网格：只画横线（原来 `vertical={false}`），虚线、用边框色。 */}
          {scale.ticks.map((v) => (
            <line
              key={`g${v}`}
              x1={left}
              x2={left + plotW}
              y1={y(v)}
              y2={y(v)}
              className="stroke-border"
              strokeDasharray="3 3"
              strokeWidth={1}
              shapeRendering="crispEdges"
            />
          ))}
          {/* Y 轴刻度 */}
          {scale.ticks.map((v) => (
            <text
              key={`y${v}`}
              x={left - 6}
              y={y(v)}
              textAnchor="end"
              dominantBaseline="middle"
              fontSize={FONT}
              fill="currentColor"
            >
              {`${yLabel(v)}${unit}`}
            </text>
          ))}
          {/* X 轴刻度 */}
          {keptX.map((t) => (
            <text key={`x${t}`} x={x(t)} y={TOP + plotH + 14} textAnchor="middle" fontSize={FONT} fill="currentColor">
              {clock(t)}
            </text>
          ))}
          <PlotPaths key={range?.join(":") ?? "full"} {...{ clipId, series, view, step, connectGaps, smoothLines, left, plotW, plotH, t0, span, scale }} />
          {/* 长按进度跟随触点，独立于采样值，避免缺测位置出现数据点。 */}
          {link?.press && (
            <g data-chart-hold="" aria-hidden="true" pointerEvents="none" fill="none" strokeWidth={2}
              transform={`translate(${left + Math.min(plotW - 10, Math.max(10, link.press.x))} ${TOP + Math.max(10, link.press.y - 38)}) rotate(-90)`}>
              <circle r={8} className="stroke-border fill-background" />
              <circle r={8} className="stroke-foreground" pathLength={1} strokeDasharray="1" style={{ animationDuration: link.holdMs + "ms" }} />
            </g>
          )}
          {time !== null && time >= t0 && time <= t1 && !sel && (
            <g data-chart-cursor={time}>
              <line x1={x(time)} x2={x(time)} y1={TOP} y2={TOP + plotH}
                className={link ? "stroke-muted-foreground/70" : "stroke-border"} strokeDasharray={link ? "3 3" : undefined} />
              {link && hovered && series.map(s => {
                const value = num(hovered[s.key])
                return value === null || s.band ? null :
                  <circle key={s.key} cx={x(time)} cy={y(value)} r={3} fill={s.color} className="stroke-background" strokeWidth={1.2} />
              })}
            </g>
          )}
          {sel && view.length > 1 && (
            <rect data-chart-selection="" x={x(sel[0])} y={TOP} width={Math.max(1, x(sel[1]) - x(sel[0]))}
              height={plotH} fill="currentColor" opacity={0.08} />
          )}
          {/* 命中层：整块绘图区接指针，按 x 找最近的那个点；给了 onZoom 就能横向拖选缩放。 */}
          <rect
            x={left}
            y={TOP}
            width={plotW}
            height={plotH}
            fill="transparent"
            {...(link?.handlers ?? localHandlers)}
          />
        </svg>
      )}
      {/* 缩放着的时候给一枚重置（原来 recharts 的 Brush 是拖两端把手，这里改成图上拖选 + 这枚按钮）。 */}
      {zoomed && onZoom && (
        <button
          type="button"
          onClick={() => onZoom(0, last)}
          className="tap tap-y-6 absolute top-0 right-1 rounded-md border bg-card px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
        >
          重置
        </button>
      )}
      {link && time !== null && !active && !sel && (
        <div data-linked-value="" className="tnum pointer-events-none absolute -top-6 right-0 flex gap-2 text-[11px]">
          {series.map(s => {
            const v = num(hovered?.[s.key])
            return <span key={s.key}>{series.length > 1 && s.name + " "}{v === null ? "—" : format?.(v) ?? v}</span>
          })}
        </div>
      )}
      {showTip && hovered && (
        <div
          ref={tip}
          className="pointer-events-none absolute z-30 w-max max-w-full"
          // 纵向**跟着鼠标**走（原来是钉在图表顶端）：以光标为中心，再夹在绘图区里 ——
          // 上下两头各留一点，别顶出图外，也别盖住 x 轴标签。
          // 横向按真实宽度选择左右，并夹在画布内，避免手机上完整线路列表移出屏幕。
          style={{
            top: Math.min(Math.max((pointerY ?? plotH / 2) - tipSize.h / 2 + TOP, TOP), Math.max(TOP, TOP + plotH - tipSize.h)),
            left: Math.max(0, Math.min(x(hovered.ts) + 8 + tipSize.w > w
              ? x(hovered.ts) - tipSize.w - 8
              : x(hovered.ts) + 8, w - tipSize.w)),
          }}
        >
          {renderTooltip ? (
            renderTooltip(hovered)
          ) : (
            <ChartTooltip active label={hovered.ts} payload={payload} format={format ?? ((v: number) => String(v))} />
          )}
        </div>
      )}
    </div>
  )
}


// 光标与选区高频变化时复用原始路径，避免每次移动都重算整段历史。
const PlotPaths = memo(function PlotPaths({ clipId, series, view, step, connectGaps, smoothLines, left, plotW, plotH, t0, span, scale }: {
  clipId: string; series: ChartSeries[]; view: ChartRow[]; step?: number; connectGaps: boolean; smoothLines: boolean
  left: number; plotW: number; plotH: number; t0: number; span: number; scale: { lo: number; hi: number }
}) {
  const display = withTimeGaps(view, step)
  const yRange = Math.max(1e-9, scale.hi - scale.lo)
  const x = (ts: number) => left + ((ts - t0) / span) * plotW
  const y = (value: number) => TOP + plotH - ((value - scale.lo) / yRange) * plotH
  const lineOf = (s: ChartSeries) => linePath(
    // 对比表里其他节点独有的时间戳不算本节点的缺测。保留显式 null 与整桶缺口。
    (s.sampleStep === undefined ? display : withTimeGaps(view.filter((row) => row[s.key] !== undefined), s.sampleStep)).map((row) => {
      if (row === null) return null
      const v = num(row[s.key])
      return v === null ? null : { x: x(row.ts), y: y(v) }
    }),
    { connectGaps, smooth: smoothLines },
  )

  /** 面积：每一段连续的点各自闭合成一块（同样不跨断点）。 */
  const areasOf = (s: ChartSeries) => {
    const out: string[] = []
    let run: { x: number; y: number }[] = []
    const flush = () => {
      if (run.length < 2) {
        run = []
        return
      }
      const base = TOP + plotH
      out.push(
        `M${run[0].x.toFixed(1)},${base.toFixed(1)}` +
          run.map((p) => `L${p.x.toFixed(1)},${p.y.toFixed(1)}`).join("") +
          `L${run[run.length - 1].x.toFixed(1)},${base.toFixed(1)}Z`,
      )
      run = []
    }
    for (const row of display) {
      const v = row === null ? null : num(row[s.key])
      if (v === null) {
        flush()
        continue
      }
      if (row !== null) run.push({ x: x(row.ts), y: y(v) })
    }
    flush()
    return out
  }

  /** 区间（band）：上沿去、下沿回的一块；同样不跨断点。 */
  const bandsOf = (s: ChartSeries) => {
    const out: string[] = []
    let run: { x: number; lo: number; hi: number }[] = []
    const flush = () => {
      if (run.length < 2) {
        run = []
        return
      }
      const up = run.map((p) => `${p.x.toFixed(1)},${y(p.hi).toFixed(1)}`).join("L")
      const down = [...run].reverse().map((p) => `${p.x.toFixed(1)},${y(p.lo).toFixed(1)}`).join("L")
      out.push(`M${up}L${down}Z`)
      run = []
    }
    for (const row of display) {
      const pair = row?.[s.key]
      const lo = num(Array.isArray(pair) ? pair[0] : null)
      const hi = num(Array.isArray(pair) ? pair[1] : null)
      if (lo === null || hi === null) {
        flush()
        continue
      }
      if (row !== null) run.push({ x: x(row.ts), lo, hi })
    }
    flush()
    return out
  }

  return (
    <g clipPath={`url(#${clipId})`}>
    {series.map((s) =>
      s.band
        ? bandsOf(s).map((d, i) => <path key={`b${s.key}${i}`} d={d} fill={s.color} fillOpacity={0.16} stroke="none" />)
        : null,
    )}
    {series.map((s) =>
      s.area ? (
        areasOf(s).map((d, i) => <path key={`a${s.key}${i}`} d={d} fill={s.color} fillOpacity={0.15} stroke="none" />)
      ) : null,
    )}
    {/* 线：band 那一列没有线（它的值是 [低, 高]，画成一块区间），别给它生成空路径。 */}
    {series.filter((s) => !s.band).map((s) => (
      <path
        key={`l${s.key}`}
        data-series={s.key}
        d={lineOf(s)}
        fill="none"
        stroke={s.color}
        strokeWidth={1.5}
        strokeDasharray={s.dash}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    ))}
    </g>
  )
})
