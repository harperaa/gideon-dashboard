// The indicators of an investigation as a list to copy, defanged unless asked otherwise.
import { refShape } from "@/lib/mask-ref"
import type { Item } from "./types"

export interface Indicators {
  ips: string[]
  hashes: string[]
  /** URLs and domains. */
  network: string[]
}

const IP4 = /\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g
/** At least three groups, or a "::", so a time like 12:30 stays as it is. */
const IP6 = /(?<![\w:.])(?=[0-9a-f:.]*::|(?:[0-9a-f]{1,4}:){3})[0-9a-f:]{3,39}(?![\w:])/gi

/** Makes one URL unusable: scheme, and every dot and separator of the host. */
function defangUrl(url: string): string {
  const m = /^([a-z][a-z0-9+.-]*):\/\/([^/?#\s]*)([\s\S]*)$/i.exec(url)
  if (!m) return defangText(url)
  return `${m[1].replace(/tt/i, "xx").replace(/^ftp/i, "fxp")}[://]${m[2].replace(/\./g, "[.]").replace(/@/g, "[@]")}${defangText(m[3])}`
}

/** Any text with the URLs and IP addresses in it defanged. */
export function defangText(text: string): string {
  return text
    .split(/([a-z][a-z0-9+.-]*:\/\/[^\s"'<>`]+)/i)
    .map((part, i) => (i % 2 ? defangUrl(part) : part.replace(IP4, "$1[.]$2[.]$3[.]$4").replace(IP6, (ip) => ip.replace(/:/g, "[:]"))))
    .join("")
}

/** An item's value, defanged by what it is. */
export function defangValue(type: Item["type"], value: string): string {
  if (refShape(value)) return value // a mask leads nowhere
  if (type === "ip") return value.includes(":") ? value.replace(/:/g, "[:]").replace(/\./g, "[.]") : value.replace(/\./g, "[.]")
  if (type === "domain") return value.replace(/\./g, "[.]")
  if (type === "url") return /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? defangUrl(value) : value.replace(/\./g, "[.]")
  return defangText(value)
}

/** Each once, sorted. A session or event adds its source IP and captured file. */
export function indicatorsOf(items: readonly Pick<Item, "type" | "value" | "snapshot">[], raw = false): Indicators {
  const ips = new Set<string>()
  const hashes = new Set<string>()
  const network = new Set<string>()
  const ip = (v: string) => ips.add(raw ? v : defangValue("ip", v))
  for (const { type, value, snapshot } of items) {
    if (type === "ip") ip(value)
    else if (type === "sha256" || type === "sha1" || type === "md5") hashes.add(value)
    else if (type === "url" || type === "domain") network.add(raw ? value : defangValue(type, value))
    else if (type === "session" || type === "event") {
      if (snapshot.ip) ip(snapshot.ip)
      if (snapshot.sha256) hashes.add(snapshot.sha256)
    }
  }
  const sorted = (s: Set<string>) => [...s].sort()
  return { ips: sorted(ips), hashes: sorted(hashes), network: sorted(network) }
}

/** One per line. A line break inside a URL can't start a line of its own. */
export const indicatorText = (i: Indicators) => [...i.ips, ...i.hashes, ...i.network].map((v) => v.replace(/[\r\n]+/g, " ")).join("\n")
