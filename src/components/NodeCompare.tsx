import { createContext, lazy, Suspense, useContext, useState, type ReactNode } from "react"
import { Check, Columns2, X } from "lucide-react"
import { Dialog } from "radix-ui"

import { Button } from "@/components/ui/button"
import type { Node } from "@/lib/api"
import type { MapLocations } from "@/lib/map-locations"

const LIMIT = 4
const ComparePanel = lazy(() => import("./ComparePanel").catch(() => ({
  default: () => <p role="alert" className="p-6 text-sm">对比面板加载失败，请刷新页面重试。</p>,
})))

type Selection = {
  ids: number[] | null
  switchMode: () => void
  toggle: (id: number) => void
}
const CompareContext = createContext<Selection | null>(null)

export function CompareButton() {
  const selection = useContext(CompareContext)
  if (!selection) return null
  const active = selection.ids !== null
  return (
    <Button type="button" size="sm" variant={active ? "secondary" : "outline"} data-compare-mode=""
      className="tap tap-8 mt-1" aria-label="节点对比" aria-pressed={active}
      title={active ? "退出对比" : "选择节点对比"} onClick={selection.switchMode}>
      <Columns2 className="text-muted-foreground" aria-hidden="true" />
      <span className="hidden sm:inline">对比</span>
    </Button>
  )
}

/** 整张卡片或紧凑行作为切换按钮，国旗、收藏等子操作仍独立响应。 */
export function useCompareNode(id: number, original: () => void) {
  const selection = useContext(CompareContext)
  const active = selection?.ids
  const selected = active?.includes(id)
  const full = !selected && active?.length === LIMIT
  const activate = active ? () => selection.toggle(id) : original
  return {
    props: {
      "aria-pressed": selected,
      "data-compare-selected": selected,
      title: full ? "最多选择 4 台，请先移除一台" : undefined,
      onClick: activate,
      onKeyDown: (event: React.KeyboardEvent) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault()
          activate()
        }
      },
    },
    box: active && (
      <span aria-hidden="true" className={`grid size-4 shrink-0 place-items-center rounded-[4px] border ${selected
        ? "border-primary bg-primary text-primary-foreground" : full ? "opacity-40" : "border-muted-foreground/60"}`}>
        {selected && <Check className="size-3" strokeWidth={3} />}
      </span>
    ),
  }
}

export function NodeCompare({ nodes, locations, overrides, historyDays, children }: {
  nodes: Node[]
  locations: MapLocations
  overrides?: string
  historyDays?: number
  children: ReactNode
}) {
  const [ids, setIds] = useState<number[] | null>(null)
  const [open, setOpen] = useState(false)
  // 以完整快照为准，跨分组选择不丢失；撤回公开权限后不保留旧节点对象。
  const selected = ids?.flatMap((id) => {
    const node = nodes.find((item) => item.id === id)
    const confirmed = locations.confirmed.get(id)
    return node && confirmed ? { ...node, country: confirmed.code } : node ?? []
  }) ?? []
  if (ids && selected.length !== ids.length) setIds(selected.map((node) => node.id))
  if (open && selected.length < 2) setOpen(false)
  const switchMode = () => setIds(ids ? null : [])
  const toggle = (id: number) => setIds((current) => {
    if (!current) return null
    if (current.includes(id)) return current.filter((value) => value !== id)
    return current.length < LIMIT ? [...current, id] : current
  })
  return (
    <CompareContext value={nodes.length >= 2 || ids ? { ids, switchMode, toggle } : null}>
      {children}
      {ids && (
        <div data-compare-bar="" className="sticky bottom-3 z-30 mx-auto flex w-fit max-w-full flex-wrap items-center justify-center gap-2 rounded-xl border bg-card p-2 text-sm shadow-lg sm:gap-3">
          <span role="status" className="tnum pl-2 text-xs text-muted-foreground">
            {selected.length ? `已选 ${selected.length} / ${LIMIT}` : "选择 2–4 台"}
          </span>
          {selected.length > 0 && (
            <div className="order-first flex w-full gap-1 overflow-x-auto sm:order-none sm:w-auto">
              {selected.map((node) => (
                <Button key={node.id} size="sm" variant="secondary" className="max-w-36 lg:max-w-52" data-compare-remove={node.id}
                  aria-label={`移除 ${node.name}`} title={node.name} onClick={() => toggle(node.id)}>
                  <span className="truncate">{node.name}</span><X className="size-3" />
                </Button>
              ))}
            </div>
          )}
          <Dialog.Root open={open} onOpenChange={setOpen}>
            <Dialog.Trigger asChild>
              <Button size="sm" data-compare-view="" disabled={selected.length < 2}>查看对比</Button>
            </Dialog.Trigger>
            {/* 节点被撤回后立即卸载，只有正常关闭才播放退场动画。 */}
            {selected.length >= 2 && <Dialog.Portal>
              <Dialog.Overlay className="dialog-overlay fixed inset-0 z-[79] bg-black/40" />
              <Dialog.Content data-compare-panel="" className="compare-panel">
                <div className="flex items-center justify-between gap-3 px-4 pt-4 sm:px-6">
                  <Dialog.Title className="text-lg font-semibold">节点对比</Dialog.Title>
                  <Dialog.Description className="mr-auto text-xs text-muted-foreground">{selected.length} 台节点</Dialog.Description>
                  <Dialog.Close asChild><Button variant="ghost" size="icon-sm" aria-label="关闭节点对比"><X /></Button></Dialog.Close>
                </div>
                <Suspense fallback={<p role="status" className="p-6 text-sm">正在加载对比…</p>}>
                  <ComparePanel nodes={selected} overrides={overrides} historyDays={historyDays} />
                </Suspense>
              </Dialog.Content>
            </Dialog.Portal>}
          </Dialog.Root>
          <Button variant="ghost" size="sm" data-compare-exit="" onClick={switchMode}>退出</Button>
        </div>
      )}
    </CompareContext>
  )
}
