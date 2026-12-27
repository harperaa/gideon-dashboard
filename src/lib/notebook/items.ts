// Notebook items made from what the pages show, and where an item leads back to.
import { isSha256 } from "@/lib/analyst"
import { artifactOf } from "@/lib/artifacts"
import { eventSummary } from "@/lib/event-sort"
import { eventsHref } from "@/lib/filters"
import { kindOf } from "@/lib/protocols"
import { threadHref, threadSearchHref } from "@/lib/threads/types"
import type { GideonEvent } from "@/lib/types"
import { credentialValue, eventValue, normalizeValue, parseCredential, parseEventValue, type Item, type ItemInput, type ItemType, type Snapshot } from "./types"

/** Where and when a value was seen. */
export const seenIn = (e: GideonEvent): Snapshot => ({ time: e.DateTime, ip: e.SourceIp, protocol: kindOf(e), service: e.Description })

export function eventItem(e: GideonEvent): ItemInput {
  const sha256 = artifactOf(e)?.sha256
  return { type: "event", value: eventValue(e), snapshot: { ...seenIn(e), title: eventSummary(e) || e.Msg, ...(sha256 && isSha256(sha256) ? { sha256 } : {}) } }
}

export interface SessionLike {
  id: string
  ip: string
  /** Protocol kind. */
  protocol: string
  service: string
  user?: string
  /** ISO 8601 or epoch ms. */
  start: string | number
}
export const sessionItem = (s: SessionLike): ItemInput => ({
  type: "session", value: s.id,
  snapshot: { time: typeof s.start === "number" ? new Date(s.start).toISOString() : s.start, ip: s.ip, protocol: s.protocol, service: s.service, title: [s.ip, s.user, s.service].filter(Boolean).join(" · ") },
})

/** Any other value, with the event it was seen in, if there is one. */
export const valueItem = (type: ItemType, value: string, snapshot?: Snapshot): ItemInput => ({ type, value, ...(snapshot ? { snapshot } : {}) })
export const credentialItem = (user: string, password: string, snapshot?: Snapshot) => valueItem("credential", credentialValue(user, password), snapshot)

/** A canary, or prompt bait with what the client did with it. */
export const canaryItem = (c: { id: string; type: string; label: string; action?: string }, snapshot?: Snapshot) =>
  valueItem("canary", c.id, { ...snapshot, title: c.label, canaryType: c.type, ...(c.action ? { canaryAction: c.action } : {}) })

/** Endings that make a dotted word a file rather than a domain, though some are also top-level domains. */
const FILE_NAME = /\.(?:apk|arm\d?|bat|bin|cgi|conf|dll|elf|exe|gz|htm|html|jar|js|json|lnk|log|mips|mpsl|php|pl|ps1|py|rar|rb|sh|so|sql|tar|tgz|txt|vbs|x86|xml|zip)$/i

/** The kind of an indicator that came without one, e.g. in an analysis; null when it isn't clear. */
export function guessType(value: string): ItemType | null {
  const v = value.trim()
  for (const type of ["ip", "sha256", "sha1", "md5"] as const) if (normalizeValue(type, v)) return type
  if (/^[a-z][a-z0-9+.-]*:\/\/\S+$/i.test(v)) return "url"
  return !FILE_NAME.test(v) && normalizeValue("domain", v) ? "domain" : null
}

/** The dashboard's own page about an item, or null. Values are encoded, never interpreted. A session opens in the drawer instead. */
export function itemHref({ type, value }: Pick<Item, "type" | "value">): string | null {
  switch (type) {
    case "ip":
      return threadHref(value)
    case "event": {
      const { id, time } = parseEventValue(value)
      const from = Date.parse(time)
      return eventsHref({ session: id, ...(Number.isFinite(from) ? { from, to: from + 1 } : {}), range: "all" })
    }
    case "sha256":
    case "sha1":
    case "md5":
    case "url":
    case "domain":
      return threadSearchHref(value)
    case "command":
      return eventsHref({ command: value, range: "all" })
    case "path":
      return eventsHref({ uri: value, range: "all" })
    case "credential":
      return eventsHref({ ...parseCredential(value), range: "all" })
    case "canary":
    case "client":
      return eventsHref({ q: value, range: "all" })
    case "technique":
      return `/sessions?${new URLSearchParams({ range: "all", technique: value })}`
    case "automation_reason": // no page lists sessions by it
    case "session":
      return null
  }
}
