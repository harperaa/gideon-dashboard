import fs from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { hasRef, isLinkForm, linkForm, linkUrl, plainMasks, refShape } from "@/lib/mask-ref"
import { DOMAIN, HOST, IN_RANGE, IP, IP6, PURGED, setup, SHARED, USER, type Own } from "./always-mask-fixture"

// What is masked and how, and that the server, and only the server, can take it back.

let own: Own
let lib: typeof import("@/lib/server/always-mask")
beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  own = await setup({ events: [] })
  lib = await import("@/lib/server/always-mask")
})
afterEach(() => {
  own.cleanup()
  vi.restoreAllMocks()
})
const seen = (text: string) => plainMasks(lib.maskOut(text))
const list = (lists: object) => fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify(lists))
const saved = () => JSON.parse(fs.readFileSync(path.join(own.dir, "owner-identifiers.json"), "utf8"))
const REVERSED = IP.split(".").reverse().join(".")

describe("the masks", () => {
  it.each([
    [IP, "***.***.***.91"],
    [IP6, "****:…:9c3e"],
    [IP6.toUpperCase(), "****:…:9C3E"],
    [`fd77:12ab:0:0:0:0:0:9c3e`, "****:…:9c3e"],
    [IN_RANGE, "***.***.***.17"],
    [SHARED, "***.***.***.6"],
    [PURGED, "***.***.***.23"],
    [HOST, "****.net"],
    [DOMAIN.toUpperCase(), "****.NET"],
    [USER, "…yops"],
    [`${IP}:8080`, "***.***.***.91:8080"],
    [`[${IP6}]:8080`, "[****:…:9c3e]:8080"],
    [`::ffff:${IP}`, "****:…:91"],
    [`https://${USER}:x@${HOST}:8443/a?ip=${IP}`, "https://…yops:x@****.net:8443/a?ip=***.***.***.91"],
    [IP.replaceAll(".", "\\."), "***.***.***.91"],
    [IP.replaceAll(".", "[.]"), "***.***.***.91"],
    [`ip-${IP.replaceAll(".", "-")}`, "ip-***.***.***.91"],
    [`${IP}1`, "***.***.***.911"], // no address as it stands, so it is taken for this one
    [`\\x31${IP}`, "\\x31***.***.***.91"],
    [`word_${IP}_8080`, "word_***.***.***.91_8080"],
    [`${REVERSED}.in-addr.arpa`, "***.***.***.91.in-addr.arpa"],
    [`host-${REVERSED.replaceAll(".", "-")}.example.net`, "host-***.***.***.91.example.net"],
  ])("%s", (value, mask) => {
    expect(seen(value)).toBe(mask)
    expect(seen(`before ${value}, after`)).toBe(`before ${mask}, after`)
    expect(lib.resolveText(lib.maskOut(value))).toBe(value)
  })

  it.each([
    "203.0.113.10", "10.77.3.9", "10.77.3.191", "110.77.3.91", "100.63.255.255", "100.128.0.1", "172.21.0.1", "2001:db8::9c3e", `x${DOMAIN}`, `${DOMAIN}x`, "caseyop", "caseyopz", "12:30:45",
    "2026-01-02T03:04:05.123Z", "a".repeat(64), "", "x",
  ])("leaves %s as it is", (text) => expect(lib.maskOut(text)).toBe(text))

  it("masks in keys and at any depth, but no words of the dashboard's own", () => {
    list({ usernames: ["demo", "root"] })
    const out = lib.maskOut({ source: "demo", root: { user: "root", list: [{ [IP]: `for ${IP}` }] }, n: 5, none: null, at: new Date(0) })
    expect(JSON.parse(plainMasks(JSON.stringify(out)))).toEqual({
      source: "demo", root: { user: "…ot", list: [{ "***.***.***.91": "for ***.***.***.91" }] }, n: 5, none: null, at: "1970-01-01T00:00:00.000Z",
    })
    expect(lib.resolveTree(out)).toMatchObject({ root: { user: "root", list: [{ [IP]: `for ${IP}` }] } })
  })

  it("leaves the codes of a driver and the settings of a page alone when a username is the same word", () => {
    list({ usernames: ["script", "human"] })
    const driver = { id: "script", confidence: "low", source: "gideon", reasons: ["script"] }
    expect(lib.maskOut({ driver })).toEqual({ driver })
    list({ usernames: ["all", "sessions", "high", "warning", "script", "human", "attack", "score", "desc", "ssh", "access"] })
    for (const query of ["range=all&view=sessions&sort=score&dir=desc", "driver=script,human&confidence=75", "tab=attack", "protocol=SSH&status=all", "severity=warning"]) {
      expect(lib.safeQuery(new URLSearchParams(query)), query).toBeNull()
    }
    // Only a value the page offers, and only under that name.
    for (const query of ["view=high", "range=script", "driver=script,warning", "q=all", `sort=${IP}`]) {
      expect(lib.safeQuery(new URLSearchParams(query))?.toString(), query).toContain("m%3A")
    }
    expect(lib.safeQuery(new URLSearchParams({ user: "script" }))!.get("user")).toMatch(/^m:/)
    expect(plainMasks(lib.maskOut({ name: "script" }).name)).toBe("…ipt")
  })

  it("masks a purge user agent and text, and an address in the text list as an address", () => {
    fs.writeFileSync(path.join(own.dir, "own.purge.yaml"), `userAgents:\n  - my-tester/2\nstrings:\n  - secret-marker\n  - ${[10, 99, 0, 7].join(".")}\n`)
    expect(seen(`curl my-tester/2 secret-marker ${[10, 99, 0, 7].join(".")}`)).toBe("curl …er/2 …rker ***.***.***.7")
  })

  it("masks a very short username only as a whole value", () => {
    list({ usernames: ["al"] })
    expect(seen("al")).toBe("…l")
    expect(seen("al fresco")).toBe("al fresco")
  })
})

