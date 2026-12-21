// 地球那一套几何的护栏。`npm test` 会跑它（Node 自己剥类型，不需要任何测试框架）。
//
// 这里最要紧的一条是 **①「向量化的投影 == 上游那个公式」**：为了省掉每点每帧的三角函数，
// 我把点先落成单位向量、再乘一组基向量 —— 这是纯数学改写，如果哪天改错了（基向量抄反、
// 经度符号、`y` 的上下），地球会整个镜像或者翻转，而看截图不一定看得出来。
// 所以测试里把上游那两行公式**原样**再写一遍，逐点比对。
import {
  camera, cityHint, clampLat, curvePath, globeCaption, globeNodes, globeProfile, graticule, groupedRegionRows, inkWidth, landPaths, mergeRegion,
  layoutLabels, links, mapLabelText, paginateRegionRows, prepareRings, regionOf, regionRows, regionView, sweepLonAt, sweepOpacity, trimLabel, VIEW, wrapLon, zoomView,
} from "./globe.ts"
import { CITY_HINTS, COARSE_WORLD_OUTLINES, COUNTRY_LL, COUNTRY_NAMES, WORLD_OUTLINES } from "./world.ts"
import { confirmedLocations } from "./map-locations.ts"
import { isPrivateNode, privacyNode } from "./node-privacy.ts"
import { nodeIpv4A } from "./node-address.ts"
import type { Node } from "./api.ts"

let failed = 0
function eq(got: unknown, want: unknown, what: string) {
  const [a, b] = [JSON.stringify(got), JSON.stringify(want)]
  if (a !== b) {
    failed++
    console.error(`✗ ${what}\n    得到 ${a}\n    期望 ${b}`)
  }
}
function ok(cond: boolean, what: string) {
  if (!cond) {
    failed++
    console.error(`✗ ${what}`)
  }
}

const node = (id: number, name: string, country: string, extra: Partial<Node> = {}): Node =>
  ({ id, name, country, group: "", online: true, ...extra }) as Node

{
  const source = node(17, "Tokyo · 内部专线", "JP", {
    hostname: "private", ip: "8.8.8.8", ipv4_a: 8, ipv4: "8.8.8.8", ipv4_pin: "8.8.8.8", addresses: [{ address: "8.8.8.8" }],
    remark: "私有备注", public_remark: "公开备注", price: 58, billing_cycle: "monthly", currency: "CNY",
    expires_at: "2027-02-28", expires_in: 7,
  })
  const masked = privacyNode(Object.freeze(source))
  ok(isPrivateNode(masked) && !isPrivateNode(source), "隐私模式不改变源快照")
  eq(masked.name, "节点 17", "节点使用稳定编号")
  eq(regionOf(masked), regionOf(source), "原名中的城市线索保留")
  const confirmed = { confirmed: new Map(), confirmedOnly: true }
  eq(regionOf(masked, confirmed), regionOf(source, confirmed), "隐私模式仍尊重地点确认设置")
  eq(nodeIpv4A(masked, true), undefined, "管理员地址不回退")
  ok(!/内部专线|private|8\.8|备注|58|CNY|monthly|2027/.test(JSON.stringify(masked)), "不传递原名、地址、备注和账单值")
  eq(masked.expires_in, null, "隐去剩余天数")
}

/* ---------------------------------------------------------------- 经度与档位 */

eq(wrapLon(0), 0, "wrapLon(0)")
eq(wrapLon(179.9), 179.9, "wrapLon 不折西经（且不引入浮点尾数）")
eq(wrapLon(180), -180, "wrapLon(180) 折到 -180（半圈是开的）")
eq(wrapLon(-180), -180, "wrapLon(-180)")
eq(wrapLon(190), -170, "wrapLon(190) 往回绕")
eq(wrapLon(-190), 170, "wrapLon(-190)")
eq(wrapLon(80 + 360 * 3), 80, "转三圈回到原地")
ok(Math.abs(wrapLon(wrapLon(-725.4)) + 5.4) < 1e-9, "自转千万圈也不会漂（误差不累积）")

eq(clampLat(-90), -78, "纬度下限")
eq(clampLat(90), 78, "纬度上限")
eq(clampLat(30.5), 30.5, "纬度区间内原样")

eq(globeProfile("LOW").key, "low", "档位大小写不敏感")
eq(globeProfile("").key, "medium", "空值回落 medium")
eq(globeProfile("超高").key, "medium", "认不出的档位回落 medium（不是 high）")
eq(globeProfile("high").sweepCount, 4, "high 有四条扫掠经线")
eq(globeProfile("low").land, "coarse", "low 用粗岸线")
eq(globeProfile("low").linkMode, 0, "low 不画节点连线")
ok(globeProfile("low").idleMs > globeProfile("high").idleMs, "档位越低重画越慢（省电）")

/* ---------------------------------------------------------------- 投影 */

const C = camera(0, 0)
const center = C.at(0, 0)
ok(center !== null && Math.abs((center?.x ?? 0) - VIEW.cx) < 1e-9 && Math.abs((center?.y ?? 0) - VIEW.cy) < 1e-9, "视角中心投影到画布中心")
eq(C.at(180, 0), null, "反面（对跖点）不画")
eq(C.at(90, 0), null, "正好 90° 的点在边缘上，不画（阈值 0.02）")
ok(C.at(80, 0) !== null, "80° 仍在正面")
ok(C.at(0, 89) === null, "极点外（89°）在边缘之外")

// 北在上：中心的北面那点 y 更小；东在右：东经那点 x 更大。
const north = camera(0, 0).at(0, 60)
const east = camera(0, 0).at(60, 0)
ok((north?.y ?? 1e9) < VIEW.cy, "北在上（y 小于圆心）")
ok((east?.x ?? -1e9) > VIEW.cx, "东在右（x 大于圆心）")

// 视角移到东经 120°，那里的点应当落在圆心。
const hem = camera(120, 30).at(120, 30)
ok(hem !== null && Math.abs((hem?.x ?? 0) - VIEW.cx) < 1e-6 && Math.abs((hem?.y ?? 0) - VIEW.cy) < 1e-6, "换视角后该视角的中心仍落在圆心")
eq(camera(120, 30).at(-60, -30), null, "换视角后旧中心转到反面")

/**
 * ① 向量化投影 vs 上游公式：拿真实岸线上的每一个点，逐个比对。
 * 上游（它的 `js/app.js` 的 `ortho`）：
 *   cosc = sin(lat0)sin(lat) + cos(lat0)cos(lat)cos(lon-lon0)
 *   x = cx + R·cos(lat)·sin(lon-lon0)
 *   y = cy − R·(cos(lat0)·sin(lat) − sin(lat0)·cos(lat)·cos(lon-lon0))
 */
