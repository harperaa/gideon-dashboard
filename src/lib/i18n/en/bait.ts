// Bait templates (`bait:` on FTP files and HTTP responses, core.bait).
const d: Record<string, string> = {
  "诱饵模板": "Bait template",
  "诱饵模板库": "Bait templates",
  "诱饵模板：{name}": "Bait template: {name}",
  "{name} · 自己的模板": "{name} · your own template",
  "自定义内容": "Own content",
  "自己的模板": "Your own templates",
  "gideon 启动时用模板生成内容；其中的密钥都是合成的": "gideon fills it from the template when it starts. Every secret in it is fake",
  "可以让 gideon 用模板生成内容，代替自己填写": "Let gideon fill it from a template instead of writing it yourself",
  "使用诱饵模板 {name}。在「诱饵内容」页面更换模板。": "Uses the bait template {name}. Change it on the Decoy Content page.",
  "读取了诱饵文件": "Read a bait file",

  // catalogue
  "凭据与配置": "Credentials and configuration",
  "数据库": "Databases",
  "文档": "Documents",
  "源码与运维": "Source and DevOps",
  "日志与备份": "Logs and backups",
  "gideon 启动时用这些模板生成诱饵文件，其中的密钥都是合成的。在「FTP 文件」和「HTTP 响应」中为文件或响应选择模板。":
    "gideon generates bait files from these templates when it starts; every secret in them is fake. Choose a template for a file or a response under “FTP files” and “HTTP responses”.",
  "没有设置 core.bait.seed：每次重启 gideon，诱饵文件的内容都会改变，再次来访的攻击者可能会发现。请在服务器上设置一个私密的值。":
    "core.bait.seed is not set: the bait files change at every restart of gideon, which a returning attacker may notice. Set a private value on the server.",
  "常见文件名": "Typical file name",
  "下面是模板源码，不是生成的文件": "This is the template's source, not a generated file",
  "7 天内读取 {n} 次": "{n} read(s) in 7 days",
  "其他被读取的模板": "Other templates that were read",
  "没有配置 core.bait.templatesDirectory。其中的 <name>.tmpl 文件会列在这里，只显示名称。":
    "core.bait.templatesDirectory is not set. Its <name>.tmpl files would be listed here, by name only.",
  "模板目录中没有可用的 .tmpl 文件": "The template directory has no usable .tmpl files",
  "仪表盘无法读取 core.bait.templatesDirectory 中的目录": "The dashboard cannot read the directory in core.bait.templatesDirectory",
  "gideon 的环境变量文件设置了 GIDEON_BAIT_TEMPLATES_DIRECTORY。为仪表盘设置同一个变量后，才能列出其中的模板。":
    "gideon's env file sets GIDEON_BAIT_TEMPLATES_DIRECTORY. Set the same variable for the dashboard to list its templates.",

  // checks
  "诱饵模板不能与目录、内容或大小同时使用": "A bait template cannot be combined with a directory, content or size",
  "诱饵模板不能与响应体或插件同时使用": "A bait template cannot be combined with a handler or plugin",
  "诱饵模板只能用于 HTTP 响应和 FTP 文件": "Bait templates work only in HTTP responses and FTP files",
  "未知的诱饵模板 {name}": "Unknown bait template {name}",
}
export default d
