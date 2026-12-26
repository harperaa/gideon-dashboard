// The docs page. Its content has both languages side by side in src/lib/docs; this makes the
// dictionary from those pairs. Relative imports with extensions, as scripts/check-i18n.mjs
// loads this file in plain Node.
import { GLOSSARY, GROUPS, PLACES } from "../../docs/glossary.ts"
import { CONCEPTS, DIAGRAM_TEXT, HOWTOS, PAGE_TEXT } from "../../docs/guide.ts"
import type { Text } from "../../docs/types.ts"

const texts: Text[] = [
  ...GLOSSARY.flatMap((e) => [e.term, e.def, e.why]),
  ...GROUPS.map((g) => g.title),
  ...Object.values(PLACES).map((p) => p.title),
  ...CONCEPTS.flatMap((c) => [c.title, ...c.body]),
  ...HOWTOS.flatMap((h) => [h.title, h.intro, ...h.steps.flatMap((s) => (s.link ? [s.text, s.link.label] : [s.text]))]),
  ...Object.values(DIAGRAM_TEXT),
  ...Object.values(PAGE_TEXT),
]

const d: Record<string, string> = {
  ...Object.fromEntries(texts),

  "询问此页面": "Ask about this page",
  "分析员根据本页中与问题相关的段落和一般安全知识回答，看不到你的事件。与其他分析员问题共用次数限制":
    "The analyst answers from the parts of this page that match your question and general security knowledge. It can't see your events. Shares its limit with other analyst questions",
  "回答过长，仅显示开头部分": "The answer was too long. Only its beginning is shown",
  "例如：为什么被截断的文件哈希不可信？": "e.g. Why can't I trust the hash of a truncated file?",
}

export default d
