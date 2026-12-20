// Natural Earth projection (Šavrič, Patterson & Jenny 2011), in a fixed frame shared by
// the pre-generated country outlines (scripts/gen-world-map.mjs) and the live bubbles.

const raw = (lon: number, lat: number): [number, number] => {
  const l = (lon * Math.PI) / 180
  const p = (lat * Math.PI) / 180
  const p2 = p * p
  const p4 = p2 * p2
  return [
    l * (0.8707 - 0.131979 * p2 + p4 * (-0.013791 + p4 * (0.003971 * p2 - 0.001529 * p4))),
    p * (1.007226 + p2 * (0.015085 + p4 * (-0.044475 + 0.028874 * p2 - 0.005916 * p4))),
  ]
}

/** Visible latitudes: Antarctica is left out. */
const LAT_TOP = 84
const LAT_BOTTOM = -58
const X_MAX = raw(180, 0)[0]
const Y_TOP = raw(0, LAT_TOP)[1]
const Y_BOTTOM = raw(0, LAT_BOTTOM)[1]

export const MAP_WIDTH = 1000
const SCALE = MAP_WIDTH / (2 * X_MAX)
export const MAP_HEIGHT = Math.round((Y_TOP - Y_BOTTOM) * SCALE)

/** Longitude / latitude in degrees to map units (0..MAP_WIDTH, 0..MAP_HEIGHT). */
export function project(lon: number, lat: number): [number, number] {
  const [x, y] = raw(lon, Math.max(LAT_BOTTOM, Math.min(LAT_TOP, lat)))
  return [(x + X_MAX) * SCALE, (Y_TOP - y) * SCALE]
}
