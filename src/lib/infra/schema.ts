import { zh, type T } from "@/lib/i18n"
import { isMasked } from "@/lib/mask"
import SCHEMA from "./infra-spec.schema.json"

// Checks a value against gideon's own schema of an infrastructure spec. Only the keywords
// that schema uses are implemented; a test fails when a newer one needs more.

export interface SpecIssue {
  at: (string | number)[]
  message: string
  /** "unknown": a field gideon does not know. "type": the value has the wrong shape. */
  kind: "unknown" | "type" | "value"
}

/** A place as gideon writes it, such as "/modules/0/port". */
export const pointer = (at: readonly (string | number)[]) => `/${at.join("/")}`

export interface Schema {
  $ref?: string
  type?: "object" | "array" | "string" | "integer"
  enum?: string[]
  pattern?: string
  minLength?: number
  maxLength?: number
  minimum?: number
  maximum?: number
  items?: Schema
  minItems?: number
  maxItems?: number
  uniqueItems?: boolean
  required?: string[]
  properties?: Record<string, Schema>
  propertyNames?: Schema
  additionalProperties?: boolean | Schema
  oneOf?: Schema[]
}

export const SPEC_SCHEMA = SCHEMA as Schema
const DEFINITIONS = SCHEMA.definitions as Record<string, Schema>

/** What each pattern of the schema asks for. */
export const PATTERN_HINTS: Record<string, string> = {
  "^[a-z0-9][a-z0-9-]{0,40}$": "只能使用小写字母、数字和连字符，最多 41 个字符",
  "^[a-z0-9][a-z0-9-]{0,62}$": "只能使用小写字母、数字和连字符，最多 63 个字符",
  "^[A-Za-z0-9 ()._/+~-]{1,128}$": "最多 128 个字符：字母、数字、空格和 ( ) . _ / + ~ -",
  "^[a-z0-9]+(-[a-z0-9]+)*$": "只能使用小写字母和数字，中间用单个连字符分隔",
  "^(/[A-Za-z0-9._-]+)+$": "必须是绝对路径，只能包含字母、数字和 . _ -",
}

export const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)
export const resolveRef = (s: Schema): Schema => (s.$ref ? DEFINITIONS[s.$ref.slice("#/definitions/".length)] : s)

const TYPES: Record<NonNullable<Schema["type"]>, { is: (v: unknown) => boolean; message: string }> = {
  object: { is: isObj, message: "必须是对象" },
  array: { is: Array.isArray, message: "必须是列表" },
  string: { is: (v) => typeof v === "string", message: "必须是文本" },
  integer: { is: Number.isInteger, message: "必须是整数" },
}

/** Undefined values count as missing, so a form can clear a field that way. */
export function schemaIssues(value: unknown, t: T = zh, schema: Schema = SPEC_SCHEMA, at: SpecIssue["at"] = []): SpecIssue[] {
  const s = resolveRef(schema)
  const out: SpecIssue[] = []
  const add = (message: string, where = at, kind: SpecIssue["kind"] = "value") => out.push({ at: where, message, kind })
  if (s.type && !TYPES[s.type].is(value)) {
    add(t(TYPES[s.type].message), at, "type")
    return out
  }

  if (isMasked(value)) return out // the saved value, which the server checks
  if (typeof value === "string") {
    const length = [...value].length
    if (s.enum && !s.enum.includes(value)) add(t("可用的值：{values}", { values: s.enum.join(", ") }))
    if (length < (s.minLength ?? 0)) add(t("必填"))
    if (s.maxLength !== undefined && length > s.maxLength) add(t("最多 {n} 个字符", { n: s.maxLength }))
    if (s.pattern && !new RegExp(s.pattern).test(value)) add(value ? t(PATTERN_HINTS[s.pattern]) : t("必填"))
  } else if (typeof value === "number") {
    if (s.minimum !== undefined && value < s.minimum) add(t("不能小于 {n}", { n: s.minimum }))
    if (s.maximum !== undefined && value > s.maximum) add(t("不能大于 {n}", { n: s.maximum }))
  } else if (Array.isArray(value)) {
    if (value.length < (s.minItems ?? 0)) add(t("至少需要 {n} 个条目", { n: s.minItems! }))
    if (s.maxItems !== undefined && value.length > s.maxItems) {
      add(t("最多 {n} 个条目", { n: s.maxItems }))
      return out
    }
    if (s.uniqueItems && new Set(value).size < value.length) add(t("不能有重复的条目"))
    if (s.items) value.forEach((v, i) => out.push(...schemaIssues(v, t, s.items, [...at, i])))
  } else if (isObj(value)) {
    const has = (key: string) => Object.hasOwn(value, key) && value[key] !== undefined
    for (const key of s.required ?? []) if (!has(key)) add(t("必填"), [...at, key])
    if (s.oneOf && s.oneOf.filter((o) => o.required!.every(has)).length !== 1) {
      add(t("必须且只能设置其中一个：{keys}", { keys: s.oneOf.flatMap((o) => o.required!).join(", ") }))
    }
    for (const key of Object.keys(value)) {
      if (value[key] === undefined) continue
      if (s.propertyNames) out.push(...schemaIssues(key, t, s.propertyNames, [...at, key]))
      const known = s.properties && Object.hasOwn(s.properties, key) ? s.properties[key] : s.additionalProperties
      if (known === false) add(t("gideon 不支持此字段"), [...at, key], "unknown")
      else if (isObj(known)) out.push(...schemaIssues(value[key], t, known, [...at, key]))
    }
  }
  return out
}

/** The value with its fields in the schema's order, without undefined ones and empty optional sections. */
export function arrange(value: unknown, schema: Schema = SPEC_SCHEMA): unknown {
  const s = resolveRef(schema)
  if (Array.isArray(value)) return value.map((v) => (s.items ? arrange(v, s.items) : v))
  if (!isObj(value) || !(s.properties || s.additionalProperties)) return value
  const known = Object.keys(s.properties ?? {})
  const out: Record<string, unknown> = Object.create(null)
  for (const key of [...known, ...Object.keys(value).filter((k) => !known.includes(k))]) {
    if (!Object.hasOwn(value, key) || value[key] === undefined) continue
    const child = known.includes(key) ? s.properties![key] : undefined
    const v = child ? arrange(value[key], child) : value[key]
    const empty = Array.isArray(v) ? !v.length : isObj(v) && !Object.keys(v).length
    if (!empty || !child || s.required?.includes(key)) out[key] = v
  }
  return { ...out }
}
