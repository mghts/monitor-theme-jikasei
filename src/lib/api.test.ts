/// <reference types="node" />
import assert from "node:assert/strict"
import { groupView, groupsOf, safeNodes, sample, speedHistory, type Node } from "./api.ts"
import { attributes, describe, homeRows, qualityChanges, qualityRows, reading, services, type Overview, type Sample } from "./diagnostics.ts"
import { sortNodes } from "./node-sort.ts"
import { pinnedFirst } from "./node-marks.ts"
import { nodeIpv4A } from "./node-address.ts"

const sortable = safeNodes([{ id: 1, name: " " }, { id: 2, name: "a", month_rx: 0, month_tx: 0 },
  { id: 3, name: "b", month_used: 12 }, { id: 4, name: "c", traffic_mode: "up", month_tx: 30 }])
for (const mode of ["name", "traffic"] as const) {
  assert.deepEqual(sortNodes(sortable, { mode, direction: "asc" }, {}).map((n) => n.id), [2, 3, 4, 1])
  assert.deepEqual(sortNodes(sortable, { mode, direction: "desc" }, {}).map((n) => n.id), [4, 3, 2, 1])
}
const byName = sortNodes(sortable, { mode: "name", direction: "desc" }, {})
assert.deepEqual(pinnedFirst(byName, new Set([2, 3, 99])).map((n) => n.id), [3, 2, 4, 1])
assert.deepEqual(byName.map((n) => n.id), [4, 3, 2, 1], "pinning leaves the original sort intact")
assert.equal(pinnedFirst(byName, new Set()), byName)

const node = { id: 1, name: "测试节点", sort: 0, public: true, online: true, country: "JP", last_seen: 0,
  os: "Linux", kernel: "", arch: "", virt: "", cpu_name: "", cpu_cores: 1,
  mem_total: 1024, swap_total: 0, disk_total: 2048, agent_version: "", price: 0, currency: "",
  billing_cycle: "", expires_at: null, traffic_limit: 0, traffic_mode: "", traffic_reset_day: 1,
  total_rx: 100, total_tx: 200, month_rx: 50, month_tx: 100, month_start: "", day_rx: 0, day_tx: 0,
  metrics: { uptime: 100, cpu: 1, load: [0.1, 0.2, 0.3],
  mem_total: 1024, mem_used: 512, swap_total: 0, swap_used: 0, disk_total: 2048, disk_used: 1024,
  net_rx: 10, net_tx: 20, total_rx: 100, total_tx: 200, month_rx: 50, month_tx: 100,
  tcp: 3, udp: 4, procs: 20 } } as Node
assert.equal(safeNodes([node])[0], node)
for (const patch of [{ load: null }, { load: [1, "bad", 3] }, { cpu: "bad" }, { net_rx: Infinity }]) {
  const bad = { ...node, metrics: { ...node.metrics, ...patch } } as unknown as Node
  const result = safeNodes([bad, node])
  assert.equal(result[0].metrics, null)
  assert.equal(result[1], node)
}
console.log("invalid live reports are isolated")
assert.throws(() => safeNodes(null), /节点数据格式错误/)
assert.deepEqual(safeNodes([null, {}, { id: "1" }, { id: -1 }, node]), [node])
const metadata = safeNodes([{ ...node, country: "../api", public_remark: 123, remark: 456,
  group: {}, mem_total: "bad", expires_in: "bad", month_used: -1 }])[0]
assert.equal(metadata.country, "")
assert.equal(metadata.public_remark, "")
assert.equal(metadata.remark, "")
assert.equal(metadata.group, "")
assert.equal(metadata.mem_total, 0)
assert.equal(metadata.expires_in, undefined)
assert.equal(metadata.month_used, undefined)
assert.equal(node.country, "JP", "validation does not mutate input")
assert.equal(safeNodes([{ id: 2 }])[0].metrics, null, "missing fields on old hubs have safe defaults")
console.log("invalid metadata and malformed nodes are isolated")