function upstreamOrtho(lon0: number, lat0: number, lon: number, lat: number) {
  const l = (lon * Math.PI) / 180
  const p = (lat * Math.PI) / 180
  const l0 = (lon0 * Math.PI) / 180
  const p0 = (lat0 * Math.PI) / 180
  const cosc = Math.sin(p0) * Math.sin(p) + Math.cos(p0) * Math.cos(p) * Math.cos(l - l0)
  if (cosc <= 0.02) return null
  return {
    x: VIEW.cx + VIEW.r * Math.cos(p) * Math.sin(l - l0),
    y: VIEW.cy - VIEW.r * (Math.cos(p0) * Math.sin(p) - Math.sin(p0) * Math.cos(p) * Math.cos(l - l0)),
  }
}
let compared = 0
for (const view of [[80, 30], [-140, -45], [0, 0], [179, 78], [-33.3, 12.7]] as const) {
  const cam = camera(view[0], view[1])
  for (const ring of WORLD_OUTLINES) {
    for (const [lon, lat] of ring) {
      const mine = cam.at(lon, lat)
      const theirs = upstreamOrtho(view[0], view[1], lon, lat)
      compared++
      if ((mine === null) !== (theirs === null)) {
        failed++
        console.error(`✗ 可见性不一致 @${view} ${lon},${lat}：我 ${mine} / 上游 ${theirs}`)
        break
      }
      if (mine && theirs) {
        if (Math.abs(mine.x - theirs.x) > 1e-9 || Math.abs(mine.y - theirs.y) > 1e-9) {
          failed++
          console.error(`✗ 投影不一致 @${view} ${lon},${lat}：${mine.x},${mine.y} vs ${theirs.x},${theirs.y}`)
          break
        }
      }
    }
  }
}
ok(compared > 7000, `真的比对了 5 个视角 × 全部岸线点（实际 ${compared} 次）`)

/* ---------------------------------------------------------------- 岸线路径 */

const cam = camera(80, 30)
const prep = prepareRings(WORLD_OUTLINES)
const land = landPaths(cam, prep)
ok(land.fill.length > 2000, "岸线填充路径非空")
ok(land.stroke.length > 2000, "岸线描边路径非空")
ok(land.fill.includes("Z"), "填充那份每一段都闭合（Z）")
ok(!land.stroke.includes("Z"), "描边那份不闭合")
ok((land.fill.match(/Z/g) ?? []).length >= 1 && (land.fill.match(/Z/g) ?? []).length <= (land.fill.match(/M /g) ?? []).length, "填充那份有闭合（Z 不比分段多）")
eq((land.fill.match(/M /g) ?? []).length, (land.stroke.match(/M /g) ?? []).length, "填充与描边是同一批子路径")

// 抽出的每个坐标都必须落在圆盘里 —— 落在背面的点没被丢掉的话，这里立刻抓到。
const coords = [...land.stroke.matchAll(/(-?\d+\.\d) (-?\d+\.\d)/g)].map((m) => [Number(m[1]), Number(m[2])])
ok(coords.length > 400, `描边路径里有坐标（${coords.length} 个）`)
const outside = coords.filter(([x, y]) => Math.hypot(x - VIEW.cx, y - VIEW.cy) > VIEW.r + 0.05)
eq(outside.length, 0, "岸线不越出圆盘（背面的大陆没翻到正面）")

// 岸线**不做抽稀**：这套数据本身已经稀疏（79 环 1483 点），做减法会抹掉半岛与海湾
// （实测过：medium 档 5.5% 的陆地该画没画、5.0% 的海被填成陆地 —— 用户报的「陆地残缺」）。
// 逐点比对「该是陆地 / 画出来是不是陆地」的判据在 tools/verify_globe_land.mjs 里。
const rawPoints = WORLD_OUTLINES.reduce((n, r) => n + (r?.length ?? 0), 0)
eq(prep.vec.length, rawPoints * 3, "每个环都原样进来（不抽稀）")
eq(prep.offsets.length, WORLD_OUTLINES.length + 1, "环数一个不少")
// 短环（十几点的小岛）当然也在。
eq(prepareRings(COARSE_WORLD_OUTLINES).offsets.length, COARSE_WORLD_OUTLINES.length + 1, "粗岸线的每个环都还在")

/* ---------------------------------------------------------------- 经纬网 */

const medium = globeProfile("medium")
const wires = graticule(cam, medium, sweepLonAt(1_700_000_000_000))
ok(wires.length > 10, `经纬网画出了线（${wires.length} 条）`)
eq(graticule(cam, medium, null).filter((w) => w.sweep >= 0).length, 0, "sweepLon 为 null 时不画扫掠")
eq(graticule(cam, medium, 0).filter((w) => w.sweep >= 0).length, medium.sweepCount, "扫掠经线的条数 == 档位设定")
eq(graticule(cam, globeProfile("low"), 0).filter((w) => w.sweep >= 0).length, 0, "low 档没有扫掠")
eq(graticule(cam, medium, 0).filter((w) => w.width === 1.15).length, 1, "赤道只加粗一条")
ok(graticule(cam, medium, 0).every((w) => w.d.length > 0), "没有空的路径")
eq(curvePath(cam, { lon: 80, lat: null }, -80, 80, 7).split("M").length - 1, 1, "正对镜头的经线是一段")
ok((curvePath(cam, { lon: -100, lat: null }, -80, 80, 7).match(/M/g) ?? []).length >= 0, "背面经线不会抛错")

eq(sweepLonAt(0), -180, "扫掠从 -180 起步")
ok(sweepLonAt(28 * 90) > -180 && sweepLonAt(28 * 90) < 180, "扫掠在范围内")
eq(sweepLonAt(28 * 360), sweepLonAt(0), "扫掠 10 秒一圈")
ok(sweepOpacity(true, 0) < sweepOpacity(false, 0), "亮色底上扫掠更实一点")
ok(sweepOpacity(true, 2) < sweepOpacity(true, 0), "越靠后的扫掠越淡")

/* ---------------------------------------------------------------- 节点落点与地区 */

eq(cityHint(node(1, "阿里 广州", "CN"))?.name, "Guangzhou", "中文城名认得出")
eq(cityHint(node(2, "Lightlayer SJC", "US"))?.name, "San Jose", "机场码认得出")
eq(cityHint(node(3, "华纳云 JP", "JP")), null, "认不出城市就返回 null（交给国家落点）")
eq(cityHint(node(4, "魏武王", "HK", { group: "香港" }))?.name, "Hong Kong", "分组名也参与同国匹配")
eq(cityHint(node(4, "魏武王", "CN", { group: "香港" })), null, "分组名不能把 CN 节点放到 HK 城市")
eq(cityHint(node(4, "Dronten-01", "NL", { group: "Amsterdam" }))?.name, "Dronten", "节点名中的地区优先于分组名")
eq(cityHint(node(4, "Hong", "HK", { group: "Kong" })), null, "独立字段不拼出不存在的城名")
eq(cityHint(node(4, "HK-01", "HK")), null, "HK 国家码不被当作城市线索")
eq(cityHint(node(4, "SG-01", "SG")), null, "SG 国家码不被当作城市线索")

eq(regionOf(node(1, "阿里 广州", "CN")), { key: "CN · Guangzhou", code: "CN", city: "Guangzhou", label: "Guangzhou", base: [113.2644, 23.1291] }, "国家码 + 城名 = 地区键（城名线索优先于国家落点）")
eq(regionOf(node(2, "Nobrand Traffic Bug", "jp"))?.key, "JP · Japan", "认不出城市 → 国家级兜底城名（日本 → Japan），国家码大小写归一")
eq(regionOf(node(2, "Nobrand Traffic Bug", "de"))?.key, "DE", "没有兜底城名的国家，认不出城市就是国家码（也验大小写归一）")
eq(regionOf(node(2, "Nobrand Traffic Bug", "de"))?.label, "Germany", "未知城保留 DE 筛选键，但显示国家全名")
eq(regionOf(node(3, "无名", "")), null, "没有国家码的节点不上地球")
eq(regionOf(node(4, "某地", "XA")), null, "国家码不在表里、又认不出城市 → 不上地球")
ok(regionOf(node(5, "纳泰-DE9929", "DE")) !== null, "表里有 DE")

