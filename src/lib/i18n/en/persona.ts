// Company persona (core.persona).
const d: Record<string, string> = {
  "公司画像": "Company persona",
  "让所有服务看起来属于同一家虚构的公司：gideon 用它填写服务配置中留空的主机名、版本和横幅。服务自己的值始终优先。":
    "Makes all services look like they belong to one invented company: gideon uses it to fill in host names, versions and banners a service leaves empty. A service's own values always win.",
  "无": "None",
  "选择画像": "Choose persona",
  "更换画像": "Change persona",
  "每个服务只使用自己配置文件中的值。": "Every service uses only the values in its own file.",
  "不是内置画像：gideon 从 core.persona.directory 读取它。换成其他画像后，只能在 gideon.yaml 中重新选择它。":
    "Not a built-in persona: gideon reads it from core.persona.directory. After switching to another one, you can only select it again in gideon.yaml.",
  "域名": "Domain",
  "操作系统": "System",
  "公司画像已保存": "Company persona saved",
  "gideon 的环境变量文件设置了 GIDEON_PERSONA_NAME，它优先于这里的选择。":
    "gideon's env file sets GIDEON_PERSONA_NAME, which wins over the choice made here.",
  "gideon.yaml 中的 core.persona.overrides 会替换画像的这些值：{keys}。删除它们之前不能选择「无」。":
    "core.persona.overrides in gideon.yaml replaces these values of the persona: {keys}. “None” can't be chosen until they are removed.",
  "这些已启用的服务使用了 Persona 变量，没有画像时 gideon 无法启动：{files}":
    "These enabled services use persona variables, and gideon does not start without a persona: {files}",
  "在「服务」页面选择": "Choose it on the Services page",

  // server
  "未知的公司画像。可用的值：{values}": "Unknown company persona. Available: {values}",
  "gideon.yaml 中设置了 core.persona.overrides，它需要一个画像。请先在服务器上删除这些覆盖值":
    "gideon.yaml sets core.persona.overrides, which needs a persona. Remove the overrides on the server first",
  "服务器上的 gideon.yaml 中 {key} 不是对象，请先在服务器上修复":
    "{key} in gideon.yaml on the server is not an object; fix it on the server first",
}
export default d
