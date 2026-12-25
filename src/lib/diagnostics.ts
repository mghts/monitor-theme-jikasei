export type Kind = "media" | "quality"
export type Evidence = {
  status: string
  region?: string
  value?: string
  areas?: Record<string, boolean>
  providers?: Record<string, string>
  sources?: Record<string, boolean | null>
  [field: string]: unknown
}
export type Sample = {
  attempt?: { at: number; result: Evidence }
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
  blacklist: "IP 黑名单", smtp: "TCP 25 出站", ipwho: "ipwho.is", ipapi: "ipapi.is", abuseipdb: "AbuseIPDB",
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
  no_signal: "缺少判定依据", timeout: "请求超时", unknown: "未获得结果", url: "检测地址无效", invalid: "响应无效",
}
const mail: Record<string, string> = { gmail: "Gmail", outlook: "Outlook", yahoo: "Yahoo", qq: "QQ", "163": "163" }
const zones: Record<string, string> = {
  "bl.spamcop.net": "SpamCop", "psbl.surriel.com": "PSBL", "dnsbl-1.uceprotect.net": "UCEPROTECT L1",
  "truncate.gbudb.net": "GBUdb", "bl.blocklist.de": "Blocklist.de", "bl.0spam.org": "0spam",
  "bl.nordspam.com": "NordSpam", "all.s5h.net": "S5H",
}
const connection: Record<string, string> = {
  connected: "已连通", unreachable: "未连通", timeout: "连接超时", unknown: "无法判断",
}

export function qualityRows(v?: Evidence | null): [string, string][] {
  if (v?.sources) {
    const sources = v.sources
    return Object.entries(zones).filter(([key]) => Object.hasOwn(sources, key)).map(([key, name]) =>
      [name, sources[key] === true ? "已命中" : sources[key] === false ? "未命中" : "查询失败"])
  }
  if (v?.providers) {
    const providers = v.providers
    return Object.entries(mail).filter(([key]) => Object.hasOwn(providers, key)).map(([key, name]) => {
      const state = providers[key]
      return [name, Object.hasOwn(connection, state) ? connection[state] : "无法判断"]
    })
  }
  return []
}

export function qualityChanges(before: Evidence, after: Evidence) {
  const previous = new Map(qualityRows(before))
  return qualityRows(after).flatMap(([name, state]) => {
    const old = previous.get(name)
    return old && old !== state ? [name + " " + old + " → " + state] : []
  })
}

function summary(v: Evidence) {
  if (v.sources) {
    const results = Object.values(v.sources)
    const checked = results.filter(x => typeof x === "boolean").length
    const hits = results.filter(x => x === true).length
    const missing = results.length - checked
    return (hits ? "命中 " + hits + " 项" : missing ? "无法判断" : "未命中") +
      " · 已查 " + checked + "/" + results.length
  }
  if (v.providers) {
    const states = Object.values(v.providers)
    const connected = states.filter(s => s === "connected").length
    const label = connected ? "已连通" : v.status === "unreachable" ? "未连通" : "无法判断"
    return label + " · " + connected + "/" + states.length
  }
  return ""
}

function failure(reason: string) {
  const inconclusive = ["denied", "challenge", "redirect", "no_signal", "rate_limited", "not_found", "unknown", "ipv6_unsupported"]
  const label = inconclusive.includes(reason) ? "无法判断" : "检测异常"
  return label + " · " + (Object.hasOwn(errors, reason) ? errors[reason] : "原因未知")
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

export function describe(result: Evidence, quality = false, region = true, site = "") {
  if (!result) return "未知"
  const counts = summary(result)
  if (counts) return counts
  const parts = [Object.hasOwn(statuses, result.status) ? statuses[result.status] : "未知"]
  if (result.status === "restricted" && ["disney", "prime", "claude", "tvb", "youtube"].includes(site)) parts[0] = "地区受限"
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

export function reading(s: Sample, region = true, showDns = true, site = ""): {
  tone: "unknown" | "pending" | "ok" | "bad" | "info"; text: string; hint: string
} {
  const status = s.result?.status ?? "unknown"
  const text = s.result ? describe(s.result, false, region, site) : "未知"
  if (s.error || !s.result) {
    const current = s.attempt && summary(s.attempt.result)
    const error = current ? current + " · " + (errors[s.error ?? ""] ?? "未知") : failure(s.error ?? "unknown")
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
