import { monitorEventLoopDelay } from "node:perf_hooks"

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** The time that `work` takes, and the longest in which nothing else could run. Load the modules before, or they count too. */
export async function timed<T>(work: () => Promise<T>) {
  const delay = monitorEventLoopDelay({ resolution: 5 })
  await wait(20)
  delay.enable()
  await wait(20)
  const started = performance.now()
  const result = await work()
  const ms = performance.now() - started
  await wait(20)
  delay.disable()
  return { result, ms, blocked: delay.max / 1e6 - 5 }
}

export async function cpu(work: () => Promise<unknown>) {
  const before = process.cpuUsage()
  await work()
  const { user, system } = process.cpuUsage(before)
  return (user + system) / 1000
}
export const median = (all: number[]) => [...all].sort((a, b) => a - b)[Math.floor(all.length / 2)]
