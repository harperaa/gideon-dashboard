import { getSetting } from "@/lib/core-fields"
import { listenPorts } from "@/lib/decoys/plan"
import { isSecretStatus, secretStatus } from "@/lib/secrets"
import type { ServiceFile } from "@/lib/types"

// What gideon listens on, derived from its configuration only: nothing here connects
// to, resolves or scans anything. Input is the redacted configuration, and the result
// says at most whether a token exists.

// ---- Bind addresses ----

export type BindKind = "all" | "loopback" | "specific" | "socket" | "unknown"
export interface Bind {
  kind: BindKind
  /** As configured, without brackets; "" for ":port". */
  host: string
  port: number | null
}

/** One spelling per IP address; host names stay as they are, in lower case. */
function canonicalHost(host: string): string {
  const h = host.toLowerCase()
  if (!h.includes(":")) return h
  const bare = h.replace(/%.*$/, "")
  if (!URL.canParse(`http://[${bare}]/`)) return h
  const ip = new URL(`http://[${bare}]/`).hostname.slice(1, -1)
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(ip)
  if (!mapped) return ip
  return mapped
    .slice(1)
    .flatMap((x) => [parseInt(x, 16) >> 8, parseInt(x, 16) & 255])
    .join(".")
}

const isIp = (host: string) => host.includes(":") || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)

function hostKind(host: string): BindKind {
  const h = canonicalHost(host)
  if (h === "" || h === "0.0.0.0" || h === "::") return "all"
  return h === "localhost" || h === "::1" || /^127(\.\d{1,3}){3}$/.test(h) ? "loopback" : "specific"
}

export function parseBind(address: unknown): Bind {
  const text = typeof address === "string" ? address.trim() : ""
  const m = /^(?:\[([^\][\s]+)\]|([^:\][\s/]*)):(\d{1,5})$/.exec(text)
  const port = m ? Number(m[3]) : 0
  if (m && port >= 1 && port <= 65535) {
    const host = m[1] ?? m[2]
    return { kind: hostKind(host), host, port }
  }
  return { kind: text.startsWith("/") ? "socket" : "unknown", host: "", port: null }
}

/** Like gideon: a wildcard host, or a host name, overlaps every host on the same port. */
function hostsOverlap(a: Bind, b: Bind): boolean {
  if (a.kind === "all" || b.kind === "all") return true
  const [x, y] = [canonicalHost(a.host), canonicalHost(b.host)]
  return !isIp(x) || !isIp(y) || x === y
}

// ---- Listeners ----

/** Whether a token exists. "unknown": the env file that may hold it can't be read. */
export type TokenState = "set" | "unset" | "unknown"

export type ExposureProblem =
  /** An enabled control-plane listener that other hosts may reach. */
  | "exposed"
  /** The same, but its address can't be read. */
  | "unreadable"
  /** An enabled control-plane listener without a token. */
  | "noToken"

export interface Listener {
  id: string
  /** Decoys face attackers on purpose; everything else is for the operator. */
  plane: "decoy" | "operator"
  /** A UI text for core listeners; a service's own description otherwise. */
  name: string
  builtin: boolean
  /** The setting or file it comes from. */
  source: string
  protocol: string
  address: string
  bind: Bind
  /** FTP data ports, opened next to the control port. */
  passivePorts?: string
  enabled: boolean
  /** Undefined when this listener has no token setting. */
  token?: TokenState
  problems: ExposureProblem[]
  /** Other enabled listeners on the same port. */
  collisions: { port: string; name: string }[]
  /** Variables in gideon's env file that replace the address or enabled state shown. */
  overrides: string[]
  error?: string
}

interface CoreListener {
  name: string
  source: string
  /** All of them have to be true. */
  enabled: string[]
  address: string
  fallback: string
  token?: { path: string; env: string }
  overrides: string[]
}

