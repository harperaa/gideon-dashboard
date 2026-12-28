// The IR notebook: investigations made of indicators, notes and analyst answers, and the
// operator's bookmarks. Shared by the browser and /api/notebook.
//
// Values, snapshots, notes and answers are all untrusted text: they come from attackers, from
// a model that read attacker input, or from a request. They are only ever shown as text.
import { isInferredId, sessionIdOf } from "@/lib/threads/types"
import { isSha256 } from "@/lib/analyst"
import { isTechniqueId } from "@/lib/attack/ids"
import { plainMasks, refShape } from "@/lib/mask-ref"
import type { GideonEvent } from "@/lib/types"
import type { TextMark, TextRange } from "./marks"

// ---- Limits ----

/** Bytes. */
export const MAX_NOTE_BYTES = 10 * 1024
export const MAX_VALUE_BYTES = 4 * 1024
export const MAX_FILE_BYTES = 4 * 1024 * 1024
/** Of one request: a note or a value, with room for JSON escaping. */
export const MAX_REQUEST_BYTES = 80 * 1024
/** Characters. */
export const MAX_TITLE = 120
export const MAX_SUMMARY = 1000
export const MAX_TAG = 32
export const MAX_SNAPSHOT = 300

export const MAX_INVESTIGATIONS = 200
export const MAX_ITEMS = 300
export const MAX_COMMENTS = 100
export const MAX_ENTRIES = 200
export const MAX_REFS = 50
export const MAX_BOOKMARKS = 500
export const MAX_TAGS = 10
/** Items one run asks gideon's analyst about. Each counts against the shared limit. */
export const MAX_ASK_ITEMS = 3

// ---- Items ----

/** In the order an investigation lists them. */
export const ITEM_TYPES = {
  ip: "IP",
  session: "会话",
  event: "事件",
  sha256: "文件（SHA256）",
  sha1: "文件（SHA1）",
  md5: "文件（MD5）",
  url: "网址",
  domain: "域名",
  path: "请求路径",
  command: "命令",
  credential: "凭据",
  canary: "诱饵令牌",
  client: "客户端标识",
  technique: "攻击技术",
  automation_reason: "自动化判断理由",
} as const
export type ItemType = keyof typeof ITEM_TYPES
export const isItemType = (v: unknown): v is ItemType => typeof v === "string" && Object.hasOwn(ITEM_TYPES, v)

/** What was known when the item was added, kept because the log rotates. */
export interface Snapshot {
  /** When it was seen, ISO 8601. */
  time?: string
  ip?: string
  protocol?: string
  service?: string
  title?: string
  /** Of a captured file the event reports. */
  sha256?: string
  /** Of a canary, see CANARY_TYPE_LABELS. */
  canaryType?: string
  /** What the client did with prompt bait, see CANARY_ACTIONS. */
  canaryAction?: string
}

export interface ItemInput {
  type: ItemType
  value: string
  snapshot?: Snapshot
}

const bytes = (s: string) => new TextEncoder().encode(s).length
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?!$)|$)){4}$/

/** IPv6 in its shortest form, so two spellings are one item. */
function normalIp(v: string): string | null {
  if (IPV4.test(v)) return v.split(".").map(Number).join(".")
  if (!/^[0-9a-f:.]+$/i.test(v) || !v.includes(":")) return null
  try {
    return new URL(`http://[${v}]/`).hostname.slice(1, -1)
  } catch {
    return null
  }
}

const HEX = { sha256: 64, sha1: 40, md5: 32 }
const DOMAIN = /^(?=.{1,253}$)(?:[\p{L}\p{N}_](?:[\p{L}\p{N}_-]{0,61}[\p{L}\p{N}_])?\.)+[\p{L}\p{N}-]{2,63}$/u

/**
 * The one spelling of a value that identifies it, or null when it can't be an item of that
 * type. Too long is refused rather than cut: two cut values could become the same.
 */
