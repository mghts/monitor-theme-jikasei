import type { Node } from "@/lib/api"
import { daysUntil, osName } from "./format.ts"

export type Expirations = {
  next: { id: number; name: string; days: number } | null
  withinWeek: number
  expired: number
}

/** 优先使用 Hub 的到期天数，保留今天和已过期的读数。 */
export function expiryDaysOf(node: Node): number | null {
  if (node.billing_cycle === "once") return null
  const days = node.expires_in ?? daysUntil(node.expires_at)
  return typeof days === "number" && Number.isFinite(days) ? days : null
}

/** 到期提醒独立于价格与汇率；今天至第 7 天计入本周，已过期单独提示。 */
export function expirationsOf(nodes: Node[]): Expirations {
  const result: Expirations = { next: null, withinWeek: 0, expired: 0 }
  for (const node of nodes) {
    const days = expiryDaysOf(node)
    if (days === null) continue
    if (days < 0) {
      result.expired++
      continue
    }
    if (days <= 7) result.withinWeek++
    // 同日到期时沿用列表顺序，不按价格或在线状态改变优先级。
    if (!result.next || days < result.next.days) result.next = { id: node.id, name: node.name, days }
  }
  return result
}

export type OverviewFilter =
  | { kind: "offline" | "expired" }
  | { kind: "busiest" | "next"; id: number }

export const overviewLabels = {
  offline: "离线节点", expired: "已过期", busiest: "最忙节点", next: "最近到期",
} as const

// 状态随快照更新；点名的节点锁定当时的 ID，避免同名或 CPU 排名变化时跳到另一台。
export function filterByOverview(nodes: Node[], filter: OverviewFilter): Node[] {
  switch (filter.kind) {
    case "offline": return nodes.filter((node) => !node.online)
    case "expired": return nodes.filter((node) => (expiryDaysOf(node) ?? 0) < 0)
    case "busiest":
    case "next": return nodes.filter((node) => node.id === filter.id)
  }
}

/**
 * 列表页顶上那行概览卡片要用的合计值。
 *
 * 全部来自 `/api/nodes` 里本来就有的字段——`day_rx`、`total_rx`、`metrics.net_rx`——
 * 所以这一行开着也不多发一个请求（唯一的例外是实时网速下面那条走势线，它画的是
 * 访客自己攒下的采样，见 api.ts 的 `speedHistory`）。
 *
 * 一台机器都没接入时 `total_rx` 之类都还是 0：hub 会保留「曾经报过一次」的机器的
 * 累计流量，所以掉线的机器照样算进总量，只有从未接入的那台是全 0。
 */
export type Fleet = {
  /** 公开节点总数。 */
  total: number
  /** 其中在线的台数。 */
  online: number
  /** 今日流量：`day_rx` / `day_tx` 之和。 */
  dayRx: number
  dayTx: number
  /** 累计流量：`total_rx` / `total_tx` 之和。 */
  totalRx: number
  totalTx: number
  /** 此刻所有**在线且有指标**的节点的收发速率之和；掉线的机器不贡献读数。 */
  netRx: number
  netTx: number
  /**
   * CPU 占用最高的在线节点，用于「最忙节点」。没有一台报了指标时为 null，
   * 卡片那时显示「—」而不是 0%，0% 会被读成「有一台，而且它闲着」。
   */
  busiest: { id: number; name: string; cpu: number } | null
}

