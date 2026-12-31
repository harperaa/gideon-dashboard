// The files of the OpenCTI integration in the data directory, all 0600.
import fs from "node:fs"
import { SHARING_BLOCKS, type OpenctiResult, type SharingRights } from "@/lib/opencti"
import { isSeen, type SeenLists } from "../owner-check"
import { inDataDir, readFile, removeUnfinished, writePrivate } from "../private-file"

/** The API token and nothing else. It is read by ./client only. */
export const TOKEN_FILE = "opencti.key"
const SETTINGS_FILE = "opencti.json"
/** What was looked up. A purge store: see ../purge-stores. */
export const KNOWN_FILE = "opencti-known.json"
export const knownFile = () => inDataDir(KNOWN_FILE)
/** What was shared (../share/opencti-ledger). A purge store too. */
export const OPENCTI_LEDGER_FILE = "shared-opencti.json"

/** What can stand in a header. Nothing is trimmed: a line break is a mistake to hear about. */
export const isToken = (v: unknown): v is string => typeof v === "string" && /^[\x21-\x7e]{8,512}$/.test(v)

/** Null when none is set. Throws when the file is damaged. */
export function readToken(): string | null {
  const text = readFile(inDataDir(TOKEN_FILE))
  if (text !== null && !isToken(text)) throw new Error("not a token")
  return text
}

export interface Settings {
  /** The server's base URL, as `parseAddress` gives it. It never leaves this machine but for that server. */
  address: string
  seen: SeenLists
  /** Why nothing is looked up until the next test. */
  paused: OpenctiResult | null
  version: string | null
  expiresAt: number | null
  /**
   * What sharing needs, as it was read last. Null until a test succeeds. `user`: OpenCTI's ID of the
   * token's user, or null when the rights couldn't be read. Then `canDelete` is false and says nothing.
   */
  sharing: (SharingRights & { user: string | null }) | null
}
/** Null while it isn't known. */
export const canDeleteOf = (sharing: Settings["sharing"]): boolean | null => (sharing?.user ? sharing.canDelete : null)
const isSharing = (v: unknown): v is Settings["sharing"] => {
  const s = v as Settings["sharing"]
  return s === null || ((s?.user === null || typeof s?.user === "string") && typeof s.canDelete === "boolean" && Array.isArray(s.blocks) && s.blocks.every((b) => Object.hasOwn(SHARING_BLOCKS, b)))
}

/** Null when there are none. Throws when they are damaged. */
export function readSettings(): Settings | null {
  const text = readFile(inDataDir(SETTINGS_FILE))
  if (text === null) return null
  const v = JSON.parse(text) as Settings | null
  const isTextOrNull = (x: unknown) => x === null || typeof x === "string"
  if (typeof v?.address !== "string" || !isSeen(v.seen) || !isTextOrNull(v.paused) || !isTextOrNull(v.version) || !(v.expiresAt === null || Number.isFinite(v.expiresAt)) || !isSharing(v.sharing)) throw new Error("not settings")
  return v
}
export const writeSettings = ({ address, seen, paused, version, expiresAt, sharing }: Settings) =>
  writePrivate(inDataDir(SETTINGS_FILE), JSON.stringify({ version: version ?? null, address, seen, paused, expiresAt, sharing }))

/** The old token goes first: a crash in between must not leave it with the address of another server. */
export function saveServer(token: string, settings: Settings) {
  deleteToken()
  writeSettings(settings)
  writePrivate(inDataDir(TOKEN_FILE), token)
}
function deleteToken() {
  removeUnfinished(inDataDir(TOKEN_FILE))
  fs.rmSync(inDataDir(TOKEN_FILE), { force: true })
}
export function deleteServer() {
  deleteToken()
  removeUnfinished(inDataDir(SETTINGS_FILE))
  fs.rmSync(inDataDir(SETTINGS_FILE), { force: true })
}

/** When the server starts, before anything here writes. A token that a crash left behind must not outlive its removal. */
export function cleanUp() {
  for (const name of [TOKEN_FILE, SETTINGS_FILE, KNOWN_FILE, OPENCTI_LEDGER_FILE]) removeUnfinished(inDataDir(name))
}