export function normalizeValue(type: ItemType, raw: string): string | null {
  const v = raw.trim()
  if (!v || bytes(v) > MAX_VALUE_BYTES) return null
  // A mask, as the browser has it, stands for a value that the server checks.
  const masked = refShape(v)
  if (masked && (type === "ip" || type === "domain")) return masked === (type === "ip" ? "ip" : "host") ? v : null
  switch (type) {
    case "ip":
      return normalIp(v)
    case "sha256":
    case "sha1":
    case "md5":
      return v.length === HEX[type] && /^[0-9a-f]+$/i.test(v) ? v.toLowerCase() : null
    case "domain": {
      const d = v.toLowerCase().replace(/\.$/, "")
      return DOMAIN.test(d) && !IPV4.test(d) ? d : null
    }
    case "url": {
      // Attackers write URLs no parser accepts, so only the parts without case are touched.
      const m = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)([\s\S]*)$/i.exec(v)
      if (!m) return v
      const at = m[2].lastIndexOf("@") + 1
      return m[1].toLowerCase() + m[2].slice(0, at) + m[2].slice(at).toLowerCase() + m[3]
    }
    case "technique": {
      const id = v.toUpperCase()
      return isTechniqueId(id) ? id : null
    }
    // A code such as regular_timing from gideon's Automation.Reasons. Not a fixed list: a newer
    // gideon can have more. A reason in words is not a code.
    case "automation_reason":
      return /^[a-z][a-z0-9_]{0,63}$/.test(v) ? v : null
    case "canary":
      return plainMasks(v).length <= 200 ? v : null
    case "session":
      return v.length <= 256 ? v : null
    case "event":
      return v.length <= 300 && v.lastIndexOf("@") >= 0 ? v : null
    case "credential":
      return parseCredential(v) ? v : null
    case "path":
    case "command":
    case "client":
      return v
  }
}

export const itemKey = (type: ItemType, normalized: string) => `${type}:${normalized}`
/** The key of a value as found, or null when it can't be added. */
export function keyOf(type: ItemType, raw: string): string | null {
  const v = normalizeValue(type, raw)
  return v === null ? null : itemKey(type, v)
}

/** A pair can hold any character, so it is kept as JSON. */
export const credentialValue = (user: string, password: string) => JSON.stringify([user, password])
export function parseCredential(v: string): { user: string; password: string } | null {
  try {
    const p: unknown = JSON.parse(v)
    return Array.isArray(p) && p.length === 2 && typeof p[0] === "string" && typeof p[1] === "string" && (p[0] || p[1]) ? { user: p[0], password: p[1] } : null
  } catch {
    return null
  }
}

/** An event has no ID of its own: gideon's `ID` is its session's (its request's, for HTTP). */
export const eventValue = (e: Pick<GideonEvent, "ID" | "DateTime">) => `${e.ID ?? ""}@${e.DateTime}`
export function parseEventValue(v: string): { id: string; time: string } {
  const at = v.lastIndexOf("@")
  return { id: v.slice(0, at), time: v.slice(at + 1) }
}

/** The text an item shows. */
export function itemLabel(type: ItemType, value: string, snapshot: Snapshot = {}): string {
  if (type === "credential") {
    const c = parseCredential(value)
    return c ? `${c.user || "—"} / ${c.password || "—"}` : value
  }
  if (type === "event" || type === "session" || type === "canary") return snapshot.title || value
  if (type === "technique" && snapshot.title) return `${value} ${snapshot.title}`
  return value
}

/** The fields of a snapshot that are free text. */
export const SNAPSHOT_TEXTS = ["protocol", "service", "title", "canaryType", "canaryAction"] as const

/**
 * A snapshot with known fields only, each a short string, and a time that is one. `shorten`
 * is what makes them short: the server's cutText, which cuts no value that is masked later.
 */
