import YAML from "yaml"
import type { ServiceConfig } from "@/lib/types"

/** Drops empty values so the generated YAML stays as terse as hand-written files. */
export function prune(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(prune)
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) {
      const p = prune(v)
      if (p === undefined || p === null || p === "") continue
      if (Array.isArray(p) && p.length === 0) continue
      if (typeof p === "object" && !Array.isArray(p) && Object.keys(p as object).length === 0) continue
      out[k] = p
    }
    return out
  }
  return value
}

export const stringifyOpts = { lineWidth: 0 } as const

/**
 * YAML text gideon can read. The library writes DEL and C1 control characters, common
 * in binary TCP decoys, as they are; Go's parser refuses them. It always puts them in
 * double quotes, where an escape means the same.
 */
export function docToYaml(doc: YAML.Document, opts: YAML.ToStringOptions = {}): string {
  return doc
    .toString({ ...stringifyOpts, ...opts })
    .replace(/[\x7f-\x9f]/g, (c) => `\\x${c.charCodeAt(0).toString(16)}`)
}

export function serviceToYaml(config: ServiceConfig) {
  return docToYaml(new YAML.Document(prune(config)))
}

export function parseYaml<T>(raw: string): { value: T | null; error: string | null } {
  try {
    const value = YAML.parse(raw) as T
    if (!value || typeof value !== "object") return { value: null, error: "YAML 顶层必须是对象" }
    return { value, error: null }
  } catch (e) {
    return { value: null, error: (e as Error).message }
  }
}