/** Every core listener of gideon's configuration reference, with its defaults. */
export const CORE_LISTENERS: CoreListener[] = [
  {
    name: "实时事件流",
    source: "tracings.liveEvents",
    enabled: ["tracings.liveEvents.enabled"],
    address: "tracings.liveEvents.listenAddress",
    fallback: "127.0.0.1:2113",
    token: { path: "tracings.liveEvents.bearerToken", env: "GIDEON_LIVE_EVENTS_TOKEN" },
    overrides: ["GIDEON_LIVE_EVENTS_ENABLED", "GIDEON_LIVE_EVENTS_LISTEN_ADDRESS"],
  },
  {
    name: "分析员问答",
    source: "analyst.chat",
    enabled: ["analyst.enabled", "analyst.chat.enabled"],
    address: "analyst.chat.listenAddress",
    fallback: "127.0.0.1:2114",
    token: { path: "analyst.chat.bearerToken", env: "GIDEON_ANALYST_TOKEN" },
    overrides: ["GIDEON_ANALYST_ENABLED", "GIDEON_ANALYST_CHAT_ENABLED", "GIDEON_ANALYST_CHAT_LISTEN_ADDRESS"],
  },
  {
    name: "引爆 API",
    source: "detonation.api",
    enabled: ["detonation.enabled", "detonation.api.enabled"],
    address: "detonation.api.listenAddress",
    fallback: "127.0.0.1:2115",
    token: { path: "detonation.api.bearerToken", env: "GIDEON_DETONATION_TOKEN" },
    overrides: ["GIDEON_DETONATION_ENABLED", "GIDEON_DETONATION_API_ENABLED", "GIDEON_DETONATION_API_LISTEN_ADDRESS"],
  },
  {
    name: "样本上传 API",
    source: "artifacts.upload",
    enabled: ["artifacts.enabled", "artifacts.upload.enabled"],
    address: "artifacts.upload.listenAddress",
    fallback: "127.0.0.1:2116",
    token: { path: "artifacts.upload.bearerToken", env: "GIDEON_UPLOAD_TOKEN" },
    overrides: ["GIDEON_ARTIFACTS_ENABLED", "GIDEON_UPLOAD_ENABLED", "GIDEON_UPLOAD_LISTEN_ADDRESS"],
  },
  {
    name: "诱饵令牌 API",
    source: "canaries.api",
    enabled: ["canaries.enabled", "canaries.api.enabled"],
    address: "canaries.api.listenAddress",
    fallback: "127.0.0.1:2117",
    token: { path: "canaries.api.bearerToken", env: "GIDEON_CANARY_TOKEN" },
    overrides: ["GIDEON_CANARIES_ENABLED", "GIDEON_CANARY_API_ENABLED", "GIDEON_CANARY_LISTEN_ADDRESS"],
  },
  {
    name: "Prometheus",
    source: "prometheus",
    enabled: ["prometheus.enabled"],
    address: "prometheus.port",
    fallback: ":2112",
    overrides: ["GIDEON_PROMETHEUS_ENABLED", "GIDEON_PROMETHEUS_PORT"],
  },
]

/** The MCP tool that opens new listeners: a service declaring it belongs to the operator. */
const DEPLOY_TOOL = "gideon:deploy"
const DEPLOY_TOKEN = { path: "mcp-deploy.auth-token", env: "GIDEON_MCP_DEPLOY_AUTH_TOKEN" }
/** Replaces all service files. */
export const SERVICES_OVERRIDE = "GIDEON_SERVICES_CONFIG"

/** The variables looked up in gideon's env file, for existence only. */
export const EXPOSURE_ENV: string[] = [
  SERVICES_OVERRIDE,
  DEPLOY_TOKEN.env,
  ...CORE_LISTENERS.flatMap((l) => [...l.overrides, ...(l.token ? [l.token.env] : [])]),
]

export type EnvKeys = Record<string, boolean> | null

function tokenState(core: unknown, token: { path: string; env: string }, env: EnvKeys): TokenState {
  const value = getSetting(core, token.path)
  const status = isSecretStatus(value) ? value : secretStatus(value)
  if (status.set && status.source === "literal") return "set"
  // Another variable than the one gideon reads: nothing is known about it.
  if (status.set && status.var !== token.env) return "unknown"
  return env ? (env[token.env] ? "set" : "unset") : "unknown"
}

