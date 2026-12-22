import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from "react"
import { createPortal } from "react-dom"
import { ArrowDownRight, ChevronLeft, ChevronRight, LocateFixed, Maximize, Minimize, Minus, Pause, Play, Plus, X } from "lucide-react"
import { Dialog, Tooltip } from "radix-ui"

import {
  camera, clampLat, globeLabelHeight, globeProfile, graticule, inkWidthWith, layoutLabels, mapLabelText,
  GLOBE_LABEL, GLOBE_ZOOM, groupedRegionRows, paginateRegionRows, regionOf, VIEW, wrapLon, type GlobeNode,
} from "@/lib/globe"
import { MAP_INSET, flatCamera, flatNodes, mapHitAreas, mapViewport, wrappedMarkerX } from "@/lib/map"
import { flatGeographyProjection, geographyPaths, globeGeographyProjection } from "@/lib/map-geography"
import { flowMapBounds, globeFlowExtent, globeFlowPaths, globeFlowPoint, mapFlowPaths, prepareGlobeFlows } from "@/lib/map-flow"
import type { Node } from "@/lib/api"
import type { MapLocations } from "@/lib/map-locations"
import { useMapLink, useMapPreview } from "@/components/NodeMapLink"
import { Button } from "@/components/ui/button"

/**
 * 列表页顶部的节点地图。每个地点一枚信标，两种视图共用国界和国家高亮。
 *
 * 这一层负责 3D/2D 切换、重画、旋转、缩放、节点点击与地区筛选。
 * 数据（节点 → 针的落点）只在节点列表变了时算一次。
 *
 * 重画的节奏（这是它能不能在手机上呆着的关键，别随手改成每帧）：
 *   · 空闲时按档位的 `idleMs` 重画（medium 64ms ≈ 15fps，low 90ms ≈ 11fps），
 *     每帧只把经纬度往前推一点点，看起来是匀速自转，实际画的是 11~15 张/秒；
 *   · 拖拽时跟着指针事件走（指针多快就多快，一次事件一张）；
 *   · 钉住某个地区（点过侧栏）就不再自转，也不再重画。
 *   · 手动暂停、滚出视口、标签页在后台、系统开了「减弱动态效果」，都停。
 *
 * 鼠标拖动支持两个方向。触屏保留竖向页面滚动（`touch-action: pan-y`）。
 */
const WHEEL_ZOOM_DELTA = 80
const LABEL_FONT = 'ui-monospace, SFMono-Regular, "IBM Plex Mono", monospace'
const LABEL_EDGE_INSET = GLOBE_LABEL.sideOffset + GLOBE_LABEL.textOffset + MAP_INSET
const GLOBE_EDGE_INSET = 6
const FLOW_EDGE_INSET = 8
const MAP_MODE_KEY = "jikasei:map_mode"
const MAP_SPIN_KEY = "jikasei:map_spin"
const MAP_PAN_KEY = "jikasei:map_pan"
const profile = globeProfile("medium")
type MapMode = "3d" | "2d"
type View = { lon: number; lat: number }

// 只在主动定位时过渡。沿较短的经度方向重投影，底图、线路和命中区始终共用同一视角。
function useLocationMotion(mode: MapMode, key: string | null, { lon, lat }: View, reduced: boolean) {
  const last = useRef({ mode, key, lon, lat })
  const [position, setPosition] = useState<View | null>(null)
  useLayoutEffect(() => {
    const from = last.current
    if (!key && !from.key) return
    const dx = wrapLon(lon - from.lon), dy = lat - from.lat
    if (!key || key === from.key || mode !== from.mode || reduced || Math.hypot(dx, dy) < 1) {
      setPosition(null)
      return
    }
    const start = performance.now()
    let raf = 0
    const tick = (now: number) => {
      const t = Math.max(0, (now - start) / 240)
      if (t >= 1) { setPosition(null); return }
      const k = t * t * (3 - 2 * t)
      setPosition({ lon: wrapLon(from.lon + dx * k), lat: from.lat + dy * k })
      raf = requestAnimationFrame(tick)
    }
    tick(start)
    return () => cancelAnimationFrame(raf)
  }, [mode, key, lon, lat, reduced])
  const view = position ?? { lon, lat }
  useLayoutEffect(() => { last.current = { mode, key, ...view } })
  return view
}

function savedMode(): MapMode {
  try { return localStorage.getItem(MAP_MODE_KEY) === "2d" ? "2d" : "3d" } catch { return "3d" }
}

function savedMotion(key: string): boolean {
  try { return localStorage.getItem(key) !== "0" } catch { return true }
}

function saveMapPreference(key: string, value: string) {
  try { localStorage.setItem(key, value) } catch {
    // 浏览器不允许保存时，当前显示仍然生效。
  }
}

