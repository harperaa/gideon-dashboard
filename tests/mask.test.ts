import { describe, expect, it } from "vitest"
import YAML from "yaml"
import { canReveal, isMasked, LOCKED, shown } from "@/lib/mask"
import { errorText, lockedUrl, maskTree, maskValue, maskYaml, reveal, serviceKind, settingKind, StaleMask, unmaskText, unmaskTree, unmaskYaml, type Kind } from "@/lib/server/mask"

// What each kind of value looks like when it is masked, and that the real one comes back.
// The values are made up here: private addresses, and names put together from parts.

const V4 = [10, 66, 7, 42].join(".")
const V6 = ["fd12", "3456", "789a", "", "1a2b"].join(":")
const DOMAIN = ["unlisted-lab", "net"].join(".")
const HOST = `node7.${DOMAIN}`

const look = (text: string, kind: Kind = "text") => shown(maskValue(text, kind))

describe("mask formats", () => {
  it.each<[string, string, string, Kind?]>([
    ["IPv4", V4, "***.***.***.42"],
    ["IPv4 with a port", `${V4}:8080`, "***.***.***.42:8080"],
    ["IPv4 range", `${V4}/24`, "***.***.***.42/24"],
    ["IPv4 in a regex", V4.replaceAll(".", "\\."), "***.***.***.42"],
    ["IPv6", V6, "****:…:1a2b"],
    ["IPv6 with a port", `[${V6}]:8080`, "[****:…:1a2b]:8080"],
    ["host", HOST, "****.net"],
    ["host with a port", `${HOST}:8443`, "****.net:8443"],
    ["host without a dot, as an address", "myserver:5672", "****:5672", "address"],
    ["URL", `https://${HOST}/v1/chat?key=abc#part`, "https://****.net"],
    ["URL with credentials", `amqp://casey:pass@${HOST}:5672/vhost`, "amqp://****.net:5672"],
    ["URL with an IPv4", `http://${V4}:11434/api`, "http://***.***.***.42:11434"],
    ["URL with an IPv6", `http://[${V6}]:11434/api`, "http://[****:…:1a2b]:11434"],
    ["documentation URL", "https://llm.example.com/v1?token=abc", "https://llm.example.com"],
    ["email", `casey@${DOMAIN}`, "c***@***"],
    ["path", `/srv/${DOMAIN}/x.log`, "….log", "path"],
    ["username", "caseyops", "…yops", "user"],
    ["short username", "bob", "…b", "user"],
    ["text around it", `Mail casey@${DOMAIN}, or see https://${HOST}/a (${V4}).`, "Mail c***@***, or see https://****.net (***.***.***.42)."],
  ])("%s", (_, text, mask, kind = "text") => {
    const masked = maskValue(text, kind)
    expect(shown(masked)).toBe(mask)
    expect(isMasked(masked)).toBe(true)
    expect(unmaskText(masked)).toBe(text)
    expect(reveal(masked)).toBe(text)
  })

  it.each([
    "127.0.0.1", "127.8.9.10:2112", "0.0.0.0", "0.0.0.0:22", "::1", "[::1]:2112", "::", "192.0.2.10", "198.51.100.7", "203.0.113.0/24", "2001:db8::1", "2001:db8::/32", "::ffff:127.0.0.1",
    "localhost:9090", "example.com", "www.example.org","http://127.0.0.1:11434", ":8080", "8080", "", "${GIDEON_HOST}",
  ])("shows %s in full", (text) => {
    expect(maskValue(text, "text")).toBe(text)
    expect(maskValue(text, "address")).toBe(text)
  })

  it.each(["192.0.3.10", "198.51.101.7", "203.0.114.1", "128.0.0.1", "0.0.0.1", "2001:db9::1", "::2", "::ffff:10.66.7.42"])("masks %s, just outside of the ranges", (ip) => {
    expect(look(ip)).not.toContain(ip)
  })

  it.each(["OpenSSH_8.9p1", "index.html", "12:30:45", "2026-03-14T02:10:00Z", "^(.+)$", "admin@example.com", "999.1.1.1", "versions.http", "core.analyst.enabled"])("leaves %s alone", (text) => {
    expect(maskValue(text, "text")).toBe(text)
  })

  it("takes names of scripts in bait for files", () => {
    expect(look("wget install.sh", "bait")).toBe("wget install.sh")
    expect(look(`curl http://${HOST}/install.sh`, "bait")).toBe("curl http://****.net")
  })

  it("finishes quickly on long hostile text", () => {
    const start = performance.now()
    for (const part of ["a.", "a-", ":", "1.", "x@", "http://", "[", "\\.", "‹0"]) maskValue(part.repeat(50_000), "text")
    expect(performance.now() - start).toBeLessThan(20_000)
  })
})

