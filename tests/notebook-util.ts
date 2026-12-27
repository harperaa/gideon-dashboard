import fs from "node:fs"
import os from "node:os"
import path from "node:path"

/** An empty data directory of its own for one test. */
export const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "notebook-"))
