/** Long work goes on for so long at a time. In between, everything else has its turn: other requests, and the live events. */
export const SLICE_MS = 20

/** Tells when a slice is over. `next` lets the others have their turn, and begins the next one. */
export function slices() {
  let end = performance.now() + SLICE_MS
  return {
    isOver: () => performance.now() >= end,
    async next() {
      await new Promise((resolve) => setImmediate(resolve))
      end = performance.now() + SLICE_MS
    },
  }
}
