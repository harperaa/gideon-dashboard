import { connection, NextResponse } from "next/server"
import { buildExposure, cleanLabel, EXPOSURE_ENV, type ExposureResponse } from "@/lib/exposure"
import { listServicesRedacted, readCoreRedacted } from "@/lib/server/config"
import { envKeysDefined } from "@/lib/server/env-file"

/**
 * What gideon is configured to listen on, from its files only: no connection is made.
 * Built from the redacted configuration, so it holds no secret, only whether one exists.
 */
export async function GET() {
  await connection() // always read the files at request time
  try {
    const [{ config }, services, env] = await Promise.all([readCoreRedacted(), listServicesRedacted(), envKeysDefined(EXPOSURE_ENV)])
    const body: ExposureResponse = {
      listeners: buildExposure(config.core, services, env),
      publicLabel: cleanLabel(process.env.DASHBOARD_PUBLIC_ENDPOINT_LABEL),
    }
    return NextResponse.json(body)
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
