import fs from "node:fs/promises"
import path from "node:path"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import type { GideonEvent } from "@/lib/types"
import { EVENT_DEFAULT_SORT, EVENT_SORT_TYPES, eventsPageSearch, parseEventSort, sortParams } from "@/lib/event-sort"
import { compareValues, ipSortKey, nextSort, parseSort, sortByColumn, sortRows, type SortValue } from "@/lib/sort"

// Column sorting: one helper for every table, and the events API sorting the whole
// filtered set before it paginates. Documentation IP ranges and made-up services only.

const sorted = (values: SortValue[], type: Parameters<typeof sortRows>[2], dir: "asc" | "desc" = "asc") =>
  sortRows(values, (v) => v, type, dir)

describe("sort helper", () => {
  it("orders IPv4 by octet, not as text", () => {
    expect(sorted(["192.0.2.10", "192.0.2.9", "198.51.100.1", "192.0.2.100", "192.0.2.1"], "ip")).toEqual([
      "192.0.2.1",
      "192.0.2.9",
      "192.0.2.10",
      "192.0.2.100",
      "198.51.100.1",
    ])
  })

  it("orders IPv6 by its 128-bit value, after every IPv4", () => {
    const ips = ["2001:db8::10", "203.0.113.5", "2001:db8::9", "2001:db8:0:0:1::", "::1", "192.0.2.1", "2001:db8::a"]
    expect(sorted(ips, "ip")).toEqual(["192.0.2.1", "203.0.113.5", "::1", "2001:db8::9", "2001:db8::a", "2001:db8::10", "2001:db8:0:0:1::"])
    // Descending: IPv6 first, still by value.
    expect(sorted(ips, "ip", "desc")).toEqual(["2001:db8:0:0:1::", "2001:db8::10", "2001:db8::a", "2001:db8::9", "::1", "203.0.113.5", "192.0.2.1"])
  })

  it("reads compressed, mixed-case, bracketed, zoned and IPv4-tailed IPv6", () => {
    expect(ipSortKey("2001:DB8::1")).toBe(ipSortKey("2001:0db8:0000:0000:0000:0000:0000:0001"))
    expect(ipSortKey("[2001:db8::1]")).toBe(ipSortKey("2001:db8::1"))
    expect(ipSortKey("fe80::1%eth0")).toBe(ipSortKey("fe80::1"))
    expect(ipSortKey("::ffff:192.0.2.1")).toBe(ipSortKey("::ffff:c000:201"))
    expect(ipSortKey("::")! < ipSortKey("::1")!).toBe(true)
    expect(ipSortKey("255.255.255.255")! < ipSortKey("::")!).toBe(true) // every IPv4 before every IPv6
    for (const bad of ["", "192.0.2", "192.0.2.256", "192.0.2.1.5", "1:2:3:4:5:6:7:8:9", "1::2::3", "2001:db8::g", "example.com"]) expect(ipSortKey(bad)).toBeNull()
  })

  it("puts text that isn't an IP after the addresses, and empties after that, in both directions", () => {
    const vals = ["", "not-an-ip", "198.51.100.7", null, "192.0.2.1", undefined, "2001:db8::1"]
    expect(sorted(vals, "ip")).toEqual(["192.0.2.1", "198.51.100.7", "2001:db8::1", "not-an-ip", "", null, undefined])
    expect(sorted(vals, "ip", "desc")).toEqual(["2001:db8::1", "198.51.100.7", "192.0.2.1", "not-an-ip", "", null, undefined])
  })

  it("puts empty values last whichever the direction", () => {
    const vals: SortValue[] = [3, null, 1, "", undefined, "   ", Number.NaN, 2]
    expect(sorted(vals, "number")).toEqual([1, 2, 3, null, "", undefined, "   ", Number.NaN])
    expect(sorted(vals, "number", "desc")).toEqual([3, 2, 1, null, "", undefined, "   ", Number.NaN])
    expect(sorted(["b", "", "a", null], "text", "desc")).toEqual(["b", "a", "", null])
    expect(sorted([null, "2026-01-02T00:00:00Z", "", "2026-01-01T00:00:00Z"], "time")).toEqual(["2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z", null, ""])
  })

  it("compares numbers stored as strings numerically; unparseable ones count as empty", () => {
    expect(sorted(["10", "9", " 2 ", "1e3", "-1", "0.5", "abc", "12px"], "number")).toEqual(["-1", "0.5", " 2 ", "9", "10", "1e3", "abc", "12px"])
    expect(sorted([10, "9", 100], "number", "desc")).toEqual([100, 10, "9"])
    expect(compareValues("10", "9", "number")).toBeGreaterThan(0)
    expect(compareValues("10", "9", "text")).toBeGreaterThan(0) // numeric collation in text too
  })

  it("compares text case-insensitively with a locale compare; ties keep their order", () => {
    expect(sorted(["banana", "Apple", "cherry", "apple", "Banana"], "text")).toEqual(["Apple", "apple", "banana", "Banana", "cherry"])
    expect(sorted(["item10", "item2", "Item1"], "text")).toEqual(["Item1", "item2", "item10"])
    expect(sorted(["é", "e", "f"], "text", "asc")).toEqual(["e", "é", "f"])
    expect(compareValues("ROOT", "root", "text")).toBe(0)
  })

  it("orders times chronologically, from strings or epoch ms", () => {
    expect(sorted(["2026-03-01T10:00:00Z", 1_700_000_000_000, "2026-03-01T09:59:59.5Z", "not a date"], "time")).toEqual([
      1_700_000_000_000,
      "2026-03-01T09:59:59.5Z",
      "2026-03-01T10:00:00Z",
      "not a date",
    ])
  })

  it("leaves rows untouched without a sort or for a column it doesn't know", () => {
    const rows = [{ n: 2 }, { n: 1 }]
    const columns = { n: { type: "number" as const, value: (r: { n: number }) => r.n } }
    expect(sortByColumn(rows, columns, null)).toBe(rows)
    expect(sortByColumn(rows, columns, { key: "toString", dir: "asc" })).toBe(rows)
    expect(sortByColumn(rows, columns, { key: "n", dir: "asc" })).toEqual([{ n: 1 }, { n: 2 }])
  })

  it("a click toggles the active column and starts another at its natural direction", () => {
    expect(nextSort(null, "count", "number")).toEqual({ key: "count", dir: "desc" })
    expect(nextSort({ key: "count", dir: "desc" }, "count", "number")).toEqual({ key: "count", dir: "asc" })
    expect(nextSort({ key: "count", dir: "asc" }, "count", "number")).toEqual({ key: "count", dir: "desc" })
    expect(nextSort({ key: "count", dir: "desc" }, "user", "text")).toEqual({ key: "user", dir: "asc" })
    expect(nextSort(null, "time", "time")).toEqual({ key: "time", dir: "desc" })
    expect(nextSort(null, "ip", "ip")).toEqual({ key: "ip", dir: "asc" })
  })
})

