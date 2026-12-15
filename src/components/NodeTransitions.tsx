import { Component, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"

const reduced = matchMedia("(prefers-reduced-motion: reduce)")
const easing = "cubic-bezier(.22,.7,.28,1)"
const rowOf = (id: number) => document.querySelector<HTMLElement>(`main [data-list-node="${id}"]`)
const tabs = () => document.querySelector<HTMLElement>("[data-node-toolbar] [role=group]")

export type ListPlace = { y: number; left: number; anchor?: { id: number; top: number; expanded: boolean; keyboard: boolean } }

function remember(id: number, fromList: boolean): ListPlace {
  const row = fromList ? rowOf(id) : null
  return {
    y: scrollY, left: tabs()?.scrollLeft ?? 0,
    anchor: row ? {
      id, top: row.getBoundingClientRect().top, expanded: row.getAttribute("aria-expanded") === "true",
      keyboard: row.matches(":focus-visible") || !!document.activeElement?.matches(":focus-visible"),
    } : undefined,
  }
}

function readId() {
  const match = location.pathname.match(/^\/node\/(\d+)/)
  return match ? Number(match[1]) : null
}

// 每条历史记录只记列表位置，不保存节点快照或搜索内容。地图入口只恢复滚动位置。
export function useNodeRoute() {
  const [route, setRoute] = useState<{ id: number | null; place?: ListPlace }>(() => ({ id: readId() }))
  const previous = useRef(route.id)
  useEffect(() => {
    const mode = history.scrollRestoration
    history.scrollRestoration = "manual"
    const sync = () => setRoute({ id: readId(), place: history.state?.jikaseiList })
    addEventListener("popstate", sync)
    return () => {
      removeEventListener("popstate", sync)
      history.scrollRestoration = mode
    }
  }, [])
  useLayoutEffect(() => {
    if (previous.current === route.id) return
    previous.current = route.id
    if (route.id !== null || !route.place) scrollTo(0, 0)
    // 只淡入正文，保留吸顶栏和图表浮层的定位参照。
    if (!reduced.matches) {
      const page = document.querySelector("main")?.animate?.([{ opacity: .48 }, { opacity: 1 }],
        { id: "node-page", duration: 180, easing })
      return () => page?.cancel()
    }
  }, [route])
  function go(id: number | null, fromList = false) {
    if (id === route.id) { scrollTo(0, 0); return }
    const place = id === null ? route.place : remember(id, fromList)
    if (route.id === null) history.replaceState({ ...history.state, jikaseiList: place }, "")
    history.pushState({ jikaseiList: place }, "", id === null ? "/" : `/node/${id}`)
    setRoute({ id, place })
  }
  return [route.id, go, route.place] as const
}

// 长列表分批挂载。只在返回时等待目标行及足够的滚动空间，之后不跟随实时更新。
export function useListReturn(place: ListPlace | undefined, count: number, total: number) {
  const pending = useRef(place)
  useLayoutEffect(() => {
    if (!pending.current || count >= total) return
    const cancel = () => { pending.current = undefined }
    const events = ["wheel", "touchstart", "keydown", "pointerdown"]
    for (const event of events) addEventListener(event, cancel, { passive: true })
    return () => { for (const event of events) removeEventListener(event, cancel) }
  }, [count, total])
  useLayoutEffect(() => {
    const saved = pending.current
    if (!saved) return
    const anchor = saved.anchor
    const row = anchor && Number.isSafeInteger(anchor.id) ? rowOf(anchor.id) : null
    if (anchor && !row && count < total) return
    const top = row && anchor ? scrollY + row.getBoundingClientRect().top - anchor.top : saved.y
    if (count < total && top + innerHeight > document.documentElement.scrollHeight) return
    pending.current = undefined
    const group = tabs()
    if (group) group.scrollLeft = saved.left
    scrollTo(0, top)
    if (anchor?.keyboard) row?.focus({ preventScroll: true })
  }, [count, total])
}

type Props = {
  children: ReactNode
  layout: string
  controls: readonly unknown[]
  items: readonly { id: number }[]
}

function visibleRows() {
  const rows = new Map<HTMLElement, DOMRect>()
  for (const row of document.querySelectorAll<HTMLElement>("main [data-list-node]")) {
    const rect = row.getBoundingClientRect()
    if (rect.top >= innerHeight) break
    if (rect.bottom > 0) rows.set(row, rect)
  }
  return rows
}

// 在 React 提交前读取旧位置，提交后只处理仍在视口内的元素。不复制旧节点或图表。
export class ListTransition extends Component<Props> {
  private animations = new Set<Animation>()

  getSnapshotBeforeUpdate(prev: Props) {
    const { layout, items, controls } = this.props
    const changed = prev.layout !== layout
    if (!changed) {
      if (reduced.matches || !controls.some((value, i) => value !== prev.controls[i])) return null
      if (items.length === prev.items.length && items.every((item, i) => item.id === prev.items[i].id)) return null
    }
    const rows = visibleRows()
    const edge = document.querySelector("header")?.getBoundingClientRect().bottom ?? 0
    const anchor = changed && (document.querySelector("[data-node-toolbar]")?.getBoundingClientRect().bottom ?? Infinity) <= edge
      ? [...rows].find(([, rect]) => rect.top + rect.height / 2 > edge) : undefined
    return { rows, anchor, changed, edge }
  }

  componentDidUpdate(_prev: Props, _state: unknown, before: ReturnType<ListTransition["getSnapshotBeforeUpdate"]>) {
    if (!before) return
    this.stop()
    if (before.anchor) {
      const [old, rect] = before.anchor
      const next = rowOf(Number(old.dataset.listNode))
      if (next) {
        const target = next.getBoundingClientRect()
        // 从高卡片切到紧凑行时，标题不能被吸顶栏盖住。
        scrollBy(0, target.top - Math.max(rect.top, before.edge + 4))
      }
    }
    if (reduced.matches || !Element.prototype.animate) return
    for (const [row, rect] of visibleRows()) {
      const old = before.changed ? null : before.rows.get(row)
      const dx = old ? old.left - rect.left : 0
      const dy = old ? old.top - rect.top : 6
      if (old && Math.abs(dx) + Math.abs(dy) < 1) continue
      // 跨列或长距离排序仅保留移动方向，避免文字交错或撑出横向滚动条。
      const ratio = Math.min(1, 12 / Math.hypot(dx, dy))
      const motion = row.animate([
        { opacity: old ? .6 : .35, translate: `${dx * ratio}px ${dy * ratio}px` },
        { opacity: 1, translate: "0px 0px" },
      ], { id: before.changed ? "node-layout" : "node-move", duration: before.changed ? 210 : 180, easing })
      this.animations.add(motion)
      motion.onfinish = motion.oncancel = () => { this.animations.delete(motion) }
    }
  }

  private stop() {
    for (const animation of this.animations) animation.cancel()
    this.animations.clear()
  }

  componentWillUnmount() { this.stop() }
  render() { return this.props.children }
}