// ★ 有意与上游不同：HK/TW 照实写，不并进 CN。
eq(regionOf(node(6, "野草云", "HK"))?.code, "HK", "HK 保持 HK（上游会写成 CN）")
eq(regionOf(node(6, "白猫", "TW"))?.code, "TW", "TW 保持 TW（上游会写成 CN）")
eq(COUNTRY_LL.HK[0], 114.2, "国家落点表原样（HK）")

// ★ 上游 `fallbackCity` 的国家级兜底城名（移植时漏过的那层，站长截图里 HK 裂成两行的根因）：
//   名字里认不出城市时，这几个国家照样有城名；其余国家退到国家码。
eq(regionOf(node(20, "野草云", "HK"))?.key, "HK · Hong Kong", "HK 认不出城市也落 Hong Kong（上游无条件兜底）")
eq(regionOf(node(21, "华纳云 HK", "HK"))?.key, "HK · Hong Kong", "HK 名字里写着 HK → 同一个地区键（不再分成两行）")
eq(regionOf(node(22, "幽灵机", "SG"))?.key, "SG · Singapore", "SG 认不出城市也落 Singapore")
eq(regionOf(node(23, "幽灵机二", "TW"))?.key, "TW · Taiwan", "TW 认不出城市落 Taiwan（名字里认得出 Taipei/Taichung 时仍按城名）")
eq(regionOf(node(24, "幽灵机三", "JP"))?.key, "JP · Japan", "JP 认不出城市落 Japan")
eq(regionOf(node(25, "幽灵机四", "KR"))?.key, "KR · Korea", "KR 认不出城市落 Korea")
eq(regionOf(node(26, "阿里 西雅图", "US"))?.key, "US · Seattle", "兜底不影响城市线索（US 照旧认西雅图）")
eq(regionOf(node(27, "幽灵机五", "US"))?.key, "US", "没有兜底的国家照旧退国家码（US）")
eq(regionOf(node(27, "幽灵机五", "US"))?.label, "United States", "美国兜底使用完整国家名")
eq(regionOf(node(27, "幽灵机五", "GB"))?.label, "United Kingdom", "英国兜底使用完整国家名")
eq(regionOf(node(25, "幽灵机四", "KR"))?.label, "South Korea", "韩国保留历史 Korea 地区键，显示可读的完整名称")
eq(Object.keys(COUNTRY_NAMES).sort(), Object.keys(COUNTRY_LL).sort(), "静态英文全名表完整覆盖所有国家落点，不依赖浏览器 Intl 支持")
ok(CITY_HINTS.every((hint) => COUNTRY_LL[hint.country] !== undefined), "所有城市线索都有有效的所属国家")
for (const code of Object.keys(COUNTRY_LL)) {
  const region = regionOf(node(27, "Unnamed-01", code))
  ok(Boolean(region?.label && region.label !== code && region.label.length > 2), `${code} 兜底显示全名而非裸 ISO 码`)
}
// Independent code list: RIPE NCC's ISO 3166-1 alpha-2 table, 2026-12-01.
const isoCountries = `
AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW
BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI
FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN
IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME
MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF
PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV
SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE
YT ZA ZM ZW
`.trim().split(/\s+/)
eq(Object.keys(COUNTRY_LL).sort(), isoCountries, "国家代表点覆盖独立 ISO 清单")
ok(Object.values(COUNTRY_LL).every(([lon, lat]) => Number.isFinite(lon) && Math.abs(lon) <= 180 &&
  Number.isFinite(lat) && Math.abs(lat) <= 90), "所有国家点都有有效经纬度")

// 公开 /api/nodes 中未识别的地点；Johor、Andalusia 只确认行政区，不能虚构具体城市。
const namedRegions: [string, string, string, [number, number]][] = [
  ["Chisinau-01", "MD", "Chisinau", [28.8333, 47.0167]],
  ["Dobrich-01", "BG", "Dobrich", [27.8419, 43.5795]],
  ["Dronten-01", "NL", "Dronten", [5.7535, 52.5291]],
  ["Johor-01", "MY", "Johor", [103.5, 2]],
  ["Johor Bahru-01, MY (Terabix)", "MY", "Johor Bahru", [103.7578, 1.4655]],
  ["Lagos-01", "NG", "Lagos", [3.3833, 6.45]],
  ["Sandefjord-01", "NO", "Sandefjord", [10.2167, 59.1167]],
  ["Valdivia-01", "CL", "Valdivia", [-73.2333, -39.8]],
  ["Xi’an-01", "CN", "Xi'an", [108.9398, 34.3416]],
  ["Andalusia-01, ES (JCloud)", "ES", "Andalusia", [-4.5756, 37.4634]],
  ["Málaga-01, ES (JCloud)", "ES", "Málaga", [-4.42034, 36.72016]],
  ["North Bergen-01, US (FireVPS)", "US", "North Bergen", [-74.01208, 40.80427]],
  ["Skopje-01, MK (Host.AL)", "MK", "Skopje", [21.43141, 41.99646]],
  ["Tirana-01, AL (Host.AL)", "AL", "Tirana", [19.81866, 41.32744]],
  ["Thessaloniki-01, GR (Host.AL)", "GR", "Thessaloniki", [22.93493, 40.64072]],
]
for (const [name, code, city, base] of namedRegions) {
  eq(regionOf(node(32, name, code)), { key: `${code} · ${city}`, code, city, label: city, base }, `${name} 按真实名称与所属国家识别`)
  eq(cityHint(node(32, name, code === "US" ? "DE" : "US")), null, `${name} 不跨国匹配`)
}
for (const [name, code, city] of [
  ["Chișinău_01", "MD", "Chisinau"], ["Chişinău-01", "MD", "Chisinau"], ["基希讷乌一号", "MD", "Chisinau"],
  ["RMO-01", "MD", "Chisinau"], ["KIV-01", "MD", "Chisinau"], ["TRF-01", "NO", "Sandefjord"],
  ["桑讷菲尤尔一号", "NO", "Sandefjord"], ["德龙滕一号", "NL", "Dronten"], ["瓦尔迪维亚一号", "CL", "Valdivia"],
  ["ZAL-01", "CL", "Valdivia"], ["LOS-01", "NG", "Lagos"], ["拉各斯一号", "NG", "Lagos"], ["柔佛一号", "MY", "Johor"],
  ["Kuala_Lumpur_01", "MY", "Kuala Lumpur"], ["Kuala-Lumpur-01", "MY", "Kuala Lumpur"], ["Kuala.Lumpur-01", "MY", "Kuala Lumpur"],
  ["Kuala   Lumpur-01", "MY", "Kuala Lumpur"], ["KUL-01", "MY", "Kuala Lumpur"], ["XIY-01", "CN", "Xi'an"], ["西安一号", "CN", "Xi'an"],
  ["Andalucía_01", "ES", "Andalusia"], ["安达卢西亚一号", "ES", "Andalusia"], ["安達盧西亞一號", "ES", "Andalusia"],
  ["Thessaloníki_01", "GR", "Thessaloniki"], ["Salonika-01", "GR", "Thessaloniki"], ["SKG-01", "GR", "Thessaloniki"],
  ["萨洛尼卡一号", "GR", "Thessaloniki"], ["塞萨洛尼基一号", "GR", "Thessaloniki"],
  ["Johor_Bahru-01", "MY", "Johor Bahru"], ["Johor Baharu-01", "MY", "Johor Bahru"], ["新山一号", "MY", "Johor Bahru"],
  ["Malaga-01", "ES", "Málaga"], ["AGP-01", "ES", "Málaga"], ["马拉加一号", "ES", "Málaga"],
]) eq(cityHint(node(33, name, code))?.name, city, `${name} 的中文/英文/机场码别名可识别`)
for (const [name, code] of [["Sandefjordian", "NO"], ["Chisinau01", "MD"], ["KULTURE", "MY"], ["LOS1", "NG"], ["TRF123", "NO"], ["VALDIVIANA", "CL"], ["Andalusians", "ES"], ["SKG123", "GR"]]) {
  eq(cityHint(node(34, name, code)), null, `${name} 不从长词或编号中截出城市/机场码`)
}
eq(regionOf(node(34, "Seattle-01", "CN"))?.label, "China", "Seattle 名字不能将 CN 节点误放到美国")
eq(regionOf(node(34, "Xi’an-01", "HK"))?.key, "HK · Hong Kong", "实际 country 优先于名字里的跨国城市")
eq(regionOf(node(34, "Borchin-01", "BG"))?.label, "Bulgaria", "未确认的名称不猜城市，显示国家全名")
eq(regionView([node(34, "未知城", "NO")], "NO").shown.length, 1, "国家全名显示不改变旧 ISO 地区筛选键")
eq(regionView(namedRegions.map(([name, code], i) => node(40 + i, name, code)), "MY · Johor").shown.map((n) => n.name), ["Johor-01"], "新增州级地区也可按现有地区键筛选")
const spainNodes = [node(60, "Andalusia-01, ES (JCloud)", "ES", { group: "Europe" }), node(61, "Madrid-01", "ES")]
eq(regionRows(spainNodes).map((row) => row.region.label).sort(), ["Andalusia", "Madrid"], "安达卢西亚地区与马德里城市保持独立")
eq(globeNodes(spainNodes).map((point) => point.region.label).sort(), ["Andalusia", "Madrid"], "安达卢西亚代表点不再落在西班牙国家兜底的马德里坐标")
eq(regionView(spainNodes, "ES · Andalusia").shown.map((n) => n.id), [60], "安达卢西亚筛选准确命中实际节点")
eq(cityHint(node(62, "ES-01", "ES", { group: "Andalucía" }))?.name, "Andalusia", "分组名也可识别安达卢西亚")
eq(cityHint(node(62, "Madrid-01", "ES", { group: "Andalusia" }))?.name, "Madrid", "节点名中的具体城市优先于分组中的行政区")
eq(cityHint(node(62, "Málaga-01, Andalusia", "ES"))?.name, "Málaga", "同一名称中的马拉加市优先于安达卢西亚行政区")
eq(regionOf(node(63, "ES-unknown", "ES"))?.label, "Spain", "只有西班牙国家码时仍显示国家全名，不推断城市")

