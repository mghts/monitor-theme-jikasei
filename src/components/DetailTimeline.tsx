import { createContext, useContext, useEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from "react"
import { Dialog } from "radix-ui"
import { RangeStats } from "@/components/RangeStats"
import { ArrowDownToLine, ChartNoAxesColumn, LockKeyhole, Scan, X } from "lucide-react"

import { api } from "@/lib/api"
import { bytes, rate } from "@/lib/format"
import { linkedTime, nearestTimeIndex, parseHistory, timeRangeIndices, withHistorySlot, type HistoryData } from "@/lib/history"

type Cursor = { ts: number; source: string; locked: boolean; touch: boolean }
type Range = [number, number]
type Link = {
  cursor: Cursor | null
  point: (next: Cursor | null) => void
  zoom: Range | null
  select: (range: Range | null) => void
  brush: Range | null
  preview: (range: Range | null) => void
  selecting: boolean
}

const Timeline = createContext<Link | null>(null)
export function useDetailTimeline() { return useContext(Timeline) }
const stamp = new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })

type Props = {
  id: number
  updatedAt: number
  hours: number
  latency: boolean
  data: HistoryData | null
  hidden: number[]
  children: ReactNode
  embedded: boolean
}

// 联动只在首次查看读数后加载另一种序列。同一份主历史内移动光标不重复请求。
function Readings({ id, hours, latency, data, hidden, ts }: Omit<Props, "children" | "embedded"> & { ts: number | null }) {
  const [other, setOther] = useState<HistoryData | "failed" | null>(null)
  useEffect(() => {
    const request = new AbortController()
    const series = latency ? "metrics" : "ping"
    const points = Math.round(innerWidth * (devicePixelRatio || 1))
    const timer = setTimeout(() => {
      withHistorySlot(() => api<unknown>(`/nodes/${id}/metrics?hours=${hours}&points=${points}&series=${series}`,
        { signal: request.signal }), request.signal)
        .then(raw => { if (!request.signal.aborted) setOther(parseHistory(raw, series)) })
        .catch(() => { if (!request.signal.aborted) setOther("failed") })
    }, 120)
    return () => { clearTimeout(timer); request.abort() }
  }, [id, hours, latency])
  const extra = other === "failed" ? null : other
  const metrics = latency ? extra : data
  const ping = latency ? data : extra
  const byTime = useMemo(() => {
    const map = new Map<number, HistoryData["ping"]>()
    for (const point of ping?.ping ?? []) {
      if (hidden.includes(point.task_id)) continue
      const time = point.ts * 1000
      const group = map.get(time) ?? []
      group.push(point)
      map.set(time, group)
    }
    return map
  }, [ping, hidden])
  if (ts === null) return null
  const rows = metrics?.metrics ?? []
  const sample = rows[nearestTimeIndex(rows, ts / 1000)]
  const m = sample?.ts * 1000 === ts ? sample : null
  const points = byTime.get(ts) ?? []
  const delays = points.flatMap(p => p.latency === null ? [] : [p.latency])
  const lost = points.length - delays.length
  const unavailable = other === "failed" ? "读取失败" : "…"
  const delay = !ping ? unavailable : !points.length ? "—" : !delays.length ? "无响应"
    : `${Math.max(...delays)} ms${lost ? ` · ${lost} 条无响应` : ""}`
  const items = [
    ["CPU", m?.cpu == null ? "—" : m.cpu.toFixed(1) + "%"],
    ["内存", m?.mem_used == null ? "—" : bytes(m.mem_used)],
    ["硬盘", m?.disk_used == null ? "—" : bytes(m.disk_used)],
    ["↓", m?.net_rx == null ? "—" : rate(m.net_rx)],
    ["↑", m?.net_tx == null ? "—" : rate(m.net_tx)],
    [delays.length > 1 ? "最高延迟" : "延迟", delay],
  ]
  return <div data-linked-readings="" className="grid grid-cols-3 gap-x-2 gap-y-1 text-xs max-sm:order-last max-sm:w-full sm:flex sm:flex-wrap sm:justify-center sm:gap-x-4">
    {items.map(([name, value], i) => (
      <span key={name} className="text-muted-foreground">{name} <span className="tnum font-medium text-foreground">{i < 5 && !metrics ? unavailable : value}</span></span>
    ))}
  </div>
}