describe("addresses that are only masked", () => {
  const V4 = "192.0.2.10"
  const V6 = "2001:db8::10"

  it.each([
    ["among the host names", { hostnames: [V4, V6, "example.org"] }],
    ["on their own list", { maskOnlyIps: [V4, `${V6}/128`], hostnames: ["example.org"] }],
  ])("%s", (_, lists) => {
    list({ version: 1, ...lists })
    expect(lib.readLists().problem).toBeNull()
    for (const [before, after] of [["", ""], ["\\x0a", ":80"], ["\n", " x"], ["a", "b"], ["word_", "_8080"], ["\\x31", "."], ["1", " "]]) {
      const text = `${before}${V4}${after}`
      expect(seen(text)).toBe(`${before}***.***.***.10${after}`)
      expect(lib.resolveText(lib.maskOut(text))).toBe(text)
      expect(lib.resolveText(linkForm(lib.maskOut(text)))).toBe(text)
    }
    for (const form of ["192-0-2-10", "10.2.0.192", "10-2-0-192"]) expect(seen(form)).toBe("***.***.***.10")
    expect(seen(`\\x0a${V6}`)).toBe("\\x0a****:…:10")
    expect(seen("www.example.org")).toBe("****.org")
    for (const other of ["192.0.2.100", "192.0.2.1", "2001:db8::100"]) expect(seen(other)).toBe(other)
  })

  it("keeps every entry on the list it is on when it is saved", () => {
    const lists = { ips: [IP], maskOnlyIps: [V4, "198.51.100.0/24"], hostnames: [V4, V6, HOST], usernames: [USER] }
    expect(lib.saveLists(lists).lists).toEqual(lists)
    expect(saved()).toEqual({ version: 1, ...lists })
    expect(lib.saveLists(lib.readLists().lists).lists).toEqual(lists)
  })

  it("reads a file without the new key, and doesn't add the key to it without a need", () => {
    list({ version: 1, ips: [IP], hostnames: [V4], usernames: [] })
    expect(lib.readLists().lists).toEqual({ ips: [IP], maskOnlyIps: [], hostnames: [V4], usernames: [] })
    lib.saveLists(lib.readLists().lists)
    // A release from before the key refuses a file with it.
    expect(saved()).toEqual({ version: 1, ips: [IP], hostnames: [V4], usernames: [] })
  })

  it("names a bad entry after its list", () => {
    for (const [bad, where] of [[["nope"], "maskOnlyIps[0]"], [[V4, "0.0.0.0/0"], "maskOnlyIps[1]"], ["x", "maskOnlyIps"]] as const) {
      expect(() => lib.saveLists({ maskOnlyIps: bad })).toThrow(expect.objectContaining({ where }))
    }
  })

  it("masks a listed name as a whole when it has a listed address in it", () => {
    list({ maskOnlyIps: [V4], hostnames: ["10-2-0-192.dyn.example.org"] })
    expect(seen("from 10-2-0-192.dyn.example.org to 10-2-0-192.example.com")).toBe("from ****.org to ***.***.***.10.example.com")
  })
})

