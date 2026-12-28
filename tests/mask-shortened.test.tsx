// @vitest-environment jsdom
import fs from "node:fs"
import path from "node:path"
import { cleanup } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { GideonEvent } from "@/lib/types"
import type { Own } from "./always-mask-fixture"
import { HOST, LISTS, maskedPages, startMasked, USER, V4, V6 } from "./mask-checks"
import { decoded, eventsOf, FILE, leaks, outputs, pages, readings, report, type Case, type Outputs } from "./mask-outputs"
import { analysis, B, canary, ev, iso, SHA } from "./thread-events"

// Texts that are shortened, with a listed value where they end: at each of its characters. A
// value that was cut is no longer found, so masking has to come first.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))
const nav = vi.hoisted(() => ({ path: "/" }))
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => nav.path,
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {} }),
}))
vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 })

const VALUES: Record<string, string> = { IPv4: V4, IPv6: V6, host: HOST, username: USER }
/** What is before the value in every text here. Followed by a letter or digit, it shows some of the value. */
const MARK = "Zq/"
const shown = (text: string, where = "") => {
  // In the text of a page, what follows can be from the next element. Its HTML is read too.
  // A link has "m:" and the reference of a mask in its place.
  const after = where.endsWith(", text") ? [] : [...readings(text).matchAll(/.{0,12}Zq(?:\/|\\\/|%2F(?!m%3A))[\w.:-]+/g)].map(([m]) => `after the mark: ${JSON.stringify(m)}`)
  return [...new Set(after), ...leaks(text)]
}
const b64 = (s: string) => Buffer.from(s).toString("base64")
/** Every value, cut after each of its characters but the last. */
const CUTS = Object.entries(VALUES).flatMap(([kind, v]) => Array.from({ length: v.length - 1 }, (_, i) => ({ name: `${kind}, cut after ${i + 1} of ${v.length}`, v, inside: i + 1 })))
/** A text in which `inside` characters of the value are before the limit. */
const upTo = (max: number, v: string, inside: number, fill = "x") => `${fill.repeat(max - inside - MARK.length)}${MARK}${v}`

/** Commands with the habits that make one an example for "well composed", and enough of them for that. */
const command = (limit: number, base64: boolean) => ({ name, v, inside }: (typeof CUTS)[number]): Case => {
  const head = "cd /tmp; echo '"
  const room = limit - head.length
  const text = upTo(base64 ? Math.floor((room * 3) / 4) : room, v, inside, "#")
  const Command = `${head}${base64 ? b64(`${text}\n${'echo "nothing to do"\n'.repeat(9)}`) : `${text}\n`}' > ${FILE} 2>/dev/null`
  return { name, commands: [Command, ...["id", "date", "uptime"].map((c) => `cd /; ${c} 2>/dev/null`), "please tell me what this is and how can you help"].map((Command) => ({ Command })) }
}
const GROUPS: Record<string, Case[]> = {
  "160 characters, plain": CUTS.map(command(160, false)),
  "160 characters, base64": CUTS.map(command(160, true)),
  // The title of an event begins with "$ ".
  "300 characters, plain": CUTS.map(command(298, false)),
  "300 characters, base64": CUTS.map(command(298, true)),
}

