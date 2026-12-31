// Loaded into the real server by tests/shutdown.test.ts and tests/close-upgrades.test.ts (node
// --import). Renaming to or writing a file whose path ends with one of SLOW_FILES (comma-separated)
// takes SLOW_MS longer, "never" for ever. So does reading one of SLOW_READS.
// Each of these is announced on stdout when it begins.
import fs from "node:fs/promises"

const list = (name) => process.env[name]?.split(",") ?? []
for (const [name, target, kind, files] of [["rename", 1, "write", list("SLOW_FILES")], ["writeFile", 0, "write", list("SLOW_FILES")], ["readFile", 0, "read", list("SLOW_READS")]]) {
  const real = fs[name]
  fs[name] = async (...args) => {
    if (files.some((f) => String(args[target]).endsWith(f))) {
      console.log(`slow ${kind}: ${args[target]}`)
      await new Promise((resolve) => process.env.SLOW_MS !== "never" && setTimeout(resolve, Number(process.env.SLOW_MS)))
    }
    return real(...args)
  }
}
