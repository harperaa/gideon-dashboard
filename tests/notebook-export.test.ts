import { marked, type Token } from "marked"
import { describe, expect, it } from "vitest"
import { translator } from "@/lib/i18n"
import { exportJson, exportMarkdown, mdBlock, mdCode, mdText, timelineOf } from "@/lib/notebook/export"
import { defangText, defangValue, indicatorsOf, indicatorText } from "@/lib/notebook/indicators"
import { itemKey, type Bookmark, type Investigation, type Item, type ItemType, type Snapshot } from "@/lib/notebook/types"
import { ATTR_BREAK, SCRIPT } from "./payloads"

const SHA = "ab".repeat(32)
const NOW = "2026-01-03T00:00:00Z"
const item = (type: ItemType, value: string, snapshot: Snapshot = {}, bodies: string[] = []): Item => ({
  key: itemKey(type, value), type, value, snapshot, addedAt: NOW, comments: bodies.map((body, i) => ({ id: `c${i}`, body, at: NOW })),
})
const HOSTILE = [
  SCRIPT, ATTR_BREAK, "[click](javascript:alert(1))", "![x](http://evil.example/x.png)", "```\n# out\n<b>x</b>\n````\n<img src=x>", "`a` ``b``", "http://evil.example/ www.evil.example a@evil.example",
  "line\n# heading\n- item\n<script>", "| a | b |\n|---|---|", "[x]: http://evil.example/", "\u202egnp.exe\u0007",
]
const inv = (over: Partial<Investigation> = {}): Investigation => ({
  id: "1", title: "Case", status: "open", summary: "", createdAt: NOW, updatedAt: NOW, items: [], entries: [], ...over,
})
const hostile = (): Investigation => inv({
  title: HOSTILE.join(" "), summary: HOSTILE.join("\n"),
  items: HOSTILE.map((h) => item("command", h, { title: h, service: h, protocol: h, time: NOW }, [h])),
  entries: [
    ...HOSTILE.map((h, i) => ({ id: `e${i}`, at: NOW, body: h, refs: [`command:${h}`] })),
    ...HOSTILE.map((h, i) => ({ id: `a${i}`, at: NOW, body: h, refs: [], answers: [{ key: `command:${h}`, answer: h, provider: h, model: h }] })),
  ],
})

function tokens(md: string) {
  const all: Token[] = []
  marked.walkTokens(marked.lexer(md), (t) => void all.push(t))
  return all
}

