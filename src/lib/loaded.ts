import type { Stats } from "@/lib/types"

/**
 * How much of a period from `from` to `to` (ms) is loaded. `dataFrom`: see StatsExtra; without
 * events nothing is, and with Loki (undefined) all of it.
 */
export const loadedPart = (from: number, to: number, dataFrom: number | null | undefined): "all" | "part" | "none" =>
  dataFrom === undefined || (dataFrom !== null && dataFrom <= from) ? "all" : dataFrom === null || to <= dataFrom ? "none" : "part"

/** Points at the start of the timeline, and so of the sparklines, that nothing is known about. */
export const unknownPoints = (timeline: Stats["timeline"], dataFrom: number | null | undefined): number =>
  timeline.filter((r, i, all) => loadedPart(Number(r.t), Number(all[i + 1]?.t ?? Infinity), dataFrom) === "none").length
