import { createHmac, randomBytes } from "node:crypto"
import net from "node:net"
import YAML, { isMap, isScalar, isSeq } from "yaml"
import type { SpecIssue } from "@/lib/infra/schema"
import { canReveal, isMasked, LOCKED, shown, tail, v4Mask, v6Mask } from "@/lib/mask"
import { hasRef } from "@/lib/mask-ref"
import { isSecretStatus, REDACTED } from "@/lib/secrets"
import { resolveText } from "./always-mask"
import { st } from "./lang"

// Masks what could identify the operator in everything the configuration pages get, so
// that the dashboard can be shown on a live stream. The browser gets a mask with an ID
// (see src/lib/mask.ts); the real value stays here, and is put back when a form is saved.
// Secrets are hidden before this (./secrets), so no mask ever stands for one.

/**
 * What a text is:
 * - text: anything; addresses, host names, URLs and emails in it are masked
 * - bait: the same, but "install.sh" is taken for a file, not for a host
 * - address: "host:port", where any host counts, also "myserver"
 * - path, user: masked as a whole, except for the last 4 characters
 * - plain: a name or choice of the dashboard itself, never masked
 */
export type Kind = "text" | "bait" | "address" | "path" | "user" | "plain"
export type Path = (string | number)[]
export type KindOf = (path: Path) => Kind

/** A masked value came back that can't be told any more. Nothing was saved. */
export class StaleMask extends Error {
  constructor() {
    super(st("无法还原被遮盖的值。请重新加载页面，或重新输入完整的值"))
  }
}

// ---- The real values ----

interface Entry {
  value: string
  mask: string
}
const MAX_ENTRIES = 50_000
// On globalThis, because each route can have its own copy of this module.
const store = globalThis as typeof globalThis & { __gideonMasks?: { key: Buffer; entries: Map<string, Entry> } }
const registry = (store.__gideonMasks ??= { key: randomBytes(32), entries: new Map() })

function token(value: string, mask: string): string {
  const mac = createHmac("sha256", registry.key).update(JSON.stringify([mask, value])).digest()
  const id = `0${mac.readBigUInt64BE().toString(36).padStart(9, "0").slice(-9)}`
  // The ones in use are kept longest.
  registry.entries.delete(id)
  registry.entries.set(id, { value, mask })
  if (registry.entries.size > MAX_ENTRIES) registry.entries.delete(registry.entries.keys().next().value!)
  return `‹${id}›${mask}`
}

// ---- Addresses and names that reveal nothing ----

function safeV4(ip: string): boolean {
  return ip === "0.0.0.0" || /^(127|192\.0\.2|198\.51\.100|203\.0\.113)\./.test(ip)
}

function safeV6(ip: string): boolean {
  const bare = ip.replace(/%.*$/, "")
  if (!URL.canParse(`http://[${bare}]/`)) return false
  const c = new URL(`http://[${bare}]/`).hostname.slice(1, -1)
  if (c === "::" || c === "::1" || c.startsWith("2001:db8:")) return true
  const v4 = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(c)
  if (!v4) return false
  return safeV4(v4.slice(1).flatMap((x) => [parseInt(x, 16) >> 8, parseInt(x, 16) & 255]).join("."))
}

/** localhost, and the names reserved for examples and tests (RFC 2606 and 6761). */
const SAFE_HOST = /^(?:localhost|(?:.*\.)?(?:example\.(?:com|net|org)|example|test|invalid|localhost))\.?$/i
const ENV_REF = /^\$\{\w+\}$/

/** The mask of a host, or null when it may be shown. */
function hostMask(raw: string): string | null {
  const host = raw.replace(/\\+\./g, ".")
  if (host === "" || SAFE_HOST.test(host) || ENV_REF.test(host)) return null
  if (net.isIPv4(host)) return safeV4(host) ? null : v4Mask(host)
  const v6 = host.replace(/^\[|\]$/g, "")
  if (net.isIPv6(v6)) return safeV6(v6) ? null : host.startsWith("[") ? `[${v6Mask(v6)}]` : v6Mask(v6)
  const last = /\.([A-Za-z][A-Za-z0-9-]*)\.?$/.exec(host)
  return last ? `****.${last[1]}` : "****"
}


