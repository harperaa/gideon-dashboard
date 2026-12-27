// What an MCP client says about itself, and that it listed the tools. gideon logs both as
// events of their own: on a web decoy in the place of the web request (see isMcpOnWeb in
// ./protocols), on an MCP decoy next to its tool calls.
// Every name gideon uses for it is in this file.
//
// All of it is free text from the visitor. It is only shown and searched, and changes no
// count, stage, score or driver: anyone can send any name.
import type { Translate } from "@/lib/gate"
import { clipText } from "@/lib/mask-ref"
import type { GideonEvent } from "@/lib/types"

const CLIENT_MSG = "New MCP client"
const LIST_MSG = "MCP tools listed"

export const MCP_LABELS: Record<string, string> = {
  [CLIENT_MSG]: "新的 MCP 客户端",
  [LIST_MSG]: "已列出 MCP 工具",
}

export interface McpClient {
  /** The `Msg` of the event, a key of MCP_LABELS. */
  what: string
  /** These three as the visitor sent them; "" when it sent none. */
  name: string
  version: string
  protocol: string
  toolsListed: boolean
}

/** gideon cuts them to 128 bytes and less; this only bounds what a malformed event can show. */
const MAX_TEXT = 200

type McpEvent = Pick<GideonEvent, "Msg" | "MCP">

/** `MCP` of one of the two events: known fields only, each checked. Null for every other event. */
export function mcpOf(e: McpEvent): McpClient | null {
  if ((e.Msg !== CLIENT_MSG && e.Msg !== LIST_MSG) || typeof e.MCP !== "object" || e.MCP === null || Array.isArray(e.MCP)) return null
  const v = e.MCP as Record<string, unknown>
  return {
    what: e.Msg,
    name: clipText(v.ClientName, MAX_TEXT),
    version: clipText(v.ClientVersion, MAX_TEXT),
    protocol: clipText(v.ProtocolVersion, MAX_TEXT),
    toolsListed: v.ToolsListed === true,
  }
}

/** One line for tables, feeds and the replay; without `t`, in gideon's own words. */
export function mcpSummary(m: McpClient, t?: Translate): string {
  const what = t ? t(MCP_LABELS[m.what]) : m.what
  const who = m.what === CLIENT_MSG ? [m.name, m.version].filter(Boolean).join(" ") : ""
  return who ? `${what}: ${who}` : what
}

/** Text for the global search. */
export function mcpText(e: McpEvent): string[] {
  const m = mcpOf(e)
  return m ? [m.name, m.version, m.protocol].filter(Boolean) : []
}