// ★ 2026-10 数据扩展：国家表 12 → 80+、城市线索 24 → ~100（第三方的大机群以前大半
//   认不出城市、全堆在国家码下；表外国家的机器干脆整个地区功能里看不见）。
eq(cityHint(node(28, "示例 Ashburn", "US"))?.name, "Ashburn", "新补的美国城市线索（阿什本）认得出")
eq(regionOf(node(28, "示例 Ashburn", "US"))?.key, "US · Ashburn", "新线索进地区键（不再落裸的 US）")
eq(regionOf(node(29, "某台机器", "RU"))?.key, "RU", "表外国家扩进来了（RU 现在上地球、进地区列表）")
eq(regionOf(node(30, "某台机器二", "ZA"))?.key, "ZA", "同上（ZA）")
ok(regionOf(node(31, "莫斯科一号", "RU"))?.key === "RU · Moscow", "莫斯科这类新城市线索也按城市落")

const fleet = [
  node(1, "腾讯 SH", "CN"),
  node(2, "阿里 广州", "CN"),
  node(3, "野草云", "HK"),
  node(4, "华纳云 HK", "HK"),
  node(5, "Nobrand Traffic Bug", "JP"),
  node(6, "华纳云 JP", "JP"),
  node(7, "LegendVPS JP", "JP"),
  node(8, "腾讯 JP", "JP"),
  node(9, "阿里 首尔", "KR"),
  node(10, "无国界的机器", ""),
]

const placed = globeNodes(fleet)
// 同地点两台起始终共用信标；每个真实节点仍各有一条成员标签。
eq(mergeRegion(10, 4), true, "小队同地区 4 台也合并")
eq(mergeRegion(2, 2), true, "只有两台同地点节点也合并")
eq(mergeRegion(100, 1), false, "整队数量不改变单台信标")
eq(placed.length, 5, "9 台有落点的机器按实际地区只出 5 枚信标")
eq(placed.map((p) => p.key), ["1", "2", "HK · Hong Kong", "JP · Japan", "9"], "信标按代表节点输入顺序排列")
eq(placed.map((p) => p.nodeIds), [[1], [2], [3, 4], [5, 6, 7, 8], [9]], "聚合精确持有地区成员，单台仅含自身")
eq(placed.map((p) => p.count), [1, 1, 2, 4, 1], "信标台数始终等于实际成员数")
eq(placed.every((p) => p.offlineCount === 0), true, "全在线地区真实离线计数为 0")
eq(placed.flatMap((p) => p.memberLabels).sort((a, b) => a.index - b.index), fleet.slice(0, 9).map((n, index) => ({ id: n.id, name: n.name, code: n.country, index })), "成员名称、国家和索引完整保留")
const jp = placed.filter((p) => p.region.key === "JP · Japan")
eq(jp.length, 1, "同地区 4 台只出一个信标，不留下重叠命中区域")
eq(jp[0].ll, COUNTRY_LL.JP, "同地点信标保留真实地区落点，不再人为散开")
eq(globeNodes(fleet).map((p) => p.ll), placed.map((p) => p.ll), "同一份节点算两次，落点完全一样（不会每帧抖）")