function urlMask(url: string): string | null {
  const m = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)([\s\S]*)$/i.exec(url)
  if (!m) return null
  const [, scheme, authority, rest] = m
  const at = authority.lastIndexOf("@")
  const [, host, port] = /^(\[[^\]]*\]|[\s\S]*?)(:\d*)?$/.exec(authority.slice(at + 1))!
  const mask = hostMask(host)
  if (mask === null && at < 0 && (rest === "" || rest === "/")) return null
  return `${scheme}${mask ?? host}${port ?? ""}`
}

// ---- Finding them in a text ----

/** Endings of file names and of names in code, not of hosts. */
const NOT_TLD = new Set(
  (
    "yaml yml json jsonl log txt js mjs cjs ts tsx jsx html htm xhtml shtml php phtml conf cfg cnf ini sql sqlite gz tgz tar rar xz db bak old orig tmp env xml csv tsv " +
    "pem key crt cer csr exe dll bat cmd jsp asp aspx cgi go rb java jar war class c h cpp hpp tmpl tpl png jpg jpeg gif svg ico webp css scss map pdf doc docx xls xlsx ppt pptx " +
    "sock socket pid lock service timer mmdb wasm bin img iso deb rpm apk lua vue htaccess htpasswd toml properties swp " +
    "ssh http https ftp tcp udp mysql redis telnet mcp " +
    "href value length style push then body target prototype location document window console parse stringify exports argv environ min max"
  ).split(" "),
)
/** Both a file name's ending and a country's or generic domain. */
const AMBIGUOUS = new Set("sh py pl pm ps rs md so bz cc zip mov pub app".split(" "))
/** Settings that messages name, such as core.analyst.enabled. */
const SETTING =
  /^(?:core|ftp|plugin|persona|ports|modules|canaries|artifacts|analyst|tracings|prometheus|detonation|enrichment|logging|bait)\.(?:[\w-]+\.)*(?:enabled|host|port|path|model|provider|directory|uri|runner|services|reserved|files|overrides|persona|name|prompt|debug|api|chat|upload|auto|bait)$/

const LETTER = "A-Za-z0-9_\\u00c0-\\u024f"
const DOT = "(?:\\\\{0,2}\\.|\\[\\.\\])"
const HOST = `(?:[${LETTER}][${LETTER}-]{0,62}${DOT}){1,12}(?:[a-z]{2,24}|[A-Z]{2,24}|(?:xn|XN)--[A-Za-z0-9-]{1,59})(?![${LETTER}-]|${DOT}[${LETTER}])`
const V4 = `\\d{1,3}(?:${DOT}\\d{1,3}){3}(?!\\d)`

/** What a mask looks like without its ID. In a file it is masked as well, so that one coming back was lost. */
const BARE = "‹[^›\\s]{0,12}›|\\*{3}\\.\\*{3}\\.\\*{3}\\.|\\*{3}@\\*{3}|:\\/\\/\\*{4}|\\*{4}(?=\\.[A-Za-z]|:…|:\\d)|•{4}"
const BARE_RE = new RegExp(BARE)
/** The same for a value that is nothing but a mask. */
const BARE_VALUE = /^(?:…\S{1,4}|\*{4})$/

const FIND = new RegExp(
  [
    `(?<bare>${BARE})`,
    // Escapes, so that "\nexample.net" does not start with an n. An escaped dot belongs to a host.
    "(?<skip>\\\\(?:x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|[A-Za-z0-9]))",
    "(?<url>[A-Za-z][A-Za-z0-9+.-]{1,20}:\\/\\/(?:\\\\\\.|[^\\s\"'<>`\\\\‹›]){1,4000})",
    `(?<email>[${LETTER}.%+-]{1,64}@(?:${HOST}|${V4}))`,
    `(?<v6>[0-9a-fA-F]{0,4}:(?=[0-9a-fA-F]{0,4}:)[0-9a-fA-F:]{1,40}(?:\\.\\d{1,3}){0,3}(?:%\\w{1,16})?(?![${LETTER}-]|\\.[${LETTER}]))`,
    `(?<host>${HOST})`,
    `(?<v4>${V4})`,
    "[A-Za-z_\\u00c0-\\u024f]+|\\d+",
  ].join("|"),
  "g",
)

