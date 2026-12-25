// Events for the thread tests: documentation IPs, made-up services.
import type { GideonEvent } from "@/lib/types"

export const A = "203.0.113.10"
export const B = "198.51.100.20"
export const C = "192.0.2.30"
export const MIN = 60_000
export const SHA = "a".repeat(64)

export const iso = (ms: number) => new Date(ms).toISOString()

export function ev(e: Partial<GideonEvent>): GideonEvent {
  return {
    DateTime: iso(Date.now()), RemoteAddr: "", Protocol: "SSH", Command: "", CommandOutput: "", Status: "Interaction", Msg: "", ID: "", Environ: "",
    User: "", Password: "", Client: "", Headers: "", Cookies: "", UserAgent: "", HostHTTPRequest: "", Body: "", HTTPMethod: "", RequestURI: "",
    Description: "SSH decoy", SourceIp: A, SourcePort: "40000", TLSServerName: "", Handler: "", ...e,
  }
}

let requests = 0
/** An HTTP request: every one has an ID of its own. */
export const http = (e: Partial<GideonEvent>) =>
  ev({ Protocol: "HTTP", Description: "Web decoy", Status: "Stateless", Msg: "HTTP New request", HTTPMethod: "GET", RequestURI: "/", ID: `req-${++requests}`, ...e })

export const canary = (e: Partial<GideonEvent>) =>
  ev({ Msg: "Canary triggered", Status: "Stateless", Canary: { CanaryID: "backup-key", Type: "api_key", Label: "Backup key", Where: "http_header", FirstHit: true, HitCount: 1 }, ...e })

export const analysis = (e: Partial<GideonEvent>, related: string[] = []) =>
  ev({ Msg: "Session analysis", Status: "Stateless", Analysis: { Status: "ok", Summary: "Example summary", Risk: "high", RelatedIDs: related }, ...e })

export const newestFirst = (events: GideonEvent[]) => [...events].sort((a, b) => (a.DateTime < b.DateTime ? 1 : a.DateTime > b.DateTime ? -1 : 0))
