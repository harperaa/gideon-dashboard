import { randomBytes } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { dataDir } from "@/lib/purge/core"

export const inDataDir = (name: string) => path.join(/*turbopackIgnore: true*/ dataDir(), name)

/** Null when there is no such file. Throws when it can't be read. */
export function readFile(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8")
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null
    throw e
  }
}

/** Deletes the temp files of writes that a crash cut off. They have what the file was going to have. */
export function removeUnfinished(file: string): void {
  const dir = path.dirname(file)
  const start = `${path.basename(file)}.`
  for (const name of fs.existsSync(dir) ? fs.readdirSync(/*turbopackIgnore: true*/ dir) : []) {
    if (name.startsWith(start) && /^[0-9a-f]{12}\.tmp$/.test(name.slice(start.length))) fs.rmSync(path.join(dir, name), { force: true })
  }
}

/**
 * Replaces a file that nobody else may read: temp file (0600), fsync, rename. It is done when
 * this returns, so nothing else of this process can come in between.
 */
export function writePrivate(file: string, text: string): void {
  fs.mkdirSync(/*turbopackIgnore: true*/ path.dirname(file), { recursive: true })
  const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`
  try {
    const fd = fs.openSync(tmp, "wx", 0o600)
    try {
      fs.writeFileSync(fd, text)
      fs.fchmodSync(fd, 0o600) // regardless of umask
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(tmp, file)
  } catch (e) {
    fs.rmSync(tmp, { force: true })
    throw e
  }
}