const plainDots = (s: string) => s.replace(/\\+\.|\[\.\]/g, ".")

function maskHostName(match: string, strict: boolean): string {
  const host = plainDots(match)
  if (SAFE_HOST.test(host) || SETTING.test(host)) return match
  const labels = host.split(".")
  const last = labels.at(-1)!.toLowerCase()
  if (NOT_TLD.has(last)) {
    // A file named after a domain: "shop.example.yaml".
    const stem = labels.slice(0, -1).join(".")
    const inner = labels.length > 2 && new RegExp(`^${HOST}$`).test(stem) ? maskHostName(stem, true) : stem
    return inner === stem ? match : token(match, `****.${labels.at(-1)}`)
  }
  if (!strict && AMBIGUOUS.has(last) && labels.length < 3) return match
  return token(match, `****.${labels.at(-1)}`)
}

/** Masks every address, host name, URL and email in a text. */
function maskText(text: string, strict = true): string {
  return text.replace(FIND, (match, ...args) => {
    const g = args.at(-1) as Record<string, string | undefined>
    if (g.bare) return token(match, match.startsWith("‹") ? "****" : match)
    if (g.url) {
      // The end of a sentence, or of brackets around the URL.
      let end = /[),.;:!?\]}|]*$/.exec(match)![0]
      let url = match.slice(0, match.length - end.length)
      if (end.startsWith("]") && url.includes("[") && !url.includes("]")) [url, end] = [`${url}]`, end.slice(1)]
      const mask = urlMask(url)
      return mask === null ? match : token(url, mask) + end
    }
    if (g.email) {
      const at = match.lastIndexOf("@")
      const host = plainDots(match.slice(at + 1))
      if (hostMask(host) === null) return match
      if (NOT_TLD.has(host.split(".").at(-1)!.toLowerCase())) return match
      return token(match, `${match[0]}***@***`)
    }
    if (g.v6) {
      const colons = /:+$/.exec(match)
      // "fe80::1:" at the end of a sentence.
      const ip = colons && colons[0].length === 1 ? match.slice(0, -1) : match
      if (net.isIPv6(ip)) return safeV6(ip) ? match : token(ip, v6Mask(ip)) + match.slice(ip.length)
      const from = match.indexOf(":") + 1
      return match.slice(0, from) + maskText(match.slice(from), strict)
    }
    if (g.host) return maskHostName(match, strict)
    if (g.v4) {
      const ip = plainDots(match)
      if (ip.split(".").some((n) => Number(n) > 255)) return match
      return safeV4(ip) ? match : token(match, v4Mask(ip))
    }
    return match
  })
}

/** Masks one value. */
export function maskValue(text: string, kind: Kind): string {
  if (kind === "plain" || text.trim() === "" || text === REDACTED || ENV_REF.test(text.trim())) return text
  if (BARE_VALUE.test(text)) return token(text, text)
  if (kind === "path" || kind === "user") return token(text, tail(text.trim()))
  const out = maskText(text, kind !== "bait")
  if (kind !== "address" || out !== text || /^\s*[a-z][\w+.-]*:\/\//i.test(text)) return out
  // Without a port, and safe, or it would be masked by now.
  if (net.isIP(text.trim().replace(/\/\d+$/, ""))) return text
  const m = /^(\s*)(\[[^\]]*\]|[^\s/]*?)(:\d+)?(\s*)$/.exec(text)
  // Not an address, such as the path of a socket.
  if (!m) return token(text, tail(text.trim()))
  if (/^\d*$/.test(m[2])) return text
  const mask = hostMask(m[2])
  return mask === null ? text : `${m[1]}${token(m[2], mask)}${m[3] ?? ""}${m[4]}`
}

