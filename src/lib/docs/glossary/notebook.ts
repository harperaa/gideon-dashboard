import type { GlossaryEntry } from "../types.ts"

/** The IR notebook. */
export const NOTEBOOK: readonly GlossaryEntry[] = [
  {
    id: "ir-notebook", group: "notebook", term: ["事件响应笔记本", "IR Notebook"], places: ["notebook"],
    labels: ["事件响应笔记"],
    def: ["你的调查和书签所在的页面。内容保存在仪表盘服务器上，不在浏览器中，所有能登录的人都能看到。", "The page with your investigations and bookmarks. It is kept on the dashboard's server, not in the browser, and everyone who can log in sees it."],
    why: ["日志会轮换，记忆会淡化。写下你看到的和排除的，下一个人就不用从头开始。", "Logs rotate and memories fade. Write down what you saw and what you ruled out, and the next person needn't start over."],
    also: "incident response case management notes",
  },
  {
    id: "investigation", group: "notebook", term: ["调查（案例）", "Investigation"], places: ["notebook"],
    labels: ["调查", "进行中的调查", "调查标题", "进行中", "已关闭", "重新打开", "关闭调查", "更新时间"],
    def: ["一个有标题的案例，收集相关的项目、评论和笔记。关闭后内容不能再改，重新打开后可以。", "A case with a title that collects items, comments and notes. Once closed, what is in it can't be changed until it is reopened."],
    why: ["每个问题建一个调查，例如「谁在投放这个矿工？」。关闭它能说明结论已定，而不是被遗忘。", "Make one for each question, such as “who is dropping this miner?”. Closing it shows that it was settled, not forgotten."],
    also: "case incident open closed reopen",
  },
  {
    id: "investigation-item", group: "notebook", term: ["调查中的项目（+）", "Item of an investigation (+)"], places: ["notebook", "events", "event", "replay", "profile", "sessions", "thread", "artifacts"],
    labels: ["加入调查", "已加入", "调查项目", "添加时间", "文件（SHA256）", "文件（SHA1）", "文件（MD5）", "客户端标识", "攻击技术", "自动化判断理由"],
    def: ["用 + 加入的 IP、会话、事件、文件、命令、网址等。旁边的数字是它所在的调查数量。添加时会保存时间、来源 IP 和标题的副本。", "An IP, session, event, file, command, URL and so on, added with the +. The number beside it says how many investigations it is in. A copy of its time, source IP and title is kept."],
    why: ["同一项可以在多个调查中。+ 旁有数字的 IP 说明你以前见过它。", "One item can be in several investigations. A number beside an IP means that you have met it before."],
    also: "plus add indicator evidence",
  },
  {
    id: "bookmark", group: "notebook", term: ["书签（星标）", "Bookmark (star)"], places: ["notebook", "events", "event", "replay", "sessions"],
    labels: ["书签", "添加书签", "移除书签", "按标签筛选", "书签标签"],
    def: ["会话或事件上的快速标记，可以带标签和评论。它不属于任何调查。", "A quick flag on a session or event, with tags and comments if you like. It belongs to no investigation."],
    why: ["浏览时先加星标，之后再决定哪些值得调查。", "Star things while you skim, and decide later which of them deserve an investigation."],
    also: "star favourite tag",
  },
  {
    id: "notes", group: "notebook", term: ["笔记和评论", "Notes and comments"], places: ["notebook"],
    labels: ["笔记", "评论", "引用的项目", "标题"],
    def: ["评论针对一个项目；笔记针对整个调查，可以引用项目。两者都支持 Markdown，但不显示 HTML 和图片，只有指向仪表盘页面的链接可以点击。", "A comment is about one item. A note is about the investigation and can refer to items. Both take Markdown, but HTML and images show as text, and only links to pages of the dashboard work."],
    why: ["写下依据，而不只是结论：「两个 IP 使用同一少见密码」比「有关联」更有用。", "Write down the reason and not just the verdict: “both IPs used the same odd password” helps more than “related”."],
    also: "markdown entry comment thread",
  },
  {
    id: "text-highlight", group: "notebook", term: ["高亮和针对文字的评论", "Highlights and comments on text"], places: ["notebook"],
    labels: ["高亮", "针对的文字", "有评论的文字", "此评论所针对的文字已更改"],
    def: ["在项目、回答或简要说明中选中文字，即可用四种颜色高亮，或只针对这段文字写评论。它们保存在服务器上，所有能登录的人都能看到。文字改动后，高亮会消失，评论会保留并注明。", "Select text in an item, an answer or the summary to highlight it in one of four colours, or to comment on just that part. They are kept on the server, for everyone who can log in. When the text changes, a highlight goes, and a comment stays and says so."],
    why: ["长命令里往往只有一处重要。标出它，下一个读的人就不用再找。", "In a long command often only one part matters. Mark it, and the next reader needn't look for it again."],
    also: "highlight colour mark annotate select text quote",
  },
  {
    id: "model-output", group: "notebook", term: ["保存的模型回答", "Saved model output"], places: ["notebook"],
    labels: ["向分析员提出的问题"],
    def: ["分析员对选中的会话、事件或文件的回答，每项一次，一次最多三项。只发送你的问题和该项的 ID；gideon 自己查找数据。", "The analyst's answers about the sessions, events or files you ticked: one each, three at most at a time. Only your question and the item's ID are sent, and gideon looks up the data itself."],
    why: ["模型读过攻击者写的内容，可能出错或被误导。引用之前先对照事件核实。", "The model has read what the attacker wrote, so it can be wrong or misled. Check it against the events before you quote it."],
    also: "ask analyst answer llm",
  },
  {
    id: "indicator-list", group: "notebook", term: ["指标列表与无害化", "Indicator list and defanging"], places: ["notebook"],
    labels: ["指标与导出", "指标列表", "使用原始地址", "文件哈希", "网址和域名", "导出时间"],
    def: ["调查中的 IP、哈希、网址和域名，可以复制或导出。地址默认经过改写，例如 192[.]0[.]2[.]1，以免有人误点。", "The IPs, hashes, URLs and domains of an investigation, to copy or export. Addresses are rewritten by default, as in 192[.]0[.]2[.]1, so that nobody opens one by accident."],
    why: ["发给同事时保持改写；只有把列表导入封锁工具时才使用原始地址。", "Leave it on when you send the list to people. Switch to raw addresses only to load the list into a blocking tool."],
    also: "ioc defang hxxp export markdown json blocklist",
  },
]
