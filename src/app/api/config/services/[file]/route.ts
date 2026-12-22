import { NextRequest, NextResponse } from "next/server"
import { st } from "@/lib/server/lang"
import { guardOrigin } from "@/lib/server/guard"
import { deleteService, readServiceRedacted, setServiceEnabled, writeService } from "@/lib/server/config"

type Ctx = { params: Promise<{ file: string }> }

function fail(e: unknown) {
  return NextResponse.json({ error: (e as Error).message }, { status: 400 })
}

export async function GET(_: NextRequest, { params }: Ctx) {
  try {
    const svc = await readServiceRedacted((await params).file)
    if (!svc) return NextResponse.json({ error: st("未找到服务") }, { status: 404 })
    return NextResponse.json(svc)
  } catch (e) {
    return fail(e)
  }
}

export async function PUT(req: NextRequest, { params }: Ctx) {
  const denied = guardOrigin(req)
  if (denied) return denied
  try {
    const { file } = await params
    const { config, raw } = await req.json()
    await writeService(file, { config, raw })
    return NextResponse.json(await readServiceRedacted(file))
  } catch (e) {
    return fail(e)
  }
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const denied = guardOrigin(req)
  if (denied) return denied
  try {
    const { enabled } = await req.json()
    await setServiceEnabled((await params).file, Boolean(enabled))
    return NextResponse.json({ ok: true })
  } catch (e) {
    return fail(e)
  }
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
  const denied = guardOrigin(req, { json: false }) // no body
  if (denied) return denied
  try {
    await deleteService((await params).file)
    return NextResponse.json({ ok: true })
  } catch (e) {
    return fail(e)
  }
}
