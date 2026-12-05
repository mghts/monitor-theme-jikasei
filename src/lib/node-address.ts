import type { Node } from "./api.ts"

function publicIpv4Octet(raw: unknown): number | undefined {
  if (typeof raw !== "string" || !/^(?:(?:0|[1-9]\d{0,2})\.){3}(?:0|[1-9]\d{0,2})$/.test(raw)) return
  const parts = raw.split(".").map(Number)
  if (parts.some((part) => part > 255)) return
  const [a, b, c] = parts
  if (a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || (b === 0 && c === 0))) || (a === 198 && (b === 18 || b === 19))) return
  return a
}

/** 访客只使用 Hub 已脱敏的值。旧 Hub 可从当前管理员视图提取第一段。 */
export function nodeIpv4A(node: Pick<Node, "ipv4_a" | "addresses" | "ipv4_pin" | "ipv4" | "ip">, authed: boolean): string | undefined {
  const provided = node.ipv4_a
  if (typeof provided === "number" && Number.isInteger(provided) && provided > 0 && provided < 224) {
    return `${provided}.*.*.*`
  }
  if (!authed || provided !== undefined) return

  const addresses = Array.isArray(node.addresses)
    ? node.addresses.map((entry) => entry?.address)
    : node.ipv4_pin ? [node.ipv4_pin] : [node.ipv4, node.ip]
  for (const address of addresses) {
    const octet = publicIpv4Octet(address)
    if (octet !== undefined) return `${octet}.*.*.*`
  }
}
