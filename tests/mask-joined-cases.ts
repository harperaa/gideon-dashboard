// Writings with two listed values joined, or one joined to another word, which production (c7f0a6f)
// masks. All values are made up. What production makes of each is in ./mask-joined-prod.json.

export interface Group {
  name: string
  lists: { ips?: string[]; hostnames?: string[]; usernames?: string[]; strings?: string[] }
  /** What may not be readable: the listed values, and for the second ones a part that says enough. */
  values: string[]
  texts: string[]
  /**
   * Known gap, in production as well: /api/notebook has the text in a key behind "command:", and with
   * that before them two such addresses are not found. Everywhere else they are.
   */
  readableInKeys?: boolean
}

const DOT = "\uFF0E"
const BOX = "zqabcd"
const LOCAL6 = "fe80::3d50:7:9"
const IP6 = "2001:db8:3d4f:7::9"
const LONG6 = "2001:db8:12ab::9c3e"
const IP4 = "192.0.2.181"
const HOST = "zqaaad.net"
const USER = "zqaaab"
const USER2 = "zqaaae"
const TEXT = "zqaaac"
const REVERSE = "10-2-0-192.dyn.example.org"
const FULL6 = "2001:db8:1:2:3:4:5:10"
const NAMED = "192-0-2-10.example.test"
/** A word with a code, anywhere in the text: #73 searched only such words for it first. */
const CODED = " %68ello"

/** Each with nothing else on the lists, and to be masked exactly as in production. */
export const EXACT: Group[] = [
  {
    name: "C2: two short IPv6 addresses with nothing between them",
    lists: { ips: ["1477::9", "1551::9"] },
    values: ["1477::9", "1551::9"],
    texts: [`1477::91551::9${CODED}`],
    readableInKeys: true,
  },
  {
    name: "C4: a short IPv6 address three times, behind a look-alike dot and with nothing between",
    lists: { ips: ["555e::9"] },
    values: ["555e::9"],
    texts: [`555e::9\uFF61555e::9555e::9${CODED}`],
  },
  {
    name: "C7: a text and a host with a dash between them",
    lists: { hostnames: [HOST], strings: [TEXT] },
    values: ["zqaaad", TEXT],
    texts: [`${TEXT}-${HOST}${CODED}`],
  },
  {
    name: "C8: a text and a host with nothing between them",
    lists: { hostnames: [HOST], strings: [TEXT] },
    values: ["zqaaad", TEXT],
    texts: [`${TEXT}${HOST}${CODED}`],
  },
]

