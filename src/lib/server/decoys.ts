import { DECOYS } from "@/lib/decoys"
import { listServicesRedacted, writeService } from "./config"
import { st } from "./lang"
import { writing } from "./shutdown"

/** Some of the files exist and overwriting them was not confirmed. Nothing was written. */
export class UnconfirmedOverwrite extends Error {
  constructor(readonly files: string[]) {
    super(st("{files} 已存在，需要逐个确认覆盖", { files: files.join(", ") }))
  }
}

const isNames = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string")

/**
 * Writes files of the decoy pack as services. Like `gideon scaffold`, it changes
 * nothing when a file exists (enabled or disabled), unless that file is named in
 * `overwrite`. Returns the names written.
 */
export async function addDecoys(files: unknown, overwrite: unknown = []): Promise<string[]> {
  if (!isNames(files) || !files.length || !isNames(overwrite)) throw new Error(st("请选择至少一个文件"))
  const decoys = [...new Set(files)].map((file) => {
    const decoy = DECOYS.get(file)
    if (!decoy) throw new Error(st("诱饵包中没有 {file}", { file }))
    return decoy
  })
  const existing = new Set((await listServicesRedacted()).map((s) => s.file))
  const unconfirmed = decoys.map((d) => d.file).filter((f) => existing.has(f) && !overwrite.includes(f))
  if (unconfirmed.length) throw new UnconfirmedOverwrite(unconfirmed)

  return writing(async () => {
    const written: string[] = []
    for (const { file, raw } of decoys) {
      try {
        // `create` refuses a file that appeared since the check.
        await writeService(file, { raw }, { create: !overwrite.includes(file) })
      } catch (e) {
        const error = (e as Error).message
        throw new Error(st("写入 {file} 失败：{error}。此前已写入 {n} 个文件", { file, error, n: written.length }))
      }
      written.push(file)
    }
    return written
  })
}
