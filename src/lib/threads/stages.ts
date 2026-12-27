// How far an attacker got: the stages of a thread, and the rules that recognise them.
//
// Every rule is in RULES, one row each: what it looks at (`scope`), the stage it shows and
// a description for the UI. To recognise something new, add a row. Rules are plain tests
// on logged fields, so the same log always gives the same stages.
//
//   event     one event on its own
//   session   the events of a session so far (SessionFacts)
//   attacker  all sessions of one source IP (AttackerFacts)
//
// Newer logs can name the stage of an event (`Stage`). One of the values in LOGGED_STAGES
// then replaces the event rules for that event; anything else is ignored. Session and
// attacker rules still apply: they are about several events together.
//
// gideon's log has no HTTP status codes, so a sweep for missing pages can't be told by its
// 404s: it is recognised by many different paths in a short time instead.
//
// Log text is attacker-controlled and can be long: patterns have no nested repetition, and
// only the first MAX_TEXT characters of a field are looked at.
import { analysisOf, isAnnotation } from "@/lib/analysis"
import { artifactOf, artifactUrls } from "@/lib/artifacts"
import { baitTemplateOf } from "@/lib/bait/types"
import { canaryOf } from "@/lib/canary"
import { isCredential } from "@/lib/event-facts"
import { isMcpOnWeb } from "@/lib/protocols"
import type { GideonEvent } from "@/lib/types"

/** In order. "verdict" is what the analyst said, not a step of the attacker's. */
export const STAGES = ["connect", "scan", "enumerate", "credentials", "execute", "download", "upload", "canary", "verdict"] as const
export type Stage = (typeof STAGES)[number]

export const STAGE_LABELS: Record<Stage, string> = {
  connect: "连接",
  scan: "扫描探测",
  enumerate: "信息枚举",
  credentials: "凭据尝试",
  execute: "命令执行",
  download: "读取文件",
  upload: "上传文件",
  canary: "触发诱饵令牌",
  verdict: "分析结论",
}

/** The stages an attacker can reach, for "furthest stage" and its filter. */
export const ATTACK_STAGES = STAGES.slice(0, -1) as readonly Stage[]

export const isStage = (v: unknown): v is Stage => typeof v === "string" && (STAGES as readonly string[]).includes(v)

/** Sets of stages are bit masks: bit i is STAGES[i]. */
export const stageBit = (s: Stage) => 1 << STAGES.indexOf(s)
export const stagesIn = (mask: number): Stage[] => STAGES.filter((_, i) => mask & (1 << i))
const VERDICT = stageBit("verdict")

/** Position in STAGES of the furthest stage reached (0 = connected only). */
export const stageRank = (mask: number) => Math.max(0, 31 - Math.clz32(mask & ~VERDICT))
export const furthestStage = (mask: number): Stage => STAGES[stageRank(mask)]

// ---- Limits used by the rules ----

/** This many different paths within the window is a sweep. */
export const SWEEP_PATHS = 10
export const SWEEP_WINDOW = 60_000
/** This many different paths in one session is path enumeration. */
export const ENUM_PATHS = 5
/** This many services within the window is a scan. */
export const SCAN_SERVICES = 3
export const SCAN_WINDOW = 5 * 60_000

const MAX_TEXT = 4096
const MAX_SEGMENTS = 64

// ---- Reading events ----

const text = (v: unknown) => (typeof v === "string" ? v.slice(0, MAX_TEXT) : "")
/** The protocol of the decoy: HTTP also for an MCP message that a web decoy got. */
export const baseProtocol = (e: Pick<GideonEvent, "Protocol" | "HTTPMethod" | "RequestURI">) => (typeof e.Protocol !== "string" ? "" : isMcpOnWeb(e) ? "HTTP" : e.Protocol.toUpperCase())
const isShell = (e: GideonEvent) => {
  const p = baseProtocol(e)
  return p === "SSH" || p === "TELNET"
}

const RECON = new Set(
  ("uname whoami id ls ll dir ps top htop netstat ss lsof ifconfig ip arp route hostname hostnamectl w who last lastlog uptime nproc lscpu lsblk lsusb lspci lsmod " +
    "free df du mount env printenv set history pwd arch dmesg dpkg rpm which whereis type find locate stat file groups getent getconf date ver systeminfo tasklist ipconfig").split(" "),
)
/** Filters and moves that say nothing on their own. */
const NEUTRAL = new Set("cd grep egrep fgrep awk sed wc sort uniq cut tr xargs echo printf export exit logout true sleep clear".split(" "))
const READERS = new Set(["cat", "less", "more", "head", "tail", "strings", "base64", "xxd", "tac", "nl"])
/** Tools that only list or describe with these subcommands. */
const LISTING: Record<string, RegExp> = {
  crontab: /^-l$/,
  docker: /^(ps|images|info|version|inspect)$/,
  kubectl: /^(get|describe|version|cluster-info)$/,
  aws: /^(sts|configure)$/,
  systemctl: /^(status|list-units)$/,
  service: /^--status-all$/,
}
const SECRET_FILE = /\/etc\/(g?shadow|sudoers)|\.ssh\/|id_(rsa|dsa|ecdsa|ed25519)|\.aws\/|\.kube\/|\.env\b|wp-config|\.git-credentials|\.pgpass|\.my\.cnf|\.netrc|_history\b|passwords?\.(txt|csv|xlsx?)/i
const PREFIX = /^(sudo|nohup|time|command|exec|busybox)$/

