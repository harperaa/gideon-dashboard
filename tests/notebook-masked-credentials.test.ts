import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { hasRef } from "@/lib/mask-ref"
import { credentialItem, itemHref } from "@/lib/notebook/items"
import { credentialValue, keyOf, type Investigation, type NotebookIndex } from "@/lib/notebook/types"
import type { Own } from "./always-mask-fixture"
import { expectClean, HOST, LISTS, startMasked, USER, V4, V6 } from "./mask-checks"

// A pair of a username and a password is kept as JSON, in which a backslash or a line break is
// escaped. The mask that stands for a listed value in it has the text without those escapes.

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }))

let own: Own
beforeEach(async () => {
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {})
  own = await startMasked([], LISTS.ips)
})
afterEach(() => {
  own.cleanup()
  vi.restoreAllMocks()
})

/** As `base64` writes it, with the host name on both sides of a line break. */
const wrapped = Buffer.from(`user ${USER} at ${V4} ${"x".repeat(18)} ${HOST} ${"y".repeat(60)}`).toString("base64").replace(/.{76}/g, "$&\n")
const PASSWORDS: [string, string][] = [
  ["escaped dots", V4.replaceAll(".", "\\.")],
  ["hexadecimal escapes", V4.replaceAll(".", "\\x2e")],
  // As a part of JSON, this would be read as the address itself.
  ["Unicode escapes", V4.replaceAll(".", "\\u002e")],
  ["an escaped host name", `ssh ${HOST.replaceAll(".", "\\.")} "now"`],
  ["base64 in several lines", wrapped],
  ["no escapes", V6],
  ["escapes beside the value", `C:\\new\t"${V4}"\r\n\\`],
]

describe.each(PASSWORDS)("a credential with %s", (_, password) => {
  /** What the "+" of the page sends: it has the event as it was masked. */
  async function add(user: string) {
    const { maskOut } = await import("@/lib/server/always-mask")
    const shown = maskOut({ User: user, Password: password })
    expect(hasRef(shown.Password)).toBe(true)
    expectClean(shown.Password, "event")
    const item = credentialItem(shown.User, shown.Password)
    return { item, ...(await own.post<{ id: string }>("/api/notebook", { op: "addItem", title: "Case", item })) }
  }

  it("can be added, and is saved as it was", async () => {
    for (const user of ["root", USER, "DOMAIN\\root"]) {
      const { status, body } = await add(user)
      expect([status, Object.keys(body)]).toEqual([200, ["id"]])
      const { readNotebook } = await import("@/lib/server/notebook/store")
      expect((await readNotebook()).investigations[0].items[0].value).toBe(credentialValue(user, password))
    }
  })

  it("is masked in the answers, and known again by the page it came from", async () => {
    const { item, body: { id } } = await add("root")
    const index = await own.get<NotebookIndex>("/api/notebook")
    const inv = await own.get<Investigation>(`/api/notebook/investigations/${id}`)
    expectClean(JSON.stringify([index, inv]), "answers")
    expect(index.members[keyOf(item.type, item.value)!]).toEqual([0])
    // The link to its events has the password as they have it.
    const { resolveText } = await import("@/lib/server/always-mask")
    const href = new URL(itemHref(inv.items[0])!, "http://localhost")
    expect(resolveText(href.searchParams.get("password")!)).toBe(password)
    // It can be commented on by the key in the answer.
    const { status } = await own.post("/api/notebook", { op: "addComment", investigation: id, key: inv.items[0].key, body: "x" })
    expect(status).toBe(200)
  })
})
