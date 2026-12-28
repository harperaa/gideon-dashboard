import { constants } from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import { isSha256 } from "@/lib/analyst"
import { parseReport, parseStatic, type StaticAnalysis, type StoredStatic } from "@/lib/static-analysis"
import { maskOut } from "./always-mask"
import { fetchStatic, parseObject } from "./analyst"
import { readCore } from "./config"
import { GIDEON_ROOT, gideonEnv } from "./paths"

// The stored static analysis of a file: asked from gideon's analyst listener, or else read
// from the report `gideon analyze` wrote, for versions without that endpoint and reports
// from before it. Reports are only read, and named by a checked SHA-256.

const DIRECTORY_VAR = "ANALYSIS_REPORTS_DIRECTORY"
/** What `gideon analyze` uses when nothing is set. */
const DEFAULT_DIRECTORY = "./reports"
export const MAX_REPORT_BYTES = 1024 * 1024

/**
 * Where the reports are, found as gideon does: GIDEON_ANALYSIS_REPORTS_DIRECTORY, else
 * core.analyst.reportsDirectory, else ./reports; relative to GIDEON_DIR.
 */
export async function reportsDirectory(): Promise<string> {
  let dir = gideonEnv(DIRECTORY_VAR)?.trim()
  if (!dir) {
    const set = await readCore().then(({ config }) => config.core.analyst?.reportsDirectory, () => null)
    dir = typeof set === "string" ? set.trim() : ""
    // The variable isn't set here, so only a default of the reference counts. Others are not expanded, as in gideon.
    const ref = /^\$\{(\w+)(?::-(.*))?\}$/.exec(dir)
    if (ref) dir = ref[1] === `GIDEON_${DIRECTORY_VAR}` ? (ref[2] ?? "").trim() : ""
  }
  return path.resolve(/*turbopackIgnore: true*/ GIDEON_ROOT, dir || DEFAULT_DIRECTORY)
}

const code = (e: unknown) => (e as NodeJS.ErrnoException).code

/** The report of a file from disk, or null. Reads a regular file in a real directory only: no link, device or pipe. */
export async function readReport(sha256: string, log: (m: string) => void = console.log): Promise<StaticAnalysis | null> {
  if (!isSha256(sha256)) return null // it becomes the file name
  // Never the path or the content: the reason is enough to find the cause.
  const refuse = (why: string) => {
    log(`static report: ${why}`)
    return null
  }
  let handle: fs.FileHandle | undefined
  try {
    const dir = await reportsDirectory()
    if (!(await fs.lstat(dir)).isDirectory()) return refuse("the report directory is a link or a file")
    handle = await fs.open(path.join(/*turbopackIgnore: true*/ dir, `${sha256}.json`), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = await handle.stat()
    if (!stat.isFile()) return refuse("not a regular file")
    if (stat.size > MAX_REPORT_BYTES) return refuse("larger than 1 MiB")
    const report = parseObject(await handle.readFile("utf8"))
    if (!report) return refuse("not valid JSON")
    if (report.sha256 !== sha256) return refuse("describes another file")
    return parseReport(maskOut(report)) // it shortens the texts
  } catch (e) {
    return code(e) === "ENOENT" ? null : refuse(`cannot be read (${code(e) ?? "error"})`)
  } finally {
    await handle?.close()
  }
}

/** From gideon, else from disk; null when neither has one. */
export async function storedStatic(sha256: string, signal?: AbortSignal): Promise<StoredStatic> {
  const answer = await fetchStatic(sha256, { signal })
  const found = parseStatic(maskOut(answer)) ??(await readReport(sha256))
  return { static: found, ...(answer === "unauthorized" ? { problem: answer } : {}) }
}