// 同地区到 5 台 → 聚成一枚针：台数 5、标签「Japan ×5」、落在地区中心。
const five = globeNodes([...fleet, node(11, "第五台 JP", "JP")])
const jpMerged = five.filter((p) => p.region.key === "JP · Japan")
eq(jpMerged.length, 1, "同地区到 5 台 → 只出一枚针")
eq(jpMerged.map((p) => p.count), [5], "那枚针上写着 5 台")
eq(jpMerged[0].nodeIds, [5, 6, 7, 8, 11], "聚合信标包含桶内所有真实节点，按输入顺序排列")
eq([jpMerged[0].id, jpMerged[0].key, jpMerged[0].index], [5, "JP · Japan", 4], "新增成员列表不改变首节点、地区键和索引")
eq(globeNodes([...fleet, node(11, "第五台 JP", "JP")]).map((p) => p.nodeIds), five.map((p) => p.nodeIds), "同一份输入的成员顺序可重复")
eq(jpMerged[0].offlineCount, 0, "全在线聚合的真实离线计数为 0")
eq(jpMerged.map((p) => p.name), ["Japan ×5"], "多台的针标签是「地区 × 台数」")
eq(jpMerged[0].ll, regionRows(fleet).find((r) => r.region.key === "JP · Japan")?.aim, "合并的针落在地区中心")
eq(five.filter((p) => p.region.key === "CN").map((p) => p.count), [1], "单台地区仍是普通信标")
// 有一台离线，那枚针就按离线画（不能被「多数在线」盖过去）。
const jpOffline = globeNodes([...fleet, node(11, "第五台 JP", "JP")].map((n) => (n.id === 7 ? { ...n, online: false } : n)))
eq(jpOffline.find((p) => p.region.key === "JP · Japan")?.online, false, "合并的那枚针：地区里有一台离线就按离线画")
eq(jpOffline.find((p) => p.region.key === "CN")?.online, true, "别的地区不受影响")
eq(jpOffline.find((p) => p.region.key === "JP · Japan")?.offlineCount, 1, "部分离线聚合记录实际离线 1 台，不把所有台数判为离线")
eq(jpOffline.find((p) => p.region.key === "JP · Japan")?.nodeIds, [5, 6, 7, 8, 11], "在线状态更新不丢失聚合成员")
const smallOffline = globeNodes(fleet.map((n) => n.id === 7 ? { ...n, online: false } : n))
eq(smallOffline.find((p) => p.region.code === "JP")?.offlineCount, 1, "小队聚合也按真实离线成员统计")
eq(smallOffline.filter((p) => p.region.code !== "JP").every((p) => p.offlineCount === 0), true, "离线成员不影响其它地区")
const singleOffline = globeNodes([node(7, "离线 JP", "JP", { online: false })])[0]
eq([singleOffline.count, singleOffline.offlineCount, singleOffline.nodeIds], [1, 1, [7]], "单台信标保留自己的状态与成员")
const mixedSource = [...fleet, node(11, "第五台 JP", "JP")].map((n) => [5, 7].includes(n.id) ? { ...n, online: false } : n)
const mixedBefore = JSON.stringify(mixedSource)
const mixedGroup = globeNodes(mixedSource).find((p) => p.region.key === "JP · Japan")!
eq([mixedGroup.id, mixedGroup.count, mixedGroup.offlineCount, mixedGroup.online], [5, 5, 2, false], "第一台离线时仍保留点击目标，同时正确统计在线 3 / 离线 2")
const fullyOffline = globeNodes(mixedSource.map((n) => n.country === "JP" ? { ...n, online: false } : n)).find((p) => p.region.key === "JP · Japan")!
eq([fullyOffline.count, fullyOffline.offlineCount, fullyOffline.online], [5, 5, false], "全离线聚合与部分离线计数有区别")
const largeGroup = globeNodes([
  node(50, "日本在线", "JP"), node(51, "日本离线", "JP", { online: false }),
  ...Array.from({ length: 28 }, (_, i) => node(100 + i, "无落点", "")),
]).find((p) => p.region.key === "JP · Japan")!
eq([largeGroup.count, largeGroup.offlineCount, largeGroup.online], [2, 1, false], "无落点队员不影响同地区合并状态")
eq(largeGroup.nodeIds, [50, 51], "信标仅包含有落点桶内成员")
eq(JSON.stringify(mixedSource), mixedBefore, "统计状态不修改输入节点")

// 两个国家的节点交错输入，ID 故意不排序：成员只属于当前桶，顺序跟随 API 列表。
const memberSource = [
  node(90, "日本一号", "JP"), node(70, "中国一号", "CN"),
  node(5, "日本二号", "JP"), node(6, "中国二号", "CN"),
  node(44, "日本三号", "JP"), node(45, "中国三号", "CN"),
  node(3, "日本四号", "JP"), node(4, "中国四号", "CN"),
  node(9, "日本五号", "JP"), node(10, "中国五号", "CN"),
  node(999, "无落点", ""),
]
const memberBefore = JSON.stringify(memberSource)
const memberPoints = globeNodes(memberSource)
eq(memberPoints.map((p) => [p.region.key, p.nodeIds]), [["JP · Japan", [90, 5, 44, 3, 9]], ["CN", [70, 6, 45, 4, 10]]], "跨国家聚合成员准确且按原始输入顺序排列")
eq(globeNodes([...memberSource].reverse()).find((p) => p.region.code === "JP")?.nodeIds, [9, 3, 44, 5, 90], "改变输入顺序时成员列表同步，不使用数字 ID 排序")
const reducedMembers = globeNodes(memberSource.filter((n) => n.id !== 9))
eq(reducedMembers.filter((p) => p.region.code === "JP").map((p) => p.nodeIds), [[90, 5, 44, 3]], "减少成员后同地点仍只保留一个信标")
eq(globeNodes(memberSource.filter((n) => n.id === 90)).map((p) => [p.key, p.nodeIds, p.memberLabels.map((member) => member.id)]), [["90", [90], [90]]], "筛到单台时信标键和成员标签恢复为自身")
eq(reducedMembers.find((p) => p.region.code === "CN")?.nodeIds, [70, 6, 45, 4, 10], "另一个国家的成员不受更新影响")
const movedMembers = globeNodes(memberSource.map((n) => n.id === 9 ? { ...n, country: "CN" } : n))
eq(movedMembers.find((p) => p.region.code === "CN")?.nodeIds, [70, 6, 45, 4, 9, 10], "国家更新后成员移动到正确桶，保留输入顺序")
eq(movedMembers.filter((p) => p.region.code === "JP").flatMap((p) => p.nodeIds), [90, 5, 44, 3], "国家更新后的旧桶不残留已移动节点")
eq(globeNodes(regionView(memberSource, "JP · Japan").shown).map((p) => p.nodeIds), [[90, 5, 44, 3, 9]], "地区筛选后生成的信标只包含筛选成员")
eq(layoutLabels(camera(139.7, 35.7), memberPoints, new Map()).map((p) => [p.key, p.nodeIds]), memberPoints.map((p) => [p.key, p.nodeIds]), "球面标签布局完整保留聚合成员")
eq(JSON.stringify(memberSource), memberBefore, "成员构建、筛选和标签布局不修改输入节点")

