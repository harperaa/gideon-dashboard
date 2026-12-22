import { isDeepStrictEqual } from "node:util"
import YAML, { isAlias, isMap, isScalar, isSeq, type Document, type YAMLMap } from "yaml"
import { checkFtpFiles, handlerError, type FtpFile, type ResponseEdit } from "@/lib/decoys/content"
import { docToYaml } from "@/lib/yaml"
import { parseDisk, readService, writeService } from "./config"
import { st } from "./lang"

// Saves the bait of one service: the file tree of an FTP service or handlers of an HTTP
// one. Only those nodes of the YAML on disk are changed, so comments, secrets and every
// other setting stay as they are and never pass through the browser.

/** The service does not exist. */
export class NoService extends Error {}

/** The bait on disk is no longer what the browser loaded. Nothing was written. */
export class StaleContent extends Error {
  constructor() {
    super(st("内容已在服务器上被修改，请放弃更改后重新编辑"))
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)
const isObjects = (v: unknown): v is Record<string, unknown>[] => Array.isArray(v) && v.every(isObj)
const isEmpty = (v: unknown) => v === undefined || v === null || v === ""
const resolve = (doc: Document, node: unknown) => (isAlias(node) ? node.resolve(doc) : node)

/** The key's value, changed in place so that its style and comments are kept. */
function setValue(doc: Document, map: YAMLMap, key: string, value: unknown) {
  if (!map.has(key)) map.add(doc.createPair(key, value))
  else map.set(key, isScalar(map.get(key, true)) && typeof value !== "object" ? value : doc.createNode(value))
}

function setFiles(doc: Document, files: FtpFile[], base: unknown) {
  const { entries, tree } = checkFtpFiles(files, st)
  if (tree) throw new Error(`ftp.files: ${tree}`)
  for (const [i, errors] of entries) {
    const [field, error] = Object.entries(errors)[0]
    throw new Error(`ftp.files #${i + 1} ${field}: ${error}`)
  }

  const ftp = resolve(doc, doc.get("ftp", true))
  const list = isMap(ftp) ? resolve(doc, ftp.get("files", true)) : undefined
  const old = isSeq(list) ? list.items.map((node) => ({ node, value: JSON.parse(JSON.stringify(resolveJs(doc, node))) })) : []
  if (!isDeepStrictEqual(old.map((o) => o.value), base)) throw new StaleContent()

  // Entries are matched by path, so a moved or edited one keeps its comments.
  const byPath = new Map(old.map((o) => [o.value?.path, o]))
  const items = files.map((file) => {
    const entry = Object.fromEntries(Object.entries(file).filter(([, v]) => !isEmpty(v)))
    const known = byPath.get(file.path)
    byPath.delete(file.path)
    if (!known) return doc.createNode(entry)
    if (isDeepStrictEqual(known.value, file)) return known.node
    if (!isMap(known.node)) return doc.createNode(entry)
    for (const key of Object.keys(known.value)) if (!(key in entry)) known.node.delete(key)
    for (const [key, value] of Object.entries(entry)) {
      if (!isDeepStrictEqual(known.value[key], value)) setValue(doc, known.node, key, value)
    }
    return known.node
  })

  if (isSeq(list)) {
    list.items = items
    if (!items.length && isMap(ftp)) ftp.delete("files")
  } else if (items.length) {
    const seq = new YAML.YAMLSeq(doc.schema)
    seq.items = items
    if (isMap(ftp)) ftp.set("files", seq)
    else {
      const section = new YAML.YAMLMap(doc.schema)
      section.set("files", seq)
      doc.set("ftp", section)
    }
  }
}

const resolveJs = (doc: Document, node: unknown) => (YAML.isNode(node) ? node.toJS(doc) : node)

function setResponses(doc: Document, edits: ResponseEdit[]) {
  for (const { rule, regex, was, wasBait, handler, bait } of edits) {
    const name = rule === "fallback" ? "fallbackCommand" : `commands #${Number(rule) + 1}`
    if (rule !== "fallback" && !(Number.isInteger(rule) && rule >= 0)) throw new Error(st("请求无效"))
    const error = isEmpty(handler) || typeof handler === "string" ? handlerError(handler, st) : st("必须是文本")
    if (error) throw new Error(`${name} handler: ${error}`)
    // `bait` is checked by writeService.

    const commands = resolve(doc, doc.get("commands", true))
    const node = rule === "fallback" ? doc.get("fallbackCommand", true) : isSeq(commands) ? commands.items[rule] : undefined
    // Changing what an alias points to would change other rules as well.
    if (isAlias(node)) throw new Error(st("{rule} 使用了 YAML 锚点，请在服务编辑器的 YAML 模式下修改", { rule: name }))
    if (!isMap(node)) throw new StaleContent()
    const current = node.toJS(doc) as Record<string, unknown>
    if ((current.regex ?? "") !== (regex ?? "") || (current.handler ?? "") !== (was ?? "") || (current.bait ?? "") !== (wasBait ?? "")) {
      throw new StaleContent()
    }
    for (const [key, value] of Object.entries({ handler, bait })) {
      if (isEmpty(value)) node.delete(key)
      else setValue(doc, node, key, value)
    }
  }
}

/** `update` is an unchecked ContentUpdate. */
export async function saveContent(file: string, update: unknown): Promise<void> {
  const service = await readService(file)
  if (!service) throw new NoService(st("未找到服务"))
  const doc = parseDisk(service.raw, file)
  const protocol = service.config?.protocol
  const { files, base, responses } = isObj(update) ? update : {}
  if (isObjects(files)) {
    if (protocol !== "ftp") throw new Error(st("{file} 不是 {protocol} 服务", { file, protocol: "FTP" }))
    setFiles(doc, files, base)
  } else if (isObjects(responses) && responses.length) {
    if (protocol !== "http") throw new Error(st("{file} 不是 {protocol} 服务", { file, protocol: "HTTP" }))
    setResponses(doc, responses as unknown as ResponseEdit[])
  } else throw new Error(st("请求无效"))
  await writeService(file, { raw: docToYaml(doc) })
}
