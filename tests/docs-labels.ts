import fs from "node:fs"
import path from "node:path"
import { translator } from "@/lib/i18n"

// Finds the labels the dashboard shows, for the test that the glossary explains them all.

const SRC = path.resolve(import.meta.dirname, "../src")
/** The dictionaries, and the docs themselves. */
const SKIP = /^(lib\/i18n|lib\/docs|components\/docs|app\/docs|components\/ui|hooks|app\/api\/dev)\//
export const SOURCES = (fs.readdirSync(SRC, { recursive: true }) as string[])
  .filter((f) => /\.tsx?$/.test(f) && !SKIP.test(f))
  .map((file) => ({ file, text: fs.readFileSync(path.join(SRC, file), "utf8") }))

const en = translator("en")
const COMMENTS = /\/\*[\s\S]*?\*\/|(?<=^|\s)\/\/[^\n]*/g
const CJK = /[\u3400-\u9fff]/

/** Short and not a sentence, a question or a message with values in it. */
const labelLike = (text: string) => !!text && !/[{}]|[.…?:!。]$/.test(text) && text.split(/\s+/).length <= 4

/** Every label and the file it is in: i18n keys with a label-like English text, and the untranslated ones. */
export function uiLabels(): Map<string, string> {
  const out = new Map<string, string>()
  for (const { file, text } of SOURCES) {
    if (/^(app\/api|lib\/server)\//.test(file)) continue // error messages
    const code = text.replace(COMMENTS, "")
    for (const m of code.matchAll(/"((?:[^"\\\n]|\\.)*)"/g)) {
      if (!CJK.test(m[1])) continue
      const key = JSON.parse(m[0]) as string
      if (labelLike(en(key).trim())) out.set(key, file)
    }
    if (!file.endsWith(".tsx")) continue
    // Not translated: label="ASN", label: "ASN" and <dt>ASN</dt>.
    for (const m of code.matchAll(/\b(?:label|title)(?:=|: )"([A-Z][^"\n]*)"|<(\w+)[^<>{}]*>([A-Z][\w &.-]*)<\/\2>/g)) {
      const label = m[1] ?? m[3]
      if (!CJK.test(label) && labelLike(label)) out.set(label, file)
    }
  }
  return out
}
