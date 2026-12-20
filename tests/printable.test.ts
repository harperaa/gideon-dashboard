import { describe, expect, it } from "vitest"
import { escapeChar, hasHidden, printable, printableParts } from "@/lib/printable"

// Raw protocol bytes in log text are shown as visible escapes instead of nothing or garbage.

describe("printable", () => {
  it("leaves ordinary text alone, including non-Latin text and emoji", () => {
    for (const s of ["uname -a", "cat /etc/passwd | grep root", "用户名 пароль ñ", "ok 😀", ""]) {
      expect(printable(s)).toBe(s)
      expect(hasHidden(s)).toBe(false)
    }
  })

  it("escapes control characters, DEL and C1 controls", () => {
    expect(printable("\u0000\u0001\u0016\u001b[0m\u007f\u0085")).toBe("\\0\\x01\\x16\\x1b[0m\\x7f\\x85")
    expect(printable("a\r\nb\tc")).toBe("a\\r\\nb\\tc")
  })

  it("shows bytes that weren't valid UTF-8 (U+FFFD) as a dot", () => {
    expect(printable("\ufffd\ufffdOK")).toBe("··OK")
    expect(escapeChar("\ufffd")).toBe("·")
  })

  it("escapes invisible and direction-changing characters, and lone surrogates", () => {
    expect(printable("a\u200bb\u202ec\u2066d\ufeff")).toBe("a\\u{200b}b\\u{202e}c\\u{2066}d\\u{feff}")
    expect(printable("x\ud800y\udc00")).toBe("x\\u{d800}y\\u{dc00}")
  })

  it("escapes separators, soft hyphens, the Arabic letter mark, the word joiner and invisible operators", () => {
    expect(printable("a\u2028b\u2029c")).toBe("a\\u{2028}b\\u{2029}c")
    expect(printable("pass\u00adword")).toBe("pass\\xadword")
    expect(printable("x\u061cy")).toBe("x\\u{061c}y")
    expect(printable("\u2060\u2061\u2062\u2063\u2064")).toBe("\\u{2060}\\u{2061}\\u{2062}\\u{2063}\\u{2064}")
    // Neighbours that are visible stay as they are.
    expect(printable("\u2027\u2065\u061b\u00ac\u00ae")).toBe("\u2027\u2065\u061b\u00ac\u00ae")
    // Line and paragraph separators are escaped even in multi-line views (only \n and \t are kept).
    expect(printableParts("a\u2028b\nc", true)).toEqual([
      { text: "a", escaped: false },
      { text: "\\u{2028}", escaped: true },
      { text: "b\nc", escaped: false },
    ])
    for (const c of ["\u2028", "\u2029", "\u00ad", "\u061c", "\u2060", "\u2064"]) expect(hasHidden(`ok${c}`)).toBe(true)
  })

  it("groups runs of plain and escaped text", () => {
    expect(printableParts("\u0016\u0003GET /\u0000")).toEqual([
      { text: "\\x16\\x03", escaped: true },
      { text: "GET /", escaped: false },
      { text: "\\0", escaped: true },
    ])
  })

  it("keeps newlines and tabs in multi-line text, with CRLF as a newline", () => {
    expect(printableParts("line 1\r\nline\t2\u0000", true)).toEqual([
      { text: "line 1\nline\t2", escaped: false },
      { text: "\\0", escaped: true },
    ])
    expect(printableParts("a\rb", true).map((p) => p.text).join("")).toBe("a\\rb")
  })

  it("never turns text into markup: escapes are plain strings", () => {
    const out = printable("<script>\u0000</script>")
    expect(out).toBe("<script>\\0</script>")
  })
})
