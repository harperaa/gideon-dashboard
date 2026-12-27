import alerts from "./alerts"
import attack from "./attack"
import bait from "./bait"
import canaries from "./canaries"
import common from "./common"
import config from "./config"
import decoys from "./decoys"
import docs from "./docs"
import exposure from "./exposure"
import infra from "./infra"
import insights from "./insights"
import monitor from "./monitor"
import persona from "./persona"
import purge from "./purge"
import rules from "./rules"
import sessions from "./sessions"

const en: Record<string, string> = { ...common, ...rules, ...monitor, ...alerts, ...config, ...decoys, ...bait,...persona, ...purge, ...insights, ...exposure, ...canaries, ...infra, ...sessions, ...attack, ...docs }
export default en
