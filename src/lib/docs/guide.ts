// The concepts and walkthroughs of the docs page, and the words in its diagrams.
import type { Text } from "./types.ts"

export type DiagramId = "flow" | "stages" | "stage-choice" | "grouping"

export interface Concept {
  id: string
  title: Text
  diagrams: readonly DiagramId[]
  body: readonly Text[]
  /** Glossary entries to read next. */
  terms: readonly string[]
}

export const CONCEPTS: readonly Concept[] = [
  {
    id: "data-flow",
    title: ["数据如何流动", "How data flows"],
    diagrams: ["flow"],
    body: [
      ["攻击者连接到诱饵服务，例如假的 SSH 服务器。没有真实系统参与，所以这里的每个访客都不请自来。", "An attacker connects to a decoy service, such as a fake SSH server. No real system is involved, so every visitor here is uninvited."],
      ["gideon 把每一步写成一个事件：一次登录、一条命令、一个请求。属于同一次访问的事件组成会话。", "gideon writes each step as an event: a login, a command, a request. The events of one visit make a session."],
      ["攻击者留下的文件成为捕获文件（artifact），存放在隔离区，从不在诱饵中运行。静态分析只读取它；引爆则在沙箱中运行它，并且只在 gideon 一侧配置后才会进行。", "A file the attacker leaves behind becomes an artifact. It is kept in quarantine and never run by the decoy. Static analysis only reads it. Detonation runs it in a sandbox, and only when that is set up on the gideon side."],
      ["如果启用了分析员，它会用语言模型解释会话和文件。仪表盘读取所有这些内容并显示，但不会联系攻击者。", "The analyst, when enabled, has a language model explain sessions and files. The dashboard reads and shows all of this. It never contacts an attacker."],
      ["设置 AlienVault OTX 的 Key 后，仪表盘会在后台向 OTX 查询公网来源 IP，并显示它们出现在多少个脉冲中。文件哈希只在你生成共享预览时查询。你列出的值从不发送。没有 Key 时不查询任何内容。", "With a key for AlienVault OTX, the dashboard looks up public source IPs there in the background and shows how many pulses they are in. File hashes are looked up only when you make a preview for sharing. Values you listed are never sent. Without a key, nothing is looked up."],
      ["设置 OpenCTI 服务器后，仪表盘也会在那里查询公网来源 IP 和捕获文件的 SHA-256。规则相同：你列出的值从不发送。", "With an OpenCTI server set, the dashboard also looks up public source IPs and the SHA-256 of captured files there. The same rule holds: values you listed are never sent."],
      ["只有在「共享」页面确认后，攻击者的 IP 和文件哈希才会发送到 OTX 或 OpenCTI。这从不自动进行。", "Attackers' IPs and file hashes are sent to OTX or OpenCTI only when you confirm it on the Share page. That never happens by itself."],
    ],
    terms: ["event", "session", "artifact", "static-analysis", "detonation", "analyst", "otx", "opencti", "share", "share-opencti"],
  },
  {
    id: "stages",
    title: ["会话的过程与阶段", "Session lifecycle and stages"],
    diagrams: ["stages", "stage-choice"],
    body: [
      ["阶段说明攻击进行到哪一步。它们按从连接到触发诱饵令牌的顺序排列，但攻击者可以跳过任何一步，也可以直接断开。「最远阶段」是到达的最后一个。", "Stages say how far an attack got. They run in order from Connect to Canary triggered, but an attacker can skip any of them or leave at any point. The furthest stage is the last one reached."],
      ["新版 gideon 会在事件中记录 Stage。已知的值会替代内置规则对该事件的判断；未知的值会被忽略，仍使用规则。", "Newer versions of gideon log a Stage with an event. A known value replaces the built-in rules for that one event. An unknown value is ignored and the rules decide."],
      ["关于多个事件的规则始终适用，例如 1 分钟内请求 10 个不同路径属于扫描：单个事件无法体现这一点。", "Rules about several events together always apply, such as 10 different paths within a minute being a scan: no single event can show that."],
      ["「对目标采取行动」（actions on target）在这里不是单独的阶段。最接近的是「命令执行」：攻击者不再观察，而是开始改动或运行东西。取走数据显示为「读取文件」。", "“Actions on target” isn't a stage of its own here. The nearest one is Execution: the attacker stops looking and starts changing or running things. Taking data shows as File read."],
      ["「分析结论」排在最后并单独显示。它表示分析员查看过，而不是攻击者做了什么。", "Analyst verdict stands apart at the end. It means that the analyst had a look, not that the attacker did something."],
    ],
    terms: ["stage", "furthest-stage", "stage-execute", "interest-score"],
  },
  {
    id: "grouping",
    title: ["事件如何归入会话和攻击者", "How events are grouped"],
    diagrams: ["grouping"],
    body: [
      ["首先使用 SessionID：同一 IP 在同一服务上具有相同 SessionID 的事件属于一个会话。没有时，SSH、Telnet、FTP 和 TCP 使用日志中的 ID，因为它在整个连接期间不变。", "SessionID comes first: events with the same one, from one IP on one service, are one session. Without it, SSH, Telnet, FTP and TCP use the logged ID, which stays the same for a whole connection."],
      ["没有 SessionID 的 HTTP 和 MCP 按时间归组：同一 IP 和服务的请求属于一个会话，直到空闲超过 DASHBOARD_SESSION_GAP_MINUTES 分钟（默认 30）。这些会话标记为「推断」。", "HTTP and MCP without a SessionID are grouped by time: requests from one IP to one service are one session until nothing came for DASHBOARD_SESSION_GAP_MINUTES (30 by default). These sessions are marked “inferred”."],
      ["攻击者就是一个来源 IP 及其所有会话。更换 IP 的人会显示为两个攻击者，共用 IP 的两个人会显示为一个。", "An attacker is one source IP with all its sessions. Someone who changes IP shows up as two attackers, and two people sharing an IP as one."],
      ["SSH 或 Telnet 登录和随后的 shell 可能被记录为两个会话。如果 shell 在同一 IP 和服务上于一分钟内开始，两者会相互链接，但仍是两个会话。", "An SSH or Telnet login and the shell after it can be logged as two sessions. When the shell starts within a minute, on the same IP and service, the two are linked. They stay two sessions."],
      ["「可能相关的来源」列出使用过相同客户端或凭据的其他 IP，少见的在前。这只是线索：来源从不合并。", "“Possibly related sources” lists other IPs that used the same client or credentials, rarest first. That is only a hint: sources are never merged."],
    ],
    terms: ["session-id", "inferred", "attacker", "login-shell", "related-sources"],
  },
  {
    id: "attack",
    title: ["ATT&CK 与 ATLAS", "ATT&CK and ATLAS"],
    diagrams: [],
    body: [
      ["MITRE ATT&CK 是攻击者行为的公开目录：战术是目的，技术是做法。ATLAS 是针对 AI 系统的同类目录。两者的固定版本内置于仪表盘，不会向 MITRE 查询任何内容。", "MITRE ATT&CK is a public catalogue of what attackers do: a tactic is the aim, a technique the way. ATLAS is its counterpart for AI systems. Fixed versions of both are part of the dashboard, and nothing is looked up at MITRE."],
      ["技术由 gideon 的分析员给出，所以只有经过分析的会话才有。ATT&CK 页面的热力图按战术排列它们，点击数字可打开相应的会话。", "The techniques come from gideon's analyst, so only analysed sessions have any. The heatmap on the ATT&CK page sorts them by tactic, and a click on a number opens those sessions."],
    ],
    terms: ["attack-technique", "attack-tactic", "atlas", "attack-matrix", "attack-filter"],
  },
  {
    id: "estimates",
    title: ["操作者和熟练程度的估计", "Estimates of driver and sophistication"],
    diagrams: [],
    body: [
      ["启发式估计，不是证据。不要用它来封锁或归因。", "Heuristic estimate, not evidence. Don't use it to block or attribute."],
      ["每个会话都有两个标记：谁在操作，以及显示出多少技巧。优先采用 gideon 的估计；没有时由仪表盘根据日志估计。卡片会说明是哪一种。", "Every session has two badges: who was at the keyboard, and how much skill it shows. gideon's estimate comes first. Without one, the dashboard makes its own from the log. The card says which it is."],
      ["指向熟练程度标记可看到 gideon 的理由，以及每项加多少分或减多少分。例如掩盖行踪加 25 分，只有一条命令减 15 分。", "Point at the sophistication badge for gideon's reasons and how many points each adds or takes off. Covering their tracks adds 25, for example, and a single command takes off 15."],
    ],
    terms: ["driver", "driver-confidence", "sophistication", "skill-reasons", "estimate-source"],
  },
  {
    id: "llm-attackers",
    title: ["识别由 AI 驱动的攻击者", "Spotting AI-driven attackers"],
    diagrams: [],
    body: [
      ["越来越多的攻击者让语言模型选择下一条命令。日志中没有字段说明这一点，因此仪表盘寻找迹象并给出分数：节奏均匀 25，机器速度 5，命令写法统一 25，句子 35，提示词 20，很快用上诱饵 10，提示词诱饵 60，ATLAS 技术 20。", "More and more attackers let a language model choose the next command. No field in the log says so. The dashboard looks for signs and gives points: steady rhythm 25, machine speed 5, uniform command style 25, sentences 35, prompts 20, quick use of bait 10, prompt bait 60, an ATLAS technique 20."],
      ["30 分起会话进入列表。仅凭节奏不够：它只能说明是自动化。日志只精确到秒，因此无法衡量更短的间隔。", "From 30 points a session is listed. Rhythm alone isn't enough: it only shows automation. The log has whole seconds, so shorter gaps can't be told apart."],
      ["这是启发式判断。写得好的脚本可能得分，而由人监督或放慢速度的代理可能不会被发现。如果 gideon 在分析中注明了操作者，则采用它的判断。只有一个例外：执行了植入指令的会话始终列出，并排在最前。诱饵中的令牌仅仅再次出现只是线索，因为爬虫、扫描器和复制的文字也会这样。", "This is a heuristic. A well-made script can score, and an agent that is supervised or slowed down can be missed. When gideon names the driver in its analysis, its view counts instead. There is one exception: a session that followed planted instructions is always listed, and comes first. A bait token that only came back is a lead, because crawlers, scanners and copied text do that too."],
    ],
    terms: ["llm-driven", "llm-confidence", "prompt-bait", "llm-timing", "llm-text", "llm-bait", "llm-reason-timing", "llm-reason-text", "llm-reason-gate", "llm-atlas"],
  },
]