describe("sort parameters", () => {
  const sp = (s: string) => parseEventSort(new URLSearchParams(s))

  it("accepts only allowlisted columns; anything else is the default order", () => {
    expect(sp("sort=source&dir=asc")).toEqual({ key: "source", dir: "asc" })
    expect(sp("sort=bytes&dir=desc")).toEqual({ key: "bytes", dir: "desc" })
    for (const bad of ["SourceIp", "DateTime", "__proto__", "constructor", "toString", "hasOwnProperty", "items.0", "source ", "Source", "x".repeat(100), ""])
      expect(sp(`sort=${encodeURIComponent(bad)}&dir=asc`)).toBeNull()
    expect(sp("dir=asc")).toBeNull()
  })

  it("a known column without a valid direction uses its natural one; the default sort is no sort", () => {
    expect(sp("sort=source")).toEqual({ key: "source", dir: "asc" })
    expect(sp("sort=bytes&dir=sideways")).toEqual({ key: "bytes", dir: "desc" })
    expect(sp("sort=time&dir=desc")).toBeNull()
    expect(sp("sort=time&dir=asc")).toEqual({ key: "time", dir: "asc" })
    expect(parseSort({ a: "text" }, "a", "asc", { key: "a", dir: "asc" })).toBeNull()
  })

  it("round-trips through the events URL next to the search and range", () => {
    const sort = { key: "source", dir: "desc" } as const
    const own = { range: "24h", protocol: "SSH", ...sortParams(sort) }
    const search = eventsPageSearch(own, "range=7d&q=wget&sort=bytes&dir=asc")
    const back = new URLSearchParams(search)
    expect(back.get("q")).toBe("wget") // the URL's search is kept, never rewritten
    expect(back.get("range")).toBe("24h")
    expect(parseEventSort(back)).toEqual(sort)
    // The default order writes no sort parameters, and drops old ones.
    const plain = new URLSearchParams(eventsPageSearch({ range: "24h", ...sortParams(null) }, "q=wget&sort=source&dir=asc"))
    expect([...plain.keys()].sort()).toEqual(["q", "range"])
    expect(parseEventSort(plain)).toBeNull()
    // No q in the URL: none is added.
    expect(new URLSearchParams(eventsPageSearch(own, "range=7d")).has("q")).toBe(false)
  })

  it("every allowlisted column has a type, and the default is newest first", () => {
    expect(Object.keys(EVENT_SORT_TYPES).sort()).toEqual(["bytes", "details", "protocol", "service", "source", "status", "time"])
    expect(EVENT_DEFAULT_SORT).toEqual({ key: "time", dir: "desc" })
  })
})