export function Globe({ nodes, locations, flowCenterId, mapPanSeconds, globeSpinSeconds, region, regionGroup, resultCount, onRegion, onOpen, onWarm }: {
  /** 顶部分组中的节点，用于地图画布和侧栏。 */
  nodes: Node[]
  locations: MapLocations
  flowCenterId: number | null
  mapPanSeconds: number
  globeSpinSeconds: number
  /** 选中的地区键。仅选分组时地区键为 null。 */
  region: string | null
  regionGroup: string | null
  resultCount: number
  onRegion: (key: string | null, group: string | null) => void
  onOpen: (id: number) => void
  /** 指针已经落到某台机器上：提前把详情那块 chunk 取回来（见 App 的 warmDetail）。 */
  onWarm: () => void
}) {
  const narrow = useNarrow()
  const preview = useMapPreview()
  const { points, byNode, target, setTarget, hoveredKey, setHoveredKey, focusedKey, setFocusedKey } = useMapLink()!
  const nodeById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes])
  const targetNode = target && nodeById.get(target.id)
  const targetPoint = target && byNode.get(target.id)
  const targetRegion = targetNode && regionOf(targetNode, locations)
  const linked = targetPoint ?? (preview !== null ? byNode.get(preview) : null)
  const linkedNode = targetNode ?? (preview !== null ? nodeById.get(preview) : null)
  // 合并显示的信标可能对应不同地区条目，侧栏仍以实际成员的地点和分组为准。
  const linkedRegion = targetRegion ?? (linkedNode && regionOf(linkedNode, locations))
  const returnButton = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (!target) return
    const button = returnButton.current
    button?.focus({ preventScroll: true })
    button?.closest(".globe-panel")?.scrollIntoView({ block: "start" })
  }, [target])
  const jumpToNode = (id?: number) => {
    setTarget(null)
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(id ? `[data-list-node="${id}"]` : "[data-list-node]")
      el?.focus({ preventScroll: true })
      el?.scrollIntoView({ block: "center" })
    })
  }
  const activeCodes = useMemo(() => new Set(points.map((point) => point.code)), [points])
  const pointByKey = useMemo(() => new Map(points.map((point) => [point.key, point])), [points])
  const flowNode = flowCenterId === null ? undefined : nodeById.get(flowCenterId)
  const flowPoint = flowNode && byNode.get(flowNode.id)
  const globeFlows = useMemo(() => flowNode && flowPoint ? prepareGlobeFlows(points, flowPoint, flowNode.online) : [], [points, flowPoint, flowNode])
  const rows = useMemo(() => groupedRegionRows(nodes, locations).flatMap(({ group, rows }) => rows.map((row) => ({ ...row, group }))), [nodes, locations])
  const sideBySide = useSyncExternalStore((notify) => subscribe(SIDE_BY_SIDE, notify), () => SIDE_BY_SIDE.matches)
  const regionHost = useRef<HTMLDivElement>(null)
  const [regionLayout, setRegionLayout] = useState({ height: sideBySide ? 180 : 236, columns: narrow ? 2 : 3, rowHeight: sideBySide ? 20 : 32, rowGap: 6, groupHeight: 28, groupGap: 8, pagerHeight: sideBySide ? 40 : 48 })
  useEffect(() => {
    const el = regionHost.current
    if (!el || typeof ResizeObserver !== "function") return
    const observer = new ResizeObserver(() => {
      const list = el.querySelector<HTMLElement>(".globe-regions")
      const header = el.querySelector<HTMLElement>(".globe-side-header")
      const groups = el.querySelector<HTMLElement>(".globe-region-groups")
      const grid = el.querySelector<HTMLElement>(".globe-region-grid")
      const row = grid?.querySelector<HTMLElement>(".globe-reg")
      const heading = el.querySelector<HTMLElement>(".globe-region-group-title")
      if (!list || !header || !groups) return
      const rowHeight = row?.getBoundingClientRect().height ?? (sideBySide ? 20 : 32)
      const groupHeight = heading ? heading.getBoundingClientRect().height + parseFloat(getComputedStyle(heading).marginBottom) : 28
      const headerHeight = header.getBoundingClientRect().height + parseFloat(getComputedStyle(list).rowGap)
      const next = {
        height: sideBySide ? Math.max(groupHeight + rowHeight, Math.floor(el.clientHeight - headerHeight - 4)) : 236,
        columns: narrow ? 2 : 3,
        rowHeight,
        rowGap: grid ? parseFloat(getComputedStyle(grid).rowGap) : 6,
        groupHeight,
        groupGap: parseFloat(getComputedStyle(groups).rowGap),
        pagerHeight: sideBySide ? 40 : 48,
      }
      setRegionLayout((previous) => JSON.stringify(previous) === JSON.stringify(next) ? previous : next)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [sideBySide, narrow])
  const pagination = useMemo(() => {
    const complete = paginateRegionRows(rows, regionLayout)
    // 桌面侧栏高度由地图决定，多页时先为分页按钮留出空间，再计算可见条目。
    return sideBySide && complete.pages.length > 1
      ? paginateRegionRows(rows, { ...regionLayout, height: regionLayout.height - regionLayout.pagerHeight })
      : complete
  }, [rows, regionLayout, sideBySide])
  const regionPageKey = JSON.stringify([regionLayout, target?.id, rows.map((row) => [row.group, row.region.key])])
  const regionPages = pagination.pages.length
  const nextRegionPage = Math.max(0, pagination.pages.findIndex((page) => page.some((row) =>
    targetRegion ? row.region.key === targetRegion.key && row.group === (targetNode?.group ?? "")
      : (region === null || row.region.key === region) && (regionGroup === null || row.group === regionGroup))))
  const [regionPagination, setRegionPagination] = useState({ key: regionPageKey, page: nextRegionPage })
  if (regionPagination.key !== regionPageKey) setRegionPagination({ key: regionPageKey, page: nextRegionPage })
  const regionPage = regionPagination.key === regionPageKey ? Math.min(regionPagination.page, regionPages - 1) : nextRegionPage
  const pageRows = pagination.pages[regionPage]
  const pageGroups = [...new Set(pageRows.map((row) => row.group))].map((group) => ({ group, rows: pageRows.filter((row) => row.group === group) }))
  // 窄屏预留最高一页的高度与 4px 行内绘制/焦点余量，末页不跳动且不裁切。
  const regionListHeight = Math.max(32, ...pagination.heights) + 4

  // 初始视角与上游一致：东经 80°、北纬 30°（亚洲那一面，机器最密的地方）。
  const [freeView, setView] = useState({ lon: 80, lat: 30 })
  const [freeFlatView, setFlatView] = useState({ lon: 0, lat: 0 })
  const [mode, setMode] = useState<MapMode>(savedMode)
  const [rotating, setRotating] = useState(() => savedMotion(MAP_SPIN_KEY))
  const [panning, setPanning] = useState(() => savedMotion(MAP_PAN_KEY))
  const motionEnabled = mode === "2d" ? panning : rotating
  // 点过侧栏的地区就钉住：不再自转（否则刚飞过去又转走了）。
  const [pinned, setPinned] = useState(false)
  const [hoveredCopy, setHoveredCopy] = useState(false)
  const [dragging, setDragging] = useState(false)
  // 退场期间只保留地点键，避免关闭瞬间列表先变成空框。
  const [choice, setChoice] = useState<{ key: string; open: boolean } | null>(null)
  const choiceKey = choice?.key
  const [inView, setInView] = useState(true)
  const [zoom, setZoom] = useState<number>(GLOBE_ZOOM.default)
  // 上下各可平移四分之一地图视口高度，完整世界视图也可以拖动。
  const flatLatLimit = 45 * GLOBE_ZOOM.default / zoom
  // 临时定位仅覆盖视角。返回节点时恢复原来的视角、地区筛选和旋转偏好。
  const reduced = useReducedMotion()
  const located = pinned && region !== null
  const globeGoal = targetPoint ? { lon: wrapLon(targetPoint.ll[0]), lat: clampLat(targetPoint.ll[1]) } : freeView
  const flatGoal = targetPoint ? { lon: wrapLon(targetPoint.ll[0]), lat: targetPoint.ll[1] } : freeFlatView
  const destination = mode === "3d" ? globeGoal : { lon: flatGoal.lon, lat: Math.max(-flatLatLimit, Math.min(flatLatLimit, flatGoal.lat)) }
  const locationKey = targetPoint ? `node:${targetPoint.key}` : located ? `region:${region}` : null
  const view = useLocationMotion(mode, locationKey, destination, reduced)
  const zoomId = useId()
  const mapClipId = useId()
  const flowClipId = useId()
  const flowMaskId = useId()
  const beaconGlowId = useId()
  const choiceId = useId()
  const regionListId = useId()
  // 两种视图直接使用同一画布的 CSS 像素尺寸。
  const [fullscreen, setFullscreen] = useState(false)
  const fullButton = useRef<HTMLButtonElement>(null)
  const [fullBox, setFullBox] = useState<{ w: number; h: number } | null>(null)
  const [box, setBox] = useState<{ w: number; h: number } | null>(null)
  const flowExtent = useMemo(() => globeFlowExtent(globeFlows), [globeFlows])
  const edgeInset = globeFlows.length ? FLOW_EDGE_INSET : GLOBE_EDGE_INSET
  const inlineWidth = box?.w ?? VIEW.w
  const width = fullscreen ? fullBox?.w ?? inlineWidth : inlineWidth
  // 流向可用略高于 2:1 的画布，避免为抬高的弧线撑出大段空白。
  const flowHeight = globeFlows.length ? Math.min(inlineWidth * 9 / 16 + 2 * MAP_INSET, 330) : 0
  const baseHeight = Math.max(inlineWidth / 2 + MAP_INSET, narrow ? 0 : 260, flowHeight)
  const measureLabel = useMemo(() => {
    const context = document.createElement("canvas").getContext("2d")
    if (!context) return undefined
    context.font = `${GLOBE_LABEL.fontSize}px ${LABEL_FONT}`
    return (text: string) => context.measureText(text).width
  }, [])
  const longestLabel = useMemo(() => points.reduce((longest, { region }) => Math.max(longest,
    inkWidthWith(measureLabel, mapLabelText(region, "L")), inkWidthWith(measureLabel, mapLabelText(region, "R"))), 0), [points, measureLabel])
  // 保留默认球体大小与放大后的侧边留白，超出画布的文字由视口裁切。
  const shortLabelWidth = Math.min(longestLabel, inkWidthWith(measureLabel, "WWW"))
  const labelWidth = Math.min(longestLabel, width / 5, GLOBE_LABEL.fontSize * 6)
  const compactHeight = inlineWidth * 5 / 8 + 2 * MAP_INSET
  const labelHeight = globeLabelHeight(points.length)
  const labelSpace = narrow ? Math.min(compactHeight, labelHeight) : labelHeight
  const sharedHeight = Math.ceil(Math.max(baseHeight, labelSpace))
  const height = (fullscreen ? fullBox : box)?.h ?? sharedHeight
  const viewport = useMemo(() => mapViewport(width, height), [width, height])
  const frame = useMemo(() => {
    const { w, h, bounds } = viewport
    const cx = w / 2, cy = h / 2
    // 手机全屏无需为两侧文字留白，仍给信标和空间弧留出边距。
    if (fullscreen && narrow && mode === "3d") {
      const room = Math.min(cx, cy) - edgeInset
      return { w, h, cx, cy, r: Math.min(room, room / Math.max(1.2, flowExtent) * zoom / 100) }
    }
    const horizontalRoom = cx - LABEL_EDGE_INSET - shortLabelWidth
    const horizontal = Math.max(1, horizontalRoom * 100 / GLOBE_ZOOM.max)
    const vertical = (cy - edgeInset) / flowExtent * (fullscreen ? 0.92 : 1)
    // 极限倍率下，也给最外层弧线及两侧国家代码留出画布空间。
    const horizontalLimit = Math.max(1, Math.min(cx - LABEL_EDGE_INSET - labelWidth, horizontalRoom / flowExtent))
    const limit = narrow ? Math.min(horizontalLimit, cy - MAP_INSET) : horizontalLimit
    const r = mode === "2d" ? bounds.w / 2 : Math.min(Math.min(horizontal, vertical) * zoom / 100, limit)
    return { w, h, cx, cy, r }
  }, [mode, fullscreen, viewport, shortLabelWidth, labelWidth, edgeInset, flowExtent, narrow, zoom])
  const mapBounds = viewport.bounds
  const pageVisible = useSyncExternalStore(subscribeVisibility, () => !document.hidden)
  const labelSides = useRef(new Map<string, "L" | "R">())
  const host = useRef<HTMLDivElement>(null)
  const controls = useRef<HTMLDivElement>(null)
  const choiceHost = useRef<HTMLDivElement>(null)
  const returnFocus = useRef<SVGCircleElement | null>(null)
  const drag = useRef<{
    id: number; x: number; y: number; lon: number; lat: number; moved: boolean; scrolling: boolean
    /** pointerdown 那一刻压在谁身上（见 endDrag 的注释：click 的 target 不能再信）。 */
    pressed: string | null
    target: SVGCircleElement | null
  } | null>(null)

  // 名字、状态与成员始终取当前数据，避免选择列表保存旧节点快照。
  const hoveredPoint = hoveredKey ? pointByKey.get(hoveredKey) : undefined
  const focusedPoint = focusedKey ? pointByKey.get(focusedKey) : undefined
  const choicePoint = choiceKey ? pointByKey.get(choiceKey) : undefined
  const choiceMembers = choicePoint?.nodeIds.flatMap((id) => {
    const node = nodeById.get(id)
    return node ? [node] : []
  }) ?? []
  const choosing = !!choice?.open && choiceMembers.length > 1
  // 成员删除或筛选改变时取消失效交互，之后同一地区重新出现也不会自动重开窗口。
  if (choiceKey && choiceMembers.length < 2) setChoice(null)

  useLayoutEffect(() => {
    const el = host.current
    if (!el || typeof ResizeObserver !== "function") return
    const measure = fullscreen ? setFullBox : setBox
    const resize = () => {
      const r = el.getBoundingClientRect()
      measure((prev) => prev?.w === r.width && prev.h === r.height ? prev : { w: r.width, h: r.height })
    }
    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(el)
    return () => ro.disconnect()
  }, [fullscreen])

  useEffect(() => {
    const el = host.current
    if (!el) return
    let remaining = 0
    let lastWheel = 0
    let direction = 0
    const onWheel = (event: WheelEvent) => {
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? el.clientHeight : 1
      if (event.ctrlKey || event.metaKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return
      event.preventDefault()
      const delta = event.deltaY * unit
      const nextDirection = Math.sign(delta)
      // 单次小幅滚动也走一档，连续的小增量合并处理。
      remaining = event.timeStamp - lastWheel > 180 || nextDirection !== direction
        ? nextDirection * Math.max(Math.abs(delta), WHEEL_ZOOM_DELTA) : remaining + delta
      lastWheel = event.timeStamp
      direction = nextDirection
      const steps = Math.trunc(remaining / WHEEL_ZOOM_DELTA)
      if (!steps) return
      remaining -= steps * WHEEL_ZOOM_DELTA
      setZoom((value) => Math.max(GLOBE_ZOOM.min, Math.min(GLOBE_ZOOM.max, value - steps * GLOBE_ZOOM.step)))
    }
    el.addEventListener("wheel", onWheel, { passive: false })
    return () => el.removeEventListener("wheel", onWheel)
  }, [fullscreen])

  // 滚出视口就别再转了：列表很长时它一直在屏幕外空转，白烧 CPU。
  useEffect(() => {
    const el = host.current
    if (!el || typeof IntersectionObserver !== "function") return
    const io = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting), { rootMargin: "120px" })
    io.observe(el)
    return () => io.disconnect()
  }, [fullscreen])

  const secondsPerLoop = mode === "2d" ? mapPanSeconds : globeSpinSeconds
  const motionOn = motionEnabled && !located && !targetPoint
  const motionLabel = mode === "2d" ? (motionOn ? "暂停移动" : "开始移动") : (motionOn ? "暂停旋转" : "开始旋转")
  const spinning = motionOn && inView && pageVisible && !dragging && !reduced && !hoveredPoint && !focusedPoint && !choosing
  const flowPlaying = inView && pageVisible && !reduced && !dragging && !choosing

  useEffect(() => {
    if (!spinning) return
    let raf = 0
    const advance = mode === "2d" ? setFlatView : setView
    // 中心经度向东推进，等距矩形上的地物向左移动。只累计实际播放的时间。
    const degreesPerMs = 360 / (secondsPerLoop * 1000)
    let last = performance.now()
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick)
      // 按档位的节奏重画，不是每帧：地球一转就要把整块岸线重算一遍。
      if (now - last < profile.idleMs) return
      // 极慢帧最多推进 1 秒，避免主线程长时间阻塞后突然跳过一大截。
      const dt = Math.min(1000, now - last)
      last = now
      advance((v) => ({ ...v, lon: wrapLon(v.lon + dt * degreesPerMs) }))
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [mode, spinning, secondsPerLoop])

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button || !e.isPrimary || drag.current) return
    // ★ 命中要在这里认下来，不能等 click：下面 `setPointerCapture` 之后，浏览器把 click 的
    // target 改写成"抓着指针的那个元素"（也就是这个容器），于是 `closest('[data-node]')`
    // 永远返回空 —— 点针开机器会静默失效（实测过一次，页面什么都不报）。
    const pressed = (e.target as Element).closest?.<SVGCircleElement>(".hit[data-pin-key]") ?? null
    // 触屏随后生成的兼容 mousedown 会在选择窗口打开后清掉焦点；仅命中信标时抑制它。
    // pointerup/cancel 仍负责点击与拖拽，地图空白区域仍可正常滚动页面。
    if (pressed && e.pointerType === "touch") e.preventDefault()
    drag.current = {
      id: e.pointerId, x: e.clientX, y: e.clientY, lon: view.lon, lat: view.lat, moved: false,
      scrolling: false, pressed: pressed?.dataset.pinKey ?? null, target: pressed,
    }
    setDragging(true)
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // 指针已经没了（触屏上很常见）：照常走后面的 move/up，不影响拖拽。
    }
  }

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || e.pointerId !== d.id) return
    const dx = e.clientX - d.x
    const dy = e.clientY - d.y
    // 3px 以内不算拖：手指点一下总要抖一两个像素，当成拖就成了"点不动"。
    if (!d.moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return
    const isTouch = e.pointerType === "touch"
    if (!d.moved) {
      d.moved = true
      d.scrolling = isTouch && !fullscreen && Math.abs(dy) >= Math.abs(dx)
      // 指针按下到越过拖动阈值之间，定位可能还在转动。
      d.lon = view.lon
      d.lat = view.lat
    }
    if (d.scrolling) return
    if (target) setTarget(null)
    const mapDy = isTouch && !fullscreen ? 0 : dy
    setHoveredKey(null)
    setFocusedKey(null)
    if (document.activeElement instanceof SVGElement) document.activeElement.blur()
    e.preventDefault()
    // 系数与上游同（0.48 度/像素横向、0.36 纵向）；纬度夹在 ±78。
    if (mode === "3d") {
      d.lon = wrapLon(d.lon - dx * 0.48)
      d.lat = clampLat(d.lat + mapDy * 0.36)
      setView({ lon: d.lon, lat: d.lat })
    } else {
      const transform = e.currentTarget.querySelector("svg")?.getScreenCTM()
      const scaleX = transform?.a && Number.isFinite(transform.a) ? transform.a : 1
      const scaleY = transform?.d && Number.isFinite(transform.d) ? transform.d : 1
      const pixelsPerLongitude = scaleX * mapBounds.w / 360 * zoom / 100
      const pixelsPerLatitude = scaleY * mapBounds.h / 180 * zoom / 100
      d.lon = wrapLon(d.lon - dx / pixelsPerLongitude)
      d.lat = Math.max(-flatLatLimit, Math.min(flatLatLimit, d.lat + mapDy / pixelsPerLatitude))
      setFlatView({ lon: d.lon, lat: d.lat })
    }
    d.x = e.clientX
    d.y = e.clientY
  }

  /**
   * 收尾。`open` 为假是手势被浏览器接管（手机上竖着划滚页面走的是 pointercancel）——
   * 那一下绝不能当成"点了这台机器"。
   */
  const endDrag = (e: React.PointerEvent<HTMLDivElement>, open: boolean) => {
    const d = drag.current
    if (!d || e.pointerId !== d.id) return
    drag.current = null
    setDragging(false)
    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      // 同上：没抓着就没什么可放的。
    }
    // 先释放 capture，再打开选择窗口，避免把窗口里的下一次操作当成地图拖拽。
    if (open && !d.moved && d.pressed !== null) activatePoint(d.pressed, d.target)
  }

  const activatePoint = (key: string, target: SVGCircleElement | null) => {
    const point = pointByKey.get(key)
    if (!point) return
    const members = point.nodeIds.filter((id) => nodeById.has(id))
    if (!members.length) return
    onWarm()
    setHoveredKey(null)
    if (members.length === 1) onOpen(members[0])
    else {
      returnFocus.current = target
      setChoice({ key, open: true })
    }
  }

  const hoverPoint = (key: string, open: boolean, copy: boolean) => {
    if (open) setHoveredCopy(copy)
    setHoveredKey((current) => open ? key : current === key ? null : current)
  }

  const pick = (key: string | null, aim?: [number, number], group: string | null = null) => {
    setTarget(null)
    // 再点一次同一地区或分组，或用标题处的按钮清除地图筛选。
    if ((key === null && group === null) || (key === region && group === regionGroup)) {
      onRegion(null, null)
      setPinned(false)
      if (mode === "2d") setFlatView({ lon: 0, lat: 0 })
      return
    }
    onRegion(key, group)
    setPinned(Boolean(aim))
    if (aim) {
      setView({ lon: wrapLon(aim[0]), lat: clampLat(aim[1]) })
      setFlatView({ lon: wrapLon(aim[0]), lat: Math.max(-flatLatLimit, Math.min(flatLatLimit, aim[1])) })
    }
  }

  const chooseMode = (next: MapMode) => {
    setHoveredKey(null)
    setFocusedKey(null)
    setMode(next)
    saveMapPreference(MAP_MODE_KEY, next)
  }
  const toggleMotion = () => {
    const next = !motionOn
    if (targetPoint || located) {
      if (mode === "2d") setFlatView(view)
      else setView(view)
      setTarget(null)
    }
    if (mode === "2d") setPanning(next)
    else setRotating(next)
    if (next) setPinned(false)
    saveMapPreference(mode === "2d" ? MAP_PAN_KEY : MAP_SPIN_KEY, next ? "1" : "0")
  }

  const markerScale = zoom / 100

  // 只在相机、画布或国家集合变化时重新投影底图。
  const cam = camera(view.lon, view.lat, frame)
  const flat = useMemo(() => flatCamera(view.lon, view.lat, zoom, mapBounds), [view.lon, view.lat, zoom, mapBounds])
  const projection = useMemo(() => mode === "3d"
    ? globeGeographyProjection(view.lon, view.lat, frame)
    : flatGeographyProjection(flat), [mode, view.lon, view.lat, frame, flat])
  const geography = useMemo(() => geographyPaths(projection, activeCodes), [projection, activeCodes])
  const wires = mode === "3d" ? graticule(cam, profile, null) : []
  const flatPoints = mode === "2d" ? flatNodes(points, flat) : []
  const visibleGlobe = {
    view: frame,
    at(lon: number, lat: number) {
      const p = cam.at(lon, lat)
      return p && p.y >= 0 && p.y <= frame.h ? p : null
    },
  }
  // eslint-disable-next-line react/refs -- 圆心附近沿用上次的左右分配，避免旋转抖动。
  const globePlaced = mode === "3d" ? layoutLabels(visibleGlobe, points, labelSides.current, frame.r * flowExtent) : []
  const placed = mode === "3d" ? globePlaced : flatPoints.filter((point) => point.visible)
  const labels = narrow ? [] : globePlaced.flatMap((point) => point.labels)
  const globeCenter = mode === "3d" && flowPoint ? globeFlowPoint(cam, flowPoint.ll) : null
  const flatFlowCenter = flowPoint && flatPoints.find((point) => point.key === flowPoint.key)
  const flowCenter = globeCenter
    ? { px: globeCenter.x, py: globeCenter.y }
    : flatFlowCenter
  const flowCenterBack = globeCenter !== null && globeCenter.k <= 0.02
  const flowPaths = mode === "3d" ? globeFlowPaths(globeFlows, cam)
    : flowNode && flatFlowCenter ? mapFlowPaths(flatPoints, flatFlowCenter, flowNode.online, markerScale, flat) : []
  const flatBounds = mode === "2d" ? flowMapBounds(flat) : null
  const flowBounds = flowPaths.length ? flatBounds : null
  // 两侧的残片共用地点 ID，分别参与鼠标命中裁切，只保留一个键盘入口。
  const pins = [...placed]
  if (flatBounds) for (const point of placed) {
    const px = wrappedMarkerX(flat, point.px, 14 * markerScale)
    if (px !== null) pins.push({ ...point, px })
  }
  const markerXs = (x: number, radius: number) => {
    const copy = flatBounds ? wrappedMarkerX(flat, x, radius) : null
    return copy === null ? [x] : [x, copy]
  }
  // 不同城市的信标仍保留真实位置；重叠点击区按最近中心分开，不再被上层的针盖住。
  const hitAreas = mapHitAreas(pins, 9 * markerScale)
  const aim = region ? rows.find((row) => row.region.key === region)?.aim : undefined
  const projectedAim = aim ? (mode === "3d" ? cam.at(aim[0], aim[1]) : flat.at(aim[0], aim[1])) : null
  const marker = projectedAim && (!("visible" in projectedAim) || projectedAim.visible) ? projectedAim : null
  const flatHome = aim ? { lon: wrapLon(aim[0]), lat: 0 } : { lon: 0, lat: 0 }
  const zoomResetDisabled = zoom === GLOBE_ZOOM.default && (mode === "3d" || !!targetPoint || (view.lon === flatHome.lon && view.lat === flatHome.lat))

  const focusFullButton = (event: Event) => {
    event.preventDefault()
    fullButton.current?.focus({ preventScroll: true })
  }
  const changeFullscreen = (next: boolean) => {
    drag.current = null
    setDragging(false)
    setHoveredKey(null)
    setFocusedKey(null)
    setFullscreen(next)
  }
  // 两个容器共用一个相机和一套事件。切换时只挂载一张地图，首页保留原高度。
  const map = (
    <>
      <div className="globe-main" style={{ "--globe-shared-height": `${sharedHeight}px` } as CSSProperties}>
        <div
          ref={host}
          className="globe-atlas"
          data-drag={dragging ? "true" : "false"}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={(e) => endDrag(e, true)}
          onPointerCancel={(e) => endDrag(e, false)}
          onLostPointerCapture={(e) => endDrag(e, false)}
        >
          {/* 装饰层单独隐藏，信标提供有名称的键盘入口与多节点选择。 */}
          <svg data-map-canvas data-camera-longitude={mode === "3d" ? view.lon : flat.lon} data-camera-latitude={mode === "3d" ? view.lat : flat.lat} data-camera-cx={frame.cx} data-camera-cy={frame.cy} data-camera-r={frame.r} viewBox={`0 0 ${frame.w} ${frame.h}`} preserveAspectRatio="xMidYMid meet" role="group" aria-label="地图节点" focusable="false">
            <defs>
              {/* 中央保留与 2D 相同的底色，只在球缘叠加柔和暗影。 */}
              <radialGradient id="globe-shade" cx="38%" cy="36%" r="68%">
                <stop offset="0%" stopColor="var(--globe-rim)" stopOpacity="0" />
                <stop offset="70%" stopColor="var(--globe-rim)" stopOpacity="0" />
                <stop offset="100%" stopColor="var(--globe-rim)" stopOpacity="1" />
              </radialGradient>
              <rect data-map-bounds x={mapBounds.x} y={mapBounds.y} width={mapBounds.w} height={mapBounds.h} />
              <clipPath id={mapClipId}>
                <rect x={flatBounds?.x ?? mapBounds.x} y={mapBounds.y} width={flatBounds?.w ?? mapBounds.w} height={mapBounds.h} />
              </clipPath>
              {flowBounds && <clipPath id={flowClipId}>
                <rect x={flowBounds.x} y={flowBounds.y} width={flowBounds.w} height={flowBounds.h} />
              </clipPath>}
              {(["online", "offline"] as const).map((state) => (
                <radialGradient key={state} id={`${beaconGlowId}-${state}`}>
                  <stop offset="0%" stopColor={`var(--globe-pin-${state})`} stopOpacity="0.55" />
                  <stop offset="38%" stopColor={`var(--globe-pin-${state})`} stopOpacity="0.38" />
                  <stop offset="66%" stopColor={`var(--globe-pin-${state})`} stopOpacity="0.14" />
                  <stop offset="100%" stopColor={`var(--globe-pin-${state})`} stopOpacity="0" />
                </radialGradient>
              ))}
            </defs>
            <g aria-hidden="true">
            {mode === "3d" && <>
              <circle className="globe-ocean" cx={frame.cx} cy={frame.cy} r={frame.r} />
            </>}
            {geography.land && <path className="globe-land" d={geography.land} />}
            {geography.highlights.map(({ code, d }) => <path key={code} className="globe-country" data-map-country={code} d={d} />)}
            {geography.coast && <path className="globe-coast" d={geography.coast} />}
            {geography.borders && <path className="globe-border" d={geography.borders} />}
            {wires.map((wire, i) => (
              <path
                key={i}
                className="globe-wire"
                d={wire.d}
                strokeWidth={wire.width}
              />
            ))}
            {mode === "3d" && <circle className="globe-disk" cx={frame.cx} cy={frame.cy} r={frame.r} />}
            </g>
            {labels.length > 0 && (
              <g aria-hidden="true">
                {labels.map((label) => (
                  <path key={label.key} className="globe-stem" data-label-node={label.id} data-pin-key={label.key}
                    d={`M ${label.px} ${label.py} L ${label.lx.toFixed(1)} ${label.ly.toFixed(1)}`} />
                ))}
                {labels.map((label) => (
                  <text key={label.key} className="globe-label" data-linked={linked?.key === label.key || undefined} data-label-node={label.id} data-pin-key={label.key}
                    x={label.lx + (label.end ? -GLOBE_LABEL.textOffset : GLOBE_LABEL.textOffset)} y={label.ly + GLOBE_LABEL.textOffset}
                    fontFamily={LABEL_FONT} fontSize={GLOBE_LABEL.fontSize} strokeWidth={GLOBE_LABEL.strokeWidth} textAnchor={label.end ? "end" : "start"}>
                    {label.label}
                  </text>
                ))}
              </g>
            )}
            {/* 流动线和光点在引线上方绘制，两侧文字位于空间弧的范围外。 */}
            {flowPaths.length > 0 && (
              <g aria-hidden="true" clipPath={flowBounds ? `url(#${flowClipId})` : undefined}>
                {flowPaths.map((path, index) => (
                  <g key={path.key} className="globe-flow-route" data-map-flow-route={path.key} data-active={path.active}>
                    {path.front !== undefined && <defs>
                      <mask id={`${flowMaskId}-${index}`} maskUnits="userSpaceOnUse" x={0} y={0} width={frame.w} height={frame.h}>
                        <path d={path.front} fill="none" stroke="white" strokeWidth={6} strokeLinecap="round" strokeLinejoin="round" />
                      </mask>
                    </defs>}
                    {path.back && <path className="globe-flow-track globe-flow-back" d={path.back} />}
                    <path className="globe-flow-track" d={path.front ?? path.d} />
                    {path.wrappedD && <path className="globe-flow-track" d={path.wrappedD} />}
                    {path.active && mode === "2d" && (
                      <g className="globe-flow-pulse" style={{ animationDelay: `${path.delay}s` }}>
                        <path d={path.d} pathLength={100} />
                        {path.wrappedD && <path d={path.wrappedD} pathLength={100} />}
                      </g>
                    )}
                    {path.active && mode === "3d" && <>
                      {path.back && <path className="globe-flow-pulse globe-flow-pulse-back" d={path.d} pathLength={100} style={{ animationDelay: `${path.delay}s` }} />}
                      <path className="globe-flow-pulse" d={path.d} pathLength={100} mask={path.front !== undefined ? `url(#${flowMaskId}-${index})` : undefined} style={{ animationDelay: `${path.delay}s` }} />
                    </>}
                  </g>
                ))}
              </g>
            )}
            <g clipPath={mode === "2d" ? `url(#${mapClipId})` : undefined}>
              {flowCenter && markerXs(flowCenter.px, 10 * markerScale).map((x, i) => (
                <circle key={i} className="globe-flow-center" data-map-flow-center={flowNode?.id} data-back={flowCenterBack} cx={x} cy={flowCenter.py} r={8.7 * markerScale} aria-hidden="true" />
              ))}
              {marker && markerXs(marker.x, 9).map((x, i) => (
                <g key={i} className="globe-selected" aria-hidden="true">
                  <circle className="globe-selected-ring" cx={x} cy={marker.y} r={7} />
                  <circle className="globe-selected-core" cx={x} cy={marker.y} r={2.4} />
                </g>
              ))}
              {linked && pins.map((p, index) => p.key === linked.key && (
                <circle key={index} className="globe-link-ring" data-linked-pin={p.key} aria-hidden="true"
                  cx={p.px} cy={p.py} r={12 * markerScale} />
              ))}
              {pins.map((p, index) => {
                const copy = index >= placed.length
                return <Pin key={copy ? `wrap:${p.key}` : p.key} p={p} copy={copy} hitArea={hitAreas[index]}
                  members={p.nodeIds.flatMap((id) => { const node = nodeById.get(id); return node ? [node] : [] })}
                  markerScale={markerScale} glowId={beaconGlowId} active={hoveredKey === p.key || focusedKey === p.key || linked?.key === p.key}
                  tooltipOpen={hoveredKey === p.key && hoveredCopy === copy && !dragging && !choosing} choiceId={choiceId}
                  choosing={choiceKey === p.key && choosing} onHover={hoverPoint} onFocus={setFocusedKey} onActivate={activatePoint} onWarm={onWarm} />
              })}
            </g>
          </svg>
        </div>
        <div ref={controls} className="globe-toolbar">
          <div className="globe-map-controls" role="group" aria-label="地图显示方式">
            <Button variant="ghost" size="sm" className="globe-mode-button" data-map-control="mode-3d" aria-label="3D 地球" title="3D 地球" aria-pressed={mode === "3d"} onClick={() => chooseMode("3d")}>3D<span className="globe-mode-label">地球</span></Button>
            <Button variant="ghost" size="sm" className="globe-mode-button" data-map-control="mode-2d" aria-label="2D 地图" title="2D 地图" aria-pressed={mode === "2d"} onClick={() => chooseMode("2d")}>2D<span className="globe-mode-label">地图</span></Button>
            <Button variant="ghost" size="sm" className="globe-spin-button" data-map-control="spin" disabled={reduced} aria-label={motionLabel} aria-pressed={motionOn} title={reduced ? "系统已开启减弱动态效果" : motionLabel} onClick={toggleMotion}>
              {motionOn ? <Pause /> : <Play />}<span className="globe-spin-label">{motionLabel}</span>
            </Button>
            <Button ref={fullButton} variant="ghost" size="icon-sm" className="globe-full-button" data-map-control="fullscreen"
              aria-label={fullscreen ? "退出全屏" : "全屏地图"} title={fullscreen ? "退出全屏" : "全屏地图"}
              onClick={() => changeFullscreen(!fullscreen)}>
              {fullscreen ? <Minimize /> : <Maximize />}
            </Button>
          </div>
          <div className="globe-controls" role="group" aria-label="地图缩放">
            <Button variant="ghost" size="icon-sm" className="globe-zoom-button" aria-label="缩小地球" title="缩小地球" disabled={zoom <= GLOBE_ZOOM.min} onClick={() => setZoom((value) => Math.max(GLOBE_ZOOM.min, value - 10))}>
              <Minus />
            </Button>
            <input id={zoomId} type="range" min={GLOBE_ZOOM.min} max={GLOBE_ZOOM.max} step={GLOBE_ZOOM.step} value={zoom} aria-label="地球缩放比例" aria-valuetext={`${zoom}%`} onChange={(event) => setZoom(Number(event.target.value))} />
            <Button variant="ghost" size="icon-sm" className="globe-zoom-button" aria-label="放大地球" title="放大地球" disabled={zoom >= GLOBE_ZOOM.max} onClick={() => setZoom((value) => Math.min(GLOBE_ZOOM.max, value + 10))}>
              <Plus />
            </Button>
            <output htmlFor={zoomId} className="tnum">{zoom}%</output>
            <Button variant="ghost" size="sm" className="globe-zoom-reset" aria-label="重置地球缩放" title="恢复默认缩放比例" disabled={zoomResetDisabled} onClick={() => { setZoom(GLOBE_ZOOM.default); if (mode === "2d" && !targetPoint) setFlatView(flatHome) }}>重置</Button>
          </div>
        </div>
      </div>

      <Dialog.Root open={choosing} onOpenChange={(open) => { if (!open && choiceKey) setChoice({ key: choiceKey, open: false }) }}>
        <Dialog.Portal>
          <Dialog.Overlay className="globe-node-overlay" data-map-node-overlay />
          <Dialog.Content ref={choiceHost} id={choiceId} className="globe-node-dialog" data-map-node-dialog aria-modal="true" onOpenAutoFocus={(event) => {
            event.preventDefault()
            choiceHost.current?.querySelector<HTMLButtonElement>("[data-map-node-option]")?.focus()
          }} onCloseAutoFocus={(event) => {
            event.preventDefault()
            setChoice(current => current?.open ? current : null)
            if (!host.current?.isConnected) return
            if (returnFocus.current?.isConnected) returnFocus.current.focus({ preventScroll: true })
            else controls.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true })
          }}>
            <div className="globe-node-heading">
              <div>
                <Dialog.Title>选择节点</Dialog.Title>
                <Dialog.Description>{choicePoint?.region.label} · {choiceMembers.length} 台节点</Dialog.Description>
              </div>
              <Dialog.Close asChild><Button variant="ghost" size="icon-sm" aria-label="关闭节点选择" data-map-node-close><X /></Button></Dialog.Close>
            </div>
            <ul className="globe-node-options">
              {choiceMembers.map((node) => (
                <li key={node.id}>
                  <button type="button" data-map-node-option={node.id} data-online={node.online ? "1" : "0"} onPointerEnter={onWarm} onFocus={onWarm} onClick={() => {
                    if (!nodeById.has(node.id) || !choicePoint?.nodeIds.includes(node.id)) return
                    setChoice(null)
                    onWarm()
                    onOpen(node.id)
                  }}>
                    <span className="globe-node-name" data-map-node-name>{node.name}</span>
                    <span className="globe-node-status">{node.online ? "在线" : "离线"}</span>
                    <ChevronRight aria-hidden="true" size={16} />
                  </button>
                </li>
              ))}
            </ul>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  )

  return (
    <Tooltip.Provider delayDuration={0}>
    <section className="globe-panel" aria-label="节点地图" data-map-mode={mode} data-map-spin={motionEnabled ? "true" : "false"} data-map-spinning={spinning ? "true" : "false"} data-marker-pulse={inView && pageVisible && !reduced ? "true" : "false"} data-map-flow-playing={flowPoint ? flowPlaying : undefined}>
      {targetNode && targetRegion && (
        <div className="globe-location" data-map-location={targetNode.id}
          onKeyDown={(event) => { if (event.key === "Escape") jumpToNode(targetNode.id) }}>
          <LocateFixed className="size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 truncate font-medium" title={targetNode.name}>{targetNode.name}</span>
          <span className="mr-auto max-w-[30%] truncate text-muted-foreground" title={targetRegion.label}>{targetRegion.label}</span>
          <Button ref={returnButton} type="button" size="xs" variant="ghost" data-return-node=""
            aria-label={`返回节点 ${targetNode.name} · ${targetRegion.label}`} onClick={() => jumpToNode(targetNode.id)}>
            返回节点<ArrowDownRight aria-hidden="true" />
          </Button>
          <Button type="button" size="icon-xs" variant="ghost" aria-label="结束节点定位" title="结束节点定位"
            onClick={() => { setTarget(null); controls.current?.querySelector("button")?.focus({ preventScroll: true }) }}>
            <X aria-hidden="true" />
          </Button>
        </div>
      )}
      {fullscreen ? (
        <>
          <div className="globe-main" aria-hidden="true"><div style={{ height: sharedHeight }} /></div>
          {createPortal(
            <Dialog.Root open onOpenChange={changeFullscreen}>
              <Dialog.Overlay className="fixed inset-0 z-40 bg-card" />
              <Dialog.Content className="globe-fullscreen" aria-describedby={undefined}
                data-marker-pulse={inView && pageVisible && !reduced} data-map-flow-playing={flowPoint ? flowPlaying : undefined}
                onOpenAutoFocus={focusFullButton} onCloseAutoFocus={focusFullButton}>
                <Dialog.Title className="sr-only">全屏地图</Dialog.Title>
                {map}
              </Dialog.Content>
            </Dialog.Root>, document.body)}
        </>
      ) : map}

      <aside className="globe-side">
        <div ref={regionHost} className="globe-side-inner" style={{ "--globe-region-list-height": `${regionListHeight}px` } as CSSProperties}>
          <div id={regionListId} className="globe-regions" data-region-page={regionPage + 1} data-region-pages={regionPages} data-region-total={rows.length}>
            <header className="globe-side-header">
              <h2 className="globe-side-title">
                <span>地区分布</span>
                {located && <span className="globe-side-status">已定位</span>}
              </h2>
              {(region !== null || regionGroup !== null) && resultCount > 0 && (
                <Button type="button" size="xs" variant="ghost" data-region-results="" onClick={() => jumpToNode()}>
                  查看节点<ArrowDownRight aria-hidden="true" />
                </Button>
              )}
              {(region !== null || regionGroup !== null) && (
                <Button type="button" variant="ghost" size="icon-xs" className="text-muted-foreground"
                  aria-label="清除地区筛选" title="清除地区筛选" onClick={() => pick(null)}>
                  <X aria-hidden="true" />
                </Button>
              )}
              <span className="globe-side-count">{rows.length}</span>
            </header>
            <div className="globe-region-groups">
              {pageGroups.map(({ group, rows }) => (
                <section className="globe-region-group" key={group} aria-label={group || "未分组"}>
                  <h3 className="globe-region-group-title">
                    <button type="button" title={group || "未分组"} aria-pressed={region === null && regionGroup === group}
                      onClick={() => pick(null, undefined, group)}>{group || "未分组"}</button>
                  </h3>
                  <div className="globe-region-grid">
                    {rows.map((row) => (
                      <button
                        key={row.region.key}
                        type="button"
                        className="globe-reg"
                        data-linked={(linkedRegion?.key === row.region.key && (linkedNode?.group ?? "") === group) || undefined}
                        data-region-code={row.region.code}
                        data-region-key={row.region.key}
                        data-region-group={group}
                        aria-pressed={region === row.region.key && (regionGroup === null || regionGroup === group)}
                        onClick={() => pick(row.region.key, row.aim, group)}
                        title={`${group || "未分组"} · ${row.region.label}${row.region.code ? ` · ${row.region.code}` : ""} · ${row.count} 台${row.offline > 0 ? ` · ${row.offline} 台离线` : ""}`}
                      >
                        <span>
                          <RegionFlag code={row.region.code} />
                          {row.region.label}
                        </span>
                        <b>
                          {row.count}
                          {row.offline > 0 && <i className="globe-reg-dot" aria-hidden="true" />}
                        </b>
                      </button>
                    ))}
                  </div>
                </section>
              ))}
              {rows.length === 0 && <p className="text-xs text-muted-foreground">暂无可定位的地区</p>}
            </div>
          </div>
          {regionPages > 1 && <nav className="globe-region-pager" aria-label="地区分页">
            <Button type="button" variant="ghost" size="icon-sm" aria-label="上一页地区" aria-controls={regionListId} disabled={regionPage === 0} onClick={() => setRegionPagination({ key: regionPageKey, page: regionPage - 1 })}>
              <ChevronLeft aria-hidden="true" />
            </Button>
            <span className="tnum" aria-live="polite" aria-atomic="true">{regionPage + 1} / {regionPages} 页</span>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="下一页地区" aria-controls={regionListId} disabled={regionPage === regionPages - 1} onClick={() => setRegionPagination({ key: regionPageKey, page: regionPage + 1 })}>
              <ChevronRight aria-hidden="true" />
            </Button>
          </nav>}
        </div>
      </aside>
    </section>
    </Tooltip.Provider>
  )
}

