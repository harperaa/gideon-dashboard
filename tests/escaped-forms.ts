// How the separators of an address or a host name can be written in what a client sends, as
// in a form ("[.]" typed into one arrives as %5B.%5D). All values are for documentation.

export const V4 = "192.0.2.10"
export const V4_IN_RANGE = "198.51.100.77"
export const RANGE = "198.51.100.64/26"
export const V6 = "2001:db8:1234:5678::10"
export const HOST = "host.example.com"

type Separator = "." | ":" | "-"
const CODES = { ".": ["2e", "46", "period"], ":": ["3a", "58", "colon"], "-": ["2d", "45", ""] } as const

/** Each way to write the separator, by how the dot looks in it. */
export const WAYS: Record<string, (c: Separator) => string> = {
  // Without a percent sign.
  "\\.": (c) => `\\${c}`,
  "[.]": (c) => `[${c}]`,
  "\\x2e": (c) => `\\x${CODES[c][0]}`,
  "\\u002e": (c) => `\\u00${CODES[c][0]}`,
  "%2E": (c) => `%${CODES[c][0].toUpperCase()}`,
  "%252e": (c) => `%25${CODES[c][0]}`,
  // A backslash or brackets in a form.
  "%5C.": (c) => `%5C${c}`,
  "%5c.": (c) => `%5c${c}`,
  "%255C.": (c) => `%255C${c}`,
  "%25255C.": (c) => `%25255C${c}`,
  "%5C%5C.": (c) => `%5C%5C${c}`,
  "%5C%2E": (c) => `%5C%${CODES[c][0].toUpperCase()}`,
  "%5C%5C%2E": (c) => `%5C%5C%${CODES[c][0].toUpperCase()}`,
  "%5B.%5D": (c) => `%5B${c}%5D`,
  "%5b.%5d": (c) => `%5b${c}%5d`,
  "%255B.%255D": (c) => `%255B${c}%255D`,
  "%5B%2E%5D": (c) => `%5B%${CODES[c][0].toUpperCase()}%5D`,
  "%255B%252E%255D": (c) => `%255B%25${CODES[c][0].toUpperCase()}%255D`,
  "%5Cx2e": (c) => `%5Cx${CODES[c][0]}`,
  "%5cx2E": (c) => `%5cx${CODES[c][0].toUpperCase()}`,
  "%5C%5Cx2e": (c) => `%5C%5Cx${CODES[c][0]}`,
  "%255Cx2e": (c) => `%255Cx${CODES[c][0]}`,
  "%5Cu002e": (c) => `%5Cu00${CODES[c][0]}`,
  "%5C%5Cu002E": (c) => `%5C%5Cu00${CODES[c][0].toUpperCase()}`,
  "%255Cu002e": (c) => `%255Cu00${CODES[c][0]}`,
  // HTML.
  "&#46;": (c) => `&#${CODES[c][1]};`,
  "&#046;": (c) => `&#0${CODES[c][1]};`,
  "&#x2e;": (c) => `&#x${CODES[c][0]};`,
  "&#X2E;": (c) => `&#X${CODES[c][0].toUpperCase()};`,
  "&period;": (c) => `&${CODES[c][2] || `#${CODES[c][1]}`};`,
  "%26%2346%3B": (c) => `%26%23${CODES[c][1]}%3B`,
  "%26%23x2e%3B": (c) => `%26%23x${CODES[c][0]}%3B`,
  "%26period%3B": (c) => `%26${CODES[c][2] || `%23${CODES[c][1]}`}%3B`,
  "%2526%252346%253B": (c) => `%2526%2523${CODES[c][1]}%253B`,
}

/** Each kind of value, written in one of these ways. */
export const VALUES: Record<string, (way: (c: Separator) => string) => string> = {
  IPv4: (way) => V4.replaceAll(".", way(".")),
  "IPv4 in a range": (way) => V4_IN_RANGE.replaceAll(".", way(".")),
  "IPv4 with dashes": (way) => V4.replaceAll(".", way("-")),
  "IPv4 reversed": (way) => V4.split(".").reverse().join(way(".")),
  IPv6: (way) => V6.replaceAll(":", way(":")),
  "host name": (way) => HOST.replaceAll(".", way(".")),
}

/** Escapes that can stand directly before a value. */
export const BEFORE = [
  "\\n", "\\x0a", "%0A", "%2F",
  "%5Cn", "%5Ct", "%5Cr", "%5cn", "%255Cn", "%5C%5Cn", "%5Cx0a", "%5Cx2F", "%5Cu000a", "%5C012", "%5C0", "%5C%2F", "%5C/", "%5C", "%1B%5B31m", "%5Cx1b%5B0%3B31m", "%5C033%5B1m",
  "&#47;", "&#x2f;", "%26%2347%3B",
]

/** What ordinary clients send. */
export const ORDINARY = [
  `redirect_to=http%3A%2F%2F${V4}%2Fwp-admin%2F`, `redirect_to=http%3A%2F%2F${HOST}%2Fwp-admin%2F`, `redirect_to=http%3A%2F%2F${V4}%3A8080%2Fwp-admin%2F`, `redirect_to=https%3A%2F%2F${HOST}%3A8443%2F`,
  `redirect_to=http%3A%2F%2F%5B${encodeURIComponent(V6)}%5D%2F`, `redirect_to=http%3A%2F%2F%5B${V6}%5D%3A8080%2F`,
  `data=%7B%22url%22%3A%22http%3A%5C%2F%5C%2F${V4}%5C%2Fa%22%7D`, `data=%7B%22url%22%3A%22http%3A%5C%2F%5C%2F${HOST}%5C%2Fa%22%7D`, `data=%7B%22url%22%3A%22http%3A%5C%2F%5C%2F%5B${encodeURIComponent(V6)}%5D%5C%2F%22%7D`,
]
