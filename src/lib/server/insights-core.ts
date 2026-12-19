import type { Counted, CredentialCount, GideonEvent } from "@/lib/types"

export function topCounts(values: Iterable<string>, n = 10): Counted[] {
  const m = new Map<string, number>()
  for (const v of values) if (v) m.set(v, (m.get(v) ?? 0) + 1)
  return [...m.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([key, count]) => ({ key, count }))
}

/** Most frequent username/password pairs (events with a password only). */
export function topCredentials(events: GideonEvent[], n = 10): CredentialCount[] {
  const m = new Map<string, CredentialCount>()
  for (const e of events) {
    if (!e.Password) continue
    const k = `${e.User}\0${e.Password}`
    const c = m.get(k)
    if (c) c.count++
    else m.set(k, { user: e.User, password: e.Password, count: 1 })
  }
  return [...m.values()].sort((a, b) => b.count - a.count).slice(0, n)
}