describe("Markdown export", () => {
  it("has no HTML, link, image or stray heading from any text in it", () => {
    for (const raw of [true, false]) {
      const md = exportMarkdown([hostile()], [{ ...item("session", HOSTILE[0], { title: HOSTILE[2] }, HOSTILE), type: "session", tags: ["a_b"] } as Bookmark], translator("en"), { raw, now: NOW })
      const found = tokens(md)
      expect(found.filter((t) => ["html", "link", "image", "def", "table"].includes(t.type))).toEqual([])
      const headings = found.filter((t) => t.type === "heading").map((t) => t.raw.trim())
      expect(headings.filter((h) => /^#+ (out|heading)$/.test(h))).toEqual([])
      expect(md).not.toMatch(/[\u202e\u0007]/)
    }
  })

  it("keeps notes as written, inside a fence they can't end", () => {
    const text = "```\n````\n**bold**"
    const [code, ...rest] = tokens(mdBlock(text))
    expect(code).toMatchObject({ type: "code", text })
    expect(rest).toEqual([])
    expect(tokens(mdCode("a `` b ` c")).find((t) => t.type === "codespan")).toMatchObject({ text: "a `` b ` c" })
    expect(mdText("<b>*x*\n[y](z)</b>")).toBe("&lt;b&gt;\\*x\\* \\[y\\]\\(z\\)&lt;/b&gt;")
  })

  it("lists indicators, items by type, a timeline, entries and labelled model output", () => {
    const a = item("ip", "203.0.113.7", { time: "2026-01-02T00:00:00Z" }, ["seen before"])
    const md = exportMarkdown([inv({
      items: [item("sha256", SHA, { time: "2026-01-01T00:00:00Z" }), a, item("url", "http://files.example.com/x.sh")],
      entries: [{ id: "e", at: NOW, body: "What is it?", refs: [a.key], answers: [{ key: a.key, error: "type" }, { key: `sha256:${SHA}`, answer: "A miner", provider: "p", model: "m" }] }],
    })], null, translator("en"), { raw: false, now: NOW })
    expect(md).toContain("```text\n203[.]0[.]113[.]7\n```")
    expect(md).toContain("```text\nhxxp[://]files[.]example[.]com/x.sh\n```")
    expect(md.indexOf("### IP address")).toBeLessThan(md.indexOf("### File \\(SHA256\\)"))
    const timeline = md.slice(md.indexOf("## Timeline"))
    expect(timeline.indexOf(SHA)).toBeLessThan(timeline.indexOf("203[.]0"))
    expect(md).toMatch(/Model output, may be wrong: ` a/)
    expect(md).not.toContain("203.0.113.7")
  })
})

describe("JSON export", () => {
  it("reads back, has no < in it, and is defanged unless raw", () => {
    const h = hostile()
    const raw = exportJson([h], null, { raw: true, now: NOW })
    expect(raw).not.toContain("<")
    expect(JSON.parse(raw).investigations[0].items).toEqual(h.items)
    const safe = JSON.parse(exportJson([inv({ items: [item("ip", "203.0.113.7")], entries: [{ id: "e", at: NOW, body: "see 203.0.113.7", refs: ["ip:203.0.113.7"] }] })], null, { raw: false, now: NOW }))
    expect(safe).toMatchObject({ defanged: true, investigations: [{ indicators: { ips: ["203[.]0[.]113[.]7"] }, entries: [{ body: "see 203[.]0[.]113[.]7" }] }] })
    expect(safe.investigations[0].entries[0].refs).toEqual([safe.investigations[0].items[0].key]) // still matches
  })
})

describe("indicators", () => {
  it("collects IPs, hashes, URLs and domains once each, also from sessions and events", () => {
    const items = [
      item("ip", "203.0.113.7"), item("session", "s", { ip: "203.0.113.7" }), item("event", "e@x", { ip: "198.51.100.2", sha256: SHA }), item("sha256", SHA), item("md5", "c".repeat(32)),
      item("url", "https://u:p@files.example.com:8080/a.b?c=http://192.0.2.1/"), item("domain", "example.com"), item("command", "rm -rf /"), item("ip", "2001:db8::1"),
    ]
    expect(indicatorsOf(items)).toEqual({
      ips: ["198[.]51[.]100[.]2", "2001[:]db8[:][:]1", "203[.]0[.]113[.]7"], hashes: [SHA, "c".repeat(32)],
      network: ["example[.]com", "hxxps[://]u:p[@]files[.]example[.]com:8080/a.b?c=hxxp[://]192[.]0[.]2[.]1/"],
    })
    expect(indicatorsOf(items, true)).toEqual({
      ips: ["198.51.100.2", "2001:db8::1", "203.0.113.7"], hashes: [SHA, "c".repeat(32)], network: ["example.com", "https://u:p@files.example.com:8080/a.b?c=http://192.0.2.1/"],
    })
    expect(indicatorText({ ips: ["a"], hashes: [], network: ["b\nc"] })).toBe("a\nb c")
  })
  it("defangs addresses in running text, and leaves the rest", () => {
    expect(defangText("wget http://192.0.2.1/a.sh at 12:30:15 from 2001:db8::5, v1.2.3")).toBe("wget hxxp[://]192[.]0[.]2[.]1/a.sh at 12:30:15 from 2001[:]db8[:][:]5, v1.2.3")
    expect(defangValue("url", "ftp://example.com/x")).toBe("fxp[://]example[.]com/x")
    expect(defangValue("url", "example.com/x")).toBe("example[.]com/x")
  })
  it("orders the timeline by time across offsets and leaves out items without one", () => {
    const list = [item("ip", "192.0.2.1", { time: "2026-01-02T01:00:00+02:00" }), item("ip", "192.0.2.2"), item("ip", "192.0.2.3", { time: "2026-01-01T22:00:00Z" })]
    expect(timelineOf(list).map((i) => i.value)).toEqual(["192.0.2.3", "192.0.2.1"])
  })
})
