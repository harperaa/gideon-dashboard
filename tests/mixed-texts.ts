// Texts with many short parts that can each be read in more than one way: encoded characters, or the
// start of one, characters that don't show, and values. The same ones each time.

/** One piece, in both ways to write a backslash. */
export const PIECES = ["0\\0\u001b[1db:%%⑩.2001:db8001::20011\u001b=E2=8\\x1b[m ", "0\\\\0\u001b[1db:%%⑩.2001:db8001::20011\u001b=E2=8\\\\x1b[m "]
/** A short text of such parts: 60 characters. */
export const HEADER = "&a\u001b%0cas8%03&#8:&#\u001b\u001b\u001b[0m\u001b[0m\u200b＆＼203.3：：：\\03%2531%\u0345%2531%253\u200b\u001b"
export const VALUES = ["203.0.113.9", "192.0.2.10", "100.64.0.1", "198.51.100.2", "2001:db8::10", "2001:db8:5::7", "host.example.com", "face.example.com", "nasbox", "caseyops", "casey", "bob"]
const PARTS = [
  "0", "1", "7", "a", "x", "db", ".", ":", "::", "-", "_", " ", "/", "@", "=", "%", "\\", "&", ";", "\n", "\u001b", "\u001b[31m", "\u001b[0m", "\u001b[1", "\u200b", "\u00ad", "\u0001", "\0", "\u3164", "\ufe0f", "\u0301", "\ufffd", "⑩", "１", "．", "：", "ａ", "录", "é",
  "\\0", "\\1", "\\02", "\\012", "\\060", "\\x", "\\x0", "\\x00", "\\x1b", "\\x1b[m", "\\x31", "\\xe2\\x80\\x8b", "\\u", "\\u0031", "\\u200b", "\\e[0m", "\\n", "\\\\0", "\\\\x31", "%2", "%20", "%00", "%31", "%2531", "%25", "%E2%80%8B", "%5C0", "%5Cx31", "%e2", "&#49", "&#49;", "&#x200b;", "&shy;", "&shy", "=31", "=E2=80=8B", "=E2=8", "=00", "=\n",
  "203.0.113.9", "192.0.2.10", "198.51.100.", "100.64.0.1", "2001:db8::10", "2001:db8001::20011", "2001:db8:", "0x64", "0144.", "1681915905", "host.example.com", "example", "caseyops", "casey", "MTAwLjY0LjAuMQ==", "aG9zdA", "GET /index.html",
]
const BETWEEN = ["\\0", "\\1", "\\02", "\\00", "\\012", "\\33", "\\x", "\\x0", "\\x00", "\\x30", "\\u", "\\u00", "\\u0031", "%20", "%0", "%2", "%5C0", "&#8203", "&#x200b", "=01", "\\n", "\\e[1m", "\u200b", "\u0001", "\u3164", "\u001b[31m", "0", "7", "a", ".", ":", "-", " ", "/", "@", "%31"]

function randomOf(seed: number) {
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return <T>(all: T[]) => all[Math.floor(random() * all.length)]
}
export const repeated = (piece: string, length: number) => piece.repeat(Math.ceil(length / piece.length)).slice(0, length)

/** `count` texts: half of them are one mix of 20 parts again and again, and half have another part each time. */
export function mixes(seed: number, count: number, length: number): string[] {
  const pick = randomOf(seed)
  return Array.from({ length: count }, (_, i) => {
    const parts = Array.from({ length: i % 2 ? length : 20 }, () => pick(PARTS))
    // Half of a character beyond U+FFFF would be another text in the log.
    return repeated(parts.join(""), length).toWellFormed()
  })
}
/** Short texts with two to five values, and something odd before, between and behind them. */
export function oddTexts(seed: number, count: number): string[] {
  const pick = randomOf(seed)
  return Array.from({ length: count }, (_, i) => Array.from({ length: 2 + (i % 4) }, () => pick(BETWEEN) + pick(VALUES) + (i % 2 ? pick(BETWEEN) : "")).join(""))
}