export const GROUPS: Group[] = [
  ...EXACT,
  {
    name: "a host of one label behind a look-alike dot",
    lists: { ips: [IP6], hostnames: [BOX], usernames: [USER] },
    values: [BOX, USER, IP6],
    texts: [
      `hello${DOT}${BOX}`, `hello%ef%bc%8e${BOX}`, `hello\u3002${BOX}`, `${USER}${DOT}${BOX}`, `${USER}%ef%bc%8e${BOX}`, `${IP6}${DOT}${BOX}`, `${IP6}%ef%bc%8e${BOX}`,
      `hello${DOT}${BOX}${CODED}`, `${USER}${DOT}${BOX}${CODED}`, `${IP6}${DOT}${BOX}${CODED}`,
    ],
  },
  {
    name: "an IPv6 address behind one with a zone",
    lists: { ips: [LOCAL6, IP6], hostnames: ["zqcnfb.example.net"] },
    values: [LOCAL6, IP6, "zqcnfb"],
    texts: [
      `${LOCAL6}%eth0:${IP6}\u2025hello${CODED}`, `${LOCAL6}%eth0:${IP6}${CODED}`, `${LOCAL6}%eth0.${LOCAL6}%eth0${CODED}`, `${IP6}${DOT}zqcnfb.example.net${CODED}`,
      `${LOCAL6}[.]${IP6} &#104;ello`,
    ],
  },
  {
    name: "two IPv6 addresses with codes of their own",
    lists: { ips: ["2001:db8::1", "192.0.2.10"] },
    values: ["2001:db8::1", "192.0.2.10"],
    texts: [`192.0.2.10%eth02001%3adb8%3a%3a1%eth0.2%3001:db8::1 \\x68ello`],
  },
  {
    name: "an IPv6 and an IPv4 address",
    lists: { ips: [IP6, IP4] },
    values: [IP6, IP4],
    texts: [`${IP6}${IP4}${CODED}`, `${IP4}${IP6}${CODED}`, `${IP6}-${IP4}${CODED}`],
  },
  {
    name: "two short IPv6 addresses",
    lists: { ips: ["1477::9", "1551::9"] },
    values: ["1477::9", "1551::9"],
    texts: [`1477::9.1551::9${CODED}`],
  },
  {
    name: "host names, usernames and texts",
    lists: { hostnames: [HOST], usernames: [USER, USER2], strings: [TEXT] },
    values: ["zqaaad", USER, USER2, TEXT],
    texts: [`${HOST}-${HOST}${CODED}`, `${USER}-${HOST}${CODED}`, `${HOST}${TEXT}${CODED}`, `${USER}-${USER}${CODED}`, `${USER}-${USER2}${CODED}`],
  },
  {
    name: "a username and a text with nothing between them",
    lists: { usernames: [USER], strings: [TEXT] },
    values: [USER, TEXT],
    texts: [`${USER}${TEXT}${CODED}`, `${TEXT}${USER}${CODED}`],
  },
  {
    name: "the same joins in the other order",
    lists: { ips: [LOCAL6, IP6, "1477::9", "1551::9"], hostnames: [HOST], usernames: [USER], strings: [TEXT] },
    values: [LOCAL6, IP6, "1477::9", "1551::9", "zqaaad", USER, TEXT],
    texts: [`${IP6}%eth0:${LOCAL6}${CODED}`, `1551::9.1477::9${CODED}`, `${HOST}-${USER}${CODED}`, `${TEXT}${HOST}${CODED}`],
  },
  {
    name: "a host of one label twice, behind another look-alike dot",
    lists: { hostnames: ["zqabac"] },
    values: ["zqabac"],
    texts: [`\u2024zqabac-zqabac${CODED}`, `zqabac-\u2024zqabac${CODED}`],
  },
  {
    name: "a full IPv6 address and a name with an address in it",
    lists: { ips: [FULL6], hostnames: [NAMED] },
    values: ["2001:db8:1:2", "192-0-2-10"],
    texts: [`${FULL6}${DOT}${NAMED}`, `${FULL6}${DOT}${NAMED}${CODED}`],
  },
  {
    // Such a name is looked for before the addresses, so it took the last group of this one.
    name: "the same when the address in the name is listed too",
    lists: { ips: [FULL6, "192.0.2.10"], hostnames: [NAMED] },
    values: ["2001:db8:1:2", "192-0-2-10"],
    texts: [`${FULL6}${DOT}${NAMED}`],
  },
  {
    name: "an IPv6 address and a reverse name",
    lists: { ips: [LONG6, "192.0.2.10"], hostnames: [REVERSE] },
    values: [LONG6, "12ab","10-2-0-192", "192.0.2.10"],
    texts: [`${LONG6}${DOT}${REVERSE}`, `${LONG6.replaceAll(":", "%3A")}${DOT}${REVERSE}`, `${LONG6}${DOT}${REVERSE}${CODED}`],
  },
  {
    name: "an address with a digit of the next one behind it",
    lists: { ips: ["1477::9", "192.0.2.10"], hostnames: [REVERSE] },
    values: ["1477::9", "10-2-0-192"],
    texts: [`1477::901477::9%2e${REVERSE} %00`],
  },
  {
    name: "a text with a coded dot, when the only other code goes into the mask of base64",
    lists: { ips: [IP4], strings: ["zq@example.org"] },
    values: ["zq@example", IP4],
    texts: [`zq@example%2eorg \\x68ello\u2013${Buffer.from(`hello ${IP4} hello`).toString("base64")}`],
  },
  {
    name: "a host in a longer word before base64",
    lists: { ips: [IP4], hostnames: [BOX] },
    values: [BOX, IP4],
    texts: [`x-${BOX}\u00ad${Buffer.from(`hello ${IP4} hello`).toString("base64")}`],
  },
]
