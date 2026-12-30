// Which address the OpenCTI server may have. The owner types it, so it could point the dashboard
// at something inside the network: only public addresses are used, and of the private ones those
// that the server's environment names.
import dns from "node:dns/promises"
import net from "node:net"
import { publicIp } from "../otx/public-ip"

/** The base URL without a slash at its end, or null. Only HTTPS, without credentials, query or fragment. */
export function parseAddress(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 300 || !/^https:\/\/[\x21-\x7e]+$/i.test(raw) || /[?#@\\%]/.test(raw)) return null
  try {
    const { protocol, host, pathname } = new URL(raw)
    return protocol === "https:" && /^(?:\/[\w.-]+)*\/*$/.test(pathname) ? `https://${host}${pathname.replace(/\/+$/, "")}` : null
  } catch {
    return null
  }
}

const blocks = (ranges: [string, number][]) => {
  const list = new net.BlockList()
  for (const [ip, prefix] of ranges) list.addSubnet(ip, prefix, familyOf(ip))
  return (ip: string) => list.check(ip, familyOf(ip))
}
const familyOf = (ip: string) => (net.isIPv4(ip) ? "ipv4" : "ipv6")

const PRIVATE: [string, number][] = [["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16], ["100.64.0.0", 10], ["fc00::", 7]]
/** Where clouds have their metadata, outside the link-local range. Nothing allows these. */
const isMetadata = blocks([["100.100.100.200", 32], ["168.63.129.16", 32], ["fd00:ec2::254", 128]])

/** DASHBOARD_OPENCTI_ALLOWED_PRIVATE_ADDRESSES: addresses and ranges in private space. With an entry that is anything else, none count. */
function allowedPrivate(): (ip: string) => boolean {
  const entries = (process.env.DASHBOARD_OPENCTI_ALLOWED_PRIVATE_ADDRESSES ?? "").split(",").map((s) => s.trim()).filter(Boolean)
  const ranges = entries.map((entry): [string, number] | null => {
    const [, ip, digits] = /^([0-9a-f.:]+)(?:\/(\d{1,3}))?$/i.exec(entry) ?? []
    if (!ip || !net.isIP(ip)) return null
    const most = net.isIPv4(ip) ? 32 : 128
    const prefix = digits === undefined ? most : Number(digits)
    return prefix <= most && PRIVATE.some(([block, min]) => familyOf(block) === familyOf(ip) && prefix >= min && blocks([[block, min]])(ip)) ? [ip, prefix] : null
  })
  return ranges.includes(null) ? () => false : blocks(ranges as [string, number][])
}

/** `examples`: two documentation ranges count as public, for a stand-in. */
export function isAllowed(ip: string, examples: boolean): boolean {
  if (isMetadata(ip)) return false
  return publicIp(ip, examples) !== null || allowedPrivate()(ip)
}

/**
 * The addresses to connect to: IPv4 if there is one, for a server is often without a way to IPv6.
 * Null when a single one may not be used. Throws when the name can't be resolved.
 */
export async function resolveServer(hostname: string, examples: boolean): Promise<string[] | null> {
  const host = hostname.replace(/^\[|\]$/g, "")
  const lookup = async (family: 4 | 6) => (await dns.lookup(host, { all: true, family })).map((a) => a.address)
  const found = net.isIP(host) ? [host] : await lookup(4).catch(() => lookup(6))
  if (!found.length) throw new Error("no address")
  return found.every((ip) => isAllowed(ip, examples)) ? found : null
}