export interface Step {
  text: Text
  link?: { href: string; label: Text }
}
export interface HowTo {
  id: string
  title: Text
  intro: Text
  steps: readonly Step[]
}

const SESSIONS_LINK = { href: "/sessions", label: ["打开攻击会话", "Open Sessions"] } as const
const ARTIFACTS_LINK = { href: "/artifacts", label: ["打开捕获文件", "Open Artifacts"] } as const
const ANALYST_LINK = { href: "/analyst", label: ["打开分析员", "Open Analyst"] } as const
const EVENTS_LINK = { href: "/events", label: ["打开事件日志", "Open Events"] } as const
const NOTEBOOK_LINK = { href: "/notebook", label: ["打开事件响应笔记", "Open IR Notebook"] } as const

export const HOWTOS: readonly HowTo[] = [
  {
    id: "triage",
    title: ["快速筛选「攻击会话」页面", "Triage the Sessions view"],
    intro: ["目标：几分钟内从几千个来源中找出值得阅读的几个。", "The aim: get from thousands of sources to the few worth reading, in minutes."],
    steps: [
      { text: ["选择时间范围，例如最近 24 小时，并确认没有显示「演示数据」标记。", "Choose a time range, such as the last 24 hours, and check that there is no “Demo data” badge."], link: SESSIONS_LINK },
      { text: ["按关注分数排序，最高的在前。分数表示先看哪个，不表示有多危险。", "Sort by interest, highest first. The score says where to look first, not how dangerous someone is."] },
      { text: ["把阶段筛选设为「至少：命令执行」。只扫描或猜密码的来源会消失。", "Set the stage filter to “At least: Execution”. Sources that only scanned or guessed passwords disappear."] },
      { text: ["然后分别试试「有上传」和「用过诱饵令牌」。诱饵令牌的使用几乎从不误报，所以先看它们。", "Then try “Has upload” and “Has canary use”, one at a time. A used canary is hardly ever a false alarm, so take those first."] },
      { text: ["对其余的，比较会话数、命令数和时长。命令完全相同的许多来源是同一种机器人：阅读一个即可。", "For the rest, compare sessions, commands and duration. Many sources with exactly the same commands are one kind of bot: read one of them."] },
      { text: ["打开留下的来源。记下你排除了什么以及原因，这样明天就不用重做。", "Open the sources that remain. Note what you ruled out and why, so you don't have to do it again tomorrow."] },
    ],
  },
  {
    id: "thread",
    title: ["追踪一个攻击者的线索", "Follow one attacker's thread"],
    intro: ["目标：用几句话说清某个来源做了什么。", "The aim: say in a few sentences what one source did."],
    steps: [
      { text: ["在「攻击会话」中点击一个攻击者。先看顶部：首次和最近出现时间、服务、最远阶段。", "Click an attacker in Sessions. Start at the top: first and last seen, services, furthest stage."], link: SESSIONS_LINK },
      { text: ["在时间线上从左往右看。短时间内的许多条是扫描；之后单独的长条往往是有人在操作。拖动或点击可放大。", "Read the timeline from left to right. Many bars in a short time are a scan. A single long bar later is often where something happened. Click to zoom in."] },
      { text: ["沿着「登录 → shell」链接，把成功的登录与之后的命令对应起来。", "Follow the “Login → shell” link to match a successful login with the commands that came after it."] },
      { text: ["阅读逐步事件，或打开会话回放。问自己：他们检查了什么、改动了什么、带来了什么？", "Read the events step by step, or open the session replay. Ask: what did they check, what did they change, what did they bring?"] },
      { text: ["查看可能相关的来源。少见的共同密码是很好的线索；常见的则不是。无论如何都不会合并。", "Look at the possibly related sources. A rare password in common is a good lead, a common one is not. Nothing is merged either way."] },
      { text: ["在事件日志中搜索该 IP 或某条命令，看看还有谁做过同样的事。", "Search for the IP, or for one of the commands, on the Events page to see who else did the same."], link: EVENTS_LINK },
      { text: ["如果有分析员的结论，把它与事件对照。它由模型生成，可能有误。", "If there is an analyst verdict, hold it against the events. A model wrote it, and it can be wrong."], link: ANALYST_LINK },
    ],
  },
  {
    id: "artifact",
    title: ["阅读捕获文件及其静态分析", "Read an artifact and its static analysis"],
    intro: ["目标：不运行文件就判断它可能是什么。", "The aim: judge what a file probably is without running it."],
    steps: [
      { text: ["打开文件，看看它从哪里来：哪个来源、哪个服务、多少次。许多来源留下同一文件说明是大规模活动。", "Open the file and see where it came from: which source, which service, how often. Many sources leaving the same file means a mass campaign."], link: ARTIFACTS_LINK },
      { text: ["检查「已截断」。被截断的文件并不完整，所以它的哈希与真正的样本不匹配，查询不到结果也说明不了什么。", "Check “Truncated”. A truncated file isn't complete, so its hash doesn't match the real sample, and finding nothing for it means nothing."] },
      { text: ["把 MIME 类型与文件名比较。名为 photo.jpg 的程序是在伪装。", "Compare the MIME type with the name. A program called photo.jpg is in disguise."] },
      { text: ["如果文件完整，在你信任的威胁情报服务中查询 SHA256。只查询哈希，不要上传文件：上传会让其他人看到它。", "If the file is complete, look up its SHA256 in a threat intelligence service you trust. Look up the hash and don't upload the file: others could see it."] },
      { text: ["在静态分析中，先看文件格式和熵。熵接近 8 的程序很可能加了壳，隐藏了内容，这时字符串少并不代表无害。", "In the static analysis, start with the file type and the entropy. A program with entropy near 8 is probably packed and hides its content, so few strings doesn't mean harmless."] },
      { text: ["看匹配的规则，再展开提取的字符串核实。规则只说明文件像什么。", "Look at the matched rules, then open the extracted strings to check them. A rule only says what the file resembles."] },
      { text: ["阅读指标：网址、域名、钱包地址。它们经过改写，无法点击。还原后，在你真实系统的日志中搜索。", "Read the indicators: URLs, domains, wallets. They are rewritten so that nobody clicks them. Undo that, then search your real systems' logs for them."] },
      { text: ["最后看风险评分及其评分因素：它是各项分值之和，最高 100。用它来排序文件，不要当作证明。", "Look at the risk score and its factors last: it is the sum of their points, at most 100. Use it to sort files, not as proof."] },
      { text: ["添加规则或更新 gideon 后，可以使用「重新分析」。它需要配置分析员，并且可能产生一次模型请求的费用；模型得到的是静态报告，不是文件。", "After you added rules or updated gideon, use “Re-run analysis”. It needs the analyst to be set up and can cost a model request. The model gets the static report, not the file."] },
    ],
  },
  {
    id: "detonate",
    title: ["决定引爆哪些文件", "Decide what to detonate"],
    intro: ["仪表盘没有引爆按钮。引爆在 gideon 一侧配置和启动，需要你自己提供的隔离沙箱。这里只帮助你选择文件。", "The dashboard has no detonate button. Detonation is set up and started on the gideon side, with an isolated sandbox that you provide. This only helps you choose the files."],
    steps: [
      { text: ["先看哈希是否已知。对已知的恶意软件，公开报告通常已经说明它做什么。", "See whether the hash is known first. For known malware, a public report usually says what it does already."], link: ARTIFACTS_LINK },
      { text: ["跳过被截断或未存档的文件。前者多半无法运行，后者根本没有可运行的内容。", "Skip files that are truncated or not stored. The first probably won't run, and for the second there is nothing to run."] },
      { text: ["选择静态分析无法解释的文件：加壳、熵高、字符串少，但来自执行了命令的会话。", "Pick files that static analysis can't explain: packed, high entropy, few strings, but from a session where commands were run."] },
      { text: ["优先选择新的：只出现过一次，或由使用过诱饵令牌的来源留下。", "Prefer the unusual: seen only once, or left by a source that also used a canary."] },
      { text: ["可读的脚本通常不需要引爆。直接阅读它更快，也没有风险。", "A readable script rarely needs it. Reading it is faster and carries no risk."] },
      { text: ["之后打开沙箱运行的事件，阅读沙箱告警和最高严重程度。什么都没发生不代表安全：有些程序会察觉沙箱，或等待网络。", "Afterwards open the event of the sandbox run and read its sandbox alerts and highest severity. Nothing happening doesn't mean safe: some programs notice a sandbox, or wait for a network."], link: EVENTS_LINK },
    ],
  },
  {
    id: "investigate",
    title: ["用事件响应笔记进行调查", "Run an investigation in the IR Notebook"],
    intro: ["目标：把零散的线索变成别人能看懂的案例。", "The aim: turn scattered leads into a case that someone else can follow."],
    steps: [
      { text: ["点击任意 IP、会话、文件或命令旁的 +，选择一个调查或新建一个，并写下为什么添加它。", "Click the + beside any IP, session, file or command, choose an investigation or start one, and note why you add it."], link: SESSIONS_LINK },
      { text: ["打开该调查，在时间线上检查顺序。缺少的一步往往就是下一个要找的东西。", "Open the investigation and check the order on its timeline. A missing step is often what to look for next."], link: NOTEBOOK_LINK },
      { text: ["选中命令或回答中重要的部分，将其高亮或写下评论。", "Select the part of a command or an answer that matters, and highlight it or comment on it."] },
      { text: ["勾选最多三个会话、事件或文件，向分析员提问。回答会标记为模型输出保存。", "Tick up to three sessions, events or files and ask the analyst. The answers are saved, marked as model output."] },
      { text: ["对照事件核实回答，然后在笔记中用自己的话写下结论。", "Check the answers against the events, then write your conclusion in a note, in your own words."] },
      { text: ["复制指标列表或导出调查，然后关闭它。如果同一指标再次出现，+ 旁的数字会提醒你。", "Copy the indicator list or export the investigation, then close it. If one of its indicators turns up again, the number beside the + tells you."] },
    ],
  },
  {
    id: "share-indicators",
    title: ["把指标共享到 OTX 或 OpenCTI", "Share indicators to OTX or OpenCTI"],
    intro: ["目标：让别人也能阻止你见过的攻击者，而不透露与自己有关的内容。", "The aim: let others block the attackers you saw, without giving away anything about yourself."],
    steps: [
      { text: ["先确认自己的所有地址、主机名和用户名都在「始终遮盖的值」中。这些值从不共享。", "First make sure that all your own addresses, host names and usernames are on the list of always masked values. Those are never shared."], link: { href: "/settings", label: ["打开核心配置", "Open Core config"] } },
      { text: ["生成预览。只列出至少 48 小时前执行过命令或投放过文件的来源；下方说明未列出的内容和原因。IP 和哈希要先在 OTX 核对，没有 OTX Key 时则在 OpenCTI 核对，所以稍后重新预览可能会多出几行。", "Make a preview. It lists only sources that ran a command or dropped a file at least 48 hours ago, and says below what was left out and why. IPs and hashes are checked at OTX first, or at OpenCTI without an OTX key, so a new preview later can have more rows."], link: { href: "/share", label: ["打开共享", "Open Share"] } },
      { text: ["点击 IP 查看它做了什么，只勾选你确定的行。开始时没有勾选任何一行。", "Click an IP to see what it did, and check only the rows you are sure of. None is checked at first."] },
      { text: ["两个服务都已设置时，选择共享到 OTX、OpenCTI 或两者。OpenCTI 服务器可能会把内容转给它自己的扩充服务。", "With both services set, choose OTX, OpenCTI or both. An OpenCTI server may pass things on to its own enrichment services."] },
      { text: ["对于 OTX，保留默认名称，或写一个不含自己信息的名称。只有在接受任何人都能立即复制时才公开。", "For OTX, keep the name, or write one that says nothing about you. Make it public only if it is fine that anyone can copy it at once."] },
      { text: ["确认共享，或下载 STIX 2.1 文件自行转交。", "Confirm it, or download the STIX 2.1 file to pass it on yourself."] },
      { text: ["以后可以在同一页面移除单项或一次共享的全部内容。在 OpenCTI 上，他人使用或更改过的内容会保留。别人已复制的内容无法收回。", "You can remove an item or all of a share on the same page later. At OpenCTI, what others have used or changed stays. Copies that others made can't be recalled."] },
    ],
  },
]