export function summarize(nodes: Node[]): Fleet {
  const fleet: Fleet = {
    total: nodes.length,
    online: 0,
    dayRx: 0,
    dayTx: 0,
    totalRx: 0,
    totalTx: 0,
    netRx: 0,
    netTx: 0,
    busiest: null,
  }
  for (const node of nodes) {
    // `|| 0`：老 hub 没有 day_rx/day_tx 这几个字段，缺一个就整行合计成 NaN，
    // 那时候 bytes(NaN) 会把四张卡片一起写成 0 B。
    fleet.dayRx += node.day_rx || 0
    fleet.dayTx += node.day_tx || 0
    fleet.totalRx += node.total_rx || 0
    fleet.totalTx += node.total_tx || 0
    if (!node.online) continue
    fleet.online++
    const m = node.metrics
    if (!m) continue
    fleet.netRx += m.net_rx
    fleet.netTx += m.net_tx
    // 严格大于：并列时留着先出现的那台（列表顺序由站长排，顺序就是他的偏好）。
    if (Number.isFinite(m.cpu) && (!fleet.busiest || m.cpu > fleet.busiest.cpu)) {
      fleet.busiest = { id: node.id, name: node.name, cpu: m.cpu }
    }
  }
  return fleet
}

type Resource = { capacity: number; sampledCapacity: number; used: number; reporting: number }
type Count = { label: string; count: number }

const unreported = "未上报"
const unidentified = "Unknown"
const missingFact = /^(?:unknown|n\/?a|-)?$/i
const architectures = new Map([
  ["x86_64", "x86_64"], ["amd64", "x86_64"], ["x64", "x86_64"],
  ["aarch64", "ARM64"], ["arm64", "ARM64"],
  ["x86", "x86"], ["i386", "x86"], ["i486", "x86"], ["i586", "x86"], ["i686", "x86"],
])
const virtualization = new Map([
  ["physical", "Bare Metal"], ["none", "Bare Metal"], ["bare metal", "Bare Metal"],
  ["kvm", "KVM"], ["lxc", "LXC"], ["lxc-libvirt", "LXC"], ["docker", "Docker"],
  ["openvz", "OpenVZ"], ["qemu", "QEMU"], ["xen", "Xen"], ["vmware", "VMware"],
  ["microsoft", "Hyper-V"], ["hyper-v", "Hyper-V"], ["oracle", "VirtualBox"], ["virtualbox", "VirtualBox"],
  ["wsl", "WSL"], ["podman", "Podman"], ["bhyve", "bhyve"], ["systemd-nspawn", "systemd-nspawn"],
])

const osFamilies: [string, RegExp][] = [
  ["Debian", /^debian\b/i], ["Ubuntu", /^ubuntu\b/i], ["Alpine", /^alpine\b/i],
  ["CentOS Stream", /^centos stream\b/i], ["CentOS", /^centos\b/i],
  ["Rocky Linux", /^rocky\b/i], ["AlmaLinux", /^almalinux\b/i],
  ["Red Hat Enterprise Linux", /^(?:red hat enterprise linux|rhel)\b/i],
  ["Fedora", /^fedora\b/i], ["Arch Linux", /^arch linux\b/i],
  ["openSUSE", /^opensuse\b/i], ["SUSE Linux Enterprise", /^suse linux enterprise\b/i],
  ["Oracle Linux", /^oracle linux\b/i], ["Amazon Linux", /^amazon linux\b/i],
  ["Windows Server", /^(?:microsoft )?windows server\b/i], ["Windows", /^(?:microsoft )?windows\b/i],
  ["macOS", /^(?:macos|mac os x|os x)\b/i],
]

const cpuBrands: [string, RegExp][] = [
  ["Intel", /\b(?:intel|genuineintel|xeon|celeron|pentium)\b/i],
  ["AMD", /\b(?:amd|authenticamd|epyc|ryzen|athlon|opteron)\b/i],
  ["Apple", /\bapple\b/i], ["Amazon", /\b(?:amazon|aws|graviton\d*)\b/i],
  ["Ampere", /\b(?:ampere|altra)\b/i], ["Qualcomm", /\b(?:qualcomm|snapdragon)\b/i],
  ["HiSilicon", /\b(?:hisilicon|kunpeng)\b/i], ["Loongson", /\bloongson\b/i],
  ["Hygon", /\bhygon\b/i], ["IBM", /\b(?:ibm|power\d+)\b/i],
  ["NVIDIA", /\bnvidia\b/i], ["Broadcom", /\bbroadcom\b/i], ["Cavium", /\bcavium\b/i],
  ["Fujitsu", /\b(?:fujitsu|a64fx)\b/i], ["Samsung", /\b(?:samsung|exynos)\b/i],
  ["Microsoft", /\b(?:microsoft|azure-cobalt)\b/i], ["Phytium", /\bphytium\b/i],
  ["Arm", /\b(?:arm(?:v\d+)?|neoverse|cortex)\b/i],
]

