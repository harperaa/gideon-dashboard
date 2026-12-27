// Loaded into the real server by tests/shutdown.test.ts (node --import). Renaming to or writing
// a file whose path contains SLOW_FILES (comma-separated) takes SLOW_MS longer, "never" for ever.
// Each such write is announced on stdout when it begins.
import fs from "node:fs/promises"

const files = process.env.SLOW_FILES.split(",")
for (const [name, target] of [["rename", 1], ["writeFile", 0]]) {
  const real = fs[name]
  fs[name] = async (...args) => {
    if (files.some((f) => String(args[target]).endsWith(f))) {
      console.log(`slow write: ${args[target]}`)
      await new Promise((resolve) => process.env.SLOW_MS !== "never" && setTimeout(resolve, Number(process.env.SLOW_MS)))
    }
    return real(...args)
  }
}