/** The words in the diagrams. Short: SVG text doesn't wrap. */
export const DIAGRAM_TEXT = {
  flowTitle: ["数据流图", "Data flow"],
  flowDesc: [
    "攻击者连接诱饵服务，服务产生事件。事件组成会话，并可能带来捕获文件。会话和文件由分析员分析，文件可在沙箱中引爆。仪表盘显示全部内容。",
    "An attacker connects to a decoy service, which creates events. Events make up sessions and can bring an artifact. Sessions and artifacts are analysed, and an artifact can be detonated. The dashboard shows all of it.",
  ],
  attacker: ["攻击者（来源 IP）", "Attacker"],
  attackerSub: ["一个来源 IP", "one source IP"],
  service: ["诱饵服务（假系统）", "Decoy service"],
  serviceSub: ["SSH、HTTP、FTP 等", "SSH, HTTP, FTP …"],
  event: ["事件（一步）", "Event"],
  eventSub: ["一次登录、一条命令", "a login, a command"],
  session: ["会话（一次来访）", "Session"],
  sessionSub: ["一次访问的全部事件", "all events of a visit"],
  artifact: ["捕获到的文件", "Artifact"],
  artifactSub: ["在隔离区，不运行", "quarantined, not run"],
  analysis: ["分析（只读取）", "Analysis"],
  analysisSub: ["读取，不运行", "reads, never runs"],
  detonation: ["引爆（运行文件）", "Detonation"],
  detonationSub: ["可选，在沙箱中", "optional, in a sandbox"],
  dashboard: ["仪表盘（你在这里）", "Dashboard"],
  dashboardSub: ["你在这里查看", "you are here"],

  stagesTitle: ["阶段顺序图", "The stages in order"],
  stagesDesc: ["从连接到触发诱饵令牌的八个攻击者阶段，之后是单独的分析结论。", "The eight stages of an attacker, from Connect to Canary triggered, and the analyst verdict apart from them."],
  attackerSteps: ["攻击者的步骤，可以跳过任何一步", "The attacker's steps. Any of them can be skipped"],
  analystStep: ["分析员的步骤", "The analyst's"],
  nearest: ["最接近「对目标采取行动」", "nearest to “actions on target”"],

  choiceTitle: ["阶段判断图", "How an event gets its stage"],
  choiceDesc: [
    "事件带有已知的 Stage 时使用该值，否则使用内置规则。关于整个会话和攻击者的规则始终会补充阶段。",
    "An event with a known logged Stage uses that value, any other event the built-in rules. Rules about the whole session and attacker always add their stages.",
  ],
  oneEvent: ["一个事件", "One event"],
  known: ["有已知的 Stage？", "Known logged Stage?"],
  yes: ["是，有", "yes"],
  no: ["否，没有", "no"],
  useLogged: ["使用记录的 Stage", "Use the logged Stage"],
  useRules: ["使用内置规则", "Use the built-in rules"],
  eventStages: ["会话的阶段", "Stages of the session"],
  always: ["始终补充：多个事件的规则", "Always added: rules about"],
  alwaysSub: ["如 1 分钟内 10 个路径", "several events together"],

  groupTitle: ["归组图", "How events are grouped"],
  groupDesc: [
    "一个攻击者是一个来源 IP，包含多个会话。SSH 登录会话链接到一分钟内开始的 shell 会话。HTTP 会话按空闲时间推断。另一个 IP 使用了相同凭据，只以虚线提示，从不合并。",
    "An attacker is one source IP with several sessions. An SSH login session is linked to a shell session that started within a minute. An HTTP session is inferred from idle time. Another IP that used the same credentials is only hinted at with a dotted line and never merged.",
  ],
  attackerIp: ["攻击者 192.0.2.10", "Attacker 192.0.2.10"],
  otherIp: ["攻击者 198.51.100.7", "Attacker 198.51.100.7"],
  sshLogin: ["SSH 登录会话", "SSH login"],
  sshShell: ["SSH shell 会话", "SSH shell"],
  http: ["HTTP 会话（推断）", "HTTP (inferred)"],
  bySession: ["按 SessionID", "by SessionID"],
  byLoggedId: ["或日志中的 ID", "or the logged ID"],
  byGap: ["空闲 30 分钟后结束", "ends after 30 min idle"],
  within: ["60 秒内", "within 60 s"],
  linked: ["链接，不合并", "linked, not merged"],
  hint: ["相同凭据：仅为提示，从不合并", "same credentials: a hint, never merged"],
  dotIsEvent: ["每个点是一个事件", "Each dot is an event"],
} as const satisfies Record<string, Text>

