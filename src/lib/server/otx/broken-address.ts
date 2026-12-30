import { isIpOrRange } from "@/lib/purge/core"

/**
 * Whether an entry of the masking list is meant as an IP address and isn't one: 203.0.113.999,
 * 203.0.113, 203.O.113.9 with a letter. It passes for a host name or a text then, and the address
 * that was meant isn't masked. A real host name ends in a word, so it is never taken for one.
 */
export function looksBroken(entry: string): boolean {
  const v = entry.normalize("NFKC").trim()
  if (!v || isIpOrRange(v)) return false
  const [address] = v.split("/")
  // Three numbers or more, or with one of them left out.
  if (/^[\d.]+$/.test(address)) return address.split(".").length >= 3
  // Pairs are a time, a hardware address or a fingerprint.
  if (/^[\da-f:.%]+$/i.test(address) && address.split(":").length >= 3) return !/^[\da-f]{2}(?::[\da-f]{2})+$/i.test(address)
  const parts = address.split(".")
  const digits = address.replace(/\D/g, "").length
  return (
    parts.length === 4 && digits > address.replace(/[^\p{L}]/gu, "").length &&
    // A letter that looks like a number can be all there is, but for the last part: 192.0.2.io is a name.
    parts.every((p, i) => p.length <= 7 && (/\d/.test(p) || (i < 3 ? /^[oil]{1,3}$/i : /^[oil]$/i).test(p)))
  )
}
