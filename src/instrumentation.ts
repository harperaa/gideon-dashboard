export async function register() {
  // Background jobs need Node APIs (fs, crypto) and must run once per server process.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // First: Next.js handles no request until register() is done.
    const { installBodyGate } = await import("./lib/server/body-gate")
    installBodyGate()
    const { installShutdown } = await import("./lib/server/shutdown")
    installShutdown()
    const { loginWarnings } = await import("./lib/server/login")
    for (const w of loginWarnings()) console.warn(`[login] ${w}`)

    const otx = await import("./lib/server/otx/store")
    const opencti = await import("./lib/server/opencti/store")
    for (const [name, { cleanUp }] of Object.entries({ otx, opencti })) {
      try {
        cleanUp()
      } catch (e) {
        console.error(`${name}: temp files could not be deleted:`, (e as NodeJS.ErrnoException).code ?? "error")
      }
    }

    const { startAlertEngine } = await import("./lib/server/alerts/engine")
    await startAlertEngine()
    const { startStatsWarmer } = await import("./lib/server/stats-cache")
    startStatsWarmer()
  }
}
