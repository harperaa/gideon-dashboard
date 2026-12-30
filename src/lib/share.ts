// What the browser and the server tell each other about sharing indicators (lib/server/share).
// The browser names rows and items by number, never by value.
import type { OtxProblem } from "@/lib/otx"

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
} as const
export type LeftOut = keyof typeof LEFT_OUT

export interface ShareRow {
  type: IndicatorType
  value: string
  /** The day (UTC) it stops counting; IP addresses only. */
  until?: string
}

/** POST { action: "preview" } */
export interface SharePreview {
  /** Nothing is offered while there is one. */
  problems: OtxProblem[]
  /** Sharing needs an API key that OTX takes. */
  key: "set" | "none" | "refused"
  /** There is no log that says what happened. */
  noLog: boolean
  token: string
  expiresAt: number
  rows: ShareRow[]
  /** Could be shared as well, but more than one share can have. */
  more: number
  left: Partial<Record<LeftOut, number>>
  /** Addresses and hashes that are being looked up at OTX. */
  lookups: number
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
}
/** GET /api/share */
export interface SharedList {
  pulses: SharedPulse[]
  /** The file can't be read. Nothing is shared until it is repaired. */
  damaged: boolean
}

/**
 * What came of asking OTX to remove or to look for something. "pending": it can be asked again.
 * "other_key": see `otherKey`. "refused": it still has single ones after it was asked to remove
 * them. "there": the same of a whole pulse. "unlike": there is one of that name, with something else in it.
 * "several": more than one is just like it.
 */
export type ShareOutcome = "done" | "pending" | "other_key" | "refused" | "there" | "found" | "unlike" | "several" | "absent"
