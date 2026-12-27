import type { ServiceConfig, ServiceFile } from "@/lib/types"
import { readServiceRedacted } from "./config"
import { errorText, maskTree, maskYaml, serviceKind, unmaskTree, unmaskYaml } from "./mask"

// The service files as the browser gets them: without secrets (./secrets), and masked (./mask).

export function maskService<S extends ServiceFile>(service: S): S {
  return {
    ...service,
    config: maskTree(service.config, serviceKind),
    ...(service.error !== undefined && { error: errorText(service.error) }),
  }
}

export async function serviceView(file: string) {
  const service = await readServiceRedacted(file)
  return service && { ...maskService(service), raw: maskYaml(service.raw, serviceKind) }
}

/** A submitted service with the real values in place of the masks. */
export function unmaskService(input: { config?: ServiceConfig; raw?: string }, used: Map<string, string>) {
  return typeof input.raw === "string" ? { raw: unmaskYaml(input.raw, used) } : { config: unmaskTree(input.config, used) }
}
