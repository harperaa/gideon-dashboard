// Types mirror gideon's internal/parser/configurations_parser.go and
// internal/tracer/tracer.go so the YAML we write is read back unchanged.

export const PROTOCOLS = ["http", "ssh", "tcp", "mcp", "telnet"] as const
export type Protocol = (typeof PROTOCOLS)[number]

/** The core sections the dashboard edits through its form. */
export interface CoreSections {
  logging: {
    debug: boolean
    debugReportCaller: boolean
    logDisableTimestamp: boolean
    logsPath?: string
  }
  tracings: {
    "rabbit-mq": { enabled: boolean; uri: string }
  }
  prometheus: { enabled: boolean; path: string; port: string }
}

/**
 * Core configuration. Any other keys found in the YAML (other core sections,
 * other tracings, other top-level keys) are carried through unchanged on save.
 */
export type CoreConfig = Record<string, unknown> & {
  core: CoreSections & Record<string, unknown>
}

export interface PluginConfig {
  llmProvider?: string
  llmModel?: string
  openAISecretKey?: string
  host?: string
  prompt?: string
  inputValidationEnabled?: boolean
  inputValidationPrompt?: string
  outputValidationEnabled?: boolean
  outputValidationPrompt?: string
  rateLimitEnabled?: boolean
  rateLimitRequests?: number
  rateLimitWindowSeconds?: number
}

export interface Command {
  regex?: string
  methods?: string[]
  handler?: string
  headers?: string[]
  statusCode?: number
  plugin?: string
  name?: string
  closeAfter?: boolean
  // Advanced fields (framing, patches, ...) are kept as-is.
  [key: string]: unknown
}

export interface ToolParam {
  name: string
  description?: string
}

export interface Tool {
  name: string
  description?: string
  params?: ToolParam[]
  handler?: string
  annotations?: {
    title?: string
    readOnlyHint?: boolean
    destructiveHint?: boolean
    idempotentHint?: boolean
    openWorldHint?: boolean
  }
}

export interface ServiceConfig {
  apiVersion?: string
  protocol: Protocol | string
  address: string
  description?: string
  commands?: Command[]
  tools?: Tool[]
  fallbackCommand?: Command
  serverVersion?: string
  serverName?: string
  deadlineTimeoutSeconds?: number
  passwordRegex?: string
  banner?: string
  plugin?: PluginConfig
  tlsCertPath?: string
  tlsKeyPath?: string
  maxHistory?: number
  trustedProxies?: string[]
  [key: string]: unknown
}

export interface ServiceFile {
  file: string // file name without the .disabled suffix
  enabled: boolean
  config: ServiceConfig | null
  error?: string
}

export interface GideonEvent {
  DateTime: string
  RemoteAddr: string
  Protocol: string
  Command: string
  CommandOutput: string
  Status: string
  Msg: string
  ID: string
  Environ: string
  User: string
  Password: string
  Client: string
  Headers: string
  HeadersMap?: Record<string, string[]> | null
  Cookies: string
  UserAgent: string
  HostHTTPRequest: string
  Body: string
  HTTPMethod: string
  RequestURI: string
  Description: string
  SourceIp: string
  SourcePort: string
  TLSServerName: string
  Handler: string
  Metadata?: Record<string, string>
}

export interface Counted {
  key: string
  count: number
}

export interface Stats {
  source: "log" | "demo"
  logFile: string
  range: string
  totals: {
    events: number
    uniqueIps: number
    sessions: number
    credentials: number
    commands: number
  }
  timeline: Array<Record<string, number | string>>
  protocols: Counted[]
  topIps: Counted[]
  topUsers: Counted[]
  topPasswords: Counted[]
  topCommands: Counted[]
  topUris: Counted[]
  topUserAgents: Counted[]
  services: Counted[]
}
