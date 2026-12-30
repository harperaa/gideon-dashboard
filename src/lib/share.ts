// What the browser and the server tell each other about sharing indicators (lib/server/share).
// The browser names rows and items by number, never by value.
import type { OpenctiProblem, OpenctiResult, SharingBlock } from "@/lib/opencti"
import type { OtxProblem } from "@/lib/otx"

export type ShareService = "otx" | "opencti"
/** Each is an object of its own at OpenCTI, made with several requests. */
export const MAX_OPENCTI_SHARE = 50

export const INDICATOR_TYPES = { ip: "IP", sha256: "SHA-256" } as const
export type IndicatorType = keyof typeof INDICATOR_TYPES

export const TLPS = ["white", "green", "amber", "red"] as const
export type Tlp = (typeof TLPS)[number]
/** What everyone may see. Amber and red are for a limited group, so they never go out in public. */
export const PUBLIC_TLPS: readonly Tlp[] = ["white", "green"]
export const isTlp = (v: unknown): v is Tlp => TLPS.includes(v as Tlp)

export const NAME_LENGTH = { min: 5, max: 64 } as const
/** An IP address changes hands, so it is given for this long only. */
export const IP_DAYS = 30
/** The first evidence has to be this old. */
export const MIN_AGE_HOURS = 48

/** The texts that go out. They are the same everywhere and say nothing of where they come from. */
export const SHARE_TEXT = {
  name: "Hostile activity indicators",
  description: "IP addresses that ran commands or left files on systems without permission, and SHA-256 hashes of such files.",
  ip: "Source of hostile activity",
  sha256: "File left by a hostile source",
} as const

/** Why something with evidence is left out, in the order they are checked. */
export const LEFT_OUT = {
  listed: "在遮盖列表中、不是公网地址，或与自己的活动有关",
  scanner: "已知的研究扫描器",
  common: "来自 100 个以上地址的文件",
  incomplete: "文件不完整或为空",
  recent: "首次证据不足 48 小时",
  old: "最近 30 天内没有证据",
  shared: "已经共享",
  removed: "共享后又被移除",
  flagged: "OTX 标为误报或在白名单中",
  unchecked: "过去 24 小时内没有有效的 OTX 查询结果",
  unasked: "过去 24 小时内没有有效的 OpenCTI 查询结果",
} as const
export type LeftOut = keyof typeof LEFT_OUT

export interface ShareRow {
  type: IndicatorType
  value: string
  /** The day (UTC) it stops counting; IP addresses only. */
  until?: string
  /** The services it can still be shared to. */
  to: ShareService[]
}

/** Whether something can be shared to OpenCTI, and why not. */
export type OpenctiOffer =
  | { state: "none" }
  | { state: "ready"; canDelete: boolean }
  | { state: "blocked"; problems: OpenctiProblem[]; blocks: SharingBlock[]; paused: OpenctiResult | null; damaged: boolean }

/** POST { action: "preview" } */
export interface SharePreview {
  /** Nothing is offered while there is one. They are OpenCTI's own when `checkedBy` is "opencti". */
  problems: (OtxProblem | OpenctiProblem)[]
  /**
   * The service that was asked about each row in the last day. That is OTX when its key is set, for
   * both services. Without a key it is OpenCTI, and OTX's false positives and whitelist aren't known.
   */
  checkedBy: ShareService
  /** Sharing to OTX needs an API key that OTX takes. */
  key: "set" | "none" | "refused"
  opencti: OpenctiOffer
  /** There is no log that says what happened. */
  noLog: boolean
  token: string
  expiresAt: number
  rows: ShareRow[]
  /** Could be shared as well, but more than one share can have. */
  more: number
  left: Partial<Record<LeftOut, number>>
  /** Addresses and hashes that are being looked up at `checkedBy`. */
  lookups: number
}

/** Why sharing to OpenCTI ended before the last item. What was shared until then is. */
export const OPENCTI_STOPS = {
  down: "OpenCTI 没有响应",
  unsure: "OpenCTI 没有给出明确的回答。请在「已共享到 OpenCTI」中查找，不会自动重试",
  changed: "遮盖列表、日志或服务器在此期间发生了变化。请重新预览",
  forbidden: "令牌缺少创建指标的权限",
  marking: "OpenCTI 没有确认 TLP:AMBER 标记，而且该条目尚未移除。请在「已共享到 OpenCTI」中重试移除",
  time: "时间已用完",
} as const
export type OpenctiStop = keyof typeof OPENCTI_STOPS
/** What came of sharing to OpenCTI, in numbers of items. */
export interface OpenctiShared {
  shared: number
  /** OpenCTI had them already. They were left as they are. */
  existed: number
  /** OpenCTI didn't take them, or not with TLP:AMBER. */
  failed: number
  /** There was no clear answer. */
  unknown: number
  /** They weren't tried. */
  left: number
  /** Shared, but OpenCTI doesn't say that they expire on the day they were given. */
  undated: number
  stopped?: OpenctiStop
}
/** POST { action: "confirm" }: the result of each service that it was for, or why nothing was shared there. */
export interface ShareResult {
  result?: "shared" | "unknown"
  error?: string
  opencti?: OpenctiShared
  openctiError?: string
}

