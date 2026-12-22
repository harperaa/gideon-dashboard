import YAML, { isAlias, isCollection, isMap, isNode, isScalar, isSeq, type Document, type Node } from "yaml"
import { isSecretStatus, REDACTED, secretStatus } from "@/lib/secrets"
import type { SecretStatus } from "@/lib/types"
import { stringifyOpts } from "@/lib/yaml"

// Secrets in gideon.yaml and the service files never leave the host. Everything the
// browser gets goes through redactYaml / describeSecrets, and everything it sends back
// goes through restoreSecrets, which puts the on-disk values in place again.

type Path = unknown[]

/** What counts as a secret in one kind of file. */
export interface SecretRules {
  /** Secret settings of gideon's configuration reference. */
  known: string[]
  /** Text shown to attackers. URLs with credentials there are bait, not secrets. */
  isDecoy?: (path: Path) => boolean
}

export const CORE_SECRETS: SecretRules = {
  known: [
    "core.gideon-cloud.auth-token",
    "core.mcp-deploy.auth-token",
    "core.analyst.apiKey",
    "core.analyst.chat.bearerToken",
    "core.detonation.api.bearerToken",
    "core.tracings.liveEvents.bearerToken",
    "core.tracings.rabbit-mq.uri",
  ],
}

const DECOY_SECTIONS = ["description", "serverName", "serverVersion", "banner", "commands", "fallbackCommand", "tools", "ftp"]

export const SERVICE_SECRETS: SecretRules = {
  known: ["plugin.openAISecretKey"],
  isDecoy: (path) => DECOY_SECTIONS.includes(String(path[0])) || (path[0] === "plugin" && /prompt$/i.test(String(path.at(-1)))),
}

/** Backstop for settings the lists do not know yet. */
const SECRET_NAME = /token|secret|passw|passphrase|credential|(api|private|access)[-_]?key/i
/** passwordRegex says which logins a decoy accepts. */
const NOT_SECRET_NAME = /regex$/i
/** A URL with userinfo, or with a key or token in its query. */
const SECRET_URL = /[a-z][\w+.-]*:\/\/\S*@|[a-z][\w+.-]*:\/\/\S*[?&][^=&\s]*(token|secret|passw|key|signature)[^=&\s]*=[^&\s]/i

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)

function isSecretPath(path: Path, rules: SecretRules) {
  const p = path.filter((k) => k !== "<<")
  const name = String(p.at(-1) ?? "")
  return rules.known.includes(p.join(".")) || (SECRET_NAME.test(name) && !NOT_SECRET_NAME.test(name))
}

/** Status of the value at `path`, or null when it is not a secret. */
function statusOf(path: Path, value: unknown, rules: SecretRules): SecretStatus | null {
  if (value === REDACTED) return { set: true, source: "literal" }
  const secret =
    isSecretPath(path, rules) &&
    typeof value !== "boolean" &&
    // Limits such as maxResponseTokens.
    !(typeof value === "number" && /tokens$/i.test(String(path.at(-1))))
  const secretUrl = typeof value === "string" && !rules.isDecoy?.(path) && SECRET_URL.test(value)
  return secret || secretUrl || isSecretStatus(value) ? secretStatus(value) : null
}

/** A URL for the browser: hidden when it carries credentials. */
export const hideSecretUrl = (url: string) => (SECRET_URL.test(url) ? REDACTED : url)

const keyOf = (key: unknown) => (isScalar(key) ? key.value : key)

/**
 * The nodes holding secrets. Aliases are followed, so a secret defined under an
 * unrelated key and referenced with *name is found where it is defined, too.
 */
function findSecrets(doc: Document, rules: SecretRules): Map<unknown, SecretStatus> {
  const found = new Map<unknown, SecretStatus>()
  const walk = (node: unknown, path: Path, parents: unknown[]) => {
    const target = isAlias(node) ? node.resolve(doc) : node
    if (!isNode(target) || parents.includes(target)) return
    const status = path.length ? statusOf(path, isScalar(target) ? target.value : target.toJS(doc), rules) : null
    if (status) {
      found.set(node, status)
      found.set(target, status)
      return
    }
    const next = [...parents, target]
    if (isMap(target)) for (const p of target.items) walk(p.value, [...path, keyOf(p.key)], next)
    else if (isSeq(target)) target.items.forEach((item, i) => walk(item, [...path, i], next))
  }
  walk(doc.contents, [], [])
  return found
}

/**
 * Where the secrets are written in the document. A secret inside a list is
 * reported as the whole list: entries have no identity, so after a reorder a
 * secret could otherwise be put back next to another entry's host.
 */
function secretPaths(doc: Document, rules: SecretRules): Path[] {
  const found = findSecrets(doc, rules)
  const out: Path[] = []
  const walk = (node: unknown, path: Path, list: Path | null) => {
    if (found.has(node)) out.push(list ?? path)
    else if (isMap(node)) for (const p of node.items) walk(p.value, [...path, keyOf(p.key)], list)
    else if (isSeq(node)) node.items.forEach((item, i) => walk(item, [...path, i], list ?? path))
  }
  walk(doc.contents, [], null)
  return out
}

/** Applies `fn` to every comment line; true when one changed. */
function mapComments(doc: Document, fn: (line: string) => string): boolean {
  let changed = false
  const edit = (n: { comment?: string | null; commentBefore?: string | null }) => {
    for (const k of ["commentBefore", "comment"] as const) {
      const old = n[k]
      if (!old) continue
      const next = old.split("\n").map(fn).join("\n")
      if (next === old) continue
      n[k] = next
      changed = true
    }
  }
  edit(doc)
  YAML.visit(doc, { Node: (_, node) => edit(node) })
  return changed
}