function operatorProblems(l: Pick<Listener, "enabled" | "bind" | "token">): ExposureProblem[] {
  if (!l.enabled) return []
  const { kind } = l.bind
  return [
    ...(kind === "all" || kind === "specific" ? (["exposed"] as const) : []),
    ...(kind === "unknown" ? (["unreadable"] as const) : []),
    ...(l.token === "unset" ? (["noToken"] as const) : []),
  ]
}

function addCollisions(listeners: Listener[]) {
  const active = listeners
    .filter((l) => l.enabled && l.bind.port !== null)
    .map((l) => ({ l, ports: listenPorts({ address: `:${l.bind.port}`, ftp: { passivePorts: l.passivePorts } }) }))
  active.forEach((a, i) => {
    for (const b of active.slice(i + 1)) {
      if (!hostsOverlap(a.l.bind, b.l.bind)) continue
      for (const [from, to] of a.ports) {
        for (const [from2, to2] of b.ports) {
          const [lo, hi] = [Math.max(from, from2), Math.min(to, to2)]
          if (lo > hi) continue
          const port = lo === hi ? String(lo) : `${lo}-${hi}`
          a.l.collisions.push({ port, name: b.l.source })
          b.l.collisions.push({ port, name: a.l.source })
        }
      }
    }
  })
}

/** Every configured listener. `core` and `services` must be redacted already. */
export function buildExposure(core: unknown, services: ServiceFile[], env: EnvKeys): Listener[] {
  const builtin = CORE_LISTENERS.map((c): Listener => {
    const value = getSetting(core, c.address)
    const address = value === undefined || value === null || value === "" ? c.fallback : typeof value === "string" ? value.trim() : ""
    const base = {
      enabled: c.enabled.every((p) => getSetting(core, p) === true),
      bind: parseBind(address),
      ...(c.token ? { token: tokenState(core, c.token, env) } : {}),
    }
    return {
      ...base,
      id: `core:${c.source}`,
      plane: "operator",
      name: c.name,
      builtin: true,
      source: `core.${c.source}`,
      protocol: "http",
      address,
      problems: operatorProblems(base),
      collisions: [],
      overrides: c.overrides.filter((k) => env?.[k]),
    }
  })
  const decoys = services.map((s): Listener => {
    const protocol = typeof s.config?.protocol === "string" ? s.config.protocol.trim().toLowerCase() : ""
    const address = typeof s.config?.address === "string" ? s.config.address.trim() : ""
    const tools: unknown = s.config?.tools
    const operator = protocol === "mcp" && Array.isArray(tools) && tools.some((t) => typeof t?.name === "string" && t.name.trim() === DEPLOY_TOOL)
    // gideon can't start a file it can't parse.
    const base = {
      enabled: s.enabled && !!s.config,
      bind: parseBind(address),
      ...(operator ? { token: tokenState(core, DEPLOY_TOKEN, env) } : {}),
    }
    const passive = protocol === "ftp" ? s.config?.ftp?.passivePorts : undefined
    return {
      ...base,
      id: `service:${s.file}`,
      plane: operator ? "operator" : "decoy",
      name: typeof s.config?.description === "string" ? s.config.description : "",
      builtin: false,
      source: s.file,
      protocol,
      address,
      ...(passive ? { passivePorts: String(passive) } : {}),
      problems: operator ? operatorProblems(base) : [],
      collisions: [],
      overrides: env?.[SERVICES_OVERRIDE] ? [SERVICES_OVERRIDE] : [],
      ...(s.error ? { error: s.error } : {}),
    }
  })
  const all = [...builtin, ...decoys]
  addCollisions(all)
  return all
}

export interface ExposureResponse {
  listeners: Listener[]
  /** Free text set on the server; null when unset. */
  publicLabel: string | null
}

/** The operator's label as one short line of plain text. */
export function cleanLabel(raw: string | undefined): string | null {
  return (raw ?? "").replace(/[\p{C}\s]+/gu, " ").trim().slice(0, 100) || null
}
