// Shared by server and browser: how a masked value looks. The masking itself, and the real
// values behind the masks, are in src/lib/server/mask.ts and never reach the browser.
//
// A masked part of a text is "‹0…›" and the mask, e.g. "‹0k3v…›***.***.***.42:8080". The ID
// stands for the real value in what the browser sends back, and is never shown.

const ID = /‹(?:0[0-9a-z]{9}|!)›/g

/** Stands before the mask of a channel's or profile's secret part, which can't be revealed. */
export const LOCKED = "‹!›"

/** Whether a text holds a masked part. */
export const isMasked = (v: unknown): boolean => typeof v === "string" && /‹(?:0[0-9a-z]{9}|!)›/.test(v)

/** Whether the real value can be asked for. */
export const canReveal = (v: string) => /‹0[0-9a-z]{9}›/.test(v) && !v.includes(LOCKED)

/** The text for people: the masks without their IDs. */
export const shown = (text: string) => text.replace(ID, "")

// ---- What a mask keeps of a value ----

export const v4Mask = (ip: string) => `***.***.***.${ip.split(".").at(-1)}`
export const v6Mask = (ip: string) => `****:…:${ip.replace(/%.*$/, "").split(/[:.]/).at(-1) || "0"}`

/** For a path or username: at most the last 4 characters. */
export function tail(text: string): string {
  const chars = [...text]
  return `…${chars.slice(chars.length - Math.min(4, Math.floor(chars.length / 2))).join("")}`
}
