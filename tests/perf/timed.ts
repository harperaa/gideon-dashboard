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
/**
 * The processor time of fixed work with texts, in ms: about what masking does, without any of its
 * code. It says how fast the machine is at the moment, for a limit that holds on any.
 */
export async function reference() {
  const text = "GET /a%20b?x=%31&y=\\x41 from 203.0.113.9 \u001b[31mcaf\u00e9\u200b\u001b[0m host.example.com ".repeat(16)
  let found = 0
  const work = async () => {
    for (let i = 0; i < 1500; i++) {
      const decoded = `${text}${i}`.replace(/%([0-9a-f]{2})|\\x([0-9a-f]{2})/gi, (_, a: string, b: string) => String.fromCharCode(parseInt(a ?? b, 16))).normalize("NFKC")
      for (const m of decoded.matchAll(/\d{1,3}(?:\.\d{1,3}){3}|[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi)) found += m.index
      found += new Set(decoded.toLowerCase().split(/[\s/=&?]/)).size
    }
  }
  const all = []
  for (let i = 0; i < 4; i++) all.push(await cpu(work))
  if (!found) throw new Error("nothing was done")
  return Math.min(...all)
}
export const median = (all: number[]) => [...all].sort((a, b) => a - b)[Math.floor(all.length / 2)]