export function DetailTimeline({ embedded, children, rows, onExport, ...props }: Props & { rows: { ts: number }[]; onExport: (trigger: HTMLButtonElement) => void }) {
  const [cursor, setCursor] = useState<Cursor | null>(null)
  const [zoom, setZoom] = useState<Range | null>(null)
  const [brush, preview] = useState<Range | null>(null)
  const [selecting, setSelecting] = useState(false)
  const [engaged, setEngaged] = useState(0)
  // 只在窗口滚动后纠正失效选区，刷新不能把锁定点挪到另一个样本。
  if (rows.length && zoom && !timeRangeIndices(rows, zoom)) setZoom(null)
  if (rows.length && cursor && (cursor.ts < rows[0].ts || cursor.ts > rows[rows.length - 1].ts)) {
    setCursor(null)
    setSelecting(false)
  }
  const point = (next: Cursor | null) => {
    if (next) setEngaged(props.updatedAt)
    else setSelecting(false)
    setCursor(next)
  }
  const select = (range: Range | null) => {
    setZoom(range)
    preview(null)
    point(null)
  }
  useEffect(() => {
    if (embedded || (!cursor && !brush && !zoom)) return
    function key(event: KeyboardEvent) {
      if (event.defaultPrevented || event.key !== "Escape") return
      if (!cursor && !brush) setZoom(null)
      setCursor(null)
      preview(null)
      setSelecting(false)
    }
    function outside(event: globalThis.PointerEvent) {
      if (cursor?.touch && !cursor.locked && event.target instanceof Element && !event.target.closest("[data-chart], [data-timeline], [data-range-stats]")) {
        setCursor(null)
        setSelecting(false)
      }
    }
    document.addEventListener("keydown", key)
    document.addEventListener("pointerdown", outside)
    return () => {
      document.removeEventListener("keydown", key)
      document.removeEventListener("pointerdown", outside)
    }
  }, [embedded, cursor, brush, zoom])
  if (embedded) return children
  const range = brush ?? zoom
  const active = cursor && !brush
  const actions = cursor?.touch || cursor?.locked || zoom
  return (
    <Timeline.Provider value={{ cursor, point, zoom, select, brush, preview, selecting }}>
      {children}
      {actions && !props.latency && <div aria-hidden="true" className="h-24 sm:h-12" />}
      <div data-timeline="" data-locked={cursor?.locked || undefined} data-reserve={actions ? "" : undefined} hidden={!cursor && !range}
        className="pointer-events-none fixed bottom-3 left-1/2 z-40 w-max max-w-[calc(100%-1.5rem)] -translate-x-1/2 rounded-xl border bg-popover px-3 py-2 text-popover-foreground shadow-md max-sm:w-full">
        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5">
          <div className="tnum flex items-center gap-1.5 text-xs font-medium max-sm:mr-auto">
            {cursor?.locked && !brush && <LockKeyhole aria-label="已锁定" className="size-3.5" />}
            {active ? stamp.format(cursor.ts) : range ? stamp.format(range[0]) + " – " + stamp.format(range[1]) : ""}
          </div>
          {(engaged === props.updatedAt || cursor) && props.data && <Readings key={props.updatedAt + ":" + props.latency} {...props} ts={active ? cursor.ts : null} />}
          {!brush && actions && (
            <div className="pointer-events-auto flex items-center gap-3 text-xs sm:border-l sm:pl-3">
              {cursor?.touch && <button type="button" className="tap tap-y-6 flex items-center gap-1 aria-pressed:font-semibold" aria-pressed={selecting}
                onClick={() => setSelecting(!selecting)}><Scan className="size-3.5" />{selecting ? "横拖选区" : "选区"}</button>}
              {zoom && props.data && (
                <Dialog.Root>
                  <Dialog.Trigger className="tap tap-y-6 flex items-center gap-1 whitespace-nowrap" data-stats-trigger="">
                    <ChartNoAxesColumn className="size-3.5" />区间统计
                  </Dialog.Trigger>
                  <Dialog.Portal>
                    <Dialog.Overlay className="dialog-overlay fixed inset-0 z-[79] bg-black/40" />
                    <RangeStats data={props.data} range={zoom} latency={props.latency} hidden={props.hidden} />
                  </Dialog.Portal>
                </Dialog.Root>
              )}
              {zoom && props.data && rows.length > 0 && (
                <button type="button" data-export-selection="" className="tap tap-y-6 flex items-center gap-1 whitespace-nowrap"
                  aria-haspopup="dialog" aria-label="导出选区" title="导出选区" onClick={e => onExport(e.currentTarget)}>
                  <ArrowDownToLine className="size-3.5" /><span className="max-sm:hidden">导出</span>
                </button>
              )}
              {zoom && <button type="button" data-zoom-reset="" className="tap tap-y-6" onClick={() => select(null)}>重置</button>}
              {cursor && (cursor.locked || cursor.touch) && <button type="button" aria-label="清除时间点" className="tap tap-y-6" onClick={() => point(null)}><X className="size-4" /></button>}
            </div>
          )}
        </div>
      </div>
    </Timeline.Provider>
  )
}

