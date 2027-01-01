import fs from "node:fs"
import path from "node:path"
import { describe, expect, it, vi } from "vitest"
import { setup, type Own } from "./always-mask-fixture"
import { ALIKE, CHARS } from "./hidden-values"
import { collectSurfaces, leaksIn } from "./mask-73-surfaces"
import raw from "./mask-73-prod.json"

const fixture = raw as { production: string; surfaces: Record<string, string[]>; corpus: { text: string; leaks: string[] }[] }

// Everything production c7f0a6f masks is masked here too: pages' routes, the export, the live
// view, OTX share and OpenCTI share, with events from the live log and from gideon.log.1.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const USER = "caseyops"
const SHORT = "ab"
const EMAIL = "casey@example.org"
const PHRASE = "night watch"
const HOST = "node7.unlisted-lab.net"
const IP6 = "fd77:12ab::9c3e"
const IP6B = "fd77:12ab::9c3f"
const IP4 = "192.0.2.10"
const LISTS = { version: 1, ips: [IP6, IP6B, IP4], hostnames: [HOST], usernames: [USER, SHORT, EMAIL] }
const STRINGS = [PHRASE, EMAIL]
const encodePct = (s: string) => [...s].map((c) => `%${c.charCodeAt(0).toString(16).padStart(2, "0")}`).join("")
const DOTS = ["\uFF0E", "\u3002", "\u2024", "\u00B7", "\uFF61", "."]
const CORPUS_NEEDLES = [USER, SHORT, EMAIL, PHRASE, "unlisted-lab", "node7", IP6, IP6B, IP4, "casey", "night", "watch"]

function corpus(): string[] {
  const values = [USER, SHORT, EMAIL, PHRASE, HOST, IP6, IP6B, IP4]
  const out = new Set<string>()
  for (const v of values) {
    out.add(v)
    out.add(encodePct(v))
    out.add(`${encodePct(v)} x%31`)
    out.add(`see ${encodePct(v)} and y%32`)
    out.add(Buffer.from(v).toString("base64"))
    for (const c of ["\u200b", "\u00ad", "\ufeff", "\u2060"]) {
      out.add(`${v.slice(0, 2)}${c}${v.slice(2)}`)
      out.add(`${v}${c}${v}`)
      out.add(`${IP6}${c}${IP6B}`)
      out.add(`${IP6}${c}${IP6}`)
    }
    for (const d of DOTS) {
      out.add(`${USER}${d}${HOST}`)
      out.add(`${EMAIL}${d}${HOST}`)
      out.add(`${PHRASE}${d}${HOST}`)
      out.add(`${HOST}${d}${USER}`)
      out.add(`${SHORT}${d}${HOST}`)
    }
  }
  for (const write of Object.values(ALIKE)) for (const v of [USER, HOST, IP4, IP6]) out.add(write(v))
  for (const c of Object.values(CHARS).slice(0, 12)) {
    out.add(`${USER}${c}${HOST}`)
    out.add(`${IP6}${c}${IP6B}`)
    out.add(`${EMAIL}${c}x%31`)
  }
  out.add(`${IP6}${IP6B}`)
  out.add(`[${IP6}][${IP6B}]`)
  out.add(`${IP6}%${IP6B}`)
  out.add(`${USER}@${HOST}`)
  out.add(encodePct(EMAIL))
  out.add(`${EMAIL.replace("@", "%40")} other%31`)
  out.add(`${EMAIL.replace(".", "%2E")} other%31`)
  out.add("%61%62")
  out.add("%61")
  const hidden = ["\u200b", "\u200c", "\u200d", "\u2060", "\ufeff", "\u00ad", "\u180e", "\u034f", "\uFEFF", "\u2028", "\x00", "\x1b[31m", "\u3164"]
  const v6forms = [IP6, IP6.toUpperCase(), IP6.replaceAll(":", "%3A"), IP6.replaceAll(":", "%3a"), `[${IP6}]`, `${IP6}%eth0`]
  for (const a of v6forms) for (const b of v6forms) for (const c of hidden) {
    out.add(`${a}${c}${b}`)
    out.add(`${a}${c}${b}${c}${a}`)
  }
  for (const c of hidden) {
    out.add(`${IP6}${c}${USER}`)
    out.add(`${USER}${c}${IP6}`)
    out.add(`${HOST}${c}${USER}`)
    out.add(`${USER}${c}${HOST}`)
    out.add(`${EMAIL}${c}${HOST}`)
    out.add(`${PHRASE}${c}${HOST}`)
    out.add(`${encodePct(EMAIL)}${c}z%31`)
  }
  out.add(`${USER}%40${HOST} x%31`)
  out.add(`login=${encodePct(USER)}&n=%31`)
  return [...out]
}

function corpusLeaks(text: string): string[] {
  const seen = text
    .toLowerCase()
    .replace(/%([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
  const decoded = seen.replace(/%([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
  return CORPUS_NEEDLES.filter((n) => seen.includes(n.toLowerCase()) || decoded.includes(n.toLowerCase()))
}

describe("at least as masked as production", () => {
  it("on pages, exports, live view, OTX share and OpenCTI share", async () => {
    for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
    const started = Date.now()
    const surfaces = await collectSurfaces()
    expect(Date.now() - started).toBeLessThan(30_000)
    for (const [name, allowed] of Object.entries(fixture.surfaces)) {
      const extra = leaksIn(surfaces[name]).filter((n) => !allowed.includes(n))
      expect(extra, name).toEqual([])
    }
  })

  it("in the writings production already masks", async () => {
    let own: Own | undefined
    try {
      fs.mkdirSync(path.join(process.cwd(), ".tmp"), { recursive: true })
      own = await setup({ events: [], env: { DASHBOARD_OWNER_IDENTIFIERS: "" }, root: path.join(process.cwd(), ".tmp") })
      fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify(LISTS))
      fs.writeFileSync(path.join(own.dir, "own.purge.yaml"), `strings:\n${STRINGS.map((s) => `  - ${JSON.stringify(s)}`).join("\n")}\n`)
      const lib = await import("@/lib/server/always-mask")
      const started = Date.now()
      const texts = corpus()
      expect(texts).toHaveLength(fixture.corpus.length)
      for (const [i, text] of texts.entries()) {
        expect(fixture.corpus[i].text).toBe(text)
        const extra = corpusLeaks(lib.maskOut(text)).filter((n) => !fixture.corpus[i].leaks.includes(n))
        expect(extra, JSON.stringify(text)).toEqual([])
      }
      expect(Date.now() - started).toBeLessThan(5000)
    } finally {
      own?.cleanup()
    }
  })
})