type Part = "recon" | "read" | "run" | null

/** What one command of a shell line does; null when it says nothing. */
function classifyPart(part: string): Part {
  const words = part.replace(/^[\s(]+/, "").split(/\s+/)
  let i = 0
  const name = () => (words[i] ?? "").replace(/^.*\//, "").toLowerCase()
  while (i < words.length - 1 && PREFIX.test(name())) i++
  const cmd = name()
  if (!cmd) return null
  // Writes to a file, except to /dev/null and between streams ("2>&1").
  if (part.replace(/\d?>{1,2} ?\/dev\/null/g, "").includes(">")) return "run"
  if (READERS.has(cmd)) return SECRET_FILE.test(part) ? "read" : words.slice(i + 1).some((w) => w && !/^[-\d]/.test(w)) ? "recon" : null
  if (cmd === "history" && words[i + 1] === "-c") return "run"
  if (RECON.has(cmd)) return "recon"
  if (NEUTRAL.has(cmd)) return null
  if (Object.hasOwn(LISTING, cmd) && LISTING[cmd].test(words[i + 1] ?? "")) return "recon"
  return "run"
}

// Several rules look at the same command in a row.
let lastLine = ""
let lastParts: ReadonlySet<Part> = new Set()

/** What the commands of a shell line do. */
export function shellParts(command: string): ReadonlySet<Part> {
  if (command === lastLine) return lastParts
  const out = new Set<Part>()
  // "2>&1" joins streams and "&>" writes a file; neither "&" ends a command.
  const line = text(command).replace(/\d?>&\d/g, " ").replaceAll("&>", ">")
  for (const part of line.split(/[;|&\n]+/, MAX_SEGMENTS)) {
    const kind = classifyPart(part)
    if (kind) out.add(kind)
  }
  lastLine = command
  return (lastParts = out)
}

const shellDoes = (e: GideonEvent, kind: Exclude<Part, null>) => isShell(e) && !!e.Command && shellParts(e.Command).has(kind)

const ftpVerb = (e: GideonEvent) => (baseProtocol(e) === "FTP" ? (/^\s*([a-z]{3,4})\b/i.exec(text(e.Command))?.[1].toUpperCase() ?? "") : "")
const FTP_LIST = new Set(["LIST", "NLST", "MLSD", "MLST", "CWD", "CDUP", "SIZE", "MDTM", "STAT"])
const FTP_CHANGE = new Set(["DELE", "RMD", "MKD", "RNFR", "RNTO", "SITE"])
const FTP_UPLOAD = new Set(["STOR", "APPE", "STOU"])

const isHttp = (e: GideonEvent) => baseProtocol(e) === "HTTP"
const DISCOVERY_PATH =
  /(^|\/)\.(env|git|svn|hg|aws|ssh|kube|docker|vscode|ds_store|ht)|wp-(login|admin|json|config|content|includes)|xmlrpc\.php|phpmyadmin|\/pma\b|phpinfo|\/info\.php|server-status|actuator|solr\/|jmx-console|manager\/html|administrator|\/admin\b|cgi-bin|hnap1|boaform|goform|\/v2\/_catalog|\/api\/v1\/pods|[?&]author=\d|\.(sql|bak|old|swp)\b/i
const INJECTION =
  /\b(wget|curl|busybox|chmod)(\s|\+|%20)|eval-stdin|invokefunction|allow_url_include|\$\{jndi:|\/bin\/(ba)?sh\b|union(\s|\+|%20)+select|<\?php|\b(system|passthru|shell_exec)\(/i
const LOGIN_FORM = /(^|[&?{,"'\s])(pwd|pass|passwd|password)["']?\s*[=:]/i
const SCANNER = /zgrab|masscan|nmap|nuclei|nikto|sqlmap|gobuster|dirbuster|feroxbuster|\bffuf|wpscan|scan(bot|ner)|censys|shodan/i

const isTcp = (e: GideonEvent) => baseProtocol(e) === "TCP" && !!e.Command
/** Another protocol's handshake or raw bytes, rather than something typed. */
const NOT_TEXT = /[\u0000-\u0008\u000e-\u001f\ufffd]|^(GET|HEAD|OPTIONS) \S* HTTP\//
const TCP_QUESTION = /^\s*(info|help|\?|status|version|users|stats|ping|show|describe|select\s+@@|select\s+version)\b|^\s*(\?|select\s+@@)/i

/** gideon logs "New MCP tool invocation", on a web decoy as well. */
const isMcpCall = (e: GideonEvent) => (baseProtocol(e) === "MCP" || isMcpOnWeb(e)) && /tool (call|invocation)/i.test(text(e.Msg))

/** A file read from a decoy, as opposed to a command that names one. */
export const isDownload = (e: GideonEvent) => !isAnnotation(e) && (ftpVerb(e) === "RETR" || e.Handler === "sensitive-download" || baitTemplateOf(e) !== "")
export const isUpload = (e: GideonEvent) => artifactOf(e) !== null || (!isAnnotation(e) && artifactUrls(e).length > 0)

/** The values of `Stage` gideon logs, and the stage each one is here. */
export const LOGGED_STAGES: ReadonlyMap<unknown, Stage> = new Map<unknown, Stage>([
  ["connect", "connect"], ["scan", "scan"], ["enumeration", "enumerate"], ["credential", "credentials"],
  ["command", "execute"], ["download", "download"], ["upload", "upload"], ["canary", "canary"],
])
/** The stage gideon logged for the event, if it is a known one. */
export const loggedStage = (e: Pick<GideonEvent, "Stage">): Stage | undefined => LOGGED_STAGES.get(e.Stage)

// ---- The rules ----

/** Counted while the events of a session are read, oldest first. */
export interface SessionFacts {
  protocol: string
  /** Events of the client itself. */
  events: number
  /** Events with input: a command, or a captured file. */
  inputs: number
  /** Different HTTP paths, counted up to ENUM_PATHS. */
  paths: number
  /** Most different HTTP paths within SWEEP_WINDOW, counted up to SWEEP_PATHS. */
  burst: number
}
export interface AttackerFacts {
  /** Different services connected to within SCAN_WINDOW. */
  services: number
  /** Different HTTP paths requested within SWEEP_WINDOW in short sessions of their own. */
  paths: number
}

interface RuleBase {
  id: string
  stage: Stage
  /** What it recognises (an i18n key). */
  about: string
}
export type EventRule = RuleBase & { scope: "event"; test: (e: GideonEvent) => boolean }
export type SessionRule = RuleBase & { scope: "session"; test: (f: SessionFacts) => boolean }
export type AttackerRule = RuleBase & { scope: "attacker"; test: (f: AttackerFacts) => boolean }
export type Rule = EventRule | SessionRule | AttackerRule

/** One rule per logged stage. On an event with one of them, no other event rule is tried. */
const LOGGED_RULES = [...LOGGED_STAGES].map(([value, stage]): EventRule => (
  { id: `logged-${value}`, stage, scope: "event", about: "日志中注明了此阶段", test: (e) => e.Stage === value }
))

export const RULES: readonly Rule[] = [
  ...LOGGED_RULES,

  { id: "first-event", stage: "connect", scope: "session", about: "会话的第一个事件", test: () => true },

  { id: "many-services", stage: "scan", scope: "attacker", about: "5 分钟内连接 3 个或更多服务", test: (f) => f.services >= SCAN_SERVICES },
  { id: "path-sweep", stage: "scan", scope: "session", about: "1 分钟内请求 10 个或更多不同路径", test: (f) => f.burst >= SWEEP_PATHS },
  // A client that keeps no cookie gets a new session ID with every connection.
  { id: "path-sweep-sessions", stage: "scan", scope: "attacker", about: "1 分钟内在多个短会话中请求 10 个或更多不同路径", test: (f) => f.paths >= SWEEP_PATHS },
  { id: "banner-only", stage: "scan", scope: "session", about: "TCP 连接没有发送任何内容", test: (f) => f.protocol === "TCP" && f.events > 0 && f.inputs === 0 },
  { id: "wrong-protocol", stage: "scan", scope: "event", about: "向 TCP 服务发送二进制数据或其他协议的握手", test: (e) => isTcp(e) && NOT_TEXT.test(text(e.Command)) },
  { id: "scanner-client", stage: "scan", scope: "event", about: "客户端标识为已知扫描工具", test: (e) => SCANNER.test(text(e.UserAgent)) || SCANNER.test(text(e.Client)) },
  { id: "ftp-bounce", stage: "scan", scope: "event", about: "要求 FTP 服务器连接其他地址", test: (e) => baseProtocol(e) === "FTP" && !!e.Metadata?.ftp_requested_address },

  { id: "recon-command", stage: "enumerate", scope: "event", about: "侦察命令，如 uname、whoami、id、ls、ps、netstat、cat /etc/passwd", test: (e) => shellDoes(e, "recon") },
  { id: "tcp-question", stage: "enumerate", scope: "event", about: "向 TCP 服务查询版本、状态或列表", test: (e) => isTcp(e) && !NOT_TEXT.test(text(e.Command)) && TCP_QUESTION.test(text(e.Command)) },
  { id: "ftp-list", stage: "enumerate", scope: "event", about: "列出或浏览 FTP 目录", test: (e) => FTP_LIST.has(ftpVerb(e)) },
  { id: "discovery-path", stage: "enumerate", scope: "event", about: "请求常见的管理页面、配置或备份路径", test: (e) => isHttp(e) && DISCOVERY_PATH.test(text(e.RequestURI)) },
  { id: "many-paths", stage: "enumerate", scope: "session", about: "一个会话中请求 5 个或更多不同路径", test: (f) => f.paths >= ENUM_PATHS },
  { id: "mcp-list", stage: "enumerate", scope: "event", about: "MCP 初始化或列出工具", test: (e) => baseProtocol(e) === "MCP" && !isMcpCall(e) },

  { id: "login", stage: "credentials", scope: "event", about: "尝试用户名或密码", test: isCredential },
  { id: "login-form", stage: "credentials", scope: "event", about: "提交含密码的 HTTP 表单", test: (e) => isHttp(e) && e.HTTPMethod === "POST" && LOGIN_FORM.test(text(e.Body)) },

  { id: "shell-command", stage: "execute", scope: "event", about: "侦察以外的 shell 命令", test: (e) => shellDoes(e, "run") },
  { id: "tcp-command", stage: "execute", scope: "event", about: "向 TCP 服务发送其他命令", test: (e) => isTcp(e) && !NOT_TEXT.test(text(e.Command)) && !TCP_QUESTION.test(text(e.Command)) },
  { id: "ftp-change", stage: "execute", scope: "event", about: "更改 FTP 文件或目录", test: (e) => FTP_CHANGE.has(ftpVerb(e)) },
  { id: "http-injection", stage: "execute", scope: "event", about: "HTTP 请求中含命令或代码注入", test: (e) => isHttp(e) && (INJECTION.test(text(e.RequestURI)) || INJECTION.test(text(e.Body))) },
  { id: "mcp-call", stage: "execute", scope: "event", about: "调用 MCP 工具", test: isMcpCall },

  { id: "file-read", stage: "download", scope: "event", about: "下载 FTP 文件，或读取诱饵或敏感文件", test: isDownload },
  { id: "secret-read", stage: "download", scope: "event", about: "用命令读取密钥、密码或配置文件", test: (e) => shellDoes(e, "read") },

  { id: "file-captured", stage: "upload", scope: "event", about: "捕获到文件，或命令中有下载地址", test: isUpload },
  { id: "ftp-upload", stage: "upload", scope: "event", about: "向 FTP 服务器上传文件", test: (e) => FTP_UPLOAD.has(ftpVerb(e)) },

  { id: "canary-used", stage: "canary", scope: "event", about: "使用了诱饵令牌", test: (e) => canaryOf(e) !== null },
  { id: "analysed", stage: "verdict", scope: "event", about: "分析员分析了会话或其中的文件", test: (e) => isAnnotation(e) && analysisOf(e) !== null },
]

const byScope = <S extends Rule["scope"]>(scope: S) => RULES.filter((r): r is Extract<Rule, { scope: S }> => r.scope === scope)
const EVENT_RULES = byScope("event").filter((r) => !LOGGED_RULES.includes(r))
/** The two rules for what gideon adds; its other fields, `Stage` too, repeat the event it is about. */
const ADDED_RULES = EVENT_RULES.filter((r) => r.stage === "canary" || r.stage === "verdict")
export const SESSION_RULES = byScope("session")
export const ATTACKER_RULES = byScope("attacker")

/** The rules to try on an event. */
const rulesFor = (e: GideonEvent) => (isAnnotation(e) ? ADDED_RULES : loggedStage(e) ? LOGGED_RULES : EVENT_RULES)

/** The event rules that match, in stage order. */
export const eventRules = (e: GideonEvent): EventRule[] => rulesFor(e).filter((r) => r.test(e))

/** The stages one event shows on its own, as a mask. */
export function classifyEvent(e: GideonEvent): number {
  let mask = 0
  for (const r of rulesFor(e)) if (!(mask & stageBit(r.stage)) && r.test(e)) mask |= stageBit(r.stage)
  return mask
}

export const sessionStages = (f: SessionFacts) => SESSION_RULES.reduce((mask, r) => (r.test(f) ? mask | stageBit(r.stage) : mask), 0)
