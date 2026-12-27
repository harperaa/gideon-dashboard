import { readService } from "./config"

/**
 * `service` in a query is a service's description, as events have it, or the name of its
 * file: the configuration pages only have a masked description (./mask). Gives the query
 * with the description.
 */
export async function withServiceName(sp: URLSearchParams): Promise<URLSearchParams> {
  const file = sp.get("service")
  if (!file?.endsWith(".yaml")) return sp
  // No valid file name, or no such file: a description that looks like one.
  const name = (await readService(file).catch(() => null))?.config?.description
  if (!name) return sp
  const out = new URLSearchParams(sp)
  out.set("service", String(name))
  return out
}
