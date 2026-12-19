import type { GideonEvent, Counted, Stats } from "@/lib/types"

export const RANGES = {
  "1h": { ms: 3600_000, bucket: 5 * 60_000 },
  "24h": { ms: 24 * 3600_000, bucket: 3600_000 },
  "7d": { ms: 7 * 24 * 3600_000, bucket: 6 * 3600_000 },
  "30d": { ms: 30 * 24 * 3600_000, bucket: 24 * 3600_000 },
} as const
export type RangeKey = keyof typeof RANGES

export const TIMELINE_PROTOCOLS = ["HTTP", "SSH", "TCP", "MCP", "TELNET"] as const

export function filterByRange(events: GideonEvent[], range: RangeKey, now = Date.now()) {
  const since = now - RANGES[range].ms
  return events.filter((e) => Date.parse(e.DateTime) >= since)
}

function top(values: Iterable<string>, n = 10): Counted[] {
  const m = new Map<string, number>()
  for (const v of values) if (v) m.set(v, (m.get(v) ?? 0) + 1)
  return [...m.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([key, count]) => ({ key, count }))
}

export function computeStats(
  all: GideonEvent[],
  range: RangeKey,
  meta: { source: "log" | "demo"; logFile: string },
): Stats {
  const now = Date.now()
  const events = filterByRange(all, range, now)
  const { ms, bucket } = RANGES[range]

  const start = Math.floor((now - ms) / bucket) * bucket
  const timeline: Stats["timeline"] = []
  for (let t = start; t <= now; t += bucket) {
    const row: Record<string, number | string> = { t }
    for (const p of TIMELINE_PROTOCOLS) row[p] = 0
    timeline.push(row)
  }
  for (const e of events) {
    const idx = Math.floor((Date.parse(e.DateTime) - start) / bucket)
    const row = timeline[idx]
    if (!row) continue
    const p = (e.Protocol || "").toUpperCase()
    if (p in row) row[p] = (row[p] as number) + 1
  }

  const sessions = new Set(
    events.filter((e) => e.Status === "Start" || e.Status === "Interaction").map((e) => e.ID),
  )

  return {
    ...meta,
    range,
    totals: {
      events: events.length,
      uniqueIps: new Set(events.map((e) => e.SourceIp)).size,
      sessions: sessions.size,
      credentials: events.filter((e) => e.Password || (e.User && e.Protocol !== "HTTP" && !e.Command)).length,
      commands: events.filter((e) => e.Command && e.Protocol !== "HTTP").length,
    },
    timeline,
    protocols: top(events.map((e) => e.Protocol.toUpperCase()), 10),
    topIps: top(events.map((e) => e.SourceIp)),
    topUsers: top(events.map((e) => e.User)),
    topPasswords: top(events.map((e) => e.Password)),
    topCommands: top(events.filter((e) => e.Protocol !== "HTTP").map((e) => e.Command.trim())),
    topUris: top(events.filter((e) => e.Protocol === "HTTP").map((e) => e.RequestURI)),
    topUserAgents: top(events.map((e) => e.UserAgent), 8),
    services: top(events.map((e) => e.Description), 10),
  }
}
