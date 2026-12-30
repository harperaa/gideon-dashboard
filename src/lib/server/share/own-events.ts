// What in the log is the operator's own.
import type { Artifact } from "@/lib/artifacts"
import { buildMatcher, loadPurgeList, PurgeFileError } from "@/lib/purge/core"
import type { GideonEvent } from "@/lib/types"
import { gideonEnv } from "../paths"

export const isOperators = ({ source }: Pick<Artifact, "source">) => /operator/i.test(source)

/** Tells the events that a purge would delete: those of the operator's own tests. */
export async function ownEvents(): Promise<(e: GideonEvent) => boolean> {
  try {
    const matcher = buildMatcher((await loadPurgeList(gideonEnv("PURGE_FILE"))).ids)
    return (e) => matcher.identify({ ...e }).length > 0
  } catch (e) {
    if (e instanceof PurgeFileError && (e.code === "unset" || e.code === "no_identifiers")) return () => false
    throw e
  }
}
