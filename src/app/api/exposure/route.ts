import { connection, NextResponse } from "@/lib/server/response"
import { buildExposure, cleanLabel, EXPOSURE_ENV, type ExposureResponse, type Listener } from "@/lib/exposure"
import { listServicesRedacted, readCoreRedacted } from "@/lib/server/config"
import { envKeysDefined } from "@/lib/server/env-file"
import { errorText, maskValue } from "@/lib/server/mask"

/** How a listener is bound stays visible, its host is masked unless it reveals nothing. */
const maskListener = (l: Listener): Listener => ({
  ...l,
  name: maskValue(l.name, "text"),
  address: maskValue(l.address, "address"),
  bind: { ...l.bind, host: maskValue(l.bind.host, "address") },
  ...(l.passivePorts && { passivePorts: maskValue(l.passivePorts, "text") }),
  ...(l.error && { error: errorText(l.error) }),
})

/**
 * What gideon is configured to listen on, from its files only: no connection is made.
 * Built from the redacted configuration, so it holds no secret, only whether one exists.
 */
export async function GET() {
  await connection() // always read the files at request time
  try {
    const [{ config }, services, env] = await Promise.all([readCoreRedacted(), listServicesRedacted(), envKeysDefined(EXPOSURE_ENV)])
    const label = cleanLabel(process.env.DASHBOARD_PUBLIC_ENDPOINT_LABEL)
    const body: ExposureResponse = {
      listeners: buildExposure(config.core, services, env).map(maskListener),
      publicLabel: label && maskValue(label, "text"),
    }
    return NextResponse.json(body)
  } catch (e) {
    return NextResponse.json({ error: errorText(e) }, { status: 500 })
  }
}