describe("putting values back", () => {
  it("refuses a mask without its ID, a changed one, and an unknown one", () => {
    const masked = maskValue(V4, "text")
    const id = masked.slice(0, masked.indexOf("›") + 1)
    for (const text of [
      "***.***.***.42", "****:…:1a2b", "****.net", "https://****.net:8443", "c***@***", "….log", "••••", "****",
      masked.replace("42", "43"), `${id}`, `${id}${V4}`, "‹0aaaaaaaaa›***.***.***.42", LOCKED, `${LOCKED}••••`,
    ]) expect(() => unmaskText(text), text).toThrow(StaleMask)
  })

  it("keeps the text around a mask, and takes what replaced it", () => {
    const text = maskValue(`allow ${V4} only`, "text")
    expect(unmaskText(text.replace("allow", "deny"))).toBe(`deny ${V4} only`)
    expect(unmaskText("allow 192.0.2.4 only")).toBe("allow 192.0.2.4 only")
  })

  it("does not take a mask in a file for one of its own", () => {
    const text = "***.***.***.42 ••••"
    expect(unmaskText(maskValue(text, "text"))).toBe(text)
  })

  it("restores objects, with their keys", () => {
    const tree = { [HOST]: [V4, { address: `${V4}:22`, logsPath: "/srv/a.log" }], n: 5, none: null }
    const masked = maskTree(tree, settingKind)
    expect(JSON.stringify(masked)).not.toMatch(/10\.66|unlisted|srv/)
    expect(unmaskTree(masked)).toEqual(tree)
  })

  it("restores YAML with its comments and quotes, also a value that needs quotes", () => {
    const yaml = `# at ${HOST}\naddress: "${V4}:22" # ${V4}\nlogsPath: '/srv/it: logs/a.log'\nlist:\n  - ${V6}\n`
    const masked = maskYaml(yaml, serviceKind)
    expect(masked).not.toMatch(/10\.66|unlisted|srv|fd12/)
    expect(unmaskYaml(masked)).toBe(yaml)
    const token = (YAML.parse(masked) as { logsPath: string }).logsPath
    expect(YAML.parse(unmaskYaml(`logsPath: ${token}\n`))).toEqual({ logsPath: "/srv/it: logs/a.log" })
  })

  it("names no real value in an error", () => {
    const used = new Map([[V4, "***.***.***.42"]])
    expect(errorText(new Error(`bad: ${V4} at ${HOST} in '/srv/lab/a.yaml'`), used)).toBe("bad: ***.***.***.42 at ****.net in '…yaml'")
  })
})

describe("secrets", () => {
  it("shows the host of a secret URL only, and never reveals it", () => {
    const locked = lockedUrl(`https://${HOST}/hooks/EXAMPLE-SECRET`)
    expect(locked).toBe(`${LOCKED}https://****.net`)
    expect(lockedUrl("https://hooks.example.com/EXAMPLE-SECRET?key=1")).toBe(`${LOCKED}https://hooks.example.com`)
    expect(canReveal(locked)).toBe(false)
    expect(reveal(locked)).toBeNull()
    expect(reveal(locked + maskValue(V4, "text"))).toBeNull()
  })

  it("reveals nothing that is not a mask", () => {
    for (const v of [undefined, null, 5, {}, "", V4, "***.***.***.42", "‹0aaaaaaaaa›***.***.***.42"]) expect(reveal(v)).toBeNull()
  })
})
