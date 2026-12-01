import { COUNTRY_LL } from "./world.ts"

export type ConfirmedLocation = {
  code: string
  label: string
  base: [longitude: number, latitude: number]
}

export type MapLocations = {
  confirmedOnly: boolean
  confirmed: ReadonlyMap<number, ConfirmedLocation>
}

const DECIMAL = /^[+-]?(?:\d{1,3}(?:\.\d{1,8})?|\.\d{1,8})$/

/** Each valid line confirms a node's place by ID. Later valid entries replace earlier ones. */
export function confirmedLocations(text: string): Map<number, ConfirmedLocation> {
  const confirmed = new Map<number, ConfirmedLocation>()
  for (const line of text.split(/\r?\n/)) {
    const fields = line.split("|").map((field) => field.trim())
    if (fields.length !== 5) continue
    const [idText, country, label, lonText, latText] = fields
    const id = Number(idText)
    const code = country.toUpperCase()
    if (!/^\d{1,16}$/.test(idText) || !Number.isSafeInteger(id) || id <= 0 ||
        !Object.hasOwn(COUNTRY_LL, code) || !label || label.length > 100 || /[\p{Cc}\p{Cf}]/u.test(label) ||
        !DECIMAL.test(lonText) || !DECIMAL.test(latText)) continue
    const lon = Number(lonText)
    const lat = Number(latText)
    if (Math.abs(lon) <= 180 && Math.abs(lat) <= 90) confirmed.set(id, { code, label, base: [lon, lat] })
  }
  return confirmed
}