export function readSnapshot(v: unknown, shorten: (text: string, max: number) => string | null): Snapshot {
  const out: Snapshot = {}
  if (typeof v !== "object" || v === null) return out
  const o = v as Record<string, unknown>
  for (const k of SNAPSHOT_TEXTS) {
    const s = o[k]
    // Its length says whether it was cut, so a saved one keeps a space at its end.
    const text = typeof s !== "string" || !s.trim() ? "" : [...s].length === MAX_SNAPSHOT ? s : s.trim()
    const short = shorten(text, MAX_SNAPSHOT) ?? text
    if (short) out[k] = short
  }
  const ip = typeof o.ip === "string" && normalizeValue("ip", o.ip)
  if (ip) out.ip = ip
  if (typeof o.time === "string" && o.time.length <= 40 && Number.isFinite(Date.parse(o.time))) out.time = o.time
  if (typeof o.sha256 === "string" && isSha256(o.sha256)) out.sha256 = o.sha256
  return out
}

// ---- What gideon can be asked about ----

/** Protocols whose sessions gideon's analyst follows. */
const ANALYSED = new Set(["SSH", "TELNET", "HTTP"])
const followed = (protocol = "") => ANALYSED.has(protocol.toUpperCase().replace(/-LLM$/, ""))

export type AskTarget = { sessionId: string } | { sha256: string }
export const ASK_UNSUPPORTED = {
  type: "gideon 的分析员只接受会话和文件；此项仅作为背景显示，不会发送",
  inferred: "此会话由仪表盘推断，gideon 没有它的 ID；请改为询问其中的一个事件",
  protocol: "gideon 的分析员不跟踪此协议的会话",
  no_id: "此项没有 gideon 能识别的 ID",
} as const
export type AskUnsupported = keyof typeof ASK_UNSUPPORTED

/**
 * The ID gideon knows an item by, or why it has none. gideon marks session and file data as
 * untrusted only when it looks them up itself, so nothing else of an item is ever sent.
 */
export function askTarget({ type, value, snapshot }: Pick<Item, "type" | "value" | "snapshot">): AskTarget | { unsupported: AskUnsupported } {
  if (type === "sha256") return { sha256: value }
  if (type !== "session" && type !== "event") return { unsupported: "type" }
  if (type === "session" && isInferredId(value)) return { unsupported: "inferred" }
  if (snapshot.sha256) return { sha256: snapshot.sha256 }
  if (!followed(snapshot.protocol)) return { unsupported: "protocol" }
  const id = sessionIdOf({ SessionID: type === "event" ? parseEventValue(value).id : value })
  return id ? { sessionId: id } : { unsupported: "no_id" }
}

// ---- The notebook ----

/** Only in answers: the notebook file has no marks, see ./marks. */
interface Marked {
  marks?: TextMark[]
}

export interface Comment {
  id: string
  /** Markdown. */
  body: string
  at: string
  editedAt?: string
}

export interface Item extends Marked {
  key: string
  type: ItemType
  value: string
  snapshot: Snapshot
  addedAt: string
  comments: Comment[]
}

/** One item's part of an analyst run. */
export interface Answer {
  /** The item asked about. */
  key: string
  /** Plain text written by a model that read attacker input. */
  answer?: string
  provider?: string
  model?: string
  clipped?: boolean
  /** Why there is none: an AskErrorCode or an AskUnsupported. */
  error?: string
}

export interface Entry extends Marked {
  id: string
  at: string
  editedAt?: string
  /** Markdown; the operator's question when there are `answers`. */
  body: string
  /** Keys of items of the investigation. */
  refs: string[]
  /** Set for an analyst run: model output, never edited. */
  answers?: Answer[]
}

export type Status = "open" | "closed"

/** Its own marks are those of the summary. */
export interface Investigation extends Marked {
  id: string
  title: string
  status: Status
  summary: string
  createdAt: string
  updatedAt: string
  items: Item[]
  entries: Entry[]
}

