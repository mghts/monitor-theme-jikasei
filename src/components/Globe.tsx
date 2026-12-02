import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from "react"
import { ChevronLeft, ChevronRight, Minus, Pause, Play, Plus, X } from "lucide-react"
import { Dialog, Tooltip } from "radix-ui"

import {
  camera, clampLat, globeNodes, globeProfile, graticule, inkWidthWith, landPaths, layoutLabels,
  GLOBE_LABEL, GLOBE_ZOOM, prepareRings, groupedRegionRows, paginateRegionRows, VIEW, wrapLon, zoomView, type Placed, type PlacedLabel, type Quality,
} from "@/lib/globe"
import { COARSE_WORLD_OUTLINES, WORLD_OUTLINES } from "@/lib/world"
import { flatCamera, flatNodes, mapHitAreas, mapPaths, mapViewport, prepareMapRings, type FlatNode } from "@/lib/map"
import { flowMapBounds, globeFlowPaths, globeFlowPoint, globeFlowView, mapFlowPaths, prepareGlobeFlows } from "@/lib/map-flow"
import type { Node } from "@/lib/api"
import type { MapLocations } from "@/lib/map-locations"
import { Button } from "@/components/ui/button"

/**
 * 列表页顶部的「节点地球」：正射投影的一颗地球，每个地点一枚信标、一条引线连到左右两摞
 * 地点标签上，旁边列出地区。2D 只显示可点击的节点标记，地图按可用区域铺开。
 * 几何与排布在 `@/lib/globe` 与 `@/lib/map` 里。
 *
 * 这一层负责 3D/2D 切换、重画、旋转、缩放、节点点击与地区筛选。
 * 数据（节点 → 针的落点）只在节点列表变了时算一次。
 *
 * 重画的节奏（这是它能不能在手机上呆着的关键，别随手改成每帧）：
 *   · 空闲时按档位的 `idleMs` 重画（medium 64ms ≈ 15fps，low 90ms ≈ 11fps），
 *     每帧只把经纬度往前推一点点，看起来是匀速自转，实际画的是 11~15 张/秒；
 *   · 拖拽时跟着指针事件走（指针多快就多快，一次事件一张）；
 *   · 钉住某个地区（点过侧栏）就不再自转，也不再重画。
 *   · 手动暂停、2D 模式、滚出视口、标签页在后台、系统开了「减弱动态效果」，都停。
 *
 * 鼠标拖动支持两个方向。触屏保留竖向页面滚动（`touch-action: pan-y`）。
 */
/**
 * 标签的真实字宽（用户单位）：`canvas.measureText` 按 `.globe-label` 那一套字体量一次。
 *
 * 为什么要真量：上游那套「半角 5.05 / 全角 8.6」的估法**偏小一成**，而判「这行字放不放得下」
 * 是拿它算的 —— 估小了就把长名字留在原地，溢出的半句话被 SVG 的视口**直接裁掉**，
 * 页面上什么都不报（见 references/svg-globe-port.md 第 2 条）。真量之后：
 * 放得下的不再截、放不下的截到真放得下，两侧都不再有「半个字」。
 *
 * 量不出来（老浏览器 / 没有 canvas）返回 null，调用方退回估法。
 */
const LABEL_FONT_FAMILY = 'ui-monospace, SFMono-Regular, "IBM Plex Mono", monospace'
const LABEL_EDGE_INSET = GLOBE_LABEL.sideOffset + GLOBE_LABEL.textOffset + 3
const WHEEL_ZOOM_DELTA = 80
let labelCtx: CanvasRenderingContext2D | null | undefined
const MAP_MODE_KEY = "jikasei:map_mode"
const MAP_SPIN_KEY = "jikasei:map_spin"
type MapMode = "3d" | "2d"

function savedMode(): MapMode {
  try { return localStorage.getItem(MAP_MODE_KEY) === "2d" ? "2d" : "3d" } catch { return "3d" }
}

function savedRotation(): boolean {
  try { return localStorage.getItem(MAP_SPIN_KEY) !== "0" } catch { return true }
}

function saveMapPreference(key: string, value: string) {
  try { localStorage.setItem(key, value) } catch {
    // 浏览器不允许保存时，当前显示仍然生效。
  }
}