// 国家兜底只归一到唯一同国近点；地区筛选仍按真实识别结果保留，未知成员不会被猜成城市。
const nearSource = [node(61, "Tokyo-01", "JP"), node(62, "未注明城市", "JP", { online: false })]
const nearBefore = JSON.stringify(nearSource)
const nearPoint = globeNodes(nearSource)[0]
eq(globeNodes(nearSource).length, 1, "Tokyo 与日本兜底近点合为一个显示信标")
eq([nearPoint.key, nearPoint.id, nearPoint.index, nearPoint.name, nearPoint.ll], ["JP · Japan", 61, 0, "Japan ×2", COUNTRY_LL.JP], "兜底保留 canonical 地区与坐标，代表 ID 仍按输入顺序")
eq([nearPoint.nodeIds, nearPoint.offlineCount, nearPoint.memberLabels.map((member) => member.name)], [[61, 62], 1, ["Tokyo-01", "未注明城市"]], "近点合并不丢失真实名字和离线成员")
eq(regionRows(nearSource).map((row) => row.region.key).sort(), ["JP · Japan", "JP · Tokyo"], "显示归一化不改变地区列表")
eq(globeNodes(regionView(nearSource, "JP · Tokyo").shown).map((point) => [point.key, point.region.key, point.ll]), [["61", "JP · Tokyo", cityHint(nearSource[0])?.ll]], "筛选已知城市时保留该城市落点")
eq(JSON.stringify(nearSource), nearBefore, "显示近点归一化不修改输入")
eq(globeNodes([node(63, "未注明城市", "DE"), node(64, "Frankfurt-01", "DE")]).map((point) => [point.key, point.ll, point.nodeIds]), [["DE", COUNTRY_LL.DE, [63, 64]]], "德国兜底与 Frankfurt 近点同样只留一个信标")
eq(globeNodes([node(65, "Tokyo-01", "JP"), node(66, "Osaka-01", "JP")]).length, 2, "两个已识别城市始终保持各自信标")
const originalUsBase = COUNTRY_LL.US
try {
  // 测试内临时锚点制造两个相邻城市均符合阈值，验证不通过 fallback 串联合并。
  COUNTRY_LL.US = [-121.921, 37.3465]
  const ambiguous = globeNodes([node(71, "未注明城市", "US"), node(72, "San Jose-01", "US"), node(73, "Santa Clara-01", "US")])
  eq(ambiguous.map((point) => point.nodeIds), [[71], [72], [73]], "两个同国近点候选时保守保持独立，不 bridge 不同城市")
  COUNTRY_LL.US = [...COUNTRY_LL.JP]
  const crossCountry = globeNodes([...nearSource, node(74, "未注明城市", "US")])
  eq(crossCountry.map((point) => [point.code, point.nodeIds]), [["JP", [61, 62]], ["US", [74]]], "相同坐标仍不跨国家合并")
} finally {
  COUNTRY_LL.US = originalUsBase
}

const rows = regionRows(fleet)
// ★ 一个 HK 只有一行：名字里写着 HK 的（`华纳云 HK`）与没写的（`野草云`）都落 `HK · Hong Kong`
//   —— 上游 `fallbackCity` 的兜底城名。漏掉它就会并排出现「HK」与「HK · Hong Kong」两行
//   （同一面旗、同一个地方两行，站长截图里就是它）。四个 JP 名字里都没有城市线索，
//   也一起落 `JP · Japan`（旧版这里会显示裸的「JP」）。
eq(rows.map((r) => [r.region.key, r.count]), [["JP · Japan", 4], ["HK · Hong Kong", 2], ["CN", 1], ["CN · Guangzhou", 1], ["KR · Seoul", 1], ["unlocated", 1]], "地区分桶与台数（未定位放在末尾）")
eq(rows.reduce((sum, r) => sum + r.count, 0), fleet.length, "各地区台数合计覆盖所有节点")
// ★ 地区行也把离线台数带出来：列表里才看得见哪个地区有机器离线（行上那枚小点用它）。
eq(rows.find((r) => r.region.key === "JP · Japan")?.offline, 0, "全在线的地区离线台数为 0")
const offlineRows = regionRows(fleet.map((n) => (n.id === 7 ? { ...n, online: false } : n)))
eq(offlineRows.find((r) => r.region.key === "JP · Japan")?.offline, 1, "有离线的地区统计得出来（JP 那行 1 台）")
eq(offlineRows.find((r) => r.region.key === "HK · Hong Kong")?.offline, 0, "别的地区不受影响")

const rv = regionView(fleet, "JP · Japan")
eq(rv.shown.map((n) => n.id), [5, 6, 7, 8], "按地区筛选只留下该地区的机器")
eq(rv.current, "JP · Japan", "选中的地区是有效的")
eq(regionView(fleet, "不存在的地区").current, null, "悬空的选中态回落「全部」")
eq(regionView(fleet, "不存在的地区").shown.length, 10, "回落时列表仍然是全部（含没落点的机器）")
eq(regionView(fleet, null).shown.length, 10, "没选地区 = 全部")
eq(regionView([], "JP").current, null, "没有节点时不存在悬空选中")

// 同一城市出现在不同分组时，台数与点击筛选必须保持同一口径。
const groupedFleet = [
  node(3100, "Tokyo A1", "JP", { group: "A" }),
  node(3101, "Tokyo B1", "JP", { group: "B", online: false }),
  node(3102, "Tokyo A2", "JP", { group: "A" }),
  node(3103, "Osaka A", "JP", { group: "A" }),
  node(3104, "Tokyo Ungrouped", "JP"),
  node(3105, "未知地点", "", { group: "无位置" }),
]
eq(groupedRegionRows(groupedFleet).map(({ group, rows }) => [group, rows.map((row) => [row.region.key, row.count, row.offline])]), [
  ["A", [["JP · Tokyo", 2, 0], ["JP · Osaka", 1, 0]]],
  ["B", [["JP · Tokyo", 1, 1]]],
  ["无位置", [["unlocated", 1, 0]]],
  ["", [["JP · Tokyo", 1, 0]]],
], "分组标题沿节点顺序，组内独立合计，未分组在最后，不编造缺失地点")
eq(regionView(groupedFleet, "JP · Tokyo", "A").shown.map((n) => n.id), [3100, 3102], "点击 A 组东京只筛出 A 组两台")
eq(regionView(groupedFleet, "JP · Tokyo", "B").shown.map((n) => n.id), [3101], "同城另一个分组独立筛选，离线也保留")
eq(regionView(groupedFleet, "JP · Tokyo", "").shown.map((n) => n.id), [3104], "未分组与所有分组有不同筛选口径")
eq(regionView(groupedFleet, "JP · Tokyo").shown.length, 4, "旧的全分组地区筛选仍兼容")
eq(regionView(groupedFleet, "JP · Tokyo", "不存在").current, null, "分组失效时回落全部，不误筛其他分组的同城")
eq(regionView(groupedFleet, null, "A").shown.map((n) => n.id), [3100, 3102, 3103], "只选标题时包含该组全部地区")
eq(regionView(groupedFleet, null, "").shown.map((n) => n.id), [3104], "未分组标题筛选")
eq(regionView(groupedFleet, null, "不存在").group, null, "失效的标题筛选回到全部")
eq(regionView(groupedFleet, null, null).shown.length, 6, "清除地图筛选后还原全部")
eq(regionView(groupedFleet, "unlocated", "无位置").shown.map((n) => n.id), [3105], "未定位也可以按组筛选")
eq(regionRows(groupedFleet).find((row) => row.region.key === "unlocated")?.aim, undefined, "未定位没有地图落点")

const confirmed = confirmedLocations("40|us|North Bergen|-74.01208|40.80427\r\n41|MK|Skopje|21.43141|41.99646\n42|GB|小镇|0|1\n43|AL|错误|1|91\n44|XX|错误|1|1\n45|US|缺经度||1\n46|US|非法数值|0x1|1\n40|US|无效重复|181|1")
eq([...confirmed.keys()], [40, 41, 42], "设置逐行校验 ISO 代码、经纬范围和空值")
const strict = { confirmed, confirmedOnly: true }
const confirmationFleet = [node(40, "节点改名", "JP"), node(41, "Skopje-01", ""), node(42, "自定义地点", ""), node(43, "Tirana-01", "AL")]
eq(globeNodes(confirmationFleet, strict).map((point) => point.region.label), ["North Bergen", "Skopje", "小镇", "Albania"], "已确认地点按 ID 生效，待确认只到国家级")
eq(regionView(confirmationFleet, "US · North Bergen", null, strict).shown.map((n) => n.id), [40], "更正也用于地区筛选")
const twins = confirmedLocations("50|US|Springfield|-89.65|39.8\n51|US|Springfield|-93.29|37.21")
eq(globeNodes([node(50, "一", "US"), node(51, "二", "US")], { confirmed: twins, confirmedOnly: true }).length, 2,
  "同国同名的两个自定义城市按坐标独立显示")