// ---- through the events API ----

const MIN = 60_000
const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * MIN).toISOString().replace(/\.\d+Z$/, "Z")

function ev(e: Partial<GideonEvent>): GideonEvent {
  return {
    DateTime: at(30), RemoteAddr: `${e.SourceIp}:40000`, Protocol: "SSH", Command: "", CommandOutput: "", Status: "Stateless",
    Msg: "", ID: "", Environ: "", User: "", Password: "", Client: "", Headers: "", Cookies: "", UserAgent: "", HostHTTPRequest: "",
    Body: "", HTTPMethod: "", RequestURI: "", Description: "SSH decoy", SourceIp: "", SourcePort: "40000", TLSServerName: "", Handler: "",
    ...e,
  }
}

const IPS = ["192.0.2.10", "192.0.2.9", "198.51.100.200", "203.0.113.1", "2001:db8::2", "2001:db8::10", "192.0.2.100"]
// 35 events, newest first: varied sources, services and command lengths (bytes).
const EVENTS: GideonEvent[] = Array.from({ length: 35 }, (_, i) =>
  ev({
    DateTime: at(i + 1),
    SourceIp: IPS[i % IPS.length],
    Description: ["SSH decoy", "http decoy", "Telnet decoy"][i % 3],
    Command: i % 4 === 0 ? "" : "x".repeat((i * 7) % 23),
    CommandOutput: i % 5 === 0 ? "ok" : "",
  }),
)

let dir: string
beforeAll(async () => {
  const base = path.join(process.cwd(), ".tmp")
  await fs.mkdir(base, { recursive: true })
  dir = await fs.mkdtemp(path.join(base, "sort-"))
})
afterAll(() => fs.rm(dir, { recursive: true, force: true }))
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

async function setup(env: Record<string, string> = {}) {
  const d = await fs.mkdtemp(path.join(dir, "case-"))
  const log = path.join(d, "gideon.log")
  await fs.writeFile(log, [...EVENTS].reverse().map((e) => JSON.stringify({ level: "info", msg: "New Event", event: e })).join("\n") + "\n")
  vi.resetModules()
  const all = { GIDEON_LOG_FILE: log, GIDEON_DEMO: "false", GIDEON_SERVICES_DIR: path.join(d, "services"), DASHBOARD_DATA_DIR: d, GIDEON_ENV_FILE: path.join(d, ".env"), ...env }
  for (const [k, v] of Object.entries(all)) vi.stubEnv(k, v)
  return import("@/app/api/events/route")
}

type Page = { items: GideonEvent[]; total: number; nextCursor: string | null; sortWindow?: number }
const get = async (route: Awaited<ReturnType<typeof setup>>, p: string) => (await (await route.GET(new NextRequest(`http://localhost/api/events?${p}`))).json()) as Page

/** Every page of a query, following nextCursor. */
async function allPages(route: Awaited<ReturnType<typeof setup>>, p: string) {
  const first = await get(route, `${p}&pageSize=10`)
  const items = [...first.items]
  let cursor = first.nextCursor
  let pages = 1
  while (cursor) {
    const page = await get(route, `${p}&pageSize=10&cursor=${cursor}`)
    expect(page.total).toBe(-1)
    items.push(...page.items)
    cursor = page.nextCursor
    if (++pages > 20) throw new Error("runaway cursor")
  }
  return { first, items, pages }
}

