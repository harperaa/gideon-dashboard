import fs from "node:fs/promises"
import { afterEach, expect, it, vi } from "vitest"
import { setup } from "./always-mask-fixture"
import { ev } from "./thread-events"

afterEach(() => vi.restoreAllMocks())

it("a read of the log that a test left behind isn't what the next one gets", async () => {
  const events = [ev({ ID: "s-0", Command: "id" })]
  const first = await setup({ events })
  const before = await import("@/lib/server/events")
  let release = () => {}
  const held = new Promise<void>((r) => (release = r))
  const stat = fs.stat
  const spy = vi.spyOn(fs, "stat").mockImplementationOnce((async (file: string) => {
    await held
    return stat(file)
  }) as typeof fs.stat)
  const late = before.loadEvents()
  await vi.waitFor(() => expect(spy).toHaveBeenCalledOnce())
  first.cleanup()

  const second = await setup({ events })
  try {
    const next = (await import("@/lib/server/events")).loadEvents()
    release()
    expect((await next).events.map((e) => e.ID)).toEqual(["s-0"])
    expect((await late).events).toEqual([]) // its log is gone
  } finally {
    second.cleanup()
  }
})
