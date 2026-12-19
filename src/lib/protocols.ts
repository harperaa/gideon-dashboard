import type { ChartConfig } from "@/components/ui/chart"

// Fixed protocol → categorical slot mapping: colour follows the protocol, never its rank.
export const PROTOCOL_CHART: ChartConfig = {
  HTTP: { label: "HTTP", color: "var(--chart-1)" },
  SSH: { label: "SSH", color: "var(--chart-2)" },
  TCP: { label: "TCP", color: "var(--chart-3)" },
  MCP: { label: "MCP", color: "var(--chart-4)" },
  TELNET: { label: "TELNET", color: "var(--chart-5)" },
}

/** Protocol comes from (attacker-written) log events: only known keys map to a colour. */
export function protocolColor(p: string) {
  const key = String(p ?? "").toUpperCase()
  return Object.hasOwn(PROTOCOL_CHART, key) ? (PROTOCOL_CHART[key].color ?? "var(--muted-foreground)") : "var(--muted-foreground)"
}
