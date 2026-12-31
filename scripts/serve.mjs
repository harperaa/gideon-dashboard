// Starts the Next.js server on localhost, unless DASHBOARD_HOST names another address:
//
//   pnpm dev | pnpm start                    127.0.0.1
//   DASHBOARD_HOST=0.0.0.0 pnpm start        every IPv4 interface (what the Docker image does)
//
// `next dev` and `next start` listen on every interface by default, and only their -H flag
// changes that: no environment variable does. The variable has a name of its own because some
// shells and build tools set HOST or HOSTNAME themselves, and nobody would have chosen that.
// It must come from the real environment: .env.local is read by Next.js later. So is PORT.
// Other arguments go to Next.js, for example `pnpm start -p 3001`.
import { createRequire } from "node:module"
import { closeUpgrades } from "./close-upgrades.mjs"

const [mode, ...rest] = process.argv.slice(2)
if (mode !== "dev" && mode !== "start") {
  console.error("Usage: node scripts/serve.mjs <dev|start> [Next.js options]")
  process.exit(1)
}
if (rest.some((a) => /^(-H|--hostname(=|$))/.test(a))) {
  console.error("Set the listen address with DASHBOARD_HOST, not -H. For example: DASHBOARD_HOST=0.0.0.0 pnpm start")
  process.exit(1)
}

const host = process.env.DASHBOARD_HOST?.trim() || "127.0.0.1"
process.env.DASHBOARD_HOST = host // for the warning in src/lib/server/login.ts

// Before Next.js opens the port. `next dev` needs upgrades for hot reload.
if (mode === "start") closeUpgrades()

// src/lib/server/shutdown.ts ends the server. Until that is loaded there is nothing to finish.
// The handlers are needed from the start: as PID 1, a process without one ignores the signal.
if (mode === "start") {
  process.env.NEXT_MANUAL_SIG_HANDLE = "true"
  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.on(signal, () => {
      const stop = globalThis[Symbol.for("gideon-dashboard.stop")]
      if (stop) stop(signal)
      else process.exit(0)
    })
  }
}

// In this process, so that signals (docker stop) reach it directly.
const require = createRequire(import.meta.url)
const next = require.resolve("next/dist/bin/next")
process.argv = [process.execPath, next, mode, "-H", host, ...rest]
require(next)
