import { useEffect, useState } from "react"
import { api, ApiError } from "./api"

// 列表共享一次请求。切换身份、节点或隐私模式时立即隔离上次的结果。
export function useDiagnostics<T>(path: string | null, authed: boolean) {
  const [snapshot, setSnapshot] = useState<{ path: string; authed: boolean; data: T } | null>(null)
  useEffect(() => {
    if (!path) return
    let stopped = false
    let loading = false
    const controller = new AbortController()
    const load = async () => {
      if (stopped || loading || document.visibilityState !== "visible") return
      loading = true
      try {
        const data = await api<T>(path, { signal: controller.signal, cache: "no-store" })
        if (!stopped) setSnapshot({ path, authed, data })
      } catch (error) {
        if (stopped) return
        setSnapshot(null)
        // 旧 Hub 也可能为未知 API 返回首页 HTML。
        if (error instanceof SyntaxError || (error instanceof ApiError && [401, 403, 404].includes(error.status))) stopped = true
      } finally {
        loading = false
      }
    }
    void load()
    const timer = window.setInterval(load, 60_000)
    document.addEventListener("visibilitychange", load)
    return () => {
      stopped = true
      controller.abort()
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", load)
    }
  }, [path, authed])
  return path && snapshot?.path === path && snapshot.authed === authed ? snapshot.data : null
}
