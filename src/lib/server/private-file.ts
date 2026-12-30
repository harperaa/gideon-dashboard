import { randomBytes } from "node:crypto"
import fs from "node:fs"
import path from "node:path"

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