assert.equal(nodeIpv4A({ ipv4_a: 203 }, false), "203.*.*.*")
assert.equal(nodeIpv4A({ ipv4_a: 198, ip: "203.0.113.4" }, true), "198.*.*.*")
assert.equal(nodeIpv4A({ ipv4_a: null, ip: "203.0.113.4" }, true), undefined)
for (const invalid of [0, 224, -1, 31.5, "203", "<img>"]) {
  assert.equal(nodeIpv4A({ ipv4_a: invalid as number, ip: "203.0.113.4" }, false), undefined)
}
assert.equal(nodeIpv4A({ ip: "203.0.113.4" }, false), undefined)
assert.equal(nodeIpv4A({ ipv4_pin: "198.51.100.9", ipv4: "203.0.113.4" }, true), "198.*.*.*")
assert.equal(nodeIpv4A({ ipv4: "192.168.1.2", ip: "203.0.113.4" }, true), "203.*.*.*")
assert.equal(nodeIpv4A({ addresses: [{ address: "2001:db8::4" }, { address: "203.0.113.4" }] }, true), "203.*.*.*")
for (const ip of ["100.64.0.1", "172.16.42.1", "169.254.0.1", "2001:db8::4", "203.00.113.4", "203.0.313.4"]) {
  assert.equal(nodeIpv4A({ ip }, true), undefined)
}
console.log("public IPv4 prefixes and the legacy admin fallback only render masked octets")

for (const elapsed of [0, 120, null]) {
  const report = { ...node, last_seen_ago: elapsed }
  assert.equal(safeNodes([report])[0], report, "valid elapsed time, including zero and null, is retained")
}
for (const elapsed of [-1, Infinity, NaN, "120", {}]) {
  const report = { ...node, last_seen_ago: elapsed }
  const result = safeNodes([report, node])
  assert.equal(result[0].last_seen_ago, undefined, "invalid optional elapsed time is discarded")
  assert.equal(result[0].metrics, node.metrics, "invalid elapsed time does not remove live metrics")
  assert.equal(result[1], node, "invalid elapsed time does not affect other nodes")
  assert.equal(report.last_seen_ago, elapsed, "validation does not mutate elapsed time input")
}
console.log("hub elapsed time preserves zero, null and node isolation")

// Tabs follow the node order; ungrouped nodes and a hub without the field add none.
assert.deepEqual(groupsOf([{ group: "东京" }, { group: "" }, {}, { group: "香港" }, { group: "东京" }]), ["东京", "香港"])
console.log("groups follow the node order")

// 分组筛选的一次求值：概览卡片与列表吃的是同一份 `shown`，所以这个函数是两者口径的唯一来源。
const g = (id: number, group: string) => ({ ...node, id, group }) as Node
const four = [g(1, "东京"), g(2, "东京"), g(3, "香港"), g(4, "")]
assert.equal(groupView(four, "东京", true).shown.length, 2, "选中一档就只剩那一档")
assert.deepEqual(groupView(four, "香港", true).shown.map((n) => n.id), [3])
assert.deepEqual(groupView(four, "", true).shown.map((n) => n.id), [4], "未分组用空串表示")
assert.equal(groupView(four, null, true).shown.length, 4)
// 悬空 / 已空的选中档回落「全部」，而不是停在一个什么都看不见的筛选上
assert.equal(groupView(four, "已经解散的组", true).current, null)
assert.equal(groupView(four, "已经解散的组", true).shown.length, 4)
assert.equal(groupView([g(1, "东京")], "", true).current, null, "未分组里没人了也回落")
// 标签行含台数，顺序照节点顺序
assert.deepEqual(groupView(four, null, true).tabs.map((t) => `${t[1]}${t[2]}`), ["全部4", "东京2", "香港1", "未分组1"])
assert.deepEqual(groupView([g(1, ""), g(2, "")], null, true).tabs.map((t) => `${t[1]}${t[2]}`), ["全部2", "未分组2"])
// 标签行整行关掉时选中态作废（站长在后台一关，访客手里那一档就不算数了）
assert.equal(groupView(four, "东京", false).current, null)
assert.equal(groupView(four, "东京", false).shown.length, 4)
assert.equal(groupView(four, "东京", false).total, 4)
console.log("the group filter is one evaluation for both the summary and the list")