/**
 * 100% 时的柔光信标：核心 6.4px、外圈 11.52px（含描边）、光晕 15.04px，随缩放同步变化。
 * 在线绿芯绿圈，离线红芯红圈带短横，部分离线绿芯红圈；核心常亮且不描黑边。
 * 每个地点只有一个信标及命中区域，名称和成员列表通过提示框显示。
 */
function Pin({ p, copy, hitArea, members, markerScale, glowId, active, tooltipOpen, choiceId, choosing, onHover, onFocus, onActivate, onWarm }: {
  p: GlobeNode & { px: number; py: number }
  copy: boolean
  hitArea: string
  members: Node[]
  markerScale: number
  glowId: string
  active: boolean
  tooltipOpen: boolean
  choiceId: string
  choosing: boolean
  onHover: (key: string, open: boolean, copy: boolean) => void
  onFocus: (key: string | null) => void
  onActivate: (key: string, target: SVGCircleElement | null) => void
  onWarm: () => void
}) {
  const hitClipId = useId()
  const cx = p.px
  const cy = p.py
  const state = p.offlineCount === 0 ? "online" : p.offlineCount === p.count ? "offline" : "mixed"
  const title = p.count > 1
    ? `${p.name}：在线 ${p.count - p.offlineCount} 台，离线 ${p.offlineCount} 台`
    : `${p.name} · ${state === "online" ? "在线" : "离线"}`
  return (
    <Tooltip.Root open={tooltipOpen} onOpenChange={(open) => onHover(p.key, open, copy)}>
    <g>
      <defs><clipPath id={hitClipId} clipPathUnits="userSpaceOnUse"><polygon points={hitArea} /></clipPath></defs>
      <g className="globe-beacon" aria-hidden="true" data-marker-active={active ? "true" : "false"} data-marker-state={state} transform={`translate(${cx} ${cy}) scale(${markerScale})`}>
        <g className="globe-beacon-shape">
        <circle className="globe-pin-halo" cx={0} cy={0} r={7.52} fill={`url(#${glowId}-${state === "online" ? "online" : "offline"})`} />
        <circle className="globe-pin-ring" cx={0} cy={0} r={5.44} />
        <circle className={state === "mixed" ? "globe-pin globe-pin-core" : "globe-pin"} data-marker-state={state} data-marker-x={cx} data-marker-y={cy} cx={0} cy={0} r={3.2} />
        {state === "offline"
          ? <path className="globe-pin-detail" d="M -1.376 0 L 1.376 0" />
          : <circle className="globe-pin-highlight" cx={-0.768} cy={-0.864} r={0.384} />}
        </g>
      </g>
      <Tooltip.Trigger asChild>
        <circle className="hit" cx={cx} cy={cy} r={9 * markerScale} clipPath={`url(#${hitClipId})`} fill="transparent" data-node={copy ? undefined : p.id} data-wrapped-node={copy ? p.id : undefined} data-pin-key={p.key} data-index={p.index} data-region={p.region.key} data-online={p.online ? "1" : "0"} data-count={p.count} data-offline-count={p.offlineCount} data-marker-state={state} role="button" aria-hidden={copy || undefined} tabIndex={copy ? -1 : 0} focusable="true" aria-label={title} aria-haspopup={p.count > 1 ? "dialog" : undefined} aria-expanded={p.count > 1 ? choosing : undefined} aria-controls={choosing ? choiceId : undefined}
          onPointerEnter={(event) => {
            // 相邻信标直接切换，避免旧 Tooltip 的缓冲区阻止新信标打开提示。
            if (event.pointerType !== "touch") onHover(p.key, true, copy)
          }}
          onFocus={(event) => {
            onFocus(p.key)
            onWarm()
            // pointercancel 后 Radix 的按下状态可能未复位，键盘焦点仍应显示成员提示。
            if (event.currentTarget.matches(":focus-visible")) onHover(p.key, true, copy)
          }} onBlur={() => onFocus(null)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return
            event.preventDefault()
            if (!event.repeat) onActivate(p.key, event.currentTarget)
          }}
          onClick={(event) => {
            // 读屏的合成激活没有 pointerdown/up；真实鼠标/触摸仍由 endDrag 分流。
            if (event.detail === 0) onActivate(p.key, event.currentTarget)
          }}
        />
      </Tooltip.Trigger>
    </g>
    <Tooltip.Portal>
      <Tooltip.Content className="globe-node-tooltip" data-map-tooltip={p.key} side="top" sideOffset={12} collisionPadding={12} aria-label={`${title}。${members.map((node) => `${node.name}，${node.online ? "在线" : "离线"}`).join("；")}`} onPointerDown={(event) => event.stopPropagation()}>
        <div className="globe-node-tooltip-heading">{p.count > 1 ? `${p.region.label} · ${members.length} 台节点` : p.region.label}</div>
        <ul>
          {members.map((node) => <li key={node.id} data-map-tooltip-member={node.id} data-online={node.online ? "1" : "0"}>
            <span className="globe-node-name" data-map-node-name>{node.name}</span>
            <span className="globe-node-status">{node.online ? "在线" : "离线"}</span>
          </li>)}
        </ul>
      </Tooltip.Content>
    </Tooltip.Portal>
    </Tooltip.Root>
  )
}

