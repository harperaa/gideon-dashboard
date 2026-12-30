/** The processor time of this process, in ms. Unlike a clock it doesn't count what other programs do meanwhile. */
const spent = (since?: NodeJS.CpuUsage) => {
  const { user, system } = process.cpuUsage(since)
  return (user + system) / 1000
}

/**
 * The time that `work` takes, and `blocked`: the most processor time between two moments at which
 * something else could run. Load the modules before, or they count too.
 */
export async function timed<T>(work: () => Promise<T>) {
  let blocked = 0
  let isOver = false
  let before = process.cpuUsage()
  const turn = () => {
    blocked = Math.max(blocked, spent(before))
    before = process.cpuUsage()
    if (!isOver) setImmediate(turn)
  }
  setImmediate(turn)
  const started = performance.now()
  try {
    const result = await work()
    const ms = performance.now() - started
    await new Promise((r) => setTimeout(r, 20))
    return { result, ms, blocked }
  } finally {
    isOver = true
  }
}

export async function cpu(work: () => Promise<unknown>) {
  const before = process.cpuUsage()
  await work()
  return spent(before)
}
export const median = (all: number[]) => [...all].sort((a, b) => a - b)[Math.floor(all.length / 2)]