type Gesture = { id: number; start: number; x: number; y: number; moved: boolean; held: boolean; timer?: number }
const HOLD_MS = 480

export function useLinkedChart(source: string, rows: { ts: number }[], setY: (value: number | null) => void, step?: number) {
  const link = useContext(Timeline)
  const gesture = useRef<Gesture | null>(null)
  const [press, setPress] = useState<{ x: number; y: number } | null>(null)
  useEffect(() => () => { window.clearTimeout(gesture.current?.timer) }, [])
  if (!link) return null
  const { cursor, point, preview, select, selecting } = link
  const at = (event: MouseEvent<SVGRectElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    return linkedTime(rows, (event.clientX - box.left) / Math.max(1, box.width), link.zoom, step)
  }
  const cancel = () => {
    window.clearTimeout(gesture.current?.timer)
    gesture.current = null
    setPress(null)
    preview(null)
  }
  const handlers = {
    style: { cursor: "crosshair" },
    onContextMenu: (e: MouseEvent<SVGRectElement>) => e.preventDefault(),
    onMouseMove(e: MouseEvent<SVGRectElement>) {
      if (gesture.current || cursor?.locked || !rows.length) return
      setY(e.clientY - e.currentTarget.getBoundingClientRect().top)
      const ts = at(e)
      if (ts !== cursor?.ts || cursor.source !== source) point({ ts, source, locked: false, touch: false })
    },
    onMouseLeave() {
      if (!cursor?.locked && !cursor?.touch && !gesture.current && cursor?.source === source) point(null)
    },
    onPointerDown(e: PointerEvent<SVGRectElement>) {
      if (e.button !== 0 || !rows.length || gesture.current) return
      if (e.pointerType === "touch") {
        e.preventDefault()
        setY(null)
      }
      try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* 合成事件可能没有捕获目标 */ }
      const start = at(e)
      const g: Gesture = { id: e.pointerId, start, x: e.clientX, y: e.clientY, moved: false, held: false }
      gesture.current = g
      if (e.pointerType === "touch" && !selecting) {
        const rect = e.currentTarget.getBoundingClientRect()
        setPress({ x: e.clientX - rect.left, y: e.clientY - rect.top })
        g.timer = window.setTimeout(() => {
          g.held = true
          setPress(null)
          point({ ts: start, source, locked: true, touch: true })
        }, HOLD_MS)
      }
    },
    onPointerMove(e: PointerEvent<SVGRectElement>) {
      const g = gesture.current
      if (!g || g.id !== e.pointerId || g.held || !rows.length) return
      if (!g.moved && Math.hypot(e.clientX - g.x, e.clientY - g.y) < 6) return
      if (!g.moved) {
        window.clearTimeout(g.timer)
        setPress(null)
        if (Math.abs(e.clientY - g.y) > Math.abs(e.clientX - g.x)) {
          if (e.pointerType === "touch") cancel()
          return
        }
      }
      g.moved = true
      const ts = at(e)
      if (e.pointerType === "touch" && !selecting) {
        if (!cursor?.locked) point({ ts, source, locked: false, touch: true })
      } else preview([Math.min(g.start, ts), Math.max(g.start, ts)])
    },
    onPointerUp(e: PointerEvent<SVGRectElement>) {
      const g = gesture.current
      if (!g || g.id !== e.pointerId) return
      cancel()
      if (g.held || !rows.length) return
      const touch = e.pointerType === "touch"
      const ts = at(e)
      if (g.moved && (!touch || selecting)) {
        const lo = Math.min(g.start, ts), hi = Math.max(g.start, ts)
        if (nearestTimeIndex(rows, hi) - nearestTimeIndex(rows, lo) >= 2) select([lo, hi])
      } else if (!g.moved) {
        point(cursor?.locked ? null : { ts, source, locked: !touch, touch })
      }
    },
    onPointerCancel: cancel,
    onLostPointerCapture: () => { if (gesture.current) cancel() },
  }
  return { ...link, handlers, press, holdMs: HOLD_MS }
}
