import { describe, expect, it } from "vitest"
import { SseParser, type SseMessage } from "@/lib/server/live/sse"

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

  it("strips a byte-order mark and drops an over-long line", () => {
    expect(parse(["\ufeffdata: x\n\n"])).toEqual([{ event: "message", data: "x" }])
    const p = new SseParser()
    expect(p.push("data: " + "a".repeat(1024 * 1024 + 10))).toEqual([])
    expect(p.push("more\ndata: ok\n\n")).toEqual([{ event: "message", data: "ok" }])
  })
})
