// Which addresses are public, by the special-purpose registries of the IANA (RFC 6890). The
// same groups as in gideon's IsPublic, and a few more: what is not certain is not public.
import net from "node:net"

type Family = "ipv4" | "ipv6"
function blocks(family: Family, ranges: string[]): (ip: string) => boolean {
  const list = new net.BlockList()
  for (const range of ranges) {
    const [addr, prefix] = range.split("/")
    list.addSubnet(addr, Number(prefix), family)
  }
  return (ip) => list.check(ip, family)
}

const special4 = blocks("ipv4", [
  "0.0.0.0/8", // this network
  "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", // private
  "100.64.0.0/10", // shared
  "127.0.0.0/8", // loopback
  "169.254.0.0/16", // link-local
  "192.0.0.0/24", "192.31.196.0/24", "192.52.193.0/24", "192.88.99.0/24", "192.175.48.0/24", // protocols, relays, AS112
  "192.0.2.0/24", "198.51.100.0/24", // documentation (a third one below)
  "198.18.0.0/15", // benchmarks
  "224.0.0.0/4", "240.0.0.0/4", // multicast, reserved, broadcast
])
/** Everything else is loopback, link-local, private, multicast, reserved, mapped (::ffff:0:0/96) or NAT64 (64:ff9b::/96). */
const global6 = blocks("ipv6", ["2000::/3"])
const special6 = blocks("ipv6", [
  "2001::/23", // protocols: Teredo, benchmarks, ORCHID
  "2002::/16", // 6to4
  "2620:4f:8000::/48", // AS112
  "3fff::/20", // documentation (another one below)
])
// These two stand for public ones when the requests go to the stand-in. See `standIn` in ./client.
const example4 = blocks("ipv4", ["203.0.113.0/24"])
const example6 = blocks("ipv6", ["2001:db8::/32"])

/** The 16 bytes of an IPv6 address without a zone. */
export function bytesOf(ip: string): number[] {
  const hex = ip.replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_, a, b, c, d) => `${(a * 256 + Number(b)).toString(16)}:${(c * 256 + Number(d)).toString(16)}`)
  const [head, tail] = hex.split("::").map((part) => part.split(":").filter(Boolean))
  const groups = tail ? [...head, ...Array<string>(8 - head.length - tail.length).fill("0"), ...tail] : head
  return groups.flatMap((group) => [parseInt(group, 16) >> 8, parseInt(group, 16) & 255])
}

/** ISATAP: an IPv4 address in the last 32 bits, after 0000:5efe or 0200:5efe. */
const isIsatap = (ip: string) => /^[02],0,94,254$/.test(bytesOf(ip).slice(8, 12).join())

/**
 * The address in its common spelling, or null when it is not public, or no address. One that has
 * an IPv4 address in it, in any form, is refused. `examples` allows two documentation ranges.
 */
export function publicIp(raw: string, examples = false): string | null {
  if (net.isIPv4(raw)) return special4(raw) || (!examples && example4(raw)) ? null : raw
  if (!net.isIPv6(raw) || raw.includes("%") || raw.includes(".")) return null
  const ip = new net.SocketAddress({ address: raw, family: "ipv6" }).address
  if (ip.includes(".") || !global6(ip) || special6(ip) || (!examples && example6(ip)) || isIsatap(ip)) return null
  return ip
}