/** Masks every text in a JSON value, and the keys, which can be names the operator chose. */
export function maskTree<T>(value: T, kindOf: KindOf, path: Path = []): T {
  const walk = (v: unknown, at: Path): unknown => {
    if (typeof v === "string") return maskValue(v, kindOf(at))
    if (Array.isArray(v)) return v.map((x, i) => walk(x, [...at, i]))
    if (!v || typeof v !== "object" || isSecretStatus(v)) return v
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [maskValue(k, "bait"), walk(x, [...at, k])]))
  }
  return walk(value, path) as T
}

/** Masks a YAML text, with its comments. Everything else in it stays as it is. */
export function maskYaml(raw: string, kindOf: KindOf): string {
  const parts: { from: number; to: number; kind: Kind }[] = []
  const walk = (node: unknown, path: Path) => {
    if (isMap(node)) for (const p of node.items) walk(p.value, [...path, String(isScalar(p.key) ? p.key.value : p.key)])
    else if (isSeq(node)) node.items.forEach((item, i) => walk(item, [...path, i]))
    else if (isScalar(node) && typeof node.value === "string" && node.range) {
      const bare = BARE_VALUE.test(node.value)
      const kind = bare ? "path" : kindOf(path)
      if (kind === "text" || kind === "plain") return
      let [from, to] = node.range
      if (/^["']/.test(raw[from])) [from, to] = [from + 1, to - 1]
      while (to > from && /\s/.test(raw[to - 1])) to--
      parts.push({ from, to, kind })
    }
  }
  walk(YAML.parseDocument(raw).contents, [])
  let out = ""
  let done = 0
  for (const { from, to, kind } of parts.sort((a, b) => a.from - b.from)) {
    if (from < done) continue
    out += maskText(raw.slice(done, from)) + maskValue(raw.slice(from, to), kind)
    done = to
  }
  return out + maskText(raw.slice(done))
}

// ---- Putting the real values back ----

const ID = /‹(0[0-9a-z]{9})›/g

/** The text with the real values. Throws StaleMask when a mask was changed, or has lost its ID. */
export function unmaskText(input: string, used?: Map<string, string>): string {
  const text = resolveText(input)
  if (hasRef(text) || BARE_VALUE.test(text)) throw new StaleMask()
  let out = ""
  let done = 0
  const keep = (part: string) => {
    if (BARE_RE.test(part)) throw new StaleMask()
    out += part
  }
  for (const m of text.matchAll(ID)) {
    const entry = registry.entries.get(m[1])
    const from = m.index + m[0].length
    if (!entry || !text.startsWith(entry.mask, from)) throw new StaleMask()
    keep(text.slice(done, m.index))
    out += entry.value
    used?.set(entry.value, entry.mask)
    done = from + entry.mask.length
  }
  keep(text.slice(done))
  return out
}

/**
 * What the browser sent, with the real values. A value that was not edited is the one
 * that was sent to the browser. `used` collects what was put back, for errorText.
 */
export function unmaskTree<T>(value: T, used?: Map<string, string>): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return unmaskText(v, used)
    if (Array.isArray(v)) return v.map(walk)
    if (!v || typeof v !== "object") return v
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [unmaskText(k, used), walk(x)]))
  }
  return walk(value) as T
}

/**
 * YAML text with its values resolved one by one, for the masks that stay in the whole text: a
 * short username is masked only where it is all of a value.
 */
function resolveScalars(raw: string): string {
  const parts: { from: number; to: number; text: string }[] = []
  YAML.visit(YAML.parseDocument(raw), {
    Scalar: (_, node) => {
      if (typeof node.value !== "string" || !node.range || !hasRef(node.value)) return
      const text = resolveText(node.value)
      if (!hasRef(text)) parts.push({ from: node.range[0], to: node.range[1], text: node.type === "PLAIN" && isPlain(text) ? text : JSON.stringify(text) })
    },
  })
  let out = ""
  let done = 0
  for (const { from, to, text } of parts) {
    out += raw.slice(done, from) + text
    done = to
  }
  return out + raw.slice(done)
}

