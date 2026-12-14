import { createContext, useContext, useMemo, useState, type ReactNode } from "react"
import type { Node } from "@/lib/api"
import { globeNodes, type GlobeNode } from "@/lib/globe"
import type { MapLocations } from "@/lib/map-locations"

// 地图和列表共享同一批信标。成员按 ID 关联，不能靠名称或国家码推断。
function useLinkState(nodes: Node[], shown: Node[], locations: MapLocations, enabled: boolean) {
  const points = useMemo(() => enabled ? globeNodes(nodes, locations) : [], [nodes, locations, enabled])
  const byNode = useMemo(() => {
    const result = new Map<number, GlobeNode>()
    for (const point of points) for (const id of point.nodeIds) result.set(id, point)
    return result
  }, [points])
  const [hoveredKey, setHoveredKey] = useState<string | null>(null)
  const [focusedKey, setFocusedKey] = useState<string | null>(null)
  const [preview, setPreview] = useState<number | null>(null)
  const [target, setTarget] = useState<{ id: number } | null>(null)
  const visible = (id: number) => byNode.has(id) && shown.some((node) => node.id === id)
  if (target !== null && !visible(target.id)) setTarget(null)
  if (preview !== null && !visible(preview)) setPreview(null)
  if (hoveredKey !== null && !points.some((point) => point.key === hoveredKey)) setHoveredKey(null)
  if (focusedKey !== null && !points.some((point) => point.key === focusedKey)) setFocusedKey(null)
  // 指针在列表中移动时，只有地图需要收到新的预览 ID。
  const link = useMemo(() => ({ points, byNode, hoveredKey, setHoveredKey, focusedKey, setFocusedKey, setPreview, target, setTarget }),
    [points, byNode, hoveredKey, focusedKey, target])
  return { link, preview }
}

const LinkContext = createContext<ReturnType<typeof useLinkState>["link"] | null>(null)
const PreviewContext = createContext<number | null>(null)

export function NodeMapLink({ nodes, shown, locations, enabled, children }: {
  nodes: Node[]
  shown: Node[]
  locations: MapLocations
  enabled: boolean
  children: ReactNode
}) {
  const { link, preview } = useLinkState(nodes, shown, locations, enabled)
  return (
    <LinkContext value={enabled ? link : null}>
      <PreviewContext value={preview}>{children}</PreviewContext>
    </LinkContext>
  )
}

export function useMapPreview() {
  return useContext(PreviewContext)
}

export function useMapLink() {
  return useContext(LinkContext)
}

export function useLinkedNode(id: number) {
  const link = useMapLink()
  const point = link?.byNode.get(id)
  if (!link || !point) return { "data-list-node": id }
  const highlight = link.target?.id === id || point.key === (link.hoveredKey ?? link.focusedKey)
  const clear = () => link.setPreview((current) => current === id ? null : current)
  return {
    "data-list-node": id,
    "data-map-highlight": highlight || undefined,
    onPointerEnter: (event: React.PointerEvent) => { if (event.pointerType === "mouse") link.setPreview(id) },
    onPointerLeave: clear,
    onFocusCapture: (event: React.FocusEvent) => {
      if (event.target.matches(":focus-visible")) link.setPreview(id)
    },
    onBlurCapture: clear,
  }
}