describe("values beside an escape or a separator", () => {
  it("are masked, and only they", () => {
    list({ maskOnlyIps: ["192.0.2.10", "2001:db8::10"], hostnames: ["example.com", "host.example.org"] })
    for (const [text, mask] of [
      ["u=%2F192.0.2.10%20x", "u=%2F***.***.***.10%20x"],
      ["%20192.0.2.10", "%20***.***.***.10"],
      ["%252F192%2E0%2E2%2E10", "%252F***.***.***.10"],
      ["%5B2001%3Adb8%3A%3A10%5D", "%5B****:…:10%5D"],
      ["u=http%3A%2F%2Fexample.com%2Fa", "u=http%3A%2F%2F****.com%2Fa"],
      ["\\nwww%2Eexample%2Ecom", "\\****.com"], // the letter could be the name's
      ["my-host.example.org_1 --example.com-443", "my-****.org_1 --****.com-443"],
    ]) {
      expect(seen(text), text).toBe(mask)
      expect(lib.resolveText(linkForm(lib.maskOut(text))), text).toBe(text)
    }
    for (const text of ["notexample.com", "my-example.com", "example.community", "2Fexample.com", "%2F192.0.2.100"]) expect(lib.maskOut(text)).toBe(text)
    expect(seen("example.com.other.test")).toBe("****.com.other.test")
  })
})

describe("cutting a text that is masked later", () => {
  it("never cuts a listed value in two", () => {
    for (const value of [IP, IP6, HOST, USER, `x_${IP}`, REVERSED]) {
      const text = `see ${value} and more`
      for (let max = 0; max < text.length; max++) {
        const cut = lib.cutText(text, max)!
        expect(text.startsWith(cut)).toBe(true)
        expect(cut.length).toBeLessThanOrEqual(max)
        // Either all of it is there, and masked, or nothing.
        const at = text.indexOf(value.replace("x_", ""))
        expect(cut.length <= at || cut.length >= at + value.replace("x_", "").length, `${value} ${max}`).toBe(true)
      }
      expect(lib.cutText(text, text.length)).toBeNull()
    }
    expect(lib.cutText("🙂🙂🙂", 2)).toBe("🙂🙂")
  })
})

describe("the list", () => {
  it("has the shared addresses until they are turned off", () => {
    expect(seen(SHARED)).toBe("***.***.***.6")
    vi.stubEnv("DASHBOARD_OWNER_DEFAULTS", "false")
    expect(seen(SHARED)).toBe(SHARED)
    expect(lib.readLists().defaults).toBe(false)
    expect(seen(IP)).toBe("***.***.***.91")
  })

  it("takes a change of any source at once", () => {
    const next = [10, 5, 5, 5].join(".")
    expect(seen(next)).toBe(next)
    vi.stubEnv("DASHBOARD_OWNER_IDENTIFIERS", ` ${next} , nope/99, other.${DOMAIN},`)
    expect(seen(next)).toBe("***.***.***.5")
    expect(seen(IP)).toBe(IP)
    lib.saveLists({ ips: [`${IP}/32`], hostnames: [], usernames: [] })
    expect(seen(IP)).toBe("***.***.***.91")
  })

  it("takes a change for names of fields too, that had nothing of it before", () => {
    const record = { "203.0.113.10": 1, "login somebody": 2, plain: 3 }
    for (let i = 0; i < 2; i++) expect(lib.maskOut(record)).toEqual(record)
    lib.saveLists({ ips: ["203.0.113.10"], hostnames: [], usernames: ["somebody"] })
    expect(JSON.parse(plainMasks(JSON.stringify(lib.maskOut(record))))).toEqual({ "***.***.***.10": 1, "login …body": 2, plain: 3 })
    lib.saveLists({ ips: [], hostnames: [], usernames: [] })
    expect(lib.maskOut(record)).toEqual(record)
  })

  it("keeps the last good values of a file that breaks, and says so", () => {
    expect(seen(IN_RANGE)).toBe("***.***.***.17")
    fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), "{ broken")
    expect(seen(IN_RANGE)).toBe("***.***.***.17")
    expect(lib.readLists().problem).toMatchObject({ code: "not_mapping" })
  })

  it("saves all or nothing, for the owner of the file only", () => {
    const file = path.join(own.dir, "owner-identifiers.json")
    const before = fs.readFileSync(file, "utf8")
    for (const bad of [{ ips: ["nope"] }, { ips: ["0.0.0.0/0"] }, { hostnames: ["a b"] }, { usernames: [5] }, { other: [] }, [], null]) {
      expect(() => lib.saveLists(bad), JSON.stringify(bad)).toThrow()
    }
    expect(fs.readFileSync(file, "utf8")).toBe(before)
    lib.saveLists({ ips: [IP], hostnames: [`${HOST}.`], usernames: [USER] })
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ version: 1, ips: [IP], hostnames: [HOST], usernames: [USER] })
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    expect(fs.readdirSync(own.dir).filter((f) => f.endsWith(".tmp"))).toEqual([])
  })
})

