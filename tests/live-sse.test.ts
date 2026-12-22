import { describe, expect, it } from "vitest"
import { MAX_EVENT_DATA, MAX_LINE, SseParser, type SseMessage } from "@/lib/server/live/sse"

/** Feeds `chunks` in order and returns every message. */
function parse(chunks: string[]): SseMessage[] {
  const p = new SseParser()
  return chunks.flatMap((c) => p.push(c))
}

const STREAM = 'event: status\ndata: {"a":1}\n\n: keepalive\n\nid: 7\ndata: line one\ndata: line two\n\n'
const EXPECTED: SseMessage[] = [
  { event: "status", data: '{"a":1}' },
  { event: "message", data: "line one\nline two", id: "7" },
]

describe("SseParser", () => {
  it("parses whole messages, multi-line data and comments", () => {
    const p = new SseParser()
    expect(p.push(STREAM)).toEqual(EXPECTED)
    expect(p.comments).toBe(1)
  })

  it("gives the same result however the stream is split into chunks", () => {
    // Every split point, and one character at a time.
    for (let i = 0; i <= STREAM.length; i++) expect(parse([STREAM.slice(0, i), STREAM.slice(i)])).toEqual(EXPECTED)
    expect(parse([...STREAM])).toEqual(EXPECTED)
  })

  it("accepts CRLF and lone CR line ends, including a CRLF split across chunks", () => {
    const crlf = STREAM.replace(/\n/g, "\r\n")
    expect(parse([crlf])).toEqual(EXPECTED)
    for (let i = 0; i <= crlf.length; i++) expect(parse([crlf.slice(0, i), crlf.slice(i)])).toEqual(EXPECTED)
    expect(parse([...crlf])).toEqual(EXPECTED)
    expect(parse([STREAM.replace(/\n/g, "\r")])).toEqual(EXPECTED)
    // A CR at the end of a chunk followed by a blank line (LF) still ends the message once.
    expect(parse(["data: x\r", "\n\r\n"])).toEqual([{ event: "message", data: "x" }])
  })

  it("holds back an incomplete message until its blank line arrives", () => {
    const p = new SseParser()
    expect(p.push("data: one\n")).toEqual([])
    expect(p.push("data: two")).toEqual([])
    expect(p.push("\n\n")).toEqual([{ event: "message", data: "one\ntwo" }])
  })

  it("keeps the last id, reads retry, and ignores unknown fields and empty messages", () => {
    const out = parse(["id: 1\ndata: a\n\n", "retry: 5000\nfoo: bar\ndata: b\n\n", "retry: soon\nevent: x\n\n", "data\n\n"])
    expect(out).toEqual([
      { event: "message", data: "a", id: "1" },
      { event: "message", data: "b", id: "1", retry: 5000 },
      { event: "message", data: "", id: "1" },
    ])
  })

  it("keeps only one leading space after the colon, and data without one", () => {
    expect(parse(["data:x\ndata:  y\n\n"])).toEqual([{ event: "message", data: "x\n y" }])
  })

  it("strips a byte-order mark", () => {
    expect(parse(["\ufeffdata: x\n\n"])).toEqual([{ event: "message", data: "x" }])
  })

  it("discards the event holding an over-long line, then carries on", () => {
    expect(MAX_LINE).toBeLessThanOrEqual(66 * 1024)
    const p = new SseParser()
    expect(p.push("data: " + "a".repeat(MAX_LINE + 10))).toEqual([])
    expect(p.buffered).toBe(0)
    expect(p.push("more\ndata: rest of it\n\ndata: next\n\n")).toEqual([{ event: "message", data: "next" }])
    expect(p.discarded).toBe(1)
  })

  it("stays bounded on an endless run of data lines with no blank line", () => {
    const p = new SseParser()
    const line = `data: ${"x".repeat(1000)}\n`
    let peak = 0
    // 50 MB of data lines, never ending the event.
    for (let i = 0; i < 50_000; i++) {
      expect(p.push(line)).toEqual([])
      peak = Math.max(peak, p.buffered)
    }
    expect(peak).toBeLessThanOrEqual(MAX_EVENT_DATA)
    expect(p.buffered).toBe(0)
    // The oversized event is dropped when it finally ends; the next one parses.
    expect(p.push("\ndata: after\n\n")).toEqual([{ event: "message", data: "after" }])
    expect(p.discarded).toBe(1)
  })

  it("caps an event's data at MAX_EVENT_DATA UTF-8 bytes, counting the joining line breaks", () => {
    const half = MAX_EVENT_DATA / 2
    // Exactly at the cap: two lines plus the "\n" between them.
    const fits = parse([`data: ${"a".repeat(half)}\ndata: ${"b".repeat(half - 1)}\n\n`])
    expect(fits).toHaveLength(1)
    expect(fits[0].data.length).toBe(MAX_EVENT_DATA)
    expect(parse([`data: ${"a".repeat(half)}\ndata: ${"b".repeat(half)}\n\n`])).toEqual([])
    // Bytes, not characters: two-byte characters reach the cap at half the length.
    expect(parse([`data: ${"é".repeat(half + 1)}\n\n`])).toEqual([])
    expect(parse([`data: ${"é".repeat(half)}\n\n`])).toHaveLength(1)
  })
})
