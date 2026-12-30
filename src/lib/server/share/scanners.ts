// Research scanners look at the whole internet, honeypots too, and mean no harm. They are not
// shared as hostile. A reverse name can be made up, but then only less is shared.
import net from "node:net"
import type { Enrichment } from "@/lib/analysis"

interface Scanner {
  name: string
  /** Of the reverse names of its machines. */
  domains?: string[]
  ranges?: string[]
  /** Where that is stated. */
  source: string
}

/** Names that https://github.com/OpenFilters/internet-scanners gives for the scanners of these operators. */
const LIST = "https://github.com/OpenFilters/internet-scanners"

/** Short on purpose: the large ones, for when gideon has no reputation of an address. */
export const SCANNERS: readonly Scanner[] = [
  {
    name: "Censys",
    ranges: [
      "66.132.148.0/24", "66.132.153.0/24", "66.132.159.0/24", "66.132.172.0/24", "66.132.186.0/24", "66.132.195.0/24", "66.132.224.0/24", "162.142.125.0/24",
      "167.94.138.0/24", "167.94.145.0/24", "167.94.146.0/24", "167.248.133.0/24", "199.45.154.0/24", "199.45.155.0/24", "206.168.34.0/24", "206.168.35.0/24",
      "2602:80d:1000:b0cc:e::/80", "2620:96:e000:b0cc:e::/80", "2602:80d:1003::/112", "2602:80d:1004::/112",
    ],
    source: "https://docs.censys.com/docs/opt-out-of-data-collection",
  },
  { name: "Censys", domains: ["censys-scanner.com"], source: LIST },
  { name: "Rapid7 Project Sonar", ranges: ["71.6.233.0/24", "45.79.190.10/32", "66.175.212.77/32", "66.228.41.127/32", "173.255.225.139/32"], source: "https://sonardata.rapid7.com/about/" },
  {
    name: "driftnet",
    domains: ["internet-measurement.com"],
    ranges: ["87.236.176.0/24", "185.247.137.0/24", "193.163.125.0/24", "195.96.139.0/24", "2a06:4880::/29"],
    source: "https://internet-measurement.com/",
  },
  { name: "Internet Census Group", domains: ["internet-census.org"], source: "https://www.internet-census.org/home.html" },
  { name: "Shadowserver", domains: ["shadowserver.org"], source: LIST },
  { name: "Shodan", domains: ["shodan.io"], source: LIST },
  { name: "ONYPHE", domains: ["onyphe.net"], source: LIST },
  { name: "BinaryEdge", domains: ["binaryedge.ninja"], source: LIST },
  { name: "LeakIX", domains: ["leakix.org"], source: LIST },
  { name: "Stretchoid", domains: ["stretchoid.com"], source: LIST },
]

const family = (ip: string) => (net.isIPv4(ip) ? "ipv4" : "ipv6")
const ranges = new net.BlockList()
for (const range of SCANNERS.flatMap((s) => s.ranges ?? [])) {
  const [addr, prefix] = range.split("/")
  ranges.addSubnet(addr, Number(prefix), family(addr))
}
const domains = SCANNERS.flatMap((s) => s.domains ?? [])
const inDomain = (name: string) => domains.some((d) => name === d || name.endsWith(`.${d}`))

/** GreyNoise calls it benign, or a service that businesses use (its RIOT list). */
const HARMLESS = /\b(?:benign|riot)\b|common[ _-]?business/i

export const isScanner = (ip: string, known: Enrichment | null): boolean =>
  ranges.check(ip, family(ip)) ||
  !!known?.reverseDns.some((name) => inDomain(name.toLowerCase().replace(/\.$/, ""))) ||
  !!known?.reputation.some((r) => /greynoise/i.test(r.source) && r.categories.some((c) => HARMLESS.test(c)))
