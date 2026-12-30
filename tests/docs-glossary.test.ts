import { describe, expect, it } from "vitest"
import { translator } from "@/lib/i18n"
import { GLOSSARY, GROUPS, PLACES, termAnchor } from "@/lib/docs/glossary"
import { CONCEPTS, DIAGRAM_TEXT, HOWTOS, PAGE_TEXT } from "@/lib/docs/guide"
import { searchGlossary } from "@/lib/docs/search"
import type { Text } from "@/lib/docs/types"
import { STAGE_LABELS } from "@/lib/threads/stages"
import { SOURCES, uiLabels } from "./docs-labels"
import { NOT_TERMS } from "./docs-not-terms"

const explained = new Set(GLOSSARY.flatMap((e) => e.labels))
const texts: Text[] = [
  ...GLOSSARY.flatMap((e) => [e.term, e.def, e.why]),
  ...GROUPS.map((g) => g.title),
  ...Object.values(PLACES).map((p) => p.title),
  ...CONCEPTS.flatMap((c) => [c.title, ...c.body]),
  ...HOWTOS.flatMap((h) => [h.title, h.intro, ...h.steps.flatMap((s) => (s.link ? [s.text, s.link.label] : [s.text]))]),
  ...Object.values(DIAGRAM_TEXT),
  ...Object.values(PAGE_TEXT),
]

describe("glossary coverage", () => {
  // Fails for a new label: add it to `labels` of the entry in src/lib/docs/glossary that
  // explains it, or to docs-not-terms.ts when there is nothing to explain (a button).
  it("explains every label in the UI", () => {
    const labels = uiLabels()
    expect(labels.size).toBeGreaterThan(400) // the sweep works
    expect([...labels].filter(([l]) => !explained.has(l) && !NOT_TERMS.has(l)).map(([l, file]) => `${file}: ${l}`)).toEqual([])
  })
  it("has no labels the UI no longer shows", () => {
    const all = SOURCES.map((s) => s.text).join("\n")
    expect([...explained, ...NOT_TERMS].filter((l) => !all.includes(l) && !l.endsWith("-LLM"))).toEqual([]) // "SSH-LLM" is put together in protocols.ts
    expect([...NOT_TERMS].filter((l) => explained.has(l))).toEqual([])
  })
  it("has the terms the docs promise, and every stage", () => {
    const ids = new Set(GLOSSARY.map((e) => e.id))
    for (const id of [
      "service", "protocol", "port", "session", "session-id", "stage", "command", "status", "bytes", "artifact", "sha256", "truncated", "stored", "quarantine", "analysis", "risk-score",
      "ioc", "entropy", "packed", "strings", "rerun-analysis", "detonation", "persona", "server-identity", "alert", "alert-severity", "max-severity", "detonation-alerts", "rate-limit", "exposure",
      ...Object.keys(STAGE_LABELS).map((s) => `stage-${s}`),
    ]) expect(ids, id).toContain(id)
  })
})

describe("glossary data", () => {
  it("has unique ids that work as anchors, and a group and place for each entry", () => {
    const ids = GLOSSARY.map((e) => e.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(termAnchor("sha256")).toBe("term-sha256")
    const groups = new Set(GROUPS.map((g) => g.id))
    for (const e of GLOSSARY) {
      expect(e.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
      expect(groups).toContain(e.group)
      expect(e.places.length, e.id).toBeGreaterThan(0)
    }
    for (const c of CONCEPTS) for (const id of c.terms) expect(ids, id).toContain(id)
  })
  it("has both languages for every text, and one English text for each Chinese one", () => {
    const en = translator("en")
    for (const [zh, text] of texts) {
      expect(zh).toMatch(/[\u3400-\u9fff]/)
      expect(text).not.toMatch(/[\u3400-\u9fff]/)
      expect(text.trim()).not.toBe("")
      expect(en(zh)).toBe(text) // nothing else in the dictionary overrides it
    }
  })
  it("uses documentation addresses and domains only", () => {
    const all = JSON.stringify([GLOSSARY, CONCEPTS, HOWTOS, DIAGRAM_TEXT])
    for (const [ip] of all.matchAll(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g)) expect(ip).toMatch(/^(192\.0\.2|198\.51\.100|203\.0\.113)\.|^127\.0\.0\.1$/)
    for (const [host] of all.matchAll(/\b[\w-]+\.(?:com|net|org|io|test)\b/g)) expect(host).toMatch(/^example\.com$|\.test$/)
  })
  it("links to the real pages", () => {
    const hrefs = HOWTOS.flatMap((h) => h.steps.flatMap((s) => (s.link ? [s.link.href] : [])))
    expect(new Set(hrefs)).toEqual(new Set(["/sessions", "/artifacts", "/analyst", "/events", "/notebook", "/settings", "/share"]))
    const pages = new Set(SOURCES.map((s) => /^app\/(.*?)\/?page\.tsx$/.exec(s.file)?.[1]).filter((p) => p !== undefined).map((p) => `/${p}`))
    for (const href of [...hrefs, ...Object.values(PLACES).flatMap((p) => (p.href ? [p.href] : []))]) expect(pages).toContain(href)
  })
})

describe("searchGlossary", () => {
  const ids = (q: string) => searchGlossary(q).map((e) => e.id)
  it("finds a term by its name, label or other words, in both languages", () => {
    expect(ids("  ")).toHaveLength(GLOSSARY.length)
    expect(ids("SHA256")).toContain("sha256")
    expect(ids("upx")).toEqual(["packed"])
    expect(ids("honeytoken")).toContain("canary")
    expect(ids("加壳")).toContain("packed")
    expect(ids("rate limit")).toContain("rate-limit")
    expect(ids("no such thing xyz")).toEqual([])
  })
  it("prefers names, and falls back to the text", () => {
    expect(ids("entropy")).toEqual(["entropy"]) // others only mention it
    expect(ids("cron.d")).toEqual(["strings"])
  })
})
