// Column sorting shared by every sortable table: the events API on the server and the
// small, fully loaded lists in the browser use the same ordering rules.
//
//   time    chronological (epoch ms or any Date.parse-able string)
//   number  numeric, also for numbers stored as strings ("10" after "9")
//   ip      IPv4 by octet, IPv6 by its 128-bit value, every IPv4 before every IPv6
//   text    case-insensitive locale compare ("item2" before "item10")
//
// Empty values (null, undefined, blank, NaN, unparseable numbers or times) always come
// last, whichever the direction. Rows that compare equal keep their original order.

export type SortDir = "asc" | "desc"
export type SortType = "text" | "number" | "time" | "ip"
export type SortValue = string | number | boolean | null | undefined
export interface Sort {
  key: string
  dir: SortDir
}
export interface SortColumn<T> {
  type: SortType
  value: (row: T) => SortValue
}
export type SortColumns<T> = Record<string, SortColumn<T>>

export const isSortDir = (v: unknown): v is SortDir => v === "asc" || v === "desc"

/** A column's first direction: largest and newest first for numbers and times, A→Z otherwise. */
export const firstDir = (type: SortType): SortDir => (type === "number" || type === "time" ? "desc" : "asc")

export const sameSort = (a: Sort | null | undefined, b: Sort | null | undefined) => (a ?? null) === (b ?? null) || (!!a && !!b && a.key === b.key && a.dir === b.dir)

/** The sort after clicking `key`: the active column flips direction, another column starts at its first direction. */
export function nextSort(active: Sort | null | undefined, key: string, type: SortType): Sort {
  if (active?.key === key) return { key, dir: active.dir === "asc" ? "desc" : "asc" }
  return { key, dir: firstDir(type) }
}

/**
 * `sort` / `dir` URL parameters, checked against an allowlist of column names (never used
 * as a property path). An unknown column gives null, the default order; a known column
 * without a valid direction uses its first direction. A sort equal to `defaultSort` is
 * also null, so the default order is left exactly as it comes.
 */
export function parseSort(
  types: Readonly<Record<string, SortType>>,
  key: string | null | undefined,
  dir: string | null | undefined,
  defaultSort: Sort | null = null,
): Sort | null {
  if (!key || key.length > 32 || !Object.hasOwn(types, key)) return null
  const sort: Sort = { key, dir: isSortDir(dir) ? dir : firstDir(types[key]) }
  return sameSort(sort, defaultSort) ? null : sort
}

// ---- IP addresses --------------------------------------------------------------------

const V6_BASE = BigInt(1) << BigInt(128)

function v4Value(s: string): bigint | null {
  const parts = s.split(".")
  if (parts.length !== 4) return null
  let n = BigInt(0)
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p) || Number(p) > 255) return null
    n = (n << BigInt(8)) | BigInt(Number(p))
  }
  return n
}

function v6Value(s: string): bigint | null {
  if (!/^[0-9a-f:.]+$/i.test(s) || s.split("::").length > 2) return null
  const groups: number[] = []
  const words = (part: string): number[] | null => {
    if (!part) return []
    const out: number[] = []
    const items = part.split(":")
    for (let i = 0; i < items.length; i++) {
      const w = items[i]
      if (i === items.length - 1 && w.includes(".")) {
        const v4 = v4Value(w) // embedded IPv4 tail, e.g. ::ffff:192.0.2.1
        if (v4 === null) return null
        out.push(Number(v4 >> BigInt(16)), Number(v4 & BigInt(0xffff)))
      } else if (/^[0-9a-f]{1,4}$/i.test(w)) out.push(parseInt(w, 16))
      else return null
    }
    return out
  }
  const [head, tail] = s.split("::")
  const a = words(head)
  const b = tail === undefined ? [] : words(tail)
  if (!a || !b) return null
  if (tail === undefined) {
    if (a.length !== 8) return null
    groups.push(...a)
  } else {
    if (a.length + b.length > 7) return null
    groups.push(...a, ...new Array<number>(8 - a.length - b.length).fill(0), ...b)
  }
  return groups.reduce((n, w) => (n << BigInt(16)) | BigInt(w), BigInt(0))
}

