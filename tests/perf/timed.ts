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
 * Fixed work with many short texts: about what masking does with them, without any of its code. Each
 * is decoded with the place of every character, folded, searched with several expressions, and put
 * together again.
 */
function referenceWork() {
  let found = 0
  for (let i = 0; i < 6000; i++) {
    const text = `${i}a%20b\\x41${i % 7}.0.113.9 \u001b[31mcaf\u00e9\u200b\u001b[0m&#49;host.example.com=E2 2001:db8::${i} \uff11\uff0e`
    const places: number[] = []
    let decoded = ""
    let last = 0
    const add = (part: string, at: number, step: number) => {
      for (let k = 0; k < part.length; k++) places.push(at + k * step)
      decoded += part
    }
    for (const m of text.matchAll(/%([0-9a-f]{2})|\\x([0-9a-f]{2})|&#(\d{1,7});|\u001b\[[\d;]*m|\u200b/gi)) {
      add(text.slice(last, m.index), last, 1)
      const code = m[1] ?? m[2]
      if (code || m[3]) add(String.fromCharCode(code ? parseInt(code, 16) : Number(m[3])), m.index, 0)
      last = m.index + m[0].length
    }
    add(text.slice(last), last, 1)
    const folded = [...decoded].map((c) => (c > "\x7f" ? c.normalize("NFKC") : c)).join("").toLowerCase()
    const spans = new Map<number, number>()
    for (const search of [/(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}(?![\d.])/g, /(?<![\w-])[a-z0-9-]+(?:\.[a-z0-9-]+)+/g, /[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,7}/g, /(?<![\p{L}\p{N}])[\p{L}\p{N}]+/gu])
      for (const m of folded.matchAll(search)) spans.set(places[m.index], places[m.index + m[0].length - 1] ?? 0)
    const parts = [...spans].sort((a, b) => a[0] - b[0]).map(([from, to]) => text.slice(from, to + 1))
    found += JSON.stringify(parts).length
  }
  return found
}
/**
 * How often the reference's time `work` takes, for a limit that holds on any machine. Both take
 * turns, and the least of each counts: what else the machine does, and that the code isn't
 * compiled yet the first time, don't. A slower machine takes longer for both.
 */
export async function inReferences(work: () => Promise<unknown>, rounds: number) {
  let [ms, unit] = [Infinity, Infinity]
  for (let i = 0; i <= rounds; i++) {
    for (let k = 0; k < 2; k++) unit = Math.min(unit, await cpu(async () => void referenceWork()))
    if (i < rounds) ms = Math.min(ms, await cpu(work))
  }
  return { ms, unit, times: ms / unit }
}
export const median = (all: number[]) => [...all].sort((a, b) => a - b)[Math.floor(all.length / 2)]
