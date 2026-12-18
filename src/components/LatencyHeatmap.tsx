import { useLayoutEffect, useMemo, useRef, useState } from "react"

import { useDetailTimeline } from "@/components/DetailTimeline"
import { heatIndex, latencyCells, type PingPoint } from "@/lib/history"

// 对齐上方折线图的左右边距，列数随绘图区宽度调整。
export const HEAT_LEFT = 84
const RIGHT = 8
const stamp = new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })
const colors = ["color-mix(in oklab, var(--chart-1) 50%, var(--background))", "var(--chart-3)", "var(--warn)", "var(--chart-2)"]
const timeout = "var(--chart-5)"
const absent = "var(--muted)"
const gradient = `linear-gradient(to right in oklab, ${colors[0]}, ${colors[1]} 25%, ${colors[2]} 50%, ${colors[3]})`

function fill(value: number) {
  if (value >= 200) return colors[3]
  const i = value < 50 ? 0 : value < 100 ? 1 : 2
  const weight = i === 2 ? value - 100 : (value - i * 50) * 2
  return `color-mix(in oklab, ${colors[i]}, ${colors[i + 1]} ${weight}%)`
}

type Probe = { id: number; name: string; points: PingPoint[] }
type Props = { probes: Probe[]; rows: { ts: number }[]; step?: number; color: (id: number) => string }

export function LatencyHeatmap({ probes, rows, step, color }: Props) {
  const link = useDetailTimeline()
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [hover, setHover] = useState<string | null>(null)
  useLayoutEffect(() => {
    const el = box.current!
    const read = () => setWidth(el.clientWidth)
    const observer = new ResizeObserver(read)
    observer.observe(el)
    read()
    return () => observer.disconnect()
  }, [])
  const start = link?.zoom?.[0] ?? rows[0].ts
  const end = link?.zoom?.[1] ?? rows[rows.length - 1].ts
  const span = end - start
  const space = width - HEAT_LEFT - RIGHT
  const capacity = Math.max(1, Math.floor(space / (width < 640 ? 21 : 14)))
  const columns = Math.min(capacity, step ? Math.floor(span / step) + 1 : rows.length)
  const grid = useMemo(() => probes.map(probe => latencyCells(probe.points, start, end, columns)), [probes, start, end, columns])
  const intervals = useMemo(() => Array.from({ length: columns }, (_, i) =>
    stamp.formatRange(start + span * i / columns, start + span * (i + 1) / columns)
  ), [start, span, columns])
  const cursor = link?.cursor
  const active = cursor ? heatIndex(cursor.ts, start, end, columns) : -1
  return (
    <div data-heatmap="" ref={box} className="space-y-2 border-t pt-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <span className="font-medium">延迟峰值</span>
        <div className="tnum flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] max-sm:gap-x-2 text-muted-foreground">
          <span className="flex items-center gap-1">0<span className="h-2 w-20 rounded-sm max-sm:w-12" style={{ background: gradient }} />200+ ms</span>
          <span className="flex items-center gap-1"><span className="size-2.5 rounded-sm" style={{ background: timeout }} />无响应</span>
          <span className="flex items-center gap-1"><span className="size-2.5 rounded-sm border bg-muted" />缺测</span>
          <span className="flex items-center gap-1"><span className="h-1 w-2.5 rounded-sm" style={{ background: timeout }} />含丢包</span>
        </div>
      </div>
      <div className="relative space-y-1">
        {probes.map(({ id, name }, row) => (
          <div key={id} data-heat-row={id} className={row < 4 ? "flex items-center" : "relative flex items-center"} style={{ paddingRight: RIGHT }}>
            <span className="flex shrink-0 items-center gap-1.5 pr-2" title={name} style={{ width: HEAT_LEFT }}>
              <span className="h-0.5 w-2 shrink-0" style={{ background: color(id) }} />
              <span className="truncate">{name}</span>
            </span>
            <div className="flex min-w-0 flex-1" role="group" aria-label={name}>
              {grid[row].map((cell, i) => {
                const { peak, missed, time, count, loss } = cell
                const source = "heat-" + id
                const key = source + "-" + i
                const selected = cursor?.source === source && active === i
                const marked = peak !== null && (missed > 0 || loss > 0)
                const value = peak !== null ? `峰值 ${peak} ms` : missed ? "无响应" : "缺测"
                const details = [value, count ? count + " 个有效点" : "", missed ? missed + " 个无响应点" : "",
                  loss ? "单点最高丢包 " + loss + "%" : ""].filter(Boolean).join(" · ")
                const show = hover === key || (!hover && selected)
                const anchor = width ? (HEAT_LEFT + space * (i + 0.5) / columns) / width * 100 : 50
                const label = intervals[i]
                return (
                  <button type="button" key={i} data-heat-cell={i} data-peak={peak ?? (missed ? "timeout" : "missing")}
                    aria-label={name + "，" + label + "，" + details} aria-pressed={selected}
                    tabIndex={i === Math.max(0, active) ? 0 : -1}
                    className="h-6 min-w-0 flex-1 px-px py-0.5 focus:not-focus-visible:outline-none max-sm:h-8"
                    onMouseEnter={() => setHover(key)} onMouseLeave={() => setHover(null)}
                    onFocus={() => setHover(key)} onBlur={() => setHover(null)}
                    onKeyDown={e => {
                      if (e.key === "Escape") setHover(null)
                      const next = e.key === "ArrowLeft" ? e.currentTarget.previousElementSibling
                        : e.key === "ArrowRight" ? e.currentTarget.nextElementSibling : null
                      if (next instanceof HTMLElement) { e.preventDefault(); next.focus() }
                    }}
                    onClick={e => {
                      if (time === null) { link?.point(null); setHover(key); return }
                      setHover(null)
                      link?.point(selected ? null : { ts: time, source, touch: "pointerType" in e.nativeEvent && e.nativeEvent.pointerType === "touch", locked: true })
                    }}>
                    <span className={`block h-full rounded-[3px] ${show || active === i ? "outline outline-1 outline-foreground" : ""}`}
                      style={{ background: peak === null ? missed ? timeout : absent : fill(peak),
                        boxShadow: marked ? "inset 0 -3px " + timeout : undefined }} />
                    {show && (
                      <span role="tooltip" className="tnum pointer-events-none absolute bottom-full z-40 mb-1 block w-max max-w-full rounded-md border bg-popover px-3 py-2 text-left text-xs text-popover-foreground shadow-md [overflow-wrap:anywhere]"
                        style={{ left: anchor + "%", transform: `translateX(-${anchor}%)` }}>
                        <span className="block font-medium">{name} · {label}</span>
                        <span className="mt-1 block text-muted-foreground">{details}</span>
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
