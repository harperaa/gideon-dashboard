import { marked, type Token } from "marked"
import { describe, expect, it } from "vitest"
import { translator } from "@/lib/i18n"
import { defangedPart, exportJson,exportMarkdown, mdBlock, mdCode, mdText, timelineOf } from "@/lib/notebook/export"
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

describe("highlights and the texts of comments", () => {
  const URL = "http://u@files.example.com/x.sh"
  const SUMMARY = "Came from 203.0.113.7, twice."
  const ANSWER = "It fetched http://192.0.2.1/a.sh."
  const range = (text: string, part: string) => ({ from: text.indexOf(part), to: text.indexOf(part) + part.length })
  const marked = (): Investigation => inv({
    summary: SUMMARY, marks: [{ field: "summary", id: "h1", color: 2, ...range(SUMMARY, "113.7, tw") }, { field: "summary", comment: "note", ...range(SUMMARY, "twice") }],
    items: [
      { ...item("url", URL, {}, ["the host", "all of it"]), marks: [{ field: "text", id: "h2", color: 0, ...range(URL, "tp://u@files.ex") }, { field: "text", comment: "c0", ...range(URL, "example.com") }] },
      { ...item("command", "id", {}, ["was on another text"]), marks: [{ field: "text", comment: "c0", from: 0, to: 0, gone: true }] },
    ],
    entries: [
      { id: "run", at: NOW, body: "What?", refs: [], answers: [{ key: `url:${URL}`, answer: ANSWER, provider: "p", model: "m" }], marks: [{ field: "answer", n: 0, id: "h3", color: 1, ...range(ANSWER, "2.0.2.1/a") }, { field: "answer", n: 0, comment: "about", ...range(ANSWER, "fetched") }] },
      { id: "note", at: NOW, body: "Is that so?", refs: [] },
      { id: "about", at: NOW, body: "With what?", refs: [] },
    ],
  })

  it("are parts of the text beside them, defanged as that is", () => {
    const texts = (raw: boolean) => {
      const { investigations: [i] } = JSON.parse(exportJson([marked()], null, { raw, now: NOW }))
      expect(JSON.stringify(i)).not.toMatch(/"marks"|"quotes"|"from"/)
      const [url] = i.items
      expect(i.summary).toContain(i.highlights[0].text)
      expect(url.value).toContain(url.highlights[0].text)
      expect(i.entries[0].answers[0].answer).toContain(i.entries[0].highlights[0].text)
      return { summary: i.highlights, url: url.highlights, comments: i.items.map((x: { comments: { on?: object }[] }) => x.comments.map((c) => c.on)), answer: i.entries[0].highlights, notes: i.entries.map((e: { on?: object }) => e.on) }
    }
    expect(texts(true)).toEqual({
      summary: [{ color: "blue", field: "summary", text: "113.7, tw" }], url: [{ color: "yellow", field: "text", text: "tp://u@files.ex" }],
      comments: [[{ field: "text", text: "example.com" }, undefined], [{ field: "text", text: null }]],
      answer: [{ color: "green", field: "answer", answer: 0, text: "2.0.2.1/a" }], notes: [undefined, { field: "summary", text: "twice" }, { field: "answer", text: "fetched" }],
    })
    expect(texts(false)).toMatchObject({
      summary: [{ text: "113[.]7, tw" }], url: [{ text: "xp[://]u[@]files[.]ex" }], comments: [[{ text: "example[.]com" }, undefined], [{ text: null }]], answer: [{ text: "2[.]0[.]2[.]1/a" }],
    })
    const md = exportMarkdown([marked()], null, translator("en"), { raw: false, now: NOW })
    for (const line of ["- Highlight \\(blue\\): ` 113[.]7, tw `", "  - Highlight \\(yellow\\): ` xp[://]u[@]files[.]ex `", "About: ` example[.]com `", "The text this comment was on has changed", "- Highlight \\(green\\): ` 2[.]0[.]2[.]1/a `", "About: ` twice `", "About: ` fetched `"]) {
      expect(md).toContain(line)
    }
    expect(md).not.toMatch(/203\.0|192\.0|example\.com/)
  })

  it("follow the text through defanging, from and to every character", () => {
    for (const text of [URL, `${URL} and 2001:db8::5, ftp://198.51.100.2:21/a?b=http://a.example.com v1.2.3 a@b.example.com 12:30:15`, SUMMARY, ANSWER]) {
      const out = defangText(text)
      const plain = (s: string) => s.replace(/\[|\]/g, "").replace(/hxxp|fxp/g, (x) => (x === "fxp" ? "ftp" : "http"))
      expect(defangedPart(text, out, 0, text.length)).toBe(out)
      let all = ""
      for (let i = 0; i < text.length; i++) {
        const one = defangedPart(text, out, i, i + 1)!
        if (!text.startsWith("//", i) && !(text[i] === "/" && text[i - 1] === "/" && text[i - 2] === ":")) all += one
        for (const to of [i + 1, i + 4, text.length]) expect(out).toContain(defangedPart(text, out, i, Math.min(to, text.length)))
      }
      expect(plain(all.replaceAll("[://]", "://"))).toBe(plain(out))
    }
  })

  it("are no markup, whatever is in them", () => {
    const h = hostile()
    const all = (text: string, spot: object) => [{ ...spot, id: "h", color: 0, from: 0, to: text.length }, { ...spot, comment: "c0", from: 0, to: text.length }] as Investigation["marks"]
    h.marks = all(h.summary, { field: "summary" })
    for (const i of h.items) i.marks = [...all(i.value, { field: "text" })!, ...all(i.snapshot.service!, { field: "service" })!]
    for (const e of h.entries) if (e.answers) e.marks = [...all(e.body, { field: "question" })!, ...all(e.answers[0].answer!, { field: "answer", n: 0 })!]
    for (const raw of [true, false]) {
      const md = exportMarkdown([h], null, translator("en"), { raw, now: NOW })
      expect(md.match(/Highlight/g)!.length).toBe(1 + 4 * HOSTILE.length)
      const found = tokens(md)
      expect(found.filter((t) => ["html", "link", "image", "def", "table"].includes(t.type))).toEqual([])
      expect(found.filter((t) => t.type === "heading" && /^#+ (out|heading)$/.test(t.raw.trim()))).toEqual([])
      expect(md).not.toMatch(/[\u202e\u0007]/)
      expect(exportJson([h], null, { raw, now: NOW })).not.toContain("<")
    }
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
