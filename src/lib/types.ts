// Types mirror gideon's internal/parser/configurations_parser.go and
// internal/tracer/tracer.go so the YAML we write is read back unchanged.
import type { Estimates } from "@/lib/threads/types"

export const PROTOCOLS = ["http", "ssh", "tcp", "mcp", "telnet", "ftp"] as const
export type Protocol = (typeof PROTOCOLS)[number]

/** What the browser is told about a secret in a YAML file: never its value. */
export type SecretStatus = { set: false } | { set: true; source: "literal" } | { set: true; source: "env"; var: string }

/** The core sections the dashboard edits through its form. */
export interface CoreSections {
  logging: {
    debug: boolean
    debugReportCaller: boolean
    logDisableTimestamp: boolean
    logsPath?: string
  }
  tracings: {
    /** `uri` is a secret: a string on the server, its status in the browser. */
    "rabbit-mq": { enabled: boolean; uri: string | SecretStatus }
    /** This and the optional sections below are described by CORE_FORM (lib/core-fields). */
    liveEvents?: Record<string, unknown>
  }
  prometheus: { enabled: boolean; path: string; port: string }
  artifacts?: Record<string, unknown>
  analyst?: Record<string, unknown>
  enrichment?: Record<string, unknown>
  detonation?: Record<string, unknown>
  "gideon-cloud"?: Record<string, unknown>
  "mcp-deploy"?: Record<string, unknown>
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
  /** A secret: a string on the server, its status in the browser. */
  openAISecretKey?: string | SecretStatus
  /** Hidden like a secret when the URL carries credentials. */
  host?: string | SecretStatus
  prompt?: string
  inputValidationEnabled?: boolean
  inputValidationPrompt?: string
  outputValidationEnabled?: boolean
  outputValidationPrompt?: string
  rateLimitEnabled?: boolean
  rateLimitRequests?: number
  rateLimitWindowSeconds?: number
  /** Across all clients of the service, in addition to the per-client limit. */
  globalRateLimitEnabled?: boolean
  globalRateLimitRequests?: number
  globalRateLimitWindowSeconds?: number
}

export interface Command {
  regex?: string
  methods?: string[]
  handler?: string
  /** HTTP: the bait template that gives the response body, instead of `handler` and `plugin`. */
  bait?: string
  headers?: string[]
  statusCode?: number
  plugin?: string
  name?: string
  /** low, medium or high; copied to the events the rule matches. */
  severity?: string
  closeAfter?: boolean
  // Advanced fields (framing, patches, ...) are kept as-is.
  [key: string]: unknown
}

/** The `ftp` section of an FTP service. Keys the form does not know are kept. */
export interface FtpConfig {
  anonymous?: boolean
  userRegex?: string
  passivePorts?: string
  passiveAddress?: string
  idleTimeoutSeconds?: number
  dataTimeoutSeconds?: number
  maxCommandLength?: number
  maxCommandsPerSession?: number
  maxLoginAttempts?: number
  maxSessions?: number
  maxSessionsPerIp?: number
  maxDataConnections?: number
  maxTransfersPerSession?: number
  maxDownloadBytes?: number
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
  ftp?: FtpConfig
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
  /**
   * The session of the event, in newer logs; the client can influence it (a cookie or
   * header). Unchecked: read it with sessionIdOf (lib/threads/types).
   */
  SessionID?: unknown
  /** What gideon took the event for, in newer logs. Unchecked: read it with loggedStage (lib/threads/stages). */
  Stage?: unknown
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
  Severity?: string
  /** The command as received, when it differs from `Command`. */
  CommandRaw?: string
  /** A captured file. Unchecked JSON: read it with artifactOf (lib/artifacts). */
  Artifact?: unknown
  /** Download URLs found in the command. Unchecked, attacker-controlled: read with artifactUrls. */
  ArtifactURLs?: unknown
  /** Analyst output. Unchecked JSON: read it with analysisOf (lib/analysis). */
  Analysis?: unknown
  /** Static analysis of Artifact, on its analysis event. Unchecked JSON: read it with staticOf (lib/static-analysis). */
  Static?: unknown
  /** What is known about SourceIp. Unchecked JSON: read it with enrichmentOf (lib/analysis). */
  Enrichment?: unknown
  /** The canary a client used. Unchecked JSON: read it with canaryOf (lib/canary). */
  Canary?: unknown
  /** A step of the reasoning gate. Unchecked JSON: read it with gateOf (lib/gate). */
  Gate?: unknown
  /** A step of the credential trail. Unchecked JSON: read it with trailOf (lib/trail). */
  Trail?: unknown
  /** What an MCP client said about itself. Unchecked JSON: read it with mcpOf (lib/mcp). */
  MCP?: unknown
  /** How a decoy with a language model came to its reply. Unchecked: read it with replySourceOf (lib/reply-source). */
  ReplySource?: unknown
  /** Sandbox report about Artifact. Unchecked JSON, shown as it is. */
  Detonation?: unknown
  /** Rules that matched the sandbox run, and the highest severity of them. Unchecked: read both with alertsOf (lib/analysis). */
  Alerts?: unknown
  MaxSeverity?: unknown
  /**
   * Derived by the dashboard, never in the log: the protocol kind, e.g. "SSH" or
   * "SSH-LLM" when the event's service is backed by the LLM plugin.
   */
  Kind?: string
}

