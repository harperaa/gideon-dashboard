import fs from "node:fs"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { plainMasks } from "@/lib/mask-ref"
import { newReserve } from "@/lib/server/mask-encoded"
import { setup, type Own } from "./always-mask-fixture"
import { HEADER, mixes, oddTexts,PIECES, repeated } from "./mixed-texts"
import { http } from "./thread-events"

// A record can have very many short texts that can each be read in more than one way. The search in
// them has a limit for each text, for all of a record and for all of an answer. What wasn't
// searched is masked, whatever comes first.

const LISTS = { ips: ["203.0.113.9", "192.0.2.10", "198.51.100.0/24", "2001:db8::10", "2001:db8:5::/48"], hostnames: ["host.example.com", "face.example.com", "nasbox"], usernames: ["caseyops", "casey", "bob"] }

let own: Own
let lib: typeof import("@/lib/server/always-mask")
beforeAll(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  own = await setup({ events: [], env: { DASHBOARD_OWNER_IDENTIFIERS: "" } })
  fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify(LISTS))
  lib = await import("@/lib/server/always-mask")
})
afterAll(() => {
  own.cleanup()
  vi.restoreAllMocks()
})

/** The text as it is seen. What its masks stand for is still known. */
function seen(masked: string, text: string): string {
  expect(lib.resolveAll(masked)).toBe(text)
  return plainMasks(masked)
}
const alone = (text: string) => seen(lib.maskOut(text), text)
/** Three words with a value each at the end. The first of them can go on from the text. */
const END = String.raw` caseyop%73 203.0.113.%39 \x63aseyops x`
const SEARCHED = /(?:…yops|\*{3}) \*{3}\.\*{3}\.\*{3}\.9 …yops x$/
const NOT_SEARCHED = /\*{3} \*{3} \*{3} x$/
const hostile = (seed: number, count: number) => [...mixes(seed, count, 60), ...oddTexts(seed, count), ...Array.from({ length: count }, (_, i) => repeated(PIECES[i % 2], 100).slice(i % 40))].map((text) => text + END)

/** Each text is masked as if it was the only one, or of each word with a code nothing is shown. How many are the latter. */
function countNotSearched(texts: string[], masked: string[], expected: Map<string, string>): number {
  let count = 0
  texts.forEach((text, i) => {
    const out = seen(masked[i], text)
    if (NOT_SEARCHED.test(out)) count++
    else {
      expect(out, JSON.stringify(text)).toMatch(SEARCHED)
      expect(out, JSON.stringify(text)).toBe(expected.get(text))
    }
  })
  return count
}

describe("a record with more such texts than are searched", () => {
  const texts = hostile(1, 40)
  let expected: Map<string, string>
  beforeAll(() => void (expected = new Map(texts.map((text) => [text, alone(text)]))), 60_000)
  it("shows no value of the list, in whatever order they are", () => {
    for (const left of [0, 1000, 20_000]) for (const order of [texts, [...texts].reverse(), texts.map((_, i) => texts[(i * 7) % texts.length])]) {
      // As if others had used up most of it: of the record, and of the answer.
      for (const reserve of [{ ...newReserve(), left }, newReserve({ left })]) {
        const count = countNotSearched(order, order.map((text) => lib.maskedPart(text, reserve)), expected)
        expect(count).toBeGreaterThan(10)
        expect(count).toBeLessThan(texts.length)
      }
    }
  }, 120_000)
  it("still shows its ordinary texts, and masks their values as always", () => {
    const plain = ["GET /index.html", "/search?q=caf%C3%A9%20menu&lang=en", "user=caseyop%73&page=2", String.raw`C:\new\0123`, "ssh bob@203.0.113.9"]
    for (const text of plain) expect(plainMasks(lib.maskedPart(text, newReserve({ left: 0 })))).toBe(alone(text))
  })
})

it("a text is only masked by itself when no other one can change it, also when it takes exactly its own share", () => {
  let atLimit = 0
  for (const text of [...mixes(5, 60, 60), ...oddTexts(5, 60)].map((text) => text + END)) {
    // More characters without a code give it a larger share and nothing more to search.
    const padded = (n: number) => text + " .".repeat(n)
    let [low, high] = [0, 4_000]
    if (lib.maskAlone(padded(low)) !== null || lib.maskAlone(padded(high)) === null) continue
    while (high - low > 1) {
      const mid = (low + high) >> 1
      if (lib.maskAlone(padded(mid)) === null) low = mid
      else high = mid
    }
    for (const n of [high - 1, high, high + 1]) {
      const alone = lib.maskAlone(padded(n))
      if (alone !== null) expect(alone, JSON.stringify(text)).toBe(lib.maskedPart(padded(n), newReserve({ left: 0 })))
    }
    atLimit++
  }
  expect(atLimit).toBeGreaterThan(30)
}, 60_000)

it("one record of an answer that takes too long changes nothing in the others", () => {
  const texts = hostile(2, 250)
  const others = oddTexts(3, 20).map((text) => text + END)
  const { items } = lib.maskOut({ items: [{ texts }, { texts: others }] })
  const count = items[0].texts.filter((text) => NOT_SEARCHED.test(plainMasks(text))).length
  expect(count).toBeGreaterThan(10)
  expect(items[1].texts.map(plainMasks)).toEqual(others.map(alone))
}, 120_000)

