import { HOST, USER, V4, V6 } from "./mask-checks"

// Shell scripts in base64 that is broken into lines, and what a reader who joins the lines and
// decodes them can still see of a listed value. All values are made up.

export const VALUES: Record<string, string> = { IPv4: V4, IPv6: V6, host: HOST, username: USER }

/** Ways to write a line break. */
export const BREAKS: Record<string, string> = {
  LF: "\n", CRLF: "\r\n", "\\n": "\\n", "\\r\\n": "\\r\\n", "\\\\n": "\\\\n", "\\\\r\\\\n": "\\\\r\\\\n", "%0A": "%0A", "%0D%0A": "%0D%0A",
}
export const b64 = (s: string | Buffer) => Buffer.from(s as string).toString("base64")
export const wrap = (s: string, width: number, lineBreak: string) => (s.match(new RegExp(`.{1,${width}}`, "g")) ?? []).join(lineBreak)

const LINES = (n: number) => Array.from({ length: n }, (_, i) => `echo "step ${i + 1}: nothing to do"\n`).join("")
const HEAD = `#!/bin/sh\n${LINES(9)}`
/** Harmless, and about 670 bytes, so 900 characters of base64. `shift` moves the value, which is in it once. */
export const script = (v: string, shift: number) => `${HEAD}${"#".repeat(shift)}\nIP=${v}\nEND\n${LINES(9)}exit 0\n`

/** Whether a line of the base64 ends within the value. */
export function isSplit(v: string, shift: number, width: number): boolean {
  const at = script(v, shift).indexOf(v)
  const first = Math.floor((at * 4) / 3)
  const last = Math.ceil(((at + v.length) * 4) / 3) - 1
  return Math.floor(first / width) !== Math.floor(last / width)
}

/** Every way in which a break is written, with what stands around it. */
const ANY_BREAK = /[ \t]*(?:\\+(?:r|n|x0[ad]|u000[ad])|%(?:25)*0[ad]|&(?:amp;)?#(?:10|13|x0*[ad]);|<br ?\/?>|[\r\n])+(?:[ \t]|> ?|&gt; ?)*/gi
/** Shorter parts are in other text by accident, such as "ase" in "base64". */
const SHORTEST = 4
/**
 * The longest part of the value, of four characters or more, that is in the text once its lines
 * are joined and decoded. In a script, also a single character at the start or the end of it.
 * With `page`, short parts count only when they are decoded: a page has words such as "host".
 */
export function readable(text: string, v: string, page = false): string {
  let best = ""
  for (const s of [text, text.replace(ANY_BREAK, "")]) {
    let said = page ? "" : s
    if (page) for (let i = 0; i + 6 <= v.length; i++) if (!".example.com".includes(v.slice(i, i + 6)) && s.includes(v.slice(i, i + 6))) return v.slice(i, i + 6)
    for (const [run] of s.replace(/%(?:25)*2b/gi, "+").replace(/%(?:25)*2f/gi, "/").matchAll(/[\w+/-]{4,}/g)) for (const from of [0, 1, 2, 3]) said += `\0${Buffer.from(run.slice(from), "base64").toString("latin1")}`
    best ||= /\nIP=([\w.:]+)/.exec(said)?.[1] ?? /([\w.:]+)\nEND\n/.exec(said)?.[1] ?? ""
    for (let i = 0; i < v.length; i++) {
      for (let n = Math.max(SHORTEST, best.length + 1); i + n <= v.length && said.includes(v.slice(i, i + n)); n++) best = v.slice(i, i + n)
    }
  }
  return best
}