/** The page around the content. */
export const PAGE_TEXT = {
  title: ["使用文档", "Documentation"],
  description: ["如何使用仪表盘，以及每个术语的含义", "How to use the dashboard, and what every term means"],
  contents: ["本页内容", "On this page"],
  concepts: ["概念", "Concepts"],
  howtos: ["操作指南", "How-to guides"],
  glossary: ["术语表", "Glossary"],
  chatOff: [
    "提问功能未启用：没有在服务端配置分析员。本页的其他内容无需它即可使用。",
    "Questions are off: no analyst is set up on the server. Everything else on this page works without it.",
  ],
  readNext: ["相关术语", "Related terms"],
  search: ["搜索术语", "Search the glossary"],
  searchHint: ["例如 sha256、会话、加壳", "e.g. sha256, session, packed"],
  clear: ["清除术语搜索", "Clear the glossary search"],
  count: ["{n} 个术语", "{n} terms"],
  matches: ["{n} / {total} 个术语匹配", "{n} of {total} terms match"],
  none: ["没有匹配的术语。试试更短的词，或在本页提问", "No term matches. Try a shorter word, or ask about it on this page"],
  where: ["出现位置", "Where you see it"],
  why: ["为什么重要", "Why it matters"],
  labels: ["界面中的标签", "Labels in the UI"],
  permalink: ["链接到「{term}」", "Link to {term}"],
} as const satisfies Record<string, Text>