/**
 * Sort key for an IP address: IPv4 by its 32-bit value, IPv6 by its 128-bit value placed
 * after all of IPv4. Brackets and a zone (`%eth0`) are ignored; null when it isn't an IP.
 */
export function ipSortKey(raw: string): bigint | null {
  const s = raw.trim().replace(/^\[(.*)\]$/, "$1").replace(/%.*$/, "")
  if (!s) return null
  if (!s.includes(":")) return v4Value(s)
  const v6 = v6Value(s)
  return v6 === null ? null : V6_BASE + v6
}

// ---- Comparing -----------------------------------------------------------------------

/** A prepared sort key: rank 0 = a proper value, 1 = an unparseable IP (sorted as text), 2 = empty. */
type Key = { rank: 0 | 1 | 2; v: number | bigint | string }

const EMPTY: Key = { rank: 2, v: "" }

function isBlank(v: SortValue): v is null | undefined | "" {
  return v === null || v === undefined || (typeof v === "string" && v.trim() === "") || (typeof v === "number" && Number.isNaN(v))
}

function toNumber(v: SortValue): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null
  if (typeof v === "boolean") return v ? 1 : 0
  const s = String(v).trim()
  if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s)) return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

function keyOf(v: SortValue, type: SortType): Key {
  if (isBlank(v)) return EMPTY
  switch (type) {
    case "number": {
      const n = toNumber(v)
      return n === null ? EMPTY : { rank: 0, v: n }
    }
    case "time": {
      const n = typeof v === "string" && !/^\s*-?\d+(\.\d+)?\s*$/.test(v) ? Date.parse(v) : toNumber(v)
      return n === null || !Number.isFinite(n) ? EMPTY : { rank: 0, v: n }
    }
    case "ip": {
      const k = ipSortKey(String(v))
      return k === null ? { rank: 1, v: String(v) } : { rank: 0, v: k }
    }
    default:
      return { rank: 0, v: String(v) }
  }
}

const collators = new Map<string, Intl.Collator>()
function collator(locale?: string): Intl.Collator {
  const id = locale ?? ""
  let c = collators.get(id)
  if (!c) collators.set(id, (c = new Intl.Collator(locale || undefined, { sensitivity: "accent", numeric: true })))
  return c
}

function compareKeys(a: Key, b: Key, dir: SortDir, text: Intl.Collator): number {
  // Empty (and then unparseable) values stay at the end in both directions.
  if (a.rank !== b.rank) return a.rank - b.rank
  if (a.rank === 2) return 0
  let c: number
  if (typeof a.v === "string" || typeof b.v === "string") c = text.compare(String(a.v), String(b.v))
  else c = a.v < b.v ? -1 : a.v > b.v ? 1 : 0
  return dir === "desc" ? -c : c
}

/** Compares two raw values the way a column of `type` sorts them. */
export function compareValues(a: SortValue, b: SortValue, type: SortType, dir: SortDir = "asc", locale?: string): number {
  return compareKeys(keyOf(a, type), keyOf(b, type), dir, collator(locale))
}

/** A sorted copy of `rows` by `value`; each key is computed once, and ties keep their order. */
export function sortRows<T>(rows: readonly T[], value: (row: T) => SortValue, type: SortType, dir: SortDir, locale?: string): T[] {
  const text = collator(locale)
  const keyed = rows.map((row, i) => ({ row, i, k: keyOf(value(row), type) }))
  keyed.sort((a, b) => compareKeys(a.k, b.k, dir, text) || a.i - b.i)
  return keyed.map((x) => x.row)
}

/** `rows` ordered by `sort`; unchanged (the same array) for no sort or a column not in `columns`. */
export function sortByColumn<T>(rows: readonly T[], columns: SortColumns<T>, sort: Sort | null | undefined, locale?: string): readonly T[] {
  if (!sort || !Object.hasOwn(columns, sort.key)) return rows
  const col = columns[sort.key]
  return sortRows(rows, col.value, col.type, sort.dir, locale)
}
