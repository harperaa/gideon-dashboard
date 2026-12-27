import type { SignalId } from "./automation"

/** The dashboard's own signs of a language model: what was seen, and what else it could be. Chinese i18n keys. */
export const SIGNALS: Record<SignalId, { label: string; text: string; but: string }> = {
  steady: { label: "节奏均匀", text: "每次输入之间的停顿几乎相同，像是在等待模型回答。", but: "带固定等待的脚本也会这样。" },
  fast: { label: "机器速度", text: "大多数输入相隔不超过 1 秒。", but: "任何机器人都会这样。" },
  composed: { label: "命令写法统一", text: "{total} 条命令中有 {n} 条同时使用了串联、隐藏错误、限制输出或分隔线中的至少两种，这是模型常见的写法。", but: "写得仔细的脚本也会这样。" },
  prose: { label: "输入中有句子", text: "{n} 条输入在应该是命令的地方包含英文句子。", but: "也可能是有人在与诱饵对话。" },
  prompt: { label: "类似提示词的文字", text: "{n} 条输入包含给语言模型的指示。", but: "寻找 AI 服务的扫描器也会发送它们。" },
  bait: { label: "很快用上了诱饵", text: "读取诱饵后 5 分钟内使用了诱饵令牌。", but: "阅读速度快的人也能做到。" },
  promptBait: { label: "执行了植入的指令（提示词诱饵）", text: "最有力的证据：{n} 次照做了诱饵中写给语言模型的指令。", but: "几乎没有其他解释。" },
  atlas: { label: "分析员提到 ATLAS", text: "分析员为此会话给出了 {n} 项 ATLAS 技术。", but: "分析员也可能出错。" },
}