function fact(value: string): string {
  const trimmed = value.trim().replace(/\s+/g, " ")
  return missingFact.test(trimmed) ? "" : trimmed
}

function categorizedFact(value: string, labels: ReadonlyMap<string, string>): string {
  const name = fact(value)
  return labels.get(name.toLowerCase()) ?? (name || unreported)
}

export function operatingSystem(value: string): string {
  const name = fact(value)
  if (!name) return unreported
  return osFamilies.find(([, pattern]) => pattern.test(name))?.[0] ??
    (osName(name).replace(/\s+v?\d+(?:[.\s]|$).*$/i, "").trim() || name)
}

const specificationLabels = {
  arch: ({ arch }: Node) => categorizedFact(arch, architectures),
  virt: ({ virt }: Node) => categorizedFact(virt, virtualization),
  os: ({ os }: Node) => operatingSystem(os),
  cpu: ({ cpu_name }: Node) => {
    const name = fact(cpu_name)
    return name ? cpuBrands.find(([, pattern]) => pattern.test(name))?.[0] ?? unidentified : unreported
  },
}

export type SpecificationFilter = { field: keyof typeof specificationLabels; label: string }

export function filterBySpecification(nodes: Node[], { field, label }: SpecificationFilter): Node[] {
  const classify = specificationLabels[field]
  const key = label.toLowerCase()
  return nodes.filter((node) => classify(node).toLowerCase() === key)
}

function countFacts(nodes: Node[], labelOf: (node: Node) => string): Count[] {
  const counts = new Map<string, Count>()
  for (const node of nodes) {
    const label = labelOf(node)
    const key = label.toLowerCase()
    const entry = counts.get(key) ?? { label, count: 0 }
    entry.count++
    counts.set(key, entry)
  }
  const uncertain = (label: string) => label === unreported || label === unidentified
  return [...counts.values()].sort((a, b) => Number(uncertain(a.label)) - Number(uncertain(b.label)) ||
    b.count - a.count || a.label.localeCompare(b.label, "zh-CN"))
}

function emptyResource(): Resource {
  return { capacity: 0, sampledCapacity: 0, used: 0, reporting: 0 }
}

function addResource(total: Resource, capacity: number, liveCapacity = 0, liveUsed = 0) {
  total.capacity += liveCapacity || capacity
  if (liveCapacity <= 0 || liveUsed > liveCapacity) return
  total.sampledCapacity += liveCapacity
  total.used += liveUsed
  total.reporting++
}

export function nodeStatistics(nodes: Node[], specificationNodes = nodes) {
  const cpu = emptyResource()
  const memory = emptyResource()
  const disk = emptyResource()

  for (const node of nodes) {
    const live = node.online ? node.metrics : null
    addResource(cpu, node.cpu_cores, live ? node.cpu_cores : 0, live ? node.cpu_cores * (live.cpu / 100) : 0)
    addResource(memory, node.mem_total || node.metrics?.mem_total || 0, live?.mem_total, live?.mem_used)
    addResource(disk, node.disk_total || node.metrics?.disk_total || 0, live?.disk_total, live?.disk_used)
  }

  return {
    resources: { cpu, memory, disk },
    specifications: {
      arch: countFacts(specificationNodes, specificationLabels.arch),
      virt: countFacts(specificationNodes, specificationLabels.virt),
      os: countFacts(specificationNodes, specificationLabels.os),
      cpu: countFacts(specificationNodes, specificationLabels.cpu),
    },
  }
}