function measureLabel(text: string): number | null {
  if (labelCtx === undefined) {
    try {
      labelCtx = document.createElement("canvas").getContext("2d")
      if (labelCtx) labelCtx.font = `${GLOBE_LABEL.fontSize}px ${LABEL_FONT_FAMILY}`
    } catch {
      labelCtx = null
    }
  }
  if (!labelCtx) return null
  return labelCtx.measureText(text).width
}

function labelAnchor(label: PlacedLabel) {
  return {
    x: label.lx + (label.end ? -GLOBE_LABEL.textOffset : GLOBE_LABEL.textOffset),
    y: label.ly + GLOBE_LABEL.textOffset,
  }
}

export function Globe({ nodes, locations, flowCenterId, region, regionGroup, onRegion, onOpen, onWarm }: {
  /** 顶部分组中的节点，用于地图画布和侧栏。 */
  nodes: Node[]
  locations: MapLocations
  flowCenterId: number | null
  /** 选中的地区键。仅选分组时地区键为 null。 */
  region: string | null
  regionGroup: string | null
  onRegion: (key: string | null, group: string | null) => void
  onOpen: (id: number) => void
  /** 指针已经落到某台机器上：提前把详情那块 chunk 取回来（见 App 的 warmDetail）。 */
  onWarm: () => void
}) {
  const narrow = useNarrow()
  /**
   * ★ 窄屏（≤720px）**不再降档**。2026-10-07 站长看过手机上的 low 档之后说「地球太简陋了」——
   * 那一档只有 104 个点的粗岸线（一格 60° 的网、不画扫掠、不画引线），确实就是一张草图。
   * 现在跟桌面同档：detailed 岸线（79 环 / 1483 点，但每帧只投影**正面那一半**，约 500 点）、
   * 30° 经纬网与地点引线。代价是手机上每帧多做约 4 倍的点与路径字符串 ——
   * **真机若发烫或掉帧，回退就是下面那个开关改回 `true`（一行）**，别犹豫。
   */
  const NARROW_LOW_TIER = false
  const quality: Quality = narrow && NARROW_LOW_TIER ? "low" : "medium"
  const profile = useMemo(() => globeProfile(quality), [quality])
  const prep = useMemo(
    () => prepareRings(profile.land === "coarse" ? COARSE_WORLD_OUTLINES : WORLD_OUTLINES),
    [profile],
  )
  const flatPrep = useMemo(() => prepareMapRings(WORLD_OUTLINES), [])
  const points = useMemo(() => globeNodes(nodes, locations), [nodes, locations])
  const labelCount = points.length
  const pointByKey = useMemo(() => new Map(points.map((point) => [point.key, point])), [points])
  const nodeById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes])
  const flowNode = flowCenterId === null ? undefined : nodeById.get(flowCenterId)
  const flowPoint = flowNode && points.find((point) => point.nodeIds.includes(flowNode.id))
  const globeFlows = useMemo(() => flowNode && flowPoint ? prepareGlobeFlows(points, flowPoint, flowNode.online) : [], [points, flowPoint, flowNode])
  const rows = useMemo(() => groupedRegionRows(nodes, locations).flatMap(({ group, rows }) => rows.map((row) => ({ ...row, group }))), [nodes, locations])
  const sideBySide = useSyncExternalStore((notify) => subscribe(SIDE_BY_SIDE, notify), () => SIDE_BY_SIDE.matches)
  const regionHost = useRef<HTMLDivElement>(null)
  const [regionLayout, setRegionLayout] = useState({ height: sideBySide ? 180 : 236, columns: narrow ? 2 : 3, rowHeight: sideBySide ? 20 : 32, rowGap: 6, groupHeight: 30, groupGap: 10, pagerHeight: sideBySide ? 40 : 48 })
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
      const groupHeight = heading ? heading.getBoundingClientRect().height + parseFloat(getComputedStyle(heading).marginBottom) : 30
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
  const regionPageKey = JSON.stringify([regionLayout, rows.map((row) => [row.group, row.region.key])])
  const regionPages = pagination.pages.length
  const nextRegionPage = Math.max(0, pagination.pages.findIndex((page) => page.some((row) =>
    (region === null || row.region.key === region) && (regionGroup === null || row.group === regionGroup))))
  const [regionPagination, setRegionPagination] = useState({ key: regionPageKey, page: nextRegionPage })
  if (regionPagination.key !== regionPageKey) setRegionPagination({ key: regionPageKey, page: nextRegionPage })
  const regionPage = regionPagination.key === regionPageKey ? Math.min(regionPagination.page, regionPages - 1) : nextRegionPage
  const pageRows = pagination.pages[regionPage]
  const pageGroups = [...new Set(pageRows.map((row) => row.group))].map((group) => ({ group, rows: pageRows.filter((row) => row.group === group) }))
  // 窄屏预留最高一页的高度与 4px 行内绘制/焦点余量，末页不跳动且不裁切。
  const regionListHeight = Math.max(32, ...pagination.heights) + 4

  // 初始视角与上游一致：东经 80°、北纬 30°（亚洲那一面，机器最密的地方）。
  const [view, setView] = useState({ lon: 80, lat: 30 })
  const [flatView, setFlatView] = useState({ lon: 0, lat: 0 })
  const [mode, setMode] = useState<MapMode>(savedMode)
  const [rotating, setRotating] = useState(savedRotation)
  // 点过侧栏的地区就钉住：不再自转（否则刚飞过去又转走了）。
  const [pinned, setPinned] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [hoveredKey, setHoveredKey] = useState<string | null>(null)
  const [focusedKey, setFocusedKey] = useState<string | null>(null)
  const [choiceKey, setChoiceKey] = useState<string | null>(null)
  const [inView, setInView] = useState(true)
  const [zoom, setZoom] = useState<number>(GLOBE_ZOOM.default)
  // 上下各可平移四分之一地图视口高度，完整世界视图也可以拖动。
  const flatLatLimit = 45 * GLOBE_ZOOM.default / zoom
  const flatLat = Math.max(-flatLatLimit, Math.min(flatLatLimit, flatView.lat))
  const zoomId = useId()
  const mapClipId = useId()
  const flowClipId = useId()
  const flowMaskId = useId()
  const flowLabelMaskId = useId()
  const beaconGlowId = useId()
  const choiceId = useId()
  const regionListId = useId()
  // 画布实际像素尺寸：3D 用来计算标签留白，2D 用来适配完整地图。
  const [box, setBox] = useState<{ w: number; h: number } | null>(null)
  const viewport = useMemo(() => mapViewport(box?.w, box?.h), [box])
  const globeViewport = useMemo(() => {
    const base = zoomView(GLOBE_ZOOM.default, labelCount)
    return globeFlows.length ? globeFlowView(base) : base
  }, [labelCount, globeFlows.length])
  const frame = mode === "2d"
    ? { w: viewport.w, h: viewport.h, cx: viewport.w / 2, cy: viewport.bounds.y + viewport.bounds.h / 2, r: viewport.bounds.w / 2 }
    : { ...globeViewport, r: globeViewport.r * zoom / GLOBE_ZOOM.default }
  const mapBounds = viewport.bounds
  const reduced = useReducedMotion()
  const pageVisible = useSyncExternalStore(subscribeVisibility, () => !document.hidden)
  // 标签左右侧的记忆：跨帧保留，圆心附近 ±18 的机器才不会左右闪。布局函数就地写它。
  const sides = useRef(new Map<string, "L" | "R">())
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
  const choosing = choiceMembers.length > 1
  // 成员删除或筛选改变时取消失效交互，之后同一地区重新出现也不会自动重开窗口。
  if (hoveredKey && !hoveredPoint) setHoveredKey(null)
  if (focusedKey && !focusedPoint) setFocusedKey(null)
  if (choiceKey && !choosing) setChoiceKey(null)

  useEffect(() => {
    const el = host.current
    if (!el || typeof ResizeObserver !== "function") return
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect()
      setBox((prev) => prev?.w === r.width && prev.h === r.height ? prev : { w: r.width, h: r.height })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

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
  }, [])

  // 滚出视口就别再转了：列表很长时它一直在屏幕外空转，白烧 CPU。
  useEffect(() => {
    const el = host.current
    if (!el || typeof IntersectionObserver !== "function") return
    const io = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting), { rootMargin: "120px" })
    io.observe(el)
    return () => io.disconnect()
  }, [])

  const located = pinned && region !== null
  const rotationOn = rotating && !located
  const spinning = mode === "3d" && rotating && inView && pageVisible && !dragging && !located && !reduced && !hoveredPoint && !focusedPoint && !choosing
  const flowPlaying = inView && pageVisible && !reduced && !dragging && !choosing

  useEffect(() => {
    if (!spinning) return
    let raf = 0
    let last = performance.now()
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick)
      // 按档位的节奏重画，不是每帧：地球一转就要把整块岸线重算一遍。
      if (now - last < profile.idleMs) return
      // 极慢帧最多推进 1 秒，避免主线程长时间阻塞后突然跳过一大截。
      const dt = Math.min(1000, now - last)
      last = now
      setView((v) => ({ ...v, lon: wrapLon(v.lon + dt * 0.0075) }))
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [spinning, profile.idleMs])

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button || !e.isPrimary || drag.current) return
    // ★ 命中要在这里认下来，不能等 click：下面 `setPointerCapture` 之后，浏览器把 click 的
    // target 改写成"抓着指针的那个元素"（也就是这个容器），于是 `closest('[data-node]')`
    // 永远返回空 —— 点针开机器会静默失效（实测过一次，页面什么都不报）。
    const pressed = (e.target as Element).closest?.<SVGCircleElement>("[data-node]") ?? null
    // 触屏随后生成的兼容 mousedown 会在选择窗口打开后清掉焦点；仅命中信标时抑制它。
    // pointerup/cancel 仍负责点击与拖拽，地图空白区域仍可正常滚动页面。
    if (pressed && e.pointerType === "touch") e.preventDefault()
    drag.current = {
      id: e.pointerId, x: e.clientX, y: e.clientY, lon: mode === "3d" ? view.lon : flatView.lon, lat: mode === "3d" ? view.lat : flatLat, moved: false,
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
      d.scrolling = isTouch && Math.abs(dy) >= Math.abs(dx)
    }
    if (d.scrolling) return
    const mapDy = isTouch ? 0 : dy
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
      setChoiceKey(key)
    }
  }

  const hoverPoint = (key: string, open: boolean) => {
    setHoveredKey((current) => open ? key : current === key ? null : current)
  }

  const pick = (key: string | null, aim?: [number, number], group: string | null = null) => {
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
  const toggleRotation = () => {
    const next = !rotationOn
    setRotating(next)
    if (next) setPinned(false)
    saveMapPreference(MAP_SPIN_KEY, next ? "1" : "0")
  }

  /**
   * 画布留白。★ 这不是装饰，是**防裁**：
   *
   * SVG 根元素的视口就是它的裁切框，`preserveAspectRatio="xMidYMid meet"` 只在
   * **容器比画布宽**（桌面那种 830px 宽的格子）时才会在两侧留下空白 —— 那时标签可以
   * 溢到 viewBox 外面去，上游正是靠这块空白吸收长名字的。窄屏（手机上 390 宽、画布
   * 460）是"按宽度贴合"的，两侧一个像素的空白都没有，于是比 126 个用户单位还长的名字
   * 会被直接裁掉 —— 屏幕上只看到半句话，页面什么都不会报。
   *
   * 所以这里量出容器实际比例、算出每侧还剩多少余量，不够就把 viewBox 往两边撑开
   * （最多各 36，其余长名字省略）。画布与左右留白按默认倍率计算，缩放时只调整标签宽度。
   */
  // 真量函数：一次量不出来（老浏览器）就整个退回估法，别每帧都试。
  const measured = useMemo(() => {
    const probe = measureLabel("W")
    return probe === null ? undefined : (text: string) => measureLabel(text) as number
  }, [])
  const globeCanvas = useMemo(() => {
    const { w, h, cx, r } = globeViewport
    const plain = { pad: 0, viewBox: `0 0 ${w} ${h}` }
    if (!box || !points.length) return plain
    const ink = Math.max(0, ...points.map((point) => inkWidthWith(measured, `${point.code} · ${point.region.label}`)))
    const scale = Math.min(box.w / w, box.h / h)
    // 一侧还剩多少余量（用户单位）：宽屏是"容器比画布宽"留下的空白，窄屏约等于 0。
    // 手机按最终 viewBox 宽度决定高度，左右余量只由 pad 提供，避免高度与 pad 相互反馈。
    const room = narrow ? 0 : (box.w / scale - w) / 2
    // 撑开最多 36：再长宁可截字（见 labelMax），也不能让地球被挤小一圈 ——
    // 460 的画布撑到 532 已经让圆盘小 13%，再多就不是"复刻"那个地球了。
    const labelRoom = cx - r - LABEL_EDGE_INSET
    const pad = Math.max(0, Math.min(36, ink - (labelRoom + room)))
    return { pad, viewBox: `${-pad} 0 ${w + pad * 2} ${h}` }
  }, [box, points, measured, globeViewport, narrow])
  const canvas = mode === "2d"
    ? { pad: 0, viewBox: `0 0 ${viewport.w} ${viewport.h}` }
    : globeCanvas
  // 两种模式共用默认倍率的画布尺寸；宽屏也为完整的 2:1 世界预留足够高度。
  const sharedHeight = Math.max(260 * globeViewport.h / VIEW.h, (box?.w ?? 0) / 2 + 8)
  const mobileHeight = box
    ? Math.max(box.w / 2 + 8, Math.min(250 * globeViewport.h / VIEW.h, box.w * globeViewport.h / (globeViewport.w + globeCanvas.pad * 2)))
    : 180
  // 100% 保留获批信标大小，再按缩放倍率同步核心、光晕和命中区域。
  const pixelScale = box && box.w > 0 && box.h > 0
    ? Math.max((frame.w + canvas.pad * 2) / box.w, frame.h / box.h)
    : 1
  const markerScale = pixelScale * zoom / 100
  // 把真实画布边缘换算成 SVG 坐标，同时计入 preserveAspectRatio 留出的空白。
  const canvasWidth = box ? box.w * pixelScale : frame.w + canvas.pad * 2
  const canvasHeight = box ? box.h * pixelScale : frame.h
  const canvasLeft = frame.cx - canvasWidth / 2
  const canvasTop = frame.cy - canvasHeight / 2
  const labelMax = canvasWidth / 2 - frame.r - LABEL_EDGE_INSET

  // ★ 每一帧在这里算一遍：岸线（几百个点）、经纬网和节点标记。
  // 这些函数都是纯的（标签左右侧的记忆那个 Map 由调用方持有），没有副作用。
  const cam = camera(view.lon, view.lat, frame)
  const flat = flatCamera(flatView.lon, flatLat, zoom, mapBounds)
  const land = mode === "3d" ? landPaths(cam, prep) : mapPaths(flat, flatPrep)
  const wires = mode === "3d" ? graticule(cam, profile, null) : []
  const flatPoints = mode === "2d" ? flatNodes(points, flat) : []
  // ★ 这里读 ref 是有意的，也是这套排布必须的：那两个字是**跨帧记忆**——
  // 圆心附近 ±18 的机器（正在转到中缝上的那几台）如果每帧重新判左右，标签会在两摞之间
  // 来回跳。读它是幂等的：同一帧算多少次结果都一样，只是把"上一帧选的那一侧"记下来。
  const visibleGlobe = {
    view: frame,
    at(lon: number, lat: number) {
      const point = cam.at(lon, lat)
      return point && point.y >= canvasTop && point.y <= canvasTop + canvasHeight ? point : null
    },
  }
  // eslint-disable-next-line react/refs -- 跨帧记忆，见上
  const globePlaced = mode === "3d" ? layoutLabels(visibleGlobe, points, sides.current, labelMax, frame.cx, measured) : []
  const placed = mode === "3d" ? globePlaced : flatPoints.filter((point) => point.visible)
  const globeCenter = mode === "3d" && flowPoint ? globeFlowPoint(cam, flowPoint.ll) : null
  const flatFlowCenter = flowPoint && flatPoints.find((point) => point.key === flowPoint.key)
  const flowCenter = globeCenter
    ? { px: globeCenter.x, py: globeCenter.y }
    : flatFlowCenter
  const flowCenterBack = globeCenter !== null && globeCenter.k <= 0.02
  const flowPaths = mode === "3d" ? globeFlowPaths(globeFlows, cam)
    : flowNode && flatFlowCenter ? mapFlowPaths(flatPoints, flatFlowCenter, flowNode.online, markerScale, flat) : []
  const flowBounds = mode === "2d" && flowPaths.length ? flowMapBounds(flat) : null
  const flowLabels = flowPaths.length > 0 ? globePlaced.flatMap((point) => point.labels) : []
  // 保留 8px 可见空隙，并给 2px 的光点描边预留一半宽度。
  const flowLabelGap = 9 * pixelScale
  // 不同城市的信标仍保留真实位置；重叠点击区按最近中心分开，不再被上层的针盖住。
  const hitAreas = mapHitAreas(placed, 9 * markerScale)
  const aim = region ? rows.find((row) => row.region.key === region)?.aim : undefined
  const projectedAim = aim ? (mode === "3d" ? cam.at(aim[0], aim[1]) : flat.at(aim[0], aim[1])) : null
  const marker = projectedAim && (!("visible" in projectedAim) || projectedAim.visible) ? projectedAim : null
  const flatHome = aim ? { lon: wrapLon(aim[0]), lat: 0 } : { lon: 0, lat: 0 }
  const zoomResetDisabled = zoom === GLOBE_ZOOM.default && (mode === "3d" || (flatView.lon === flatHome.lon && flatLat === flatHome.lat))

  return (
    <Tooltip.Provider delayDuration={0}>
    <section className="globe-panel" aria-label="节点地图" data-map-mode={mode} data-map-spin={rotating ? "true" : "false"} data-map-spinning={spinning ? "true" : "false"} data-marker-pulse={inView && pageVisible && !reduced ? "true" : "false"} data-map-flow-playing={flowPoint ? flowPlaying : undefined}>
      <div className="globe-main" style={{ "--globe-shared-height": `${sharedHeight}px`, "--globe-mobile-height": `${mobileHeight}px` } as CSSProperties}>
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
          <svg data-map-canvas data-camera-longitude={mode === "3d" ? view.lon : flat.lon} data-camera-latitude={mode === "3d" ? view.lat : flat.lat} data-camera-cx={frame.cx} data-camera-cy={frame.cy} data-camera-r={frame.r} viewBox={canvas.viewBox} preserveAspectRatio="xMidYMid meet" role="group" aria-label="地图节点" focusable="false">
            <defs>
              {/* 中央保留与 2D 相同的底色，只在球缘叠加柔和暗影。 */}
              <radialGradient id="globe-shade" cx="38%" cy="36%" r="68%">
                <stop offset="0%" stopColor="var(--globe-rim)" stopOpacity="0" />
                <stop offset="70%" stopColor="var(--globe-rim)" stopOpacity="0" />
                <stop offset="100%" stopColor="var(--globe-rim)" stopOpacity="1" />
              </radialGradient>
              <clipPath id={mapClipId}>
                <rect data-map-bounds x={mapBounds.x} y={mapBounds.y} width={mapBounds.w} height={mapBounds.h} />
              </clipPath>
              {flowBounds && <clipPath id={flowClipId}>
                <rect x={flowBounds.x} y={flowBounds.y} width={flowBounds.w} height={flowBounds.h} />
              </clipPath>}
              {flowLabels.length > 0 && (
                <mask id={flowLabelMaskId} data-map-flow-label-mask maskUnits="userSpaceOnUse"
                  x={canvasLeft} y={canvasTop} width={canvasWidth} height={canvasHeight}>
                  <rect x={canvasLeft} y={canvasTop} width={canvasWidth} height={canvasHeight} fill="white" />
                  {/* 用当前帧的字宽给线和光点让出空白，也保留标签引线。 */}
                  {flowLabels.map((label) => {
                    const { x, y } = labelAnchor(label)
                    const halfStroke = GLOBE_LABEL.strokeWidth / 2
                    const left = label.end ? x - label.width + halfStroke : x - halfStroke
                    const top = y - GLOBE_LABEL.fontSize - halfStroke
                    const height = GLOBE_LABEL.fontSize * 1.4 + GLOBE_LABEL.strokeWidth
                    return <rect key={label.key} x={left - flowLabelGap} y={top - flowLabelGap}
                      width={label.width + 2 * flowLabelGap} height={height + 2 * flowLabelGap} fill="black" />
                  })}
                </mask>
              )}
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
            {land.fill && <path className="globe-land" d={land.fill} />}
            {land.stroke && <path className="globe-coast" d={land.stroke} />}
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
            {flowPaths.length > 0 && (
              <g aria-hidden="true" clipPath={flowBounds ? `url(#${flowClipId})` : undefined}
                mask={flowLabels.length > 0 ? `url(#${flowLabelMaskId})` : undefined}>
                {flowPaths.map((path, index) => (
                  <g key={path.key} className="globe-flow-route" data-map-flow-route={path.key} data-active={path.active}>
                    {path.front !== undefined && <defs>
                      <mask id={`${flowMaskId}-${index}`} maskUnits="userSpaceOnUse" x={canvasLeft} y={canvasTop} width={canvasWidth} height={canvasHeight}>
                        <path d={path.front} fill="none" stroke="white" strokeWidth={6 * pixelScale} strokeLinecap="round" strokeLinejoin="round" />
                      </mask>
                    </defs>}
                    {path.back && <path className="globe-flow-track globe-flow-back" d={path.back} />}
                    <path className="globe-flow-track" d={path.front ?? path.d} />
                    {path.active && <>
                      {path.back && <path className="globe-flow-pulse globe-flow-pulse-back" d={path.d} pathLength={100} style={{ animationDelay: `${path.delay}s` }} />}
                      <path className="globe-flow-pulse" d={path.d} pathLength={100} mask={path.front !== undefined ? `url(#${flowMaskId}-${index})` : undefined} style={{ animationDelay: `${path.delay}s` }} />
                    </>}
                  </g>
                ))}
              </g>
            )}
            <g clipPath={mode === "2d" ? `url(#${mapClipId})` : undefined}>
              {flowCenter && (
                <circle className="globe-flow-center" data-map-flow-center={flowNode?.id} data-back={flowCenterBack} cx={flowCenter.px} cy={flowCenter.py} r={8.7 * markerScale} aria-hidden="true" />
              )}
              {marker && (
              <g className="globe-selected" aria-hidden="true">
                <circle className="globe-selected-ring" cx={marker.x} cy={marker.y} r={7} />
                <circle className="globe-selected-core" cx={marker.x} cy={marker.y} r={2.4} />
              </g>
              )}
              {placed.map((p, index) => (
                <Pin key={p.key} p={p} hitArea={hitAreas[index]} members={p.nodeIds.flatMap((id) => { const node = nodeById.get(id); return node ? [node] : [] })} markerScale={markerScale} glowId={beaconGlowId} active={hoveredKey === p.key || focusedKey === p.key} tooltipOpen={hoveredKey === p.key && !dragging && !choosing} choiceId={choiceId} choosing={choiceKey === p.key && choosing} onHover={hoverPoint} onFocus={setFocusedKey} onActivate={activatePoint} onWarm={onWarm} />
              ))}
            </g>
          </svg>
        </div>
        <div ref={controls} className="globe-toolbar">
          <div className="globe-map-controls" role="group" aria-label="地图显示方式">
            <Button variant="ghost" size="sm" className="globe-mode-button" data-map-control="mode-3d" aria-label="3D 地球" title="3D 地球" aria-pressed={mode === "3d"} onClick={() => chooseMode("3d")}>3D<span className="globe-mode-label">地球</span></Button>
            <Button variant="ghost" size="sm" className="globe-mode-button" data-map-control="mode-2d" aria-label="2D 地图" title="2D 地图" aria-pressed={mode === "2d"} onClick={() => chooseMode("2d")}>2D<span className="globe-mode-label">地图</span></Button>
            <Button variant="ghost" size="sm" className="globe-spin-button" data-map-control="spin" disabled={mode === "2d" || reduced} aria-label={mode === "2d" ? "静态地图" : rotationOn ? "暂停旋转" : "开始旋转"} aria-pressed={mode === "3d" && rotationOn} title={mode === "2d" ? "2D 地图保持静止" : reduced ? "系统已开启减弱动态效果" : rotationOn ? "暂停地球自动旋转" : "开始地球自动旋转"} onClick={toggleRotation}>
              {mode === "2d" || rotationOn ? <Pause /> : <Play />}<span className="globe-spin-label">{mode === "2d" ? "静态地图" : rotationOn ? "暂停旋转" : "开始旋转"}</span>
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
            <Button variant="ghost" size="sm" className="globe-zoom-reset" aria-label="重置地球缩放" title="恢复默认缩放比例" disabled={zoomResetDisabled} onClick={() => { setZoom(GLOBE_ZOOM.default); if (mode === "2d") setFlatView(flatHome) }}>重置</Button>
          </div>
        </div>
      </div>

      <Dialog.Root open={choosing} onOpenChange={(open) => { if (!open) setChoiceKey(null) }}>
        <Dialog.Portal>
          <Dialog.Overlay className="globe-node-overlay" data-map-node-overlay />
          <Dialog.Content ref={choiceHost} id={choiceId} className="globe-node-dialog" data-map-node-dialog aria-modal="true" onOpenAutoFocus={(event) => {
            event.preventDefault()
            choiceHost.current?.querySelector<HTMLButtonElement>("[data-map-node-option]")?.focus()
          }} onCloseAutoFocus={(event) => {
            event.preventDefault()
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
                    setChoiceKey(null)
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

      <aside className="globe-side">
        <div ref={regionHost} className="globe-side-inner" style={{ "--globe-region-list-height": `${regionListHeight}px` } as CSSProperties}>
          <div id={regionListId} className="globe-regions" data-region-page={regionPage + 1} data-region-pages={regionPages} data-region-total={rows.length}>
            <header className="globe-side-header">
              <h2 className="globe-side-title">
                <span>地区分布</span>
                {located && <span className="globe-side-status">已定位</span>}
              </h2>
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
 * 3D 每个地点一条引线及标签，2D 仅画标记；每个地点只有一个命中区域。
 */
function Pin({ p, hitArea, members, markerScale, glowId, active, tooltipOpen, choiceId, choosing, onHover, onFocus, onActivate, onWarm }: {
  p: Placed | FlatNode
  hitArea: string
  members: Node[]
  markerScale: number
  glowId: string
  active: boolean
  tooltipOpen: boolean
  choiceId: string
  choosing: boolean
  onHover: (key: string, open: boolean) => void
  onFocus: (key: string | null) => void
  onActivate: (key: string, target: SVGCircleElement | null) => void
  onWarm: () => void
}) {
  const hitClipId = useId()
  const cx = p.px
  const cy = p.py
  const labels = "labels" in p ? p.labels : []
  const state = p.offlineCount === 0 ? "online" : p.offlineCount === p.count ? "offline" : "mixed"
  const title = p.count > 1
    ? `${p.name}：在线 ${p.count - p.offlineCount} 台，离线 ${p.offlineCount} 台`
    : `${p.name} · ${state === "online" ? "在线" : "离线"}`
  return (
    <Tooltip.Root open={tooltipOpen} onOpenChange={(open) => onHover(p.key, open)}>
    <g>
      <defs><clipPath id={hitClipId} clipPathUnits="userSpaceOnUse"><polygon points={hitArea} /></clipPath></defs>
      {labels.map((label) => <path key={label.key} className="globe-stem" aria-hidden="true" data-label-node={label.id} data-pin-key={p.key} d={`M ${cx} ${cy} L ${label.lx.toFixed(1)} ${label.ly.toFixed(1)}`} />)}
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
      {labels.map((label) => <text key={label.key} className="globe-label" aria-hidden="true" data-label-node={label.id} data-pin-key={p.key}
        {...labelAnchor(label)} fontFamily={LABEL_FONT_FAMILY} fontSize={GLOBE_LABEL.fontSize} strokeWidth={GLOBE_LABEL.strokeWidth} textAnchor={label.end ? "end" : "start"}>
        {label.label}
      </text>)}
      <Tooltip.Trigger asChild>
        <circle className="hit" cx={cx} cy={cy} r={9 * markerScale} clipPath={`url(#${hitClipId})`} fill="transparent" data-node={p.id} data-pin-key={p.key} data-index={p.index} data-region={p.region.key} data-online={p.online ? "1" : "0"} data-count={p.count} data-offline-count={p.offlineCount} data-marker-state={state} role="button" tabIndex={0} focusable="true" aria-label={title} aria-haspopup={p.count > 1 ? "dialog" : undefined} aria-expanded={p.count > 1 ? choosing : undefined} aria-controls={choosing ? choiceId : undefined}
          onPointerEnter={(event) => {
            // 相邻信标直接切换，避免旧 Tooltip 的缓冲区阻止新信标打开提示。
            if (event.pointerType !== "touch") onHover(p.key, true)
          }}
          onFocus={(event) => {
            onFocus(p.key)
            onWarm()
            // pointercancel 后 Radix 的按下状态可能未复位，键盘焦点仍应显示成员提示。
            if (event.currentTarget.matches(":focus-visible")) onHover(p.key, true)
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
        <div className="globe-node-tooltip-heading">{p.count > 1 ? `${p.region.label} · ${members.length} 台节点` : "节点"}</div>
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
