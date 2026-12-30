import fs from "node:fs"
import path from "node:path"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { plainMasks } from "@/lib/mask-ref"
import { buildMatcher, buildTextMatcher, loadPurgeList } from "@/lib/purge/core"
import { setup, type Own } from "./always-mask-fixture"
import { withOtx, type WithOtx } from "./otx-util"

// A listed host name of one word, with labels in front of it: the last label is the name itself, so
// the mask must not show it, as it does "com" of a longer one.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))

describe("in a text", () => {
  let own: Own
  let lib: typeof import("@/lib/server/always-mask")
  beforeAll(async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    own = await setup({ events: [], env: { DASHBOARD_OWNER_IDENTIFIERS: "" } })
    fs.writeFileSync(path.join(own.dir, "owner-identifiers.json"), JSON.stringify({ version: 1, ips: [], hostnames: ["node7", "web", "backup", "ab", "host.example.com"], usernames: ["caseyops", "casey", "bo"] }))
    lib = await import("@/lib/server/always-mask")
  })
  afterAll(() => {
    own.cleanup()
    vi.restoreAllMocks()
  })
  /** The text as it is seen. What it stands for is still the same. */
  function seen(text: string): string {
    const out = lib.maskOut(text)
    expect(lib.resolveText(out), text).toBe(text)
    return plainMasks(out)
  }

  it("is masked with the labels in front of it, in every form of the dot", () => {
    for (const dot of [".", "[.]", "(.)", "{.}", "[dot]", "(dot)", "\\.", "%2E", "%2e", "%252E", "\\x2e", "\\u002e", "&#46;", "&period;", "\uff0e", "\u3002", "\u2024"]) {
      for (const text of [`www${dot}node7`, `a${dot}b${dot}node7`, `WWW${dot}NODE7`]) expect(seen(`see ${text} now`), text).toBe("see **** now")
    }
  })
  it("in other forms of its letters", () => {
    for (const text of ["www.no%64e7", "www.no\u200bde7", "www.no\u0001de7", "www.\uff4eode7", "www.\\x6eode7", "w\u200bww.node7"]) expect(seen(`see ${text} now`), text).toBe("see **** now")
    expect(seen(`see ${Buffer.from("see www.node7 now").toString("base64")} now`)).toBe("see *** now")
  })
  it("with something behind it that ends a name", () => {
    for (const [text, out] of [
      ["www.node7:8080", "****:8080"], ["http://www.node7/x", "http://****/x"], ["www.node7.", "****."], ["(www.node7)", "(****)"], ["[www.node7]", "[****]"], ["<www.node7>", "<****>"], ["casey@www.node7", "…ey@****"],
      ["http://www.node7:8080/a?b=www.node7#c", "http://****:8080/a?b=****#c"], [".node7", ".****"], ["node7", "****"],
    ]) expect(seen(text), text).toBe(out)
  })
  it("with another label behind it, as without one in front", () => {
    expect(seen("node7.example.org")).toBe("****.example.org")
    expect(seen("www.node7.example.org")).toBe("****.example.org")
    expect(seen("a.b.node7.example.org:22")).toBe("****.example.org:22")
  })
  it("not within a longer word", () => {
    for (const text of ["www.mynode7", "www.node70", "node7a.example.org", "www.node7a.example.org", "www.1node7", "webs.example.org", "www.website", "obj.backups"]) expect(seen(text), text).toBe(text)
  })
  it("beside - and _ as without a label in front", () => {
    for (const text of ["my-node7", "www.my-node7"]) expect(seen(text), text).toBe(text)
    for (const [text, out] of [["x_node7", "x_****"], ["www.x_node7", "www.x_****"], ["node7-x", "****-x"], ["www.node7-x", "****-x"], ["www.node7_x", "****_x"]]) expect(seen(text), text).toBe(out)
  })
  it("one of two characters as before", () => {
    for (const [text, out] of [["ab", "****"], ["www.ab", "****.ab"], ["cab.x", "cab.x"]]) expect(seen(text), text).toBe(out)
  })
  it("a longer listed name still shows its ending", () => {
    expect(seen("www.host.example.com host.example.com")).toBe("****.com ****.com")
  })
  it("a username keeps its own rule behind a dot: masked without the labels in front, and one of two letters only by itself", () => {
    for (const [text, out] of [["www.caseyops", "www.…yops"], ["a.b.casey", "a.b.…ey"], ["casey.example.org", "…ey.example.org"], ["www.caseyx", "www.caseyx"], ["www.bo", "www.bo"], ["bo", "…o"]]) expect(seen(text), text).toBe(out)
  })
  it("of ordinary text only the listed word and its own labels", () => {
    for (const [text, out] of [
      ["db.backup", "****"], ["db.backup.sql", "****.sql"], ["/var/lib/db.backup/x.tar", "/var/lib/****/x.tar"], ["cp notes.txt site.web old.zip", "cp notes.txt **** old.zip"],
      ["v1.2.3-web", "v1.2.3-web"], ["nginx 1.25.3, web 2", "nginx 1.25.3, **** 2"], ["$.items[0].web.name", "$.items[0].****.name"], ["{\"config.web\": 1}", "{\"****\": 1}"],
      ["obj.name = this.web.port;", "obj.name = ****.port;"], ["It ended.Web is up", "It **** is up"], ["a.b.c(x.web, y.z)", "a.b.c(****, y.z)"],
    ]) expect(seen(text), text).toBe(out)
    for (const text of ["config.website", "webpack.config.js", "window.location.href", "backup2.tar.gz", "example.org", "1.2.3", "app.kubernetes.io/name"]) expect(seen(text), text).toBe(text)
  })
  it("not in the names of fields and the dashboard's own words", () => {
    const record = { web: 1, backup: { node7: "x" }, Source: "web", Status: "backup", type: "node7" }
    expect(lib.maskOut(record)).toEqual(record)
  })
  it("selects nothing for a purge", async () => {
    const { ids, hostnames } = await loadPurgeList(undefined, { ...process.env })
    expect(hostnames).toBe(true)
    expect(JSON.stringify(ids)).not.toMatch(/node7|web|backup/)
    for (const text of ["node7", "www.node7", "a.b.node7", "www[.]node7", "http://www.node7/x"]) {
      expect(buildTextMatcher(ids).match(text), text).toBe(false)
      expect(buildMatcher(ids).match({ SourceIp: "203.0.113.5", Command: text, Body: text, HostHTTPRequest: text }), text).toEqual([])
    }
  })
})

describe("before anything is sent", () => {
  let on: WithOtx
  afterEach(() => on.close())
  const FORMS = ["node7", "www.node7", "a.b.node7", "www[.]node7", "www(dot)node7", "www%2Enode7", "www.no\u200bde7", "www.node7:8080", "http://www.node7/x", "www.node7.", "www.node7.example.org"]
  it("to OTX, a name with it is refused", async () => {
    on = await withOtx({ lists: { hostnames: ["node7"] } })
    const { passName } = on.client.gate()
    expect(passName("SSH bots and miners")).toBe(true)
    for (const text of FORMS) expect(passName(`Bots on ${text}`), text).toBe(false)
  })
  it("in the check for OTX and OpenCTI, each form counts as listed", async () => {
    on = await withOtx({ lists: { hostnames: ["node7"] } })
    const { isListed, ownerCheck } = await import("@/lib/server/owner-check")
    const { list, pass } = ownerCheck(true)
    expect(isListed("www.example.org", list!)).toBe(false)
    for (const text of FORMS) {
      expect(isListed(text, list!), text).toBe(true)
      expect(pass(text), text).toBeNull()
    }
  })
})
