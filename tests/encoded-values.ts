// How a whole address, host name or username can be encoded in what a client sends. All values
// are for documentation.
import { HOST, V4, V4_IN_RANGE, V6, VALUES, WAYS } from "./escaped-forms"

export const USER = "caseyops"
export const PLAIN = { IPv4: V4, "IPv4 in a range": V4_IN_RANGE, IPv6: V6, "host name": HOST, username: USER }

const hex = (c: string) => c.charCodeAt(0).toString(16).padStart(2, "0")
const each = (write: (c: string) => string) => (v: string) => [...v].map(write).join("")
const some = (write: (c: string) => string, which: (c: string, i: number) => boolean) => (v: string) => [...v].map((c, i) => (which(c, i) ? write(c) : c)).join("")

/** Letters and digits one by one. */
export const CODED: Record<string, (v: string) => string> = {
  "%31": each((c) => `%${hex(c)}`),
  "%31 in upper case": each((c) => `%${hex(c).toUpperCase()}`),
  "%2531": each((c) => `%25${hex(c)}`),
  "%25252531": each((c) => `%252525${hex(c)}`),
  "every second as %31": some((c) => `%${hex(c)}`, (_, i) => i % 2 === 0),
  "the first as %31": some((c) => `%${hex(c)}`, (_, i) => i === 0),
  "letters and digits as %31": some((c) => `%${hex(c)}`, (c) => /[\da-z]/.test(c)),
  "\\x31": each((c) => `\\x${hex(c)}`),
  "\\u0031": each((c) => `\\u00${hex(c)}`),
  "%5Cx31": each((c) => `%5Cx${hex(c)}`),
  "%5Cu0031": some((c) => `%5Cu00${hex(c)}`, (_, i) => i % 3 === 0),
  "%5C%78%33%31": each((c) => `%5C%78${[...hex(c)].map((d) => `%${hex(d)}`).join("")}`),
  "&#49;": each((c) => `&#${c.charCodeAt(0)};`),
  "&#049;": some((c) => `&#0${c.charCodeAt(0)};`, (_, i) => i % 2 === 1),
  "&#x31;": each((c) => `&#x${hex(c)};`),
  "%26%2349%3B": each((c) => `%26%23${c.charCodeAt(0)}%3B`),
}

const b64 = (v: string | Buffer) => Buffer.from(v as string).toString("base64")
const bare = (s: string) => s.replace(/=+$/, "")
const url = (s: string) => s.replaceAll("+", "-").replaceAll("/", "_")
const esc = (s: string) => s.replaceAll("+", "%2B").replaceAll("/", "%2F").replaceAll("=", "%3D")
/** With both characters that differ between the alphabets in the result. */
const around = (v: string) => `>>>???${v} ~~~???>>>`

/** Base64 of a text with the value in it. */
export const BASE64: Record<string, (v: string) => string> = {
  "the value": (v) => b64(v),
  "without padding": (v) => bare(b64(v)),
  "one character before": (v) => b64(`=${v}`),
  "two characters before": (v) => b64(`==${v}`),
  "standard alphabet": (v) => b64(around(v)),
  "URL-safe": (v) => url(b64(around(v))),
  "URL-safe without padding": (v) => bare(url(b64(around(v)))),
  "percent-encoded": (v) => esc(b64(around(v))),
  "percent-encoded twice": (v) => esc(b64(around(v))).replaceAll("%", "%25"),
  "percent-encoded, lower case": (v) => esc(b64(around(v))).toLowerCase().length ? b64(around(v)).replaceAll("+", "%2b").replaceAll("/", "%2f").replaceAll("=", "%3d") : "",
  "UTF-16LE": (v) => Buffer.from(`ping ${v}`, "utf16le").toString("base64"),
  "UTF-16LE of the value": (v) => bare(Buffer.from(v, "utf16le").toString("base64")),
  "a login": (v) => b64(`${v}:example`),
  "JSON": (v) => b64(JSON.stringify({ host: v, n: 1 })),
  "accents beside it": (v) => b64(`été à ${v} où`),
  "binary around it": (v) => b64(Buffer.concat([Buffer.from([0, 1, 2, 255, 254, 3, 7, 200]), Buffer.from(` ${v} `), Buffer.from([255, 0, 1, 2])])),
  "twice": (v) => b64(b64(`at ${v}`)),
  "%31 in it": (v) => b64(`a=${CODED["%31"](v)}`),
  "in lines": (v) => (b64(`${"x".repeat(50)} ${v} ${"y".repeat(60)}`).match(/.{1,76}/g) ?? []).join("\n"),
}
/** In one of the forms for plain text. */
export const ESCAPED_IN_BASE64 = Object.values(VALUES).flatMap((write) => ["[.]", "%2E", "%5B.%5D", "&#46;"].map((way) => b64(`a=${write(WAYS[way])}`)))

/** What can stand directly before base64: the first group then starts elsewhere. */
export const GLUED = ["", "x", "xy", "xyz", "x/", "/api/v1/", "data-", "%3D", "%2F", "\\n", "%5Cn"]

/** What browsers and tools send. */
export const headers = (v: string) => [`Basic ${b64(`${v}:example`)}`, `Bearer ${bare(url(b64('{"alg":"none"}')))}.${bare(url(b64(JSON.stringify({ sub: v }))))}.`, `powershell -EncodedCommand ${Buffer.from(`ping ${v}`, "utf16le").toString("base64")}`]