/** 地区那一行的旗子：与卡片上那面是同一套文件（`public/flags/<CC>.svg`）。取不到就不占位。 */
function RegionFlag({ code }: { code: string }) {
  const [missing, setMissing] = useState(false)
  if (!code || missing) return null
  return (
    <img
      className="globe-reg-flag"
      src={`/flags/${code}.svg`}
      alt=""
      width={16}
      height={12}
      loading="lazy"
      onError={() => setMissing(true)}
    />
  )
}

const NARROW = matchMedia("(max-width: 720px)")
const SIDE_BY_SIDE = matchMedia("(min-width: 900px)")
const REDUCE = matchMedia("(prefers-reduced-motion: reduce)")

function subscribe(query: MediaQueryList, notify: () => void) {
  query.addEventListener("change", notify)
  return () => query.removeEventListener("change", notify)
}

function subscribeVisibility(notify: () => void) {
  document.addEventListener("visibilitychange", notify)
  return () => document.removeEventListener("visibilitychange", notify)
}

/** 窄屏（≤720px）走 low 档。与上游不同的是：上游在这个宽度上干脆不画地球。 */
function useNarrow(): boolean {
  return useSyncExternalStore((notify) => subscribe(NARROW, notify), () => NARROW.matches)
}

/** 系统开了「减弱动态效果」就不自转（跟着系统设的改变，不是只在挂载时读一次）。 */
function useReducedMotion(): boolean {
  return useSyncExternalStore((notify) => subscribe(REDUCE, notify), () => REDUCE.matches)
}
