import { NextResponse } from "next/server"

/**
 * Local-dev stand-in for a chat-completions endpoint, so "Test connection" on the
 * dev profiles never reaches a real model. Answers only under `next dev` with
 * DASHBOARD_DEV_MOCK_LLM=1 (set in the gitignored .env.local); 404 otherwise.
 */
const enabled = () => process.env.NODE_ENV === "development" && process.env.DASHBOARD_DEV_MOCK_LLM === "1"

export async function POST(req: Request) {
  if (!enabled()) return NextResponse.json({ error: "not found" }, { status: 404 })
  const body = await req.json().catch(() => ({}))
  const model = typeof body?.model === "string" ? body.model.slice(0, 100) : "mock"
  if (!/^Bearer \S+$/.test(req.headers.get("authorization") ?? "")) {
    return NextResponse.json({ error: { message: "missing API key (dev mock)" } }, { status: 401 })
  }
  return NextResponse.json({
    id: "dev-mock",
    object: "chat.completion",
    model,
    choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
  })
}
