// Run from the repository with the four pinned tools installed in a scratch directory. See GUIDE.md.
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { COUNTRY_LL } from '../src/lib/world.ts'

const [input, output, toolsDir] = process.argv.slice(2)
if (!input || !output || !toolsDir) throw new Error('Usage: node tools/build_map_geography.mjs <map-units.geojson> <output.json> <tools-directory>')
const require = createRequire(resolve(toolsDir, 'package.json'))
const { geoArea } = await import(pathToFileURL(require.resolve('d3-geo')).href)
const { topology } = require('topojson-server')
const { feature, meshArcs, mergeArcs, quantize } = require('topojson-client')
const { presimplify, simplify } = require('topojson-simplify')
const supported = new Set(Object.keys(COUNTRY_LL))
const hemisphere = 2 * Math.PI
const islandArea = 0.09 * (Math.PI / 180) ** 2
const simplifyWeight = 0.08

function area(ring) {
  const measured = geoArea({ type: 'Polygon', coordinates: [ring] })
  return Math.min(measured, 4 * Math.PI - measured)
}

function codeOf({ ISO_A2, ISO_A2_EH, ADM0_A3, GU_A3 }) {
  if (ADM0_A3 === 'UMI') return 'UM'
  return [ISO_A2, ISO_A2_EH].find((code) => supported.has(code)) ?? GU_A3
}

function windPolygon(rings) {
  return rings.map((ring, index) => {
    const clockwise = geoArea({ type: 'Polygon', coordinates: [ring] }) < hemisphere
    return clockwise === (index === 0) ? ring : ring.slice().reverse()
  })
}

const source = JSON.parse(readFileSync(input, 'utf8'))
const features = source.features.map(({ properties, geometry }) => {
  const polygons = geometry.type === 'MultiPolygon' ? geometry.coordinates : [geometry.coordinates]
  const ranked = polygons.map((polygon) => ({ polygon, area: area(polygon[0]) }))
    .sort((a, b) => b.area - a.area)
  return {
    type: 'Feature',
    id: codeOf(properties),
    geometry: {
      type: 'MultiPolygon',
      coordinates: ranked.filter((shape, i) => i === 0 || shape.area >= islandArea)
        .map(({ polygon }) => windPolygon(polygon)),
    },
  }
})

// Simplify shared boundaries once, then reuse the same edges in the base map and every fill.
const weighted = presimplify(topology({ units: { type: 'FeatureCollection', features } }))
for (const { arcs } of weighted.objects.units.geometries) {
  for (const polygon of arcs) {
    for (const ring of polygon) {
      // Microstates and enclaves can collapse to a single point or a shared chord.
      const points = ring.flatMap((arc) => weighted.arcs[arc < 0 ? ~arc : arc])
      const key = ([x, y]) => `${x},${y}`
      const kept = new Set(points.filter((point) => point[2] >= simplifyWeight).map(key))
      if (kept.size >= 3) continue
      for (const point of points.sort((a, b) => b[2] - a[2])) {
        if (kept.has(key(point))) continue
        kept.add(key(point))
        point[2] = Infinity
        if (kept.size >= 3) break
      }
    }
  }
}
const simplified = simplify(weighted, simplifyWeight)
const units = simplified.objects.units
const byCode = Map.groupBy(units.geometries, (unit) => unit.id)
const land = mergeArcs(simplified, units.geometries)
const coast = meshArcs(simplified, units, (a, b) => a === b)
const borders = meshArcs(simplified, units, (a, b) => a !== b && a.id !== b.id)
const countries = [...supported].sort().map((code) => {
  const parts = byCode.get(code)
  if (!parts) throw new Error(`Missing geography for ${code}`)
  return { ...mergeArcs(simplified, parts), id: code }
})
const objects = { land, coast, borders, countries: { type: 'GeometryCollection', geometries: countries } }
const result = quantize({ ...simplified, objects }, 360001)
for (const shape of [land, ...countries]) {
  const { geometry } = feature(result, shape)
  geometry.coordinates.forEach((polygon, i) => polygon.forEach((ring, j) => {
    const clockwise = geoArea({ type: 'Polygon', coordinates: [ring] }) < hemisphere
    if (clockwise !== (j === 0)) shape.arcs[i][j] = shape.arcs[i][j].slice().reverse().map((arc) => ~arc)
  }))
  const measured = geoArea(feature(result, shape).geometry)
  if (!(measured > 0 && measured < hemisphere)) throw new Error(`Invalid geography for ${shape.id ?? 'land'}`)
}
writeFileSync(output, JSON.stringify(result) + '\n')