describe("references", () => {
  it("are the same every time, also after a restart, and different for each value", async () => {
    const token = linkForm(lib.maskOut(IP))
    expect(token).toMatch(/^m:[\w-]{19,}$/)
    expect(linkForm(lib.maskOut(`x ${IP}`))).toBe(`x ${token}`)
    expect(linkForm(lib.maskOut([10, 88, 1, 23].join(".")))).not.toBe(token)
    expect(fs.statSync(path.join(own.dir, "mask.key")).mode & 0o777).toBe(0o600)
    delete (globalThis as { __maskKeys?: unknown }).__maskKeys
    vi.resetModules()
    const again = await import("@/lib/server/always-mask")
    expect(linkForm(again.maskOut(IP))).toBe(token)
    expect(again.resolveText(token)).toBe(IP)
  })

  it("mean nothing without the key, or when they are changed", () => {
    const token = linkForm(lib.maskOut(IP))
    const bytes = Buffer.from(token.slice(2), "base64url")
    expect(bytes.toString("latin1")).not.toContain("77")
    bytes[bytes.length - 1] ^= 1
    const changed = `m:${bytes.toString("base64url")}`
    expect(lib.resolveText(changed)).toBe(changed)
    expect(lib.resolveText(`m:${"A".repeat(30)}`)).toBe(`m:${"A".repeat(30)}`)
  })

  it("survive a URL in any surroundings", () => {
    for (const text of [`${USER}_x`, `${IP}${"/a"}`, `a=${IP};b`, `${USER}-1`, `${IP},${IP6}`, `${USER}@${HOST}`]) {
      const link = linkForm(lib.maskOut(text))
      expect(isLinkForm(link)).toBe(true)
      expect(hasRef(link)).toBe(false)
      expect(lib.resolveText(link)).toBe(text)
    }
  })

  it("are written into the query of a URL, and other URLs stay as they are", () => {
    const url = `/api/events?${new URLSearchParams({ ip: lib.maskOut(IP), range: "7d" })}`
    expect(linkUrl(url)).toBe(`/api/events?ip=${encodeURIComponent(linkForm(lib.maskOut(IP)))}&range=7d`)
    expect(linkUrl("/api/x?a=b+c%20d")).toBe("/api/x?a=b+c%20d")
  })

  it("tell what kind of value a mask stands for", () => {
    expect([IP, IP6, HOST, USER, `${IP}:80`, "x"].map((v) => refShape(lib.maskOut(v)))).toEqual(["ip", "ip", "host", "text", null, null])
  })

  it("replace the values in the query of a page, and only those", () => {
    const query = lib.safeQuery(new URLSearchParams({ ip: IP, q: `ssh ${USER}`, range: "7d" }))!
    expect(query.toString()).not.toMatch(/10\.77|casey/)
    expect(lib.queryOf({ url: `http://localhost/?${query}` }).toString()).toBe(new URLSearchParams({ ip: IP, q: `ssh ${USER}`, range: "7d" }).toString())
    expect(lib.safeQuery(query)).toBeNull()
    expect(lib.safeQuery(new URLSearchParams({ ip: "203.0.113.10" }))).toBeNull()
  })
})