const hkConfirmation = { confirmed: confirmedLocations("52|HK|Hong Kong|114.1694|22.3193"), confirmedOnly: true }
for (const pair of [[node(52, "已核实", "HK"), node(53, "未核实", "HK")], [node(53, "未核实", "HK"), node(52, "已核实", "HK")]]) {
  eq(globeNodes(pair, hkConfirmation)[0].ll, [114.1694, 22.3193], "共用地区键时确认坐标优先，地图结果与节点顺序无关")
  eq(regionRows(pair, hkConfirmation)[0].aim, [114.1694, 22.3193], "共用地区键时右侧列表也使用确认坐标")
}

// 标题/行间距也必须计入分页预算；不能只数地区个数。
const pageLayout = { height: 100, columns: 3, rowHeight: 20, rowGap: 6, groupHeight: 24, groupGap: 10 }
const pageItems = Array.from({ length: 9 }, (_, id) => ({ id, group: "A" }))
eq(paginateRegionRows(pageItems, { ...pageLayout, height: 70 }).pages.map((p) => p.map((row) => row.id)), [[0, 1, 2, 3, 4, 5], [6, 7, 8]], "一行容纳三地区，超出可用高度直接下一页并重复标题")
eq(paginateRegionRows(pageItems, { ...pageLayout, height: 69 }).pages.map((p) => p.length), [3, 3, 3], "差一像素也不能截断下一行")
const separateGroups = Array.from({ length: 9 }, (_, id) => ({ id, group: String(id) }))
eq(paginateRegionRows(separateGroups, pageLayout).pages.map((p) => p.length), [2, 2, 2, 2, 1], "每组只有一地区时同样预留所有标题和分组间距")
const packed = paginateRegionRows([...pageItems, ...separateGroups], { ...pageLayout, height: 214, columns: 2, rowHeight: 32 })
eq(packed.pages.flat().map((row) => row.id), [...pageItems, ...separateGroups].map((row) => row.id), "分页无重复、无遗漏且保留输入顺序")
ok(packed.heights.every((height) => height <= 214), "手机每页所有标题和地区行均在可用区域内")
eq(paginateRegionRows([], pageLayout), { pages: [[]], heights: [0] }, "空地区保留有效第一页")

/* ---------------------------------------------------------------- 标签排布 */

const sides = new Map<string, "L" | "R">()
const laid = layoutLabels(cam, placed, sides)
const laidLabels = laid.flatMap((point) => point.labels)
eq(laid.length, 5, "5 枚信标各返回一条 Placed，不重复信标命中区域")
eq(laidLabels.length, 5, "5 个地点各有一条标签与引线")
eq(laid.map((p) => [p.id, p.nodeIds]), placed.map((p) => [p.id, p.nodeIds]), "球面标签布局保留信标代表 ID 与完整成员")
eq(laid.map((point) => point.label), placed.map((point) => mapLabelText(point.region, sides.get(point.key))), "引线与完整地点名来自同一地点，国家码靠近球体")
eq(mapLabelText(regionOf(node(6, "Frankfurt", "DE"))!), "DE · Frankfurt am Main", "显示国家码和城市全名")
eq(mapLabelText(regionOf(node(6, "Frankfurt", "DE"))!, "L"), "Frankfurt am Main · DE", "左侧标签在地球一端显示国家码")
eq(mapLabelText(regionOf(node(8, "Unknown", "JP"))!), "JP · Japan", "只有国家级信息时显示国家全名")
eq(laid.map((p) => p.memberLabels), placed.map((p) => p.memberLabels), "球面投影完整保留成员标签源数据")
for (const point of laid) {
  eq(point.labels.map((label) => label.key), [point.key], "地点标签使用稳定信标键")
  ok(point.labels.every((label) => label.px === point.px && label.py === point.py), "同信标成员共用同一个真实地理落点")
  eq([point.lx, point.ly, point.end, point.label, point.left, point.right], [point.labels[0].lx, point.labels[0].ly, point.labels[0].end, point.labels[0].label, point.labels[0].left, point.labels[0].right], "兼容布局字段准确取第一成员，不覆盖信标字段")
}
ok(laidLabels.every((p) => Math.abs(p.lx - VIEW.cx) > VIEW.r), "所有成员标签都在圆盘之外")
ok(laidLabels.every((p) => p.ly >= 12 && p.ly <= VIEW.h - 12), "地点标签不出画布上下边")
ok(laidLabels.every((p) => p.end === (p.lx < VIEW.cx)), "左侧标签右对齐、右侧标签左对齐")
for (const side of ["L", "R"] as const) {
  const ys = laidLabels.filter((p) => (side === "L") === p.end).map((p) => p.ly)
  eq(new Set(ys).size, ys.length, `${side} 侧没有两行标签压在同一条线上`)
}
const counts = [laidLabels.filter((p) => p.end).length, laidLabels.filter((p) => !p.end).length]
ok(Math.abs(counts[0] - counts[1]) <= 2, `左右两摞数量均衡（${counts[0]} / ${counts[1]}）`)
eq(sides.size, 5, "每个地点的左右侧独立记忆")
const left = laidLabels.find((p) => p.end)
const right = laidLabels.find((p) => !p.end)
ok(Boolean(left?.label && right?.label), "左右两侧都保留地点全名")

