import type { ServiceFile } from "@/lib/types"

/** A file of the decoy pack, as listed by GET /api/config/decoys. */
export interface DecoyInfo {
  file: string
  source: string
  protocol: string
  address: string
  description: string
  ftp?: { passivePorts?: string }
}

type Listener = { address?: string; ftp?: { passivePorts?: string } | null }
type Range = [from: number, to: number]

/** TCP ports a service listens on: its own and, for FTP, the passive data ports. */
export function listenPorts(c: Listener | null | undefined): Range[] {
  const out: Range[] = []
  const port = /:(\d+)$/.exec(String(c?.address ?? ""))
  if (port) out.push([Number(port[1]), Number(port[1])])
  const passive = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(String(c?.ftp?.passivePorts ?? ""))
  if (passive) out.push([Number(passive[1]), Number(passive[2] ?? passive[1])])
  return out
}

export interface PortConflict {
  port: string
  /** The file being added, and the one it collides with. */
  file: string
  other: string
}

/**
 * Port collisions once `adding` is written: with the enabled services and with each
 * other. A replaced file no longer counts with its old port, and one that replaces a
 * disabled service stays disabled.
 */
export function portConflicts(adding: DecoyInfo[], services: ServiceFile[]): PortConflict[] {
  const current = new Map(services.map((s) => [s.file, s]))
  const added = adding.filter((d) => current.get(d.file)?.enabled !== false)
  const replaced = new Set(adding.map((d) => d.file))
  const others = services
    .filter((s) => s.enabled && !replaced.has(s.file))
    .map((s) => ({ file: s.file, ports: listenPorts(s.config) }))
  const out: PortConflict[] = []
  for (const d of added) {
    const ports = listenPorts(d)
    for (const o of others) {
      for (const [a, b] of ports) {
        for (const [c, e] of o.ports) {
          const from = Math.max(a, c)
          const to = Math.min(b, e)
          if (from <= to) out.push({ port: from === to ? String(from) : `${from}-${to}`, file: d.file, other: o.file })
        }
      }
    }
    others.push({ file: d.file, ports })
  }
  return out
}
