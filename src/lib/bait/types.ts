import { zh, type T } from "@/lib/i18n"
import type { GideonEvent, ServiceConfig } from "@/lib/types"

// Bait templates: `bait: <name>` on an FTP file or an HTTP response makes gideon fill it
// from a template. Shared by the server and the browser.

/** A built-in template. */
export interface BaitTemplate {
  name: string
  category: string
  /** A typical name of the rendered file. */
  file: string
  description: string
  /** The template itself, not a rendered file. */
  source: string
}

export interface BaitState {
  templates: BaitTemplate[]
  /** Names of the operator's own templates; their content is never read. */
  operator: string[]
  /**
   * The operator's directory: not configured, listed, not readable for the dashboard, or
   * set in gideon's env file, whose values the dashboard does not know.
   */
  directory: "none" | "ok" | "unreadable" | "env"
  /** Whether core.bait.seed has a value, which is private; null when unknown. */
  seed: boolean | null
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)
const isSet = (v: unknown) => v !== undefined && v !== null && v !== ""

/** Every `bait` of a service, with where it is and what gideon would refuse about its use there. */
export function baitRefs(config: ServiceConfig | null, t: T = zh): { at: string; bait: unknown; error: string | null }[] {
  if (!config) return []
  const out: ReturnType<typeof baitRefs> = []
  const isHttp = String(config.protocol).trim().toLowerCase() === "http"
  const add = (at: string, entry: unknown, inFtp: boolean) => {
    if (!isObj(entry) || !isSet(entry.bait)) return
    let error: string | null = null
    if (typeof entry.bait !== "string") error = t("必须是文本")
    else if (inFtp ? entry.directory || isSet(entry.content) || entry.size : !isHttp || isSet(entry.handler) || isSet(entry.plugin)) {
      error = inFtp
        ? t("诱饵模板不能与目录、内容或大小同时使用")
        : isHttp ? t("诱饵模板不能与响应体或插件同时使用") : t("诱饵模板只能用于 HTTP 响应和 FTP 文件")
    }
    out.push({ at, bait: entry.bait, error })
  }
  if (Array.isArray(config.commands)) config.commands.forEach((c, i) => add(`commands #${i + 1}`, c, false))
  add("fallbackCommand", config.fallbackCommand, false)
  if (Array.isArray(config.ftp?.files)) config.ftp.files.forEach((f, i) => add(`ftp.files #${i + 1}`, f, true))
  return out
}

/** The key in an event's `Metadata`. */
export const BAIT_FIELD = "bait_template"

/** The template whose file this event's client read, or "". Unchecked text from the log. */
export function baitTemplateOf(e: GideonEvent): string {
  const v: unknown = isObj(e.Metadata) && Object.hasOwn(e.Metadata, BAIT_FIELD) ? e.Metadata[BAIT_FIELD] : ""
  return typeof v === "string" ? v : ""
}