// 缩放保持地理位置、可见节点和逆投影；标签留在圆盘外，岸线仍正确裁在新半径上。
eq(zoomView(100), VIEW, "默认缩放保持原构图")
eq(zoomView(Number.NaN), VIEW, "非法缩放回到默认构图")
eq(zoomView(0), zoomView(50), "缩放不越过下限")
eq(zoomView(200), zoomView(150), "缩放不越过上限")
for (const size of [52, 120, 200]) {
  const crowd = globeNodes(Array.from({ length: size }, (_, i) => node(1000 + i, `Tokyo-${i}`, "JP")))
  eq(crowd.length, 1, `${size} 个同地点节点仅保留一枚信标`)
  for (const percent of [50, 100, 150]) {
    const frame = zoomView(percent, crowd.length)
    const beacons = layoutLabels(camera(139.7, 35.7, frame), crowd, new Map())
    const labels = beacons.flatMap((point) => point.labels)
    eq(beacons.length, 1, `${percent}% / ${size} 成员布局不重复信标`)
    eq(labels.map((label) => label.label), [labels[0].end ? "Tokyo · JP" : "JP · Tokyo"], `${percent}% / ${size} 成员共用一组完整地点名`)
    eq(beacons[0].nodeIds, crowd[0].nodeIds, `${percent}% / ${size} 完整成员保留在信标中`)
    ok(labels.every((p) => p.ly >= 12 && p.ly <= frame.h - 12), `${percent}% / ${size} 地点标签留在画布内`)
    const counts = [labels.filter((label) => label.end).length, labels.filter((label) => !label.end).length]
    ok(Math.abs(counts[0] - counts[1]) <= 2, `${percent}% / ${size} 按全部成员重平衡两侧`)
    for (const end of [false, true]) {
      const ys = labels.filter((p) => p.end === end).map((p) => p.ly).sort((a, b) => a - b)
      ok(ys.slice(1).every((y, i) => y - ys[i] >= 11 - 1e-9), `${percent}% / ${size} 密集标签保留可读行距`)
    }
  }
}
const cramped = layoutLabels(camera(139.7, 35.7), globeNodes(Array.from({ length: 120 }, (_, i) => node(2000 + i, `Tokyo-${i}`, "JP"))), new Map())
ok(cramped.flatMap((point) => point.labels).every((label) => label.ly >= 12 && label.ly <= VIEW.h - 12), "地点标签夹在画布内")
for (const percent of [50, 150]) {
  const frame = zoomView(percent)
  const scaled = camera(80, 30, frame)
  const pins = layoutLabels(scaled, placed, new Map())
  eq(pins.map((p) => p.id), laid.map((p) => p.id), `${percent}% 缩放不改变可见节点`)
  ok(pins.flatMap((p) => p.labels).every((p) => Math.abs(p.lx - frame.cx) > frame.r), `${percent}% 所有成员标签留在圆盘外`)
  ok(pins.flatMap((p) => p.labels).every((p) => p.ly >= 12 && p.ly <= frame.h - 12), `${percent}% 所有地点标签留在画布内`)
  for (const p of pins) {
    const normal = laid.find((item) => item.id === p.id)!
    const ratio = Math.hypot(p.px - frame.cx, p.py - frame.cy) / Math.hypot(normal.px - VIEW.cx, normal.py - VIEW.cy)
    ok(Math.abs(ratio - percent / 100) < 1e-9, `${percent}% 节点跟随地球等比缩放`)
    const ll = scaled.lonLat({ x: p.px, y: p.py, k: 1 })
    ok(Math.abs(ll[0] - p.ll[0]) < 1e-7 && Math.abs(ll[1] - p.ll[1]) < 1e-7, `${percent}% 节点逆投影保持经纬度`)
  }
  const path = landPaths(scaled, prep).stroke
  const points = [...path.matchAll(/(-?\d+\.\d) (-?\d+\.\d)/g)].map((m) => [Number(m[1]), Number(m[2])])
  ok(points.length > 400 && points.every(([x, y]) => Math.hypot(x - frame.cx, y - frame.cy) <= frame.r + 0.08), `${percent}% 岸线不越出圆盘`)
}

// 投影不到的机器（在背面）不出现，也不留下标签。
const backside = layoutLabels(camera(-100, -40), placed, new Map())
ok(backside.length < laid.length, "背面视角下标签变少（落到背面的机器不画）")
ok(backside.every((p) => camera(-100, -40).at(p.ll[0], p.ll[1]) !== null), "留下的每一枚针都真的在正面")

// 截断：宽屏上"放得下"是很大的数（两侧的空白都算），一个字都不动；窄屏上按实际余量截，
// 截出来的那一行连省略号一起都还在余量之内（否则截完还是被视口裁掉，等于白截）。
eq(trimLabel("Demo Node Frankfurt · DE", Number.POSITIVE_INFINITY), "Demo Node Frankfurt · DE", "余量无限时一个字都不动")
eq(trimLabel("短", 200), "短", "放得下就不截")
const tight = trimLabel("JP · Example Tokyo Datacenter Gen 2", 120)
ok(tight.endsWith("…") && tight.length < "JP · Example Tokyo Datacenter Gen 2".length, `超长的要截：${tight}`)
ok(inkWidth(tight) <= 120, `截完必须真的放得下（${inkWidth(tight).toFixed(1)} ≤ 120）`)
ok(inkWidth("abcd") > 4 * 12 * 0.6 + 3, "无 Canvas 时，按放大后的等宽字和描边保守估宽")

// 单侧空掉也不能崩：只有一台机器时它独自成摞。
const solo = layoutLabels(cam, placed.slice(0, 1), new Map())
eq(solo.length, 1, "只有一台机器时也排得出来")
ok(solo[0].ly >= 12 && solo[0].ly <= 204, "那一摞也在画布内（不会被顶到外面）")

/* ---------------------------------------------------------------- 连线与文案 */

eq(links(laid, 0).length, 0, "linkMode 0 不画连线")
const linked = links(laid, 1)
ok(linked.every((l) => /^M [\d.-]+ [\d.-]+ Q [\d.-]+ [\d.-]+ [\d.-]+ [\d.-]+$/.test(l.d)), "连线的路径语法正确")
ok(links(laid, 2).length >= linked.length, "high 档的连线不比 medium 少")
const offline = layoutLabels(cam, globeNodes(fleet.map((n) => ({ ...n, online: false }))), new Map())
eq(links(offline, 1).length, 0, "全都离线时没有连线")
// 同一个地区的两台之间不连（上游按国家排除，这里按地区，更严）。
const sameRegion = layoutLabels(cam, globeNodes([node(1, "华纳云 HK", "HK"), node(2, "野猫 HK", "HK")]), new Map())
eq(links(sameRegion, 1).length, 0, "同一地区的两台之间不连线")

eq(globeCaption(40, 30, "medium"), "ORTHOGRAPHIC · 40°E 30°N · MEDIUM", "底部文案（与截图一致）")
eq(globeCaption(-148.4, -12.6, "low"), "ORTHOGRAPHIC · 148°W 13°S · LOW", "西经南纬的写法")
eq(globeCaption(0, 0, "high"), "ORTHOGRAPHIC · 0°E 0°N · HIGH", "0 度归到 E/N")

// 数据文件本身：79 个环、1483 个点，都是合法坐标（防止哪天被格式化工具改坏）。
eq(WORLD_OUTLINES.length, 79, "岸线 79 个环")
eq(WORLD_OUTLINES.reduce((sum, r) => sum + r.length, 0), 1483, "岸线共 1483 个点")
ok(WORLD_OUTLINES.every((r) => r.every(([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat) && lon >= -180 && lon <= 180 && lat >= -90 && lat <= 90)), "岸线坐标都在合法区间")
eq(COARSE_WORLD_OUTLINES.length, 8, "粗岸线 8 个环")
// ★ 2026-10：国家表从原站那 12 国有意扩到常见 IDC 国家全集（表外国家在地区功能里
//   完全看不见）。原表那 12 条要**逐字不变**，扩的是新增条目。
eq(["HK", "JP", "DE", "NL", "US", "TW", "AU", "SG", "KR", "GB", "FR", "CN"].map((cc) => [cc, COUNTRY_LL[cc]]), [
  ["HK", [114.2, 22.3]], ["JP", [139.7, 35.7]], ["DE", [8.7, 50.1]], ["NL", [4.9, 52.4]],
  ["US", [-98.6, 39.8]], ["TW", [121.0, 23.7]], ["AU", [134.5, -25.7]], ["SG", [103.82, 1.35]],
  ["KR", [127.8, 36.3]], ["GB", [-2.5, 54.5]], ["FR", [2.2, 46.2]], ["CN", [104.2, 35.8]],
], "原站那 12 国的坐标一字未动（扩表只加不改）")

if (failed) {
  console.error(`\n✗ globe: ${failed} 条断言没过`)
  process.exit(1)
}
console.log("✓ globe: 全部断言通过")
