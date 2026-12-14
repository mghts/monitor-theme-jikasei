import { useState } from "react"
import type { Node } from "./api.ts"

const keys = { favorite: "jikasei:favorite_nodes", pin: "jikasei:pinned_nodes" }
type Mark = keyof typeof keys

function readIds(mark: Mark): Set<number> {
  try {
    const ids = JSON.parse(localStorage.getItem(keys[mark]) ?? "[]")
    if (Array.isArray(ids)) return new Set(ids.filter((id) => Number.isSafeInteger(id) && id > 0))
  } catch {
    // 忽略不可读或损坏的偏好。
  }
  return new Set()
}

export function useNodeMarks() {
  const [marks, setMarks] = useState(() => ({ favorite: readIds("favorite"), pin: readIds("pin") }))
  const toggle = (mark: Mark, id: number) => {
    const ids = new Set(marks[mark])
    if (!ids.delete(id)) ids.add(id)
    setMarks({ ...marks, [mark]: ids })
    try {
      if (ids.size) localStorage.setItem(keys[mark], JSON.stringify([...ids]))
      else localStorage.removeItem(keys[mark])
    } catch {
      // 禁止存储时仍可在当前页面使用。
    }
  }
  return { ...marks, toggle }
}

export type NodeMarks = ReturnType<typeof useNodeMarks>

/** 只对已筛选、已排序的列表分区，保留两区各自的顺序。 */
export function pinnedFirst(nodes: Node[], pinned: ReadonlySet<number>): Node[] {
  if (!pinned.size) return nodes
  const first: Node[] = []
  const rest: Node[] = []
  for (const node of nodes) {
    if (pinned.has(node.id)) first.push(node)
    else rest.push(node)
  }
  return first.concat(rest)
}