/** A bookmarked session or event. */
export interface Bookmark extends Item {
  type: "session" | "event"
  tags: string[]
}
export const canBookmark = (t: ItemType): t is Bookmark["type"] => t === "session" || t === "event"

export interface Notebook {
  version: 1
  investigations: Investigation[]
  bookmarks: Bookmark[]
}

export const isTag = (v: unknown): v is string => typeof v === "string" && [...v].length <= MAX_TAG && /^[\p{L}\p{N}][\p{L}\p{N}\p{M}._:/-]*$/u.test(v)

// ---- /api/notebook ----

export interface InvestigationRow extends Pick<Investigation, "id" | "title" | "status" | "summary" | "createdAt" | "updatedAt"> {
  items: number
  entries: number
}

/** What every page needs for the badges and stars, and the notebook page lists. */
export interface NotebookIndex {
  investigations: InvestigationRow[]
  bookmarks: Bookmark[]
  /** Item key to the positions in `investigations` of those it is in. */
  members: Record<string, number[]>
  /** Damaged notebook files that were set aside. */
  damaged: string[]
  /** The same for the file with the highlights. */
  damagedMarks?: string[]
}

type In = { investigation: string }
/** Where a comment thread hangs: an item of an investigation, or a bookmark without one. */
type Thread = { investigation?: string; key: string }
/** The record a text is in: an item, an entry, or else the summary of the investigation. */
export type RecordRef = { investigation?: string; key?: string; entry?: string }
export type NotebookOp =
  | { op: "create"; title: string; summary?: string }
  | ({ op: "update"; title?: string; summary?: string; status?: Status } & In)
  | ({ op: "delete" } & In)
  /** To an investigation, or to a new one called `title`. */
  | { op: "addItem"; investigation?: string; title?: string; item: ItemInput; note?: string }
  | ({ op: "removeItem"; key: string } & In)
  /** `on`: the part of the item's texts it is about. */
  | ({ op: "addComment"; body: string; on?: TextRange } & Thread)
  | ({ op: "editComment"; comment: string; body: string } & Thread)
  | ({ op: "deleteComment"; comment: string } & Thread)
  /** `on`: a part of a question, an answer (of `entry`) or the summary. Those have no comments of their own, so a note is one. */
  | ({ op: "addEntry"; body: string; refs: string[]; on?: TextRange & { entry?: string } } & In)
  | ({ op: "editEntry"; entry: string; body: string; refs: string[] } & In)
  | ({ op: "deleteEntry"; entry: string } & In)
  | { op: "bookmark"; item: ItemInput }
  /** Refused when it has comments or highlights, unless forced. */
  | { op: "unbookmark"; key: string; force?: boolean }
  | { op: "tag"; key: string; tags: string[] }
  /** A highlight takes in those it overlaps. */
  | ({ op: "highlight"; color: number } & TextRange & RecordRef)
  | ({ op: "recolor"; mark: string; color: number } & RecordRef)
  | ({ op: "unhighlight"; mark: string } & RecordRef)

export const NOTEBOOK_ERRORS = {
  invalid: "请求无效",
  moved: "这段文字刚刚更新过，请重新选择",
  unplaced: "评论已保存，但未能保存它所针对的文字，请查看服务端日志",
  marks_unreadable: "无法读取或保存高亮文件，请查看服务端日志",
  marks_full: "高亮和针对文字的评论已达到上限",
  not_found: "笔记本中没有此项，可能已被删除",
  closed: "此调查已关闭，请先重新打开",
  exists: "此项已在该调查中",
  has_comments: "此书签有评论或高亮，请在笔记本中删除它",
  too_large: "内容过长，或笔记本已达到上限",
  unreadable: "无法读取或保存笔记本文件，请查看服务端日志",
} as const
export type NotebookErrorCode = keyof typeof NOTEBOOK_ERRORS
