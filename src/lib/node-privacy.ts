import type { Node } from "./api.ts"
import { cityHint, privateCityHint } from "./globe.ts"

const key = "jikasei:privacy"

export function readPrivacy(): boolean {
  try {
    return localStorage.getItem(key) === "1"
  } catch {
    return false
  }
}

export function savePrivacy(enabled: boolean) {
  try {
    if (enabled) localStorage.setItem(key, "1")
    else localStorage.removeItem(key)
  } catch {
    // 存储不可用时，当前页面仍可切换。
  }
}

export function isPrivateNode(node: Node) {
  return privateCityHint in node
}

/** 在筛选、排序和展示前统一处理，不改动实时快照。 */
export function privacyNode(node: Node) {
  return {
    ...node,
    [privateCityHint]: cityHint(node),
    name: `节点 ${node.id}`,
    hostname: undefined,
    ip: undefined,
    ipv4_a: null,
    ipv4: undefined,
    ipv4_pin: undefined,
    addresses: undefined,
    remark: undefined,
    public_remark: null,
    price: 0,
    currency: "",
    billing_cycle: "",
    expires_at: null,
    expires_in: null,
  }
}