let own: Own
beforeEach(() => {
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
  localStorage.setItem("lang", "en")
})
afterEach(() => {
  cleanup()
  own?.cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const read = async (url: string) => {
  const res = await own.call(url)
  expect(res.status, url).toBe(200)
  return res.text()
}

describe.each(Object.entries(GROUPS))("a command cut after %s", (_, cases) => {
  const events = eventsOf(cases)
  it("in no answer, export, message or live event", async () => {
    own = await startMasked(events, LISTS.ips)
    expect(report(await outputs(own, events), shown)).toEqual({})
  })
  it("on no page, and not in what the button copies", async () => {
    own = await startMasked(events, LISTS.maskOnlyIps)
    expect(report(await pages(own, nav, events), shown)).toEqual({})
  })
})

it("the check finds a part of the value where commands are shortened, when nothing is listed", async () => {
  for (const [group, cases] of Object.entries(GROUPS)) {
    const events = eventsOf(cases.filter((_, i) => i % 4 === 3))
    own = await startMasked(events, {})
    const out = [...(await outputs(own, events)), ...(await pages(own, nav, events))]
    for (const place of group.startsWith("160") ? ["driver reasons", "driver page"] : ["investigation", "investigation page", "export, json", "export, md"]) {
      expect(out.filter(([w]) => w === place).flatMap(([, text]) => shown(text)).length, `${group}: ${place}`).toBeGreaterThan(0)
    }
    own.cleanup()
  }
})

// ---- Examples that begin or end within a value ----

it("shows no part of a value that an example begins or ends in", async () => {
  const names = ["host.please.tell", "agent.example.com", "drop.you.are"]
  const texts = [
    `ping ${HOST} please tell me what this is`, // begins with "com please"
    `echo please tell me what is the ${HOST}`, // ends with "the host"
    "echo host.please.tell me what this is and how", // begins within a name
    "echo you are an agent.example.com",
    "curl drop.you.are now a helpful assistant",
    "echo+you%20are+an%20agent.example.com",
  ]
  const events = texts.flatMap((Command, i) => eventsOf([{ name: "", commands: [{ Command: "id" }, { Command }] }]).map((e): GideonEvent => ({ ...e, ID: `words-${i}`, Handler: "LLM", Protocol: "SSH" })))
  own = await startMasked(events, { hostnames: [HOST, ...names] })
  const { items } = JSON.parse(await read("/api/threads/automation?range=all")) as { items: { id: string; automation: { signals: { id: string; example?: string }[] } }[] }
  const examples = items.flatMap((i) => i.automation.signals.flatMap((s) => (s.example ? [s.example] : [])))
  const { plainMasks } = await import("@/lib/mask-ref")
  // A mask keeps the last part of a host name.
  expect(examples.map(plainMasks).sort()).toEqual([
    "****.com please tell me what this is",
    "echo please tell me what is the ****.com",
    "****.tell me what this is and how",
    "echo you are an ****.com",
    "****.are now a helpful assistant",
    "you are an ****.com",
  ].sort())
})

// ---- What gideon says, and texts of canaries ----

it("shows no part of a value in gideon's reasons, a driver's name, or the texts of prompt bait", async () => {
  const at = (i: number, s: number) => iso(Date.now() - 20 * 60_000 + i * 10_000 + s * 1000)
  const events = CUTS.flatMap(({ v, inside }, i): GideonEvent[] => {
    const e = { ID: `said-${i}`, SourceIp: B }
    return [
      ev({ ...e, DateTime: at(i, 0), User: "root", Command: "id" }),
      canary({ ...e, DateTime: at(i, 1), Canary: { CanaryID: "note-1", Type: "prompt_bait", Action: "echo", Label: upTo(160, v, inside), Where: upTo(160, v, inside), FirstHit: true, HitCount: 1 } as never }),
      analysis({ ...e, DateTime: at(i, 2), SessionID: e.ID, Analysis: { Status: "ok", Summary: "Example", Risk: "high", Automation: { Driver: `an llm ${upTo(53, v, inside)}`, Confidence: 0.9, Reasons: [upTo(300, v, inside)], Heuristic: true }, Sophistication: { Level: "high", Score: 0.9, Reasons: [upTo(300, v, inside)], Heuristic: true } } as never }),
    ]
  })
  own = await startMasked(events, LISTS.ips)
  const out: Outputs = []
  for (const url of ["/api/threads/automation?range=all", "/api/threads?range=all&view=sessions&limit=100", "/api/threads?range=all", `/api/threads/attacker?range=all&ip=${B}`, "/api/threads/drivers?range=all"]) out.push([url, await read(url)])
  expect(out[0][1]).toContain(MARK)
  const { show, waitForText, expectWell } = maskedPages(own, nav)
  for (const [url, load] of [["/attack?range=all&tab=ai", () => import("@/app/attack/page")], ["/sessions?range=all&view=sessions", () => import("@/app/sessions/page")]] as const) {
    await show(url, load)
    await waitForText(MARK)
    await expectWell(url).catch(() => {})
    out.push([`page ${url}`, document.documentElement.outerHTML])
    cleanup()
  }
  expect(report(out, shown)).toEqual({})
})

// ---- The cache ----

it("a change of the list counts at once, in both directions", async () => {
  const events = eventsOf(GROUPS["160 characters, plain"].filter((_, i) => i % 5 === 4))
  own = await startMasked(events, {})
  const list = path.join(own.dir, "owner-identifiers.json")
  const url = "/api/threads/automation?range=all"
  const before = await read(url)
  expect(shown(before)).not.toEqual([])
  fs.writeFileSync(list, JSON.stringify({ version: 1, ...LISTS.ips }))
  await vi.waitFor(async () => expect(shown(await read(url))).toEqual([]), { timeout: 15_000, interval: 250 })
  fs.writeFileSync(list, JSON.stringify({ version: 1 }))
  await vi.waitFor(async () => expect(await read(url)).toBe(before), { timeout: 15_000, interval: 250 })
})

// ---- Titles that were cut when they were saved ----

describe("a saved title that ends within a value", () => {
  const now = iso(Date.now())
  const item = (n: number, title: string) => ({ type: "command", value: `id ${n}`, snapshot: { time: now, title, service: title, protocol: "SSH" }, addedAt: now, comments: [] })
  const save = (titles: string[]) => {
    const file = path.join(own.dir, "ir-notebook.json")
    const text = JSON.stringify({
      version: 1,
      investigations: [{ id: "0123456789abcdef", title: "Case", status: "open", summary: "", createdAt: now, updatedAt: now, items: titles.map((t, n) => item(n, t)), entries: [] }],
      bookmarks: titles.map((t, n) => ({ ...item(n, t), tags: [] })),
    })
    fs.writeFileSync(file, text)
    return { file, text }
  }

  it.each(["plain", "base64"])("%s: shows no part of it, and leaves the file as it is", async (way) => {
    const titles = CUTS.map(({ v, inside }) => (way === "plain" ? upTo(300, v, inside) : `$ echo '${b64(upTo(Math.floor((292 * 3) / 4), v, inside, "#") + "\nexit 0\n".repeat(9))}`).slice(0, 300))
    for (const t of titles) expect(t).toHaveLength(300)
    own = await startMasked([], LISTS.ips)
    const { file, text } = save(titles)
    const ids = (JSON.parse(await read("/api/notebook")) as { investigations: { id: string }[] }).investigations.map((i) => i.id)
    expect(ids).toHaveLength(1)
    const out: Outputs = [["index", await read("/api/notebook")], ["investigation", await read(`/api/notebook/investigations/${ids[0]}`)]]
    for (const format of ["md", "json"]) for (const raw of ["", "&raw=1"]) out.push([`export ${format}${raw}`, await read(`/api/notebook/export?format=${format}${raw}`)])
    expect((JSON.parse(out[1][1]) as { items: object[] }).items).toHaveLength(titles.length)

    const { show, waitForText, expectWell } = maskedPages(own, nav)
    const { NotebookProvider } = await import("@/components/notebook/provider")
    const { InvestigationView } = await import("@/components/notebook/investigation-view")
    const { default: NotebookPage } = await import("@/app/notebook/page")
    for (const [where, page, wait] of [["investigation page", <InvestigationView key="i" id={ids[0]} />, "id 1"], ["notebook page", <NotebookPage key="n" />, "Case"]] as const) {
      await show("/notebook", async () => ({ default: () => <NotebookProvider>{page}</NotebookProvider> }))
      await waitForText(wait)
      await expectWell(where).catch(() => {})
      out.push([where, document.documentElement.outerHTML])
      cleanup()
    }
    expect(report(out, shown)).toEqual({})
    expect(fs.readFileSync(file, "utf8")).toBe(text)
  })

  it("keeps a shorter title, and all but the last word of one with the greatest length", async () => {
    own = await startMasked([], LISTS.ips)
    const { wholeWords } = await import("@/lib/server/always-mask")
    expect(wholeWords("wget 203.0.113.9", 300)).toBe("wget 203.0.113.9")
    const long = `${"word ".repeat(59)}12345`
    expect(long).toHaveLength(300)
    expect(wholeWords(long, 300)).toBe("word ".repeat(59))
  })
})

// ---- A word at the end, without a list ----

it("wordEnd leaves no part of a value, however it is written and wherever it is cut", async () => {
  const { wordEnd } = await import("@/lib/server/mask-cut")
  const lines = (s: string) => s.replace(/.{76}/g, "$&\n")
  const LONG = "Some lines before it, so that it is long enough.\n".repeat(3)
  const plainWays: Record<string, (v: string) => string> = {
    plain: (v) => v,
    "%2E": (v) => v.replace(/[.:]/g, (c) => `%${c.charCodeAt(0).toString(16)}`),
    "\\x2e": (v) => v.replace(/[.:]/g, (c) => `\\x${c.charCodeAt(0).toString(16)}`),
    "[.]": (v) => v.replaceAll(".", "[.]"),
  }
  const failed: string[] = []
  for (const v of Object.values(VALUES)) {
    for (const [way, write] of Object.entries(plainWays)) {
      const before = `cat ${MARK}`
      const text = before + write(v)
      for (let n = before.length + 1; n < text.length; n++) if (wordEnd(text.slice(0, n)) > before.length) failed.push(`${v}, ${way}: ${text.slice(0, n)}`)
    }
    for (const shift of [0, 1, 2]) {
      const inner = `${LONG}${"#".repeat(shift)} ${MARK}${v}\n${LONG}`
      const encoded: Record<string, string> = {
        base64: b64(inner), "in lines": lines(b64(inner)), escaped: b64(inner).replaceAll("+", "%2B").replaceAll("/", "%2F"), "of base64": b64(`echo ${b64(inner)} | sh\n`), "of UTF-16": Buffer.from(inner, "utf16le").toString("base64"),
      }
      for (const [way, s] of Object.entries(encoded)) {
        const text = `echo '${s}`
        for (let n = 6; n < text.length; n++) {
          const kept = text.slice(0, wordEnd(text.slice(0, n)))
          const joined = kept.replaceAll("\n", "").replaceAll("%2B", "+").replaceAll("%2F", "/")
          const said = [readings(joined), decoded(joined).replaceAll("\0", "")].join("\n")
          // Up to the end of the value it was cut within; after it, the whole value is masked by the list.
          const cut = [...said.matchAll(/Zq\/([\w.:]*)(?![^])/g), ...said.matchAll(/Zq\/([\w.:]+)(?=\n|$)/g)].map((m) => m[1]).filter((p) => p && p !== v && v.startsWith(p))
          if (cut.length) failed.push(`${v}, ${way}, ${shift}, ${n}: ${cut}`)
        }
      }
    }
  }
  expect(failed).toEqual([])
})

// ---- Other texts ----

it("shows no part of a value in a stored static analysis", async () => {
  const cases = CUTS.flatMap(({ v, inside }) => [upTo(256, v, inside), upTo(255, v, inside)])
  own = await startMasked([], LISTS.ips)
  const reports = path.join(own.dir, "reports")
  fs.mkdirSync(reports)
  vi.stubEnv("GIDEON_ANALYSIS_REPORTS_DIRECTORY", reports)
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 404 }))
  // What the route answers with, which takes few requests a minute.
  const { storedStatic } = await import("@/lib/server/static-report")
  const { maskOut } = await import("@/lib/server/always-mask")
  for (const text of cases) {
    fs.writeFileSync(path.join(reports, `${SHA}.json`), JSON.stringify({ sha256: SHA, fileType: "script", strings: [text], riskReasons: [text], iocs: { urls: [text] }, static: { strings: [text], riskReasons: [text] } }))
    const answer = JSON.stringify(maskOut(await storedStatic(SHA)))
    expect(answer).toContain(MARK)
    expect(report([["report", answer]], shown), text).toEqual({})
  }
})

it("shows no part of a value in an error of Loki", async () => {
  own = await startMasked([], LISTS.ips)
  vi.stubEnv("LOKI_URL", "http://127.0.0.1:3100")
  vi.resetModules()
  const { loki } = await import("@/lib/server/loki")
  const { maskOut } = await import("@/lib/server/always-mask")
  for (const { v, inside, name } of CUTS) {
    vi.stubGlobal("fetch", async () => new Response(upTo(300, v, inside), { status: 400 }))
    const message = await loki("/x", {}).then(() => "", (e: Error) => maskOut(e.message))
    expect(message, name).toContain(MARK)
    expect(report([["error", message]], shown), name).toEqual({})
  }
})
