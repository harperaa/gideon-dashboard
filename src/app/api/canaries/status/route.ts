import { canaryConfig, canaryJson, handleRevoke } from "@/lib/server/canary"

/** Whether canaries are set up. Says nothing about where, or why not. */
export async function GET() {
  const cfg = canaryConfig()
  return canaryJson({ enabled: cfg !== null, ready: cfg?.ok === true })
}

/** This path hides [id] for a canary labelled "Status", which must stay revocable. */
export async function DELETE(req: Request) {
  return handleRevoke(req, "status")
}