describe("server-side sort", () => {
  it("sorts the whole filtered set before paginating: pages join up to one ordered list", async () => {
    const route = await setup()
    const { first, items, pages } = await allPages(route, "range=all&sort=source&dir=asc")
    expect(first.total).toBe(EVENTS.length)
    expect(pages).toBe(4)
    expect(items).toHaveLength(EVENTS.length)
    expect(new Set(items.map((e) => e.DateTime)).size).toBe(EVENTS.length) // nothing repeated or skipped
    const ips = items.map((e) => e.SourceIp)
    expect(ips).toEqual(sortRows(EVENTS.map((e) => e.SourceIp), (v) => v, "ip", "asc"))
    expect(ips[0]).toBe("192.0.2.9")
    expect(ips.at(-1)).toBe("2001:db8::10")
    // Within one IP, ties keep the default (newest-first) order.
    const nine = items.filter((e) => e.SourceIp === "192.0.2.9").map((e) => Date.parse(e.DateTime))
    expect(nine).toEqual([...nine].sort((a, b) => b - a))
  })

  it("descending, by bytes, and under a search", async () => {
    const route = await setup()
    const desc = await allPages(route, "range=all&sort=source&dir=desc")
    expect(desc.items[0].SourceIp).toBe("2001:db8::10")
    const bytes = (await allPages(route, "range=all&sort=bytes&dir=desc")).items.map((e) => e.Command.length + e.CommandOutput.length)
    const nonEmpty = bytes.filter((b) => b > 0)
    expect(bytes.slice(0, nonEmpty.length)).toEqual([...nonEmpty].sort((a, b) => b - a))
    expect(bytes.slice(nonEmpty.length).every((b) => b === 0)).toBe(true) // nothing measured sorts last
    const searched = await allPages(route, "range=all&q=http decoy&sort=time&dir=asc")
    expect(searched.items.length).toBeGreaterThan(0)
    expect(searched.items.every((e) => e.Description === "http decoy")).toBe(true)
    expect(searched.items.map((e) => e.DateTime)).toEqual(searched.items.map((e) => e.DateTime).sort())
  })

  it("an unknown column or direction falls back to the default order", async () => {
    const route = await setup()
    const plain = await allPages(route, "range=all")
    expect(plain.items.map((e) => e.DateTime)).toEqual(EVENTS.map((e) => e.DateTime))
    for (const p of ["sort=SourceIp&dir=asc", "sort=__proto__", "sort=constructor&dir=desc", "sort=items&dir=asc", "sort=time&dir=desc"]) {
      const page = await allPages(route, `range=all&${p}`)
      expect(page.items.map((e) => e.DateTime)).toEqual(plain.items.map((e) => e.DateTime))
    }
  })

  it("with Loki, sorts the newest window it fetched and says how much that covered", async () => {
    const requests: URL[] = []
    const lines = EVENTS.map((e, i) => [String((Date.now() - i * MIN) * 1e6), JSON.stringify({ msg: "New Event", event: e })])
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const u = new URL(String(input))
        requests.push(u)
        const result =
          u.pathname === "/loki/api/v1/query_range"
            ? [{ stream: {}, values: lines.slice(0, Number(u.searchParams.get("limit"))) }]
            : u.searchParams.get("query")?.startsWith("sum(count_over_time")
              ? [{ metric: {}, value: [0, "5000"] }] // more matches than the window
              : []
        return new Response(JSON.stringify({ data: { result } }), { status: 200 })
      }),
    )
    const route = await setup({ GIDEON_LOKI_URL: "http://loki.example" })
    const { LOKI_SORT_WINDOW } = await import("@/lib/server/query")
    const { first, items } = await allPages(route, "range=all&sort=source&dir=asc")
    expect(first.total).toBe(5000)
    expect(first.sortWindow).toBe(EVENTS.length)
    expect(items.map((e) => e.SourceIp)).toEqual(sortRows(EVENTS.map((e) => e.SourceIp), (v) => v, "ip", "asc"))
    // One read of the window, reused by every page.
    const ranges = requests.filter((u) => u.pathname === "/loki/api/v1/query_range")
    expect(ranges).toHaveLength(1)
    expect(ranges[0].searchParams.get("limit")).toBe(String(LOKI_SORT_WINDOW))
  })
})