// Each group keeps its own throughput line beside the fleet's, and a group that
// empties stops being tracked.
const live = (group: string, rx: number) => ({ ...node, group, online: true, metrics: { ...node.metrics!, net_rx: rx, net_tx: 0 } }) as Node
sample([live("东京", 5), live("", 7), { ...live("东京", 9), online: false }])
assert.deepEqual([speedHistory.get(null)?.at(-1)?.rx, speedHistory.get("东京")?.at(-1)?.rx, speedHistory.get("")?.at(-1)?.rx], [12, 5, 7])
sample([live("", 1)])
assert.equal(speedHistory.has("东京"), false)
// A group may be named anything, the fleet's own key included.
sample([live("*", 5), live("", 7)])
assert.deepEqual([speedHistory.get(null)?.at(-1)?.rx, speedHistory.get("*")?.at(-1)?.rx], [12, 5])
console.log("throughput is kept per group")

const valid: Sample = { at: 42, result: { status: "catalog", region: "JP" }, error: null, confirming: false }
const error = { ...valid, error: "no_route" }
const summary: Overview = {
  home: ["youtube", "netflix"], display: "prefer4", show_region: false,
  nodes: { 1: { families: {
    4: { media: { netflix: error, disney: valid, youtube: valid } },
    6: { media: { youtube: valid, netflix: valid } },
  } } },
}
assert.equal(Object.keys(services).length, 22)
assert.deepEqual(homeRows(summary, 1)[0].items.map(i => [i.key, i.family]), [["youtube", 4], ["netflix", 6]])
assert.deepEqual(homeRows({ ...summary, display: "both" }, 1).map(row => row.mode), [4, 6])
assert.equal(homeRows({ ...summary, display: "ipv4" }, 1)[0].items[1].sample, error)
assert.equal(homeRows({ ...summary, display: "ipv6" }, 1)[0].items[1].family, 6)
assert.deepEqual(homeRows({ ...summary, home: [] }, 1), [])
assert.deepEqual(homeRows(summary, 2), [])
assert.deepEqual(homeRows(null, 1), [])
assert.equal(reading(valid, false).text, "片目可见")
assert.equal(reading(error).tone, "unknown")
assert.match(reading(error).hint, /上次有效结果.*JP/)
assert.equal(reading({ ...valid, confirming: true }).text, "待复检")
assert.equal(reading({ ...valid, dns: "local_override" }).hint, "疑似本地分流")
assert.equal(reading({ ...valid, dns: "local_override" }, true, false).hint, "")
assert.match(reading(error, true, false).hint, /上次有效结果/)
assert.equal(describe({ status: "partial", areas: { CN: true, HKMOTW: false, TW: false } }), "部分可见 · 大陆 ✓ · 港澳台 × · 台湾 ×")
assert.deepEqual(attributes({ status: "observed", vpn: false, score: 0, ip: "192.0.2.1" }), [["滥用置信分", "0"], ["VPN", "否"]])
console.log("diagnostic selection, fallback, visibility and previous results")

assert.equal(describe({ status: "restricted" }, false, true, "prime"), "地区受限")
assert.deepEqual(qualityChanges(
  { status: "connected", providers: { gmail: "timeout", qq: "connected" } },
  { status: "connected", providers: { gmail: "connected", qq: "timeout" } },
), ["Gmail 连接超时 → 已连通", "QQ 已连通 → 连接超时"])
const incomplete = { status: "unknown", sources: { "bl.spamcop.net": false, "all.s5h.net": null } }
assert.deepEqual(qualityRows(incomplete), [["SpamCop", "未命中"], ["S5H", "查询失败"]])
assert.equal(reading({ ...error, attempt: { at: 1, result: incomplete }, error: "dns_error" }).text, "无法判断 · 已查 1/2 · DNS 查询失败")
assert.equal(reading({ ...error, error: "tls" }).text, "检测异常 · TLS 校验或握手失败")
assert.equal(reading({ ...error, error: "challenge" }).text, "无法判断 · 触发验证")
assert.equal(describe({ status: "connected", providers: { gmail: "timeout", qq: "connected" } }), "已连通 · 1/2")
assert.deepEqual(qualityRows({ status: "clear" }), [])
