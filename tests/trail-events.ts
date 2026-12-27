// Events of the AI gateway and notebook decoys, of the credential trail and of the MCP tool
// chain, as gideon writes them, with made-up values.
import type { GideonEvent } from "@/lib/types"
import { gate } from "./gate-events"
import { ev, http } from "./thread-events"

/** gideon keeps what was typed into a page as the form that was sent. */
export const form = (fields: Record<string, string>) => new URLSearchParams(fields).toString()
const post = (Handler: string, RequestURI: string, fields: Record<string, string>, e: Partial<GideonEvent>) =>
  http({ Handler, HTTPMethod: "POST", RequestURI, Body: form(fields), ...e })

export const gatewayLogin = (username: string, password: string, e: Partial<GideonEvent> = {}) =>
  post("ai-gateway-login-attempt", "/login", { username, password }, { Description: "AI gateway decoy", Stage: "credential", ...e } as Partial<GideonEvent>)
export const notebookLogin = (password: string, e: Partial<GideonEvent> = {}) =>
  post("notebook-login-attempt", "/login", { password }, { Description: "Notebook decoy", Stage: "credential", ...e } as Partial<GideonEvent>)
export const notebookCommand = (command: string, e: Partial<GideonEvent> = {}) =>
  post("notebook-command", "/terminals/1", { command }, { Description: "Notebook decoy", Stage: "command", ...e } as Partial<GideonEvent>)
/** A model call that was refused: gideon keeps its path, its method and the addresses, and nothing else of it. */
export const refused = (e: Partial<GideonEvent> = {}) =>
  http({
    Handler: "ai-gateway-refused", HTTPMethod: "POST", RequestURI: "/v1/chat/completions", Description: "AI gateway decoy", Severity: "medium", Stage: "enumeration",
    Metadata: { refused: "authentication", declared_length: "1834" }, ...e,
  } as Partial<GideonEvent>)

/** A step of the trail: beside the event with the same ID, after it, and without what the request sent. */
export const trail = (Trail: unknown, of: Partial<GideonEvent>) => {
  const { ID, SessionID, DateTime, SourceIp, RemoteAddr, Protocol = "HTTP", Description } = of
  return ev({ ID, SessionID, DateTime, SourceIp, RemoteAddr: RemoteAddr ?? "", Protocol, Description, Msg: "Credential trail", Status: "Stateless", Trail } as Partial<GideonEvent>)
}

/** A call of a tool on an MCP decoy; one on a web decoy has the method and path of its request too. */
export const toolCall = (Command: string, CommandOutput: string, e: Partial<GideonEvent> = {}) =>
  http({ Msg: "New MCP tool invocation", Protocol: "MCP", Description: "MCP decoy", HTTPMethod: "", RequestURI: "", Command, CommandOutput, ...e })
/** A step of the tool chain: before its call, with the same fields but for what was sent and answered. */
export const chain = (Gate: Record<string, unknown>, of: GideonEvent): GideonEvent =>
  ({ ...of, Msg: "MCP tool chain", Command: "", CommandOutput: "", Gate: { Action: "tool_chain", ...Gate } })
export { gate }
