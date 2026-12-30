// The reviewed batch as a STIX 2.1 bundle, for the owner to pass on. Like a pulse, it says nothing
// of where it comes from: random IDs, no author, the same texts for everyone, and days for times.
// Format: https://docs.oasis-open.org/cti/stix/v2.1/os/stix-v2.1-os.html
import { randomUUID } from "node:crypto"
import net from "node:net"
import { SHARE_TEXT, type ShareRow, type Tlp } from "@/lib/share"

/** The markings that STIX defines, with the IDs it gives them. */
export const MARKINGS: Record<Tlp, string> = {
  white: "marking-definition--613f2e26-407d-48c7-9eca-b8e91df99dc9",
  green: "marking-definition--34098fce-860f-48ae-8e50-ebd3cc5e41da",
  amber: "marking-definition--f88d31f6-486f-44da-b317-01333bde0b82",
  red: "marking-definition--5e57c739-391a-4eb3-b6be-7d15ca92d5ed",
}

/** The values have nothing in them to escape: `pass` let only an address or a hash through. */
export const patternOf = (value: string) =>
  net.isIPv4(value) ? `[ipv4-addr:value = '${value}']` : net.isIPv6(value) ? `[ipv6-addr:value = '${value}']` : `[file:hashes.'SHA-256' = '${value}']`

/** Null when a single value may not go out: `pass` is the check of ../otx/client, as it is now. */
export function stixBundle(rows: Omit<ShareRow, "to">[], tlp: Tlp, day: string, pass: (value: string) => string | null): object | null {
  if (!rows.length || rows.some(({ type, value }) => pass(value) !== value || (type === "ip") !== (net.isIP(value) > 0))) return null
  const midnight = (d: string) => `${d}T00:00:00.000Z`
  return {
    type: "bundle",
    id: `bundle--${randomUUID()}`,
    objects: [
      {
        type: "marking-definition", spec_version: "2.1", id: MARKINGS[tlp], created: "2017-01-20T00:00:00.000Z", definition_type: "tlp", name: `TLP:${tlp.toUpperCase()}`, definition: { tlp },
      },
      ...rows.map(({ type, value, until }) => ({
        type: "indicator",
        spec_version: "2.1",
        id: `indicator--${randomUUID()}`,
        created: midnight(day),
        modified: midnight(day),
        name: SHARE_TEXT[type],
        description: SHARE_TEXT.description,
        indicator_types: ["malicious-activity"],
        pattern: patternOf(value),
        pattern_type: "stix",
        valid_from: midnight(day),
        ...(until && { valid_until: midnight(until) }),
        object_marking_refs: [MARKINGS[tlp]],
      })),
    ],
  }
}