/**
 * A line break within the reference of a mask, where another tool folded a long value. The end of
 * a reference can be missing without its value (it is padded), and would be left in the file.
 */
const BROKEN_REF = /[\u{e0100}-\u{e010f}](?:\\?\r?\n[ \t]*)+\\?[\u{e0100}-\u{e010f}]/u

/** YAML text with the real values. */
export function unmaskYaml(input: string, used?: Map<string, string>): string {
  if (BROKEN_REF.test(input)) throw new StaleMask()
  let raw = resolveText(input)
  if (hasRef(raw)) raw = resolveScalars(raw)
  if (hasRef(raw)) throw new StaleMask()
  const quoted: { from: number; to: number; text: string }[] = []
  YAML.visit(YAML.parseDocument(raw), {
    Scalar: (_, node) => {
      if (typeof node.value !== "string") return
      if (BARE_VALUE.test(node.value)) throw new StaleMask()
      // The form's YAML has no quotes around a mask, but the value may need them.
      if (node.type !== "PLAIN" || !node.range || !isMasked(node.value)) return
      const text = unmaskText(node.value, used)
      if (!isPlain(text)) quoted.push({ from: node.range[0], to: node.range[1], text: JSON.stringify(text) })
    },
  })
  let out = ""
  let done = 0
  for (const { from, to, text } of quoted) {
    out += unmaskText(raw.slice(done, from), used) + text
    done = to
  }
  return out + unmaskText(raw.slice(done), used)
}

function isPlain(text: string): boolean {
  try {
    return YAML.parse(`- ${text}`, { logLevel: "silent" })?.[0] === text
  } catch {
    return false
  }
}

/** An error message for the browser. It can quote what was submitted, or name a path. */
export function errorText(error: unknown, used?: Map<string, string>): string {
  let text = error instanceof Error ? error.message : String(error)
  for (const [value, mask] of [...(used ?? [])].sort((a, b) => b[0].length - a[0].length)) {
    if (value.length > 3) text = text.split(value).join(mask)
  }
  text = text.replace(/(['"])(\/[^'"\n]+)\1/g, (_, q: string, path: string) => `${q}${tail(path)}${q}`)
  return shown(maskText(text))
}

/** Problems of a spec. The keys in `at` are masked like the ones of the spec itself. */
export function maskIssues(issues: SpecIssue[], used?: Map<string, string>): SpecIssue[] {
  return issues.map((i) => ({ ...i, at: i.at.map((k) => (typeof k === "string" ? maskValue(k, "bait") : k)), message: errorText(i.message, used) }))
}

/** The real value behind one masked text, for the eye button. Null when it can't be shown. */
export function reveal(text: unknown): string | null {
  if (typeof text !== "string" || !canReveal(text)) return null
  try {
    return unmaskText(text)
  } catch {
    return null
  }
}

// ---- What the settings are ----

const lastName = (path: Path) => String(path.findLast((k) => typeof k === "string") ?? "")

/** By the name of the setting, for gideon.yaml, the service files and specs. */
export function settingKind(path: Path): Kind {
  const name = lastName(path)
  if (/(?:path|dir|directory|database|file)$/i.test(name) && name !== "path" && name !== "file") return "path"
  if (/^user(?:name)?s?$/i.test(name)) return "user"
  return /address$|^(?:host|uri|port)$/i.test(name) ? "address" : "text"
}

const BAIT = ["serverName", "serverVersion", "banner", "commands", "fallbackCommand", "tools"]

/** For a service file. What attackers get to see is bait: a path in it is no path of the host. */
export function serviceKind(path: Path): Kind {
  const isBait = BAIT.includes(String(path[0])) || (path[0] === "ftp" && path[1] === "files") || (path[0] === "plugin" && /prompt$/i.test(lastName(path)))
  return isBait ? "bait" : settingKind(path)
}

/** For a secret that is recognizable by its host only, such as a webhook's URL. */
export const lockedUrl = (url: string) => LOCKED + (urlMask(url) ?? (URL.canParse(url) ? new URL(url).origin : "••••"))
export const LOCKED_VALUE = `${LOCKED}••••`