/** What is chosen in the preview. */
export interface ShareChoice {
  name: string
  tlp: Tlp
  public: boolean
}

/** "unknown": OTX gave no clear answer, so there may be a pulse or not. */
export type ShareState = "sending" | "unknown" | "shared" | "removing" | "removed"
export interface SharedItem {
  /** Its number in the pulse. */
  n: number
  type: IndicatorType
  value: string
  until?: string
  state: "shared" | "expired" | "removing" | "removed"
  /** It is on the masking list by now, or it is a file that an address on it left. */
  listed?: true
}
export interface SharedPulse {
  id: string
  service: "otx"
  name: string
  public: boolean
  tlp: Tlp
  at: number
  state: ShareState
  /** Its page at OTX. */
  page?: string
  items: SharedItem[]
  /** Removed here by a purge; `pending` of them still have to be removed at OTX. */
  purged: number
  pending: number
  /** The key that was set the last time isn't known to be one of the account it was shared with. */
  otherKey?: true
  /** Its name was purged, so the whole pulse has to go once it is found. */
  whole?: true
  /** Something in it was purged, and OTX hasn't said yet that it isn't there: the record can't be deleted. */
  held?: true
  /** And it never can say so, for the marks to find the pulse by are missing: the record can be deleted after a warning. */
  stuck?: true
}

/**
 * "unknown": the request got no clear answer. "removing": OpenCTI still has to be asked, or didn't
 * answer. "trash": it was deleted, and is still in the server's trash. "kept": somebody else created
 * it too or has used it, so it stays there. "unseen": OpenCTI doesn't show it to the token's user, and
 * it isn't known that we had it deleted: it can be hidden from this user, or somebody else deleted it.
 */
export const OPENCTI_STATES = ["sending", "unknown", "shared", "expired", "removing", "removed", "trash", "kept", "unseen"] as const
export type OpenctiState = (typeof OPENCTI_STATES)[number]
export interface OpenctiItem {
  n: number
  type: IndicatorType
  value: string
  /** When it expires, as OpenCTI said. */
  until?: string
  state: OpenctiState
  /** OpenCTI's ID of it, for a link. */
  ref?: string
  /** As in SharedItem. */
  listed?: true
}
export interface OpenctiShareView {
  id: string
  at: number
  items: OpenctiItem[]
  /** Removed here by a purge. OpenCTI still has to remove `pending` of them, and `unclear` may be there or not. */
  purged: number
  pending: number
  unclear: number
  /** Of those that were purged here, what stays in the server's trash, and what is "kept" or "unseen". */
  trash: number
  kept: number
  /** The server or the token's user isn't the one it was shared with. */
  otherServer?: true
  /** Nothing can be found or removed by it any more, for that or because a mark is missing: it can be deleted after a warning. */
  stuck?: true
}
/** GET /api/share */
export interface SharedList {
  pulses: SharedPulse[]
  /** The file can't be read. Nothing is shared until it is repaired. */
  damaged: boolean
  opencti: {
    shares: OpenctiShareView[]
    damaged: boolean
    /** False when the token isn't allowed to delete. Null while that isn't known. */
    canDelete: boolean | null
    /** The server or the token is new and wasn't tested, so it isn't known yet which records are its user's. */
    untested?: true
  }
}

/**
 * What came of asking OpenCTI to remove or to look for something. "refused": it has it still.
 * "no_right": the token may not delete. "unlike": for some of it there is no mark to know it by.
 * "too_many": the token's user created more in that time than is looked at. "undated": found, but it
 * doesn't expire on the day it was meant to. "unmarked": found without TLP:AMBER and removed, and
 * "unmarked_left": not all of that is gone yet. "found_kept": found, but others created it too, so
 * it stays there.
 */
export type OpenctiOutcome =
  | "done" | "trash" | "kept" | "unseen" | "refused" | "no_right" | "other_server" | "pending"
  | "found" | "found_kept" | "undated" | "unmarked" | "unmarked_left" | "absent" | "unlike" | "too_many"

/**
 * What came of asking OTX to remove or to look for something. "pending": it can be asked again.
 * "other_key": see `otherKey`. "refused": it still has single ones after it was asked to remove
 * them. "there": the same of a whole pulse. "unlike": there is one of that name, with something else in it.
 * "several": more than one is just like it. "too_many": more have that name than are looked at.
 * "incomplete": OTX may not list all of one yet.
 */
export type ShareOutcome = "done" | "pending" | "other_key" | "refused" | "there" | "found" | "unlike" | "several" | "too_many" | "incomplete" | "absent"