it("nor does one with many lists of such texts in it, which has one share for all of them", () => {
  const texts = hostile(2, 250)
  const others = oddTexts(3, 20).map((text) => text + END)
  const { items } = lib.maskOut({ items: [{ parts: Array.from({ length: 16 }, () => ({ steps: [{ texts }] })) }, { texts: others }] })
  const [first, ...rest] = items[0].parts!.map(({ steps: [{ texts }] }) => texts.filter((text) => NOT_SEARCHED.test(plainMasks(text))).length)
  expect(first).toBeGreaterThan(10)
  // The first of them used it up.
  for (const count of rest) expect(count).toBeGreaterThan(first)
  expect(items[1].texts!.map(plainMasks)).toEqual(others.map(alone))
}, 120_000)

describe("ordinary requests with many short texts", () => {
  const AGENTS = ["Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36", "curl/8.5.0", "python-requests/2.32.3", "Mozilla/5.0 (compatible; ExampleBot/2.1; +https://example.com/bot%2Finfo)"]
  const TARGETS = [
    "/search?q=caf%C3%A9%20au%20lait&lang=fr&page=2", "/login?next=%2Fadmin%2Fusers%3Fsort%3Dname%26dir%3Dasc", "/wp-content/plugins/example/readme.txt?ver=6.4.2", "/cgi-bin/.%2e/.%2e/.%2e/.%2e/bin/sh",
    "/index.php?s=/index/%5Cthink%5Capp/invokefunction&function=call_user_func_array&vars[0]=md5", "/api?data=%7B%22id%22%3A1%2C%22name%22%3A%22example%22%7D", "/?q=%E4%BD%A0%E5%A5%BD%E4%B8%96%E7%95%8C", "/a?x=%253Cscript%253Ealert(1)%253C%252Fscript%253E",
  ]
  const event = (i: number) => {
    const target = TARGETS[i % TARGETS.length]
    const agent = AGENTS[i % AGENTS.length]
    const headers: Record<string, string> = {
      Host: "www.example.org", "User-Agent": agent, Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "Accept-Language": "en-US,en;q=0.5", "Accept-Encoding": "gzip, deflate, br", Referer: `https://www.example.org${target}`,
      Cookie: `session=s%3A${i}abcdefghijkl.mnopqrstuvwxyz%2F0123%2B4567; theme=dark; consent=%7B%22ads%22%3Afalse%7D; _ga=GA1.2.123456789.1700000000`, "Content-Type": "multipart/form-data; boundary=----WebKitFormBoundary7MA4YWxkTrZu0gW",
      "Content-Disposition": "attachment; filename*=UTF-8''r%C3%A9sum%C3%A9%20final.pdf", Forwarded: 'for="[2001:db8:77::1]:4711";proto=https;by=198.18.0.7', "X-Forwarded-For": "198.18.0.7, 198.18.0.8", "If-None-Match": 'W/"5e1f-18c2a4b9d30"', Authorization: "Basic YWRtaW46ZXhhbXBsZS1wYXNzd29yZA==",
      ...Object.fromEntries(Array.from({ length: 60 }, (_, k) => [`X-Example-${k}`, [`id=${k}%2F${i}&path=%2Fvar%2Flog%2Fapp-${k}.log`, String.raw`{"msg":"caf\u00e9 ${k}","path":"C:\\temp\\new-${k}"}`, `a &amp; b &#39;${k}&#39; &lt;br&gt;`, "\u001b[1;32mok\u001b[0m done"][k % 4]])),
    }
    return http({ RequestURI: target, UserAgent: agent, Cookies: headers.Cookie, Headers: Object.entries(headers).map(([k, v]) => `[Key: ${k}, values: ${v}]`).join(","), HeadersMap: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, [v]])), SourceIp: "198.18.0.7" })
  }
  it("use nothing of what a record and an answer have for others", () => {
    const strings = (v: unknown): string[] => (typeof v === "string" ? [v] : v && typeof v === "object" ? Object.values(v).flatMap(strings) : [])
    for (let i = 0; i < 8; i++) {
      const reserve = newReserve()
      for (const text of strings(event(i))) expect(lib.maskedPart(text, reserve)).toBe(text)
      expect(reserve).toEqual(newReserve())
    }
  })
  it("are shown as they are, all but the values on the list", () => {
    const events = Array.from({ length: 50 }, (_, i) => event(i))
    expect(lib.maskOut(events)).toEqual(events)
    events[7].HeadersMap!["X-Example-3"] = ["user=caseyop%73&from=203.0.113.%39"]
    const page = lib.maskOut(events)
    expect(plainMasks(page[7].HeadersMap!["X-Example-3"][0])).toBe("user=…yops&from=***.***.***.9")
    // One that takes too long among them, before or after the others, changes none of them.
    const texts = [...hostile(4, 100), ...Array<string>(133).fill(HEADER + END)]
    const odd = { ...event(0), HeadersMap: Object.fromEntries(texts.map((text, i) => [`X-${i}`, [text]])) }
    for (const at of [0, 50]) {
      const out = lib.maskOut(events.toSpliced(at, 0, odd))
      expect(out.toSpliced(at, 1)).toEqual(page)
      expect(Object.values(out[at].HeadersMap!).filter(([text]) => NOT_SEARCHED.test(plainMasks(text))).length).toBeGreaterThan(10)
    }
  }, 60_000)
})
