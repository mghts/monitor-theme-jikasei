export type Kind = "media" | "quality"
export type Evidence = {
  status: string
  region?: string
  value?: string
  areas?: Record<string, boolean>
  [field: string]: unknown
}
export type Sample = {
  at: number
  result: Evidence | null
  error: string | null
  confirming: boolean
  dns?: string | null
}
type Family = { ip?: string; media?: Record<string, Sample>; quality?: Record<string, Sample> }
type Snapshot = { families: Record<number, Family>; media_at?: number; quality_at?: number }
export type Overview = {
  home: string[]
  show_region: boolean
  display: "prefer4" | "both" | "ipv4" | "ipv6"
  nodes: Record<number, Snapshot>
}
export type Report = Snapshot & {
  show_time?: boolean
  show_dns?: boolean
  enabled: Record<Kind | "history", boolean>
  changes?: { ts: number; kind: Kind; family: number; key: string; before: Evidence; after: Evidence }[]
}

export const services: Record<string, string> = {
  netflix: "Netflix", netflix_cdn: "Netflix Preferred CDN", disney: "Disney+", youtube: "YouTube Premium",
  youtube_cdn: "YouTube CDN", prime: "Amazon Prime Video", tvb: "TVBAnywhere+", iqiyi: "iQiyi Oversea Region",
  bilibili: "Bilibili", spotify: "Spotify", apple: "Apple Music", chatgpt: "ChatGPT", gemini: "Gemini",
  claude: "Claude", copilot: "Microsoft Copilot", tiktok: "TikTok", instagram: "Instagram Licensed Audio",
  reddit: "Reddit", steam: "Steam", google: "Google Search Region", bing: "Bing Region", wikipedia: "Wikipedia Editability",
}
export const sources: Record<string, string> = {
  blacklist: "SpamCop 黑名单", smtp: "TCP 25 出站", ipwho: "ipwho.is", ipapi: "ipapi.is", abuseipdb: "AbuseIPDB",
}
const statuses: Record<string, string> = {
  available: "可用", reachable: "网页可达", restricted: "受限", catalog: "片目可见", partial: "部分可见",
  connected: "已连通", unreachable: "未连通", timeout: "连接超时", clear: "未命中", listed: "已命中", observed: "已观测",
}
const errors: Record<string, string> = {
  no_exit: "未获取出口 IP", provider: "数据源请求失败", dns_error: "DNS 查询失败", ipv6_unsupported: "不支持 IPv6",
  no_route: "协议不可用或无路由", tls: "TLS 校验或握手失败", refused: "连接被拒绝", network: "网络异常",
  rate_limited: "请求受限", server: "服务异常", redirect: "重定向无法确认", denied: "请求被拒绝",
  not_found: "页面不存在", http: "HTTP 异常", challenge: "触发验证", too_large: "响应过大",
  no_signal: "缺少判定依据", timeout: "请求超时", url: "检测地址无效", invalid: "响应无效",
}
const fields: Record<string, string> = {
  country: "国家或地区", region: "地区", city: "城市", asn: "ASN", asn_country: "ASN 注册地", asn_name: "ASN 组织",
  organization: "组织", isp: "运营商", company_type: "机构类型", usage: "用途", registration: "注册机构",
  asn_abuse: "ASN 滥用指标", company_abuse: "机构滥用指标", reports: "举报数", score: "滥用置信分",
  vpn: "VPN", proxy: "代理", tor: "Tor", datacenter: "数据中心", abuser: "滥用", crawler: "爬虫", mobile: "移动网络",
}

export function dateTime(ts?: number) {
  return ts && ts > 0 ? new Date(ts * 1000).toLocaleString("zh-CN", { hour12: false }) : "暂无记录"
}

export function attributes(result: Evidence) {
  return Object.entries(fields).flatMap(([key, label]) => {
    const value = result[key]
    if (typeof value === "boolean") return [[label, value ? "是" : "否"]]
    return typeof value === "string" || typeof value === "number" ? [[label, String(value)]] : []
  })
}

export function describe(result: Evidence, quality = false, region = true) {
  if (!result) return "未知"
  const parts = [Object.hasOwn(statuses, result.status) ? statuses[result.status] : "未知"]
  if (quality) {
    for (const [name, value] of attributes(result)) parts.push(name + " " + value)
  } else {
    if (region && result.region) parts.push(String(result.region))
    if (result.value) parts.push(String(result.value))
    for (const [key, label] of Object.entries({ CN: "大陆", HKMOTW: "港澳台", TW: "台湾" })) {
      if (typeof result.areas?.[key] === "boolean") parts.push(label + (result.areas[key] ? " ✓" : " ×"))
    }
  }
  return parts.join(" · ")
}

export function reading(s: Sample, region = true, showDns = true): {
  tone: "unknown" | "pending" | "ok" | "bad" | "info"; text: string; hint: string
} {
  const status = s.result?.status ?? "unknown"
  const text = s.result ? describe(s.result, false, region) : "未知"
  if (s.error || !s.result) {
    const error = s.error && Object.hasOwn(errors, s.error) ? errors[s.error] : "未知"
    return { tone: "unknown", text: error, hint: s.result ? "上次有效结果 · " + text : "" }
  }
  if (s.confirming) return { tone: "pending", text: "待复检", hint: "上次有效结果 · " + text }
  const tone = ["available", "connected", "clear"].includes(status) ? "ok"
    : ["restricted", "unreachable", "listed"].includes(status) ? "bad"
    : ["partial", "timeout"].includes(status) ? "pending" : "info"
  const hint = !showDns ? "" : s.dns === "consistent" ? "解析一致" : s.dns === "local_override" ? "疑似本地分流" : ""
  return { tone, text, hint }
}

// 管理员摘要也包含未选作首页展示的结果。始终按 home 的顺序和范围取值。
export function homeRows(data: Overview | null, id: number) {
  const families = data?.nodes?.[id]?.families
  if (!families || !Array.isArray(data.home)) return []
  const modes = data.display === "both" ? [4, 6] : [data.display === "ipv6" ? 6 : 4]
  return modes.flatMap(mode => {
    const items = data.home.flatMap(key => {
      if (!Object.hasOwn(services, key)) return []
      const first = families[mode]?.media?.[key]
      const fallback = families[6]?.media?.[key]
      const useFallback = !first || ((!first.result || first.error) && fallback?.result && !fallback.error)
      const family = data.display === "prefer4" && useFallback ? 6 : mode
      const sample = families[family]?.media?.[key]
      return sample ? [{ key, family, sample }] : []
    })
    return items.length ? [{ mode, items }] : []
  })
}
