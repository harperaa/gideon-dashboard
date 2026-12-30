/**
 * How much of a period from `from` to `to` (ms) is loaded. `dataFrom`: see StatsExtra; without
 * events nothing is, and with Loki (undefined) all of it.
 */
export const loadedPart = (from: number, to: number, dataFrom: number | null | undefined): "all" | "part" | "none" =>
  dataFrom === undefined || (dataFrom !== null && dataFrom <= from) ? "all" : dataFrom === null || to <= dataFrom ? "none" : "part"
