import { zh, type T } from "@/lib/i18n"
import { shown } from "@/lib/mask"
import { hasHidden } from "@/lib/printable"
import { LLM_PLUGIN, MAZE_PLUGIN } from "@/lib/protocols"
import type { Command } from "@/lib/types"
import { intError } from "@/lib/validate"

// Bait the Decoy Content page edits, and its checks. They run in the form and again on
// the server. The rules for FTP entries are gideon's own; the size limits are the
// dashboard's, except for the number of entries.

/** An entry of `ftp.files`. Keys the form does not know are kept. */
export interface FtpFile {
  path?: string
  directory?: boolean
  content?: string
  /** The bait template that gives the content, instead of `content` and `size`. */
  bait?: string
  size?: number
  modified?: string
  [key: string]: unknown
}

/**
 * A new response for one rule: a handler or a bait template. `regex`, `was` and `wasBait`
 * are what the browser loaded.
 */
export interface ResponseEdit {
  rule: number | "fallback"
  regex?: string
  was?: string
  wasBait?: string
  handler?: string
  bait?: string
}

export type ContentUpdate = { files: FtpFile[]; base: FtpFile[] } | { responses: ResponseEdit[] }

export const CONTENT_LIMITS = {
  /** gideon refuses a larger tree. */
  entries: 2000,
  /** Leaves room for the command in gideon's default line length of 512. */
  pathBytes: 500,
  contentBytes: 64 * 1024,
  /** All text of one tree. */
  treeBytes: 1024 * 1024,
  /** The size a file claims; gideon generates those bytes and stores none. */
  claimedSize: 2 ** 40,
  handlerBytes: 256 * 1024,
} as const

const encoder = new TextEncoder()
/** In the form, a masked part counts as its mask; the server checks the real text. */
export const byteLength = (v: unknown) => (v === undefined || v === null ? 0 : encoder.encode(shown(String(v))).length)
const isScalar = (v: unknown) => v === undefined || v === null || typeof v !== "object"

function tooLong(v: unknown, max: number, t: T): string | null {
  if (!isScalar(v)) return t("必须是文本")
  return byteLength(v) > max ? t("最多 {n} KiB", { n: max / 1024 }) : null
}

export const handlerError = (v: unknown, t: T = zh) => tooLong(v, CONTENT_LIMITS.handlerBytes, t)

/** Rules answered by one of these plugins do not use their handler. */
export const usesHandler = (c: Command) => c.plugin !== LLM_PLUGIN && c.plugin !== MAZE_PLUGIN

function pathError(path: unknown, directory: boolean, t: T): string | null {
  if (typeof path !== "string" || !path) return t("必填")
  if (path === "/") return directory ? null : t("/ 必须是目录")
  if (!path.startsWith("/") || path.split("/").slice(1).some((s) => s === "" || s === "." || s === "..")) {
    return t("必须是绝对路径，不能包含 .、..、连续或结尾的 /")
  }
  if (hasHidden(path)) return t("不能包含控制字符")
  return byteLength(path) > CONTENT_LIMITS.pathBytes ? t("最多 {n} 字节", { n: CONTENT_LIMITS.pathBytes }) : null
}

/** An RFC 3339 time or a date, as gideon parses it. */
function modifiedError(v: unknown, t: T): string | null {
  if (v === undefined || v === null || v === "") return null
  const m = /^(\d{4}-\d\d-\d\d)(?:T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]([01]\d|2[0-3]):[0-5]\d))?$/.exec(String(v))
  const day = m && new Date(`${m[1]}T00:00:00Z`)
  const ok = day && !Number.isNaN(day.getTime()) && day.toISOString().startsWith(m[1])
  return ok ? null : t("格式应为 2026-03-14 或 2026-03-14T02:10:00Z")
}

export type FtpFileField = "path" | "directory" | "content" | "bait" | "size" | "modified"
export type FtpFileErrors = Partial<Record<FtpFileField, string>>

/** Errors per entry (by index), and one about the tree as a whole. */
export function checkFtpFiles(files: FtpFile[], t: T = zh): { entries: Map<number, FtpFileErrors>; tree: string | null } {
  const entries = new Map<number, FtpFileErrors>()
  const first = new Map<string, FtpFile>()
  for (const f of files) if (typeof f.path === "string" && !first.has(f.path)) first.set(f.path, f)

  let total = 0
  files.forEach((f, i) => {
    const dir = f.directory === true
    const errors: Record<FtpFileField, string | null> = {
      path: pathError(f.path, dir, t),
      directory: f.directory == null || typeof f.directory === "boolean" ? null : t("必须是 true 或 false"),
      content: tooLong(f.content, CONTENT_LIMITS.contentBytes, t),
      bait: f.bait == null || typeof f.bait === "string" ? null : t("必须是文本"),
      size: intError(f.size, t, 0, CONTENT_LIMITS.claimedSize),
      modified: modifiedError(f.modified, t),
    }
    if (dir && byteLength(f.content)) errors.content ??= t("目录不能有内容")
    if (dir && f.size) errors.size ??= t("目录不能有大小")
    if (f.bait && (dir || byteLength(f.content) || f.size)) errors.bait ??= t("诱饵模板不能与目录、内容或大小同时使用")
    if (!errors.path && first.get(f.path!) !== f) errors.path = t("路径重复")
    if (!errors.path) {
      for (let at = f.path!.lastIndexOf("/"); at > 0; at = f.path!.lastIndexOf("/", at - 1)) {
        const parent = f.path!.slice(0, at)
        if (first.has(parent) && first.get(parent)!.directory !== true) {
          errors.path = t("{path} 是文件，不能包含其他条目", { path: parent })
          break
        }
      }
    }
    if (isScalar(f.content)) total += byteLength(f.content)
    const found = Object.entries(errors).filter(([, e]) => e)
    if (found.length) entries.set(i, Object.fromEntries(found) as FtpFileErrors)
  })

  let tree: string | null = null
  if (files.length > CONTENT_LIMITS.entries) tree = t("最多 {n} 个条目", { n: CONTENT_LIMITS.entries })
  else if (total > CONTENT_LIMITS.treeBytes) tree = t("所有文件的内容合计最多 {n} KiB", { n: CONTENT_LIMITS.treeBytes / 1024 })
  return { entries, tree }
}
