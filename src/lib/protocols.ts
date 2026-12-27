import type { ChartConfig } from "@/components/ui/chart"
import type { GideonEvent, ServiceConfig } from "@/lib/types"

/** Base protocols in their fixed categorical order. */
export const BASE_PROTOCOLS = ["HTTP", "SSH", "TCP", "MCP", "TELNET", "FTP"] as const

/** Suffix that marks a service answered by the LLM plugin: SSH → SSH-LLM. */
export const LLM_SUFFIX = "-LLM"
export const LLM_PLUGIN = "LLMHoneypot"
/** HTTP only: an endless directory listing. */
export const MAZE_PLUGIN = "MazeHoneypot"

/**
 * Every protocol "kind" the dashboard charts, each base followed by its LLM variant
 * (HTTP, HTTP-LLM, SSH, SSH-LLM, …). Order is fixed so colours never move.
 */
export const PROTOCOL_KINDS: string[] = BASE_PROTOCOLS.flatMap((p) => [p, p + LLM_SUFFIX])

const BASE_SLOT: Record<string, number> = { HTTP: 1, SSH: 2, TCP: 3, MCP: 4, TELNET: 5, FTP: 8 }
// Written out in full so the CSS build sees each variable as used (it drops unreferenced ones).
const LLM_COLOR: Record<string, string> = {
  HTTP: "var(--chart-llm-http)",
  SSH: "var(--chart-llm-ssh)",
  TCP: "var(--chart-llm-tcp)",
  MCP: "var(--chart-llm-mcp)",
  TELNET: "var(--chart-llm-telnet)",
  // Mixed from FTP's own slot: the foreground is dark in the light theme and light in the dark one.
  FTP: "color-mix(in oklab, var(--chart-8) 60%, var(--foreground))",
}

// Fixed kind → colour mapping: colour follows the protocol, never its rank. LLM variants
// use a related but clearly darker (light theme) / lighter (dark theme) step of the base hue.
export const PROTOCOL_CHART: ChartConfig = Object.fromEntries(
  PROTOCOL_KINDS.map((k) => {
    const llm = k.endsWith(LLM_SUFFIX)
    const base = llm ? k.slice(0, -LLM_SUFFIX.length) : k
    const color = llm ? LLM_COLOR[base] : `var(--chart-${BASE_SLOT[base]})`
    return [k, { label: k, color }]
  }),
)

export const isLlmKind = (kind: string) => String(kind ?? "").toUpperCase().endsWith(LLM_SUFFIX)

/** Protocol kind of an event: the server sets `Kind` (e.g. SSH-LLM); raw events fall back to Protocol. */
export function kindOf(e: Pick<GideonEvent, "Protocol" | "Kind">) {
  const kind: unknown = e.Kind || e.Protocol
  return typeof kind === "string" ? kind.toUpperCase() : ""
}

/**
 * An MCP message to a web decoy. gideon logs it in the place of its "HTTP New request", with
 * protocol MCP and the method and path of the request; events of an MCP decoy have neither.
 */
export const isMcpOnWeb = (e: Pick<GideonEvent, "Protocol" | "HTTPMethod" | "RequestURI">) => e.Protocol === "MCP" && !!e.HTTPMethod && !!e.RequestURI
/** A request to a web decoy, whatever it is logged as: it counts as a request, and its `Command` is nothing anyone typed. */
export const isWebRequest = (e: Pick<GideonEvent, "Protocol" | "HTTPMethod" | "RequestURI">) => e.Protocol === "HTTP" || isMcpOnWeb(e)

/** Kind of the service an event is about: kindOf, but a web decoy stays one when it gets an MCP message. */
export const serviceKindOf = (e: Pick<GideonEvent, "Protocol" | "Kind" | "HTTPMethod" | "RequestURI">) => (isMcpOnWeb(e) ? kindOf(e).replace(/^MCP/, "HTTP") : kindOf(e))

/** True when a service answers (some) input through the LLM plugin. */
export function serviceUsesLlm(c: ServiceConfig | null | undefined) {
  if (!c) return false
  return !!(c.commands?.some((x) => x.plugin === LLM_PLUGIN) || c.fallbackCommand?.plugin === LLM_PLUGIN || c.plugin?.llmProvider)
}

/** Protocol kind of a configured service: its protocol, plus -LLM when the LLM plugin backs it. */
export function serviceKind(c: ServiceConfig | null | undefined) {
  const base = String(c?.protocol ?? "").toUpperCase()
  return base && serviceUsesLlm(c) ? base + LLM_SUFFIX : base
}

/** Kinds come from (attacker-written) log events: only known keys map to a colour. */
export function protocolColor(p: string) {
  const key = String(p ?? "").toUpperCase()
  return Object.hasOwn(PROTOCOL_CHART, key) ? (PROTOCOL_CHART[key].color ?? "var(--muted-foreground)") : "var(--muted-foreground)"
}