export interface Counted {
  key: string
  count: number
  /** Optional display label (e.g. a country name for a country code). */
  label?: string
}

/** Optional IP enrichment from DASHBOARD_GEO_FILE. */
export interface GeoInfo {
  country: string
  countryName: string
  city: string
  lat?: number
  lon?: number
  asn: string
  org: string
}

export interface MapPoint {
  ip: string
  lat: number
  lon: number
  count: number
  country: string
  countryName: string
  city: string
}

export interface CredentialCount {
  user: string
  password: string
  count: number
}

export type TotalsKey = "events" | "uniqueIps" | "sessions" | "credentials" | "commands"

/** Overview extras computed from the log file; absent with the Loki source. */
export interface StatsExtra {
  /** Time (ms) of the oldest loaded event, whatever the range or search. Nothing is known about the time before it. Null without events. */
  dataFrom: number | null
  /** Whether loaded events reach back to the start of the selected range. */
  rangeLoaded: boolean
  /** Of the equally long period before the range. Null unless all of it is loaded. */
  prevTotals: Record<TotalsKey, number> | null
  /** One value per timeline bucket, for KPI sparklines. */
  spark: Record<TotalsKey, number[]>
  statuses: Counted[]
  countries: Counted[]
  /** Every country with events (not just the top 10), for the map's shading. */
  countryCounts?: Counted[]
  asns: Counted[]
  mapPoints: MapPoint[]
  credentials: CredentialCount[]
  /** Hourly event counts for the last 7 days, oldest first, starting at `hourlyStart` (ms). */
  hourly: number[]
  hourlyStart: number
  geo: Record<string, GeoInfo>
  /** Totals for LLM-backed services only (SSH-LLM, …), the part of each KPI they answered. */
  llmTotals?: Record<TotalsKey, number>
  /** Per service (by description). */
  serviceActivity: ({ key: string; kind: string } & ServiceActivity)[]
}

/** Events, distinct IPs, last hit and per-bucket counts of one service. */
export interface ServiceActivity {
  count: number
  ips: number
  lastSeen: string
  spark: number[]
}
/** `unknown`: so many values at the start of `spark` are from before the loaded events. */
export type ServiceFileActivity = ServiceActivity & { unknown: number }

/** `driver` and `sophistication`: absent with Loki. */
export interface IpSession extends Partial<Estimates> {
  id: string
  protocol: string
  service: string
  user: string
  start: string
  end: string
  events: number
  commands: number
  /** Conversation turns over the whole session (inputs + responses); absent when none. */
  turns?: number
}

export interface IpProfile {
  ip: string
  geo: GeoInfo | null
  total: number
  firstSeen: string | null
  lastSeen: string | null
  truncated: boolean
  protocols: Counted[]
  services: Counted[]
  /** Service description → protocol kind (SSH, SSH-LLM, …). */
  serviceKinds: Record<string, string>
  credentials: CredentialCount[]
  commands: Counted[]
  uris: Counted[]
  userAgents: Counted[]
  clients: Counted[]
  sessions: IpSession[]
  /** Daily event counts across the profile window, oldest first. */
  daily: { t: number; count: number }[]
  recent: GideonEvent[]
  /** Newest events with a captured file. */
  artifacts?: GideonEvent[]
}

export interface SessionDetail extends Partial<Estimates> {
  id: string
  ip: string
  geo: GeoInfo | null
  protocol: string
  service: string
  user: string
  password: string
  client: string
  start: string
  end: string
  /** Oldest first. */
  events: GideonEvent[]
  /** Separate requests put together by the dashboard: their own IDs all differ. */
  inferred?: boolean
  /** The logged SessionID they share; without one they were put together by time. */
  sessionId?: string
  /** Of an inferred session: a logged one is found by its ID. */
  analyses?: GideonEvent[]
  /** Steps of the reasoning gate, the tool chain and the credential trail, oldest first; not among `events` (see lib/gate, lib/trail). */
  gates?: GideonEvent[]
}

export interface Stats {
  source: "log" | "demo"
  logFile: string
  range: string
  /** A geo file (DASHBOARD_GEO_FILE) with at least one entry is loaded. */
  geoLoaded?: boolean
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
  /** Reads of bait files per bait template. */
  baitReads: Counted[]
  extra?: StatsExtra
}
