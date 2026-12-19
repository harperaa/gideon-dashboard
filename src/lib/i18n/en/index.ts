import alerts from "./alerts"
import common from "./common"
import config from "./config"
import insights from "./insights"
import monitor from "./monitor"
import purge from "./purge"
import rules from "./rules"

const en: Record<string, string> = { ...common, ...rules, ...monitor, ...alerts, ...config, ...purge, ...insights }
export default en