/** Texts of a literal secret long enough to be searched for in comments. */
function literalTexts(value: unknown): string[] {
  if (value && typeof value === "object") return Object.values(value).flatMap(literalTexts)
  const text = String(value ?? "").trim()
  return text.length >= 6 ? [text] : []
}

/** Hides secrets in a comment line: known values, URLs and commented-out settings. */
function redactComment(line: string, literals: string[], rules: SecretRules): string {
  let out = line
  for (const l of literals) out = out.split(l).join(REDACTED)
  out = out.replace(/[a-z][\w+.-]*:\/\/\S+/gi, hideSecretUrl)
  const m = /^(\s*(?:-\s+)?["']?([\w.-]+)["']?\s*[:=]\s*)(\S.*)$/.exec(out)
  if (!m) return out
  let value: unknown = m[3]
  try {
    value = YAML.parse(m[3])
  } catch {
    // Not YAML: judge the text itself.
  }
  const status = value === REDACTED ? null : statusOf([m[2]], value, rules)
  return status?.set && status.source === "literal" ? `${m[1]}"${REDACTED}"` : out
}

function redactDoc(doc: Document, rules: SecretRules): { changed: boolean; comments: Map<string, string[]> } {
  const found = findSecrets(doc, rules)
  const literals: string[] = []
  let changed = false
  YAML.visit(doc, {
    Node: (_, node) => {
      const status = found.get(node)
      if (isAlias(node) || !status?.set || status.source !== "literal") return
      literals.push(...literalTexts(node.toJS(doc)))
      const mark = new YAML.Scalar(REDACTED)
      mark.type = "QUOTE_DOUBLE"
      mark.anchor = node.anchor
      mark.comment = node.comment
      mark.commentBefore = node.commentBefore
      mark.spaceBefore = node.spaceBefore
      changed = true
      return mark
    },
  })
  // Longest first, so a secret containing another one is hidden as a whole.
  literals.sort((a, b) => b.length - a.length)
  const comments = new Map<string, string[]>()
  const commentsChanged = mapComments(doc, (line) => {
    const out = redactComment(line, literals, rules)
    if (out !== line) comments.set(out, [...(comments.get(out) ?? []), line])
    return out
  })
  return { changed: changed || commentsChanged, comments }
}

/**
 * The YAML text and its parsed value with every literal secret replaced by
 * REDACTED. "${VAR}" references, comments and all other settings are kept.
 * The value is read from the redacted document, never from the original.
 */
export function redactYaml(source: Document, raw: string, rules: SecretRules): { raw: string; value: unknown } {
  const doc = source.clone()
  const { changed } = redactDoc(doc, rules)
  return { raw: changed ? doc.toString(stringifyOpts) : raw, value: doc.toJS() }
}

/** Replaces every secret of a redacted config by its SecretStatus. */
export function describeSecrets(value: unknown, rules: SecretRules, path: Path = []): unknown {
  const status = path.length ? statusOf(path, value, rules) : null
  if (status) return status
  if (Array.isArray(value)) return value.map((v, i) => describeSecrets(v, rules, [...path, i]))
  if (!isObj(value)) return value
  const out = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, describeSecrets(v, rules, [...path, k])]))
  for (const known of rules.known) {
    const cut = known.lastIndexOf(".")
    const key = known.slice(cut + 1)
    if (known.slice(0, cut) === path.join(".") && !(key in out)) out[key] = { set: false } satisfies SecretStatus
  }
  return out
}

/** Path of the first secret that is not a "${VAR}" reference, for refusing a new file. */
export function findLiteralSecret(value: unknown, rules: SecretRules, path: Path = []): string | null {
  const status = path.length ? statusOf(path, value, rules) : null
  if (status) return status.set && status.source === "literal" ? path.join(".") : null
  if (!value || typeof value !== "object") return null
  for (const [k, v] of Object.entries(value)) {
    const hit = findLiteralSecret(v, rules, [...path, k])
    if (hit) return hit
  }
  return null
}

function sameValue(a: unknown, b: unknown) {
  if (isScalar(a) && isScalar(b)) return a.value === b.value
  return isAlias(a) && isAlias(b) && a.source === b.source
}

/**
 * Secrets are read-only in the dashboard. Whatever the browser submits for one (the
 * placeholder, a status object, nothing, or a new value), the on-disk value is
 * written back; a secret that is not on disk is not added. This also covers
 * comment lines that were redacted. Returns true when `doc` was changed.
 */
export function restoreSecrets(doc: Document, disk: Document, rules: SecretRules): boolean {
  let changed = false
  for (const path of [...secretPaths(disk, rules), ...secretPaths(doc, rules)]) {
    const kept = disk.getIn(path, true)
    const current = doc.getIn(path, true)
    if (!isNode(kept)) {
      const unset = current === undefined || (isScalar(current) && (current.value === "" || current.value === null))
      if (!unset) changed = doc.deleteIn(path) || changed
      continue
    }
    if (sameValue(kept, current)) continue
    const node = kept.clone() as Node
    if (isNode(current)) {
      node.comment = current.comment
      node.commentBefore = current.commentBefore
    }
    // "section:" without a value is null; setIn only creates missing parents.
    if (doc.contents && !isCollection(doc.contents)) doc.contents = doc.createNode({})
    for (let i = 1; i < path.length; i++) {
      const parent = doc.getIn(path.slice(0, i), true)
      if (isScalar(parent) && parent.value === null) doc.setIn(path.slice(0, i), doc.createNode({}))
    }
    doc.setIn(path, node)
    changed = true
  }
  const { comments } = redactDoc(disk.clone(), rules)
  const commentsChanged = mapComments(doc, (line) => (line.includes(REDACTED) ? (comments.get(line)?.shift() ?? line) : line))
  return changed || commentsChanged
}
