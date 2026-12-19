import fs from "node:fs/promises"
import type { GeoInfo } from "@/lib/types"

/**
 * Optional IP enrichment. DASHBOARD_GEO_FILE points at a JSON object mapping an IP
 * address to { country, countryName, city, lat, lon, asn, org }. Without it the
 * geo panels stay empty; nothing is looked up over the network.
 */
const GEO_FILE = process.env.DASHBOARD_GEO_FILE

let cache: { mtimeMs: number; map: Map<string, GeoInfo> } | null = null

const str = (v: unknown, max = 80) => (typeof v === "string" ? v.slice(0, max) : "")
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined)

function clean(v: unknown): GeoInfo | null {
  if (!v || typeof v !== "object") return null
  const o = v as Record<string, unknown>
  const lat = num(o.lat)
  const lon = num(o.lon)
  return {
    country: str(o.country, 8),
    countryName: str(o.countryName),
    city: str(o.city),
    lat: lat !== undefined && Math.abs(lat) <= 90 ? lat : undefined,
    lon: lon !== undefined && Math.abs(lon) <= 180 ? lon : undefined,
    asn: str(o.asn, 16),
    org: str(o.org),
  }
}

export async function loadGeo(): Promise<Map<string, GeoInfo> | null> {
  if (!GEO_FILE) return null
  const stat = await fs.stat(GEO_FILE).catch(() => null)
  if (!stat?.isFile()) return null
  if (cache && cache.mtimeMs === stat.mtimeMs) return cache.map
  const map = new Map<string, GeoInfo>()
  try {
    const raw = JSON.parse(await fs.readFile(GEO_FILE, "utf8")) as Record<string, unknown>
    for (const [ip, v] of Object.entries(raw)) {
      const g = clean(v)
      if (g) map.set(ip, g)
    }
  } catch (e) {
    console.error("geo file:", (e as Error).message)
  }
  cache = { mtimeMs: stat.mtimeMs, map }
  return map
}
