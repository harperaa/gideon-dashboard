// Small display helpers shared by the monitor pages (client side).

const compactCache = new Map<string, Intl.NumberFormat>()
export function compact(n: number, locale: string) {
  let f = compactCache.get(locale)
  if (!f) compactCache.set(locale, (f = new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 })))
  return f.format(n)
}

/** "3 min ago" style relative time. */
export function relTime(iso: string | number, locale: string, now = Date.now()) {
  const t = typeof iso === "number" ? iso : Date.parse(iso)
  const s = Math.round((t - now) / 1000)
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" })
  const a = Math.abs(s)
  if (a < 60) return rtf.format(s, "second")
  if (a < 3600) return rtf.format(Math.round(s / 60), "minute")
  if (a < 86400) return rtf.format(Math.round(s / 3600), "hour")
  return rtf.format(Math.round(s / 86400), "day")
}

/** Compact duration: 45s, 3m 12s, 2h 5m, 4d 3h. */
export function duration(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${s % 60}s`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ${m % 60}m`
  return `${Math.floor(h / 24)}d ${h % 24}h`
}

/** Percentage change, or null when there is no previous value to compare with. */
export function delta(cur: number, prev: number | undefined) {
  if (prev === undefined || prev === 0) return null
  return (cur - prev) / prev
}

export function dateTime(locale: string) {
  return new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "medium" })
}
