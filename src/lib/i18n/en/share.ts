// The page for sharing indicators to AlienVault OTX, and what a purge says about it.
const d: Record<string, string> = {
  "共享": "Share",
  "与他人共享攻击者的 IP 地址和文件哈希": "Share attackers' IP addresses and file hashes with others",

  // the preview
  "共享到 OTX": "Share to OTX",
  "只有在此处点击后才会共享，从不自动进行。只会发送执行过命令或投放过文件的公网 IP 地址，以及这些文件的 SHA-256；不包含命令、凭据、URL 或会话内容。":
    "Nothing is shared until you click here, and never by itself. Only public IP addresses that ran a command or dropped a file are sent, and the SHA-256 of those files. No commands, credentials, URLs or session text.",
  "生成预览": "Preview",
  "重新预览": "New preview",
  "共享需要 gideon 的日志文件：演示数据和 Loki 中的事件不会共享。": "Sharing needs gideon's log file: demo data and events in Loki are not shared.",
  "未设置 OTX Key：共享和下载都需要它，因为每一项都要先在 OTX 核对。": "No OTX key is set. Sharing and downloading need one, because everything is checked at OTX first.",
  "目前没有可共享的内容。": "There is nothing to share at the moment.",
  "已选 {n}/{all}": "{n} of {all} selected",
  "有效期至": "Valid until",
  "未列出 {n} 项：": "{n} left out:",
  "还有 {n} 项可在下次共享。": "{n} more can be shared next time.",
  "正在 OTX 查询 {n} 项；稍后重新预览即可看到结果。": "Still to be looked up at OTX: {n}. Make a new preview later to see the result.",
  "公开共享 {n} 项到 OTX": "Share {n} publicly to OTX",
  "共享 {n} 项到 OTX": "Share {n} to OTX",
  "下载 STIX 2.1 文件": "Download STIX 2.1 file",
  "已共享到 OTX": "Shared to OTX",
  "OTX 没有给出明确的回答": "OTX gave no clear answer",
  "请在「已共享的内容」中查找此脉冲。不会自动重试。": "Look for this pulse under “What was shared”. It is not tried again by itself.",

  // why something is left out (lib/share.ts)
  "在遮盖列表中、不是公网地址，或与自己的活动有关": "On the masking list, not a public address, or part of your own activity",
  "已知的研究扫描器": "Known research scanner",
  "来自 100 个以上地址的文件": "File left by more than 100 addresses",
  "文件不完整或为空": "Incomplete or empty file",
  "首次证据不足 48 小时": "First evidence is less than 48 hours old",
  "最近 30 天内没有证据": "No evidence in the last 30 days",
  "已经共享": "Shared already",
  "共享后又被移除": "Shared and then removed",
  "OTX 标为误报或在白名单中": "OTX calls it a false positive, or has it on its whitelist",
  "过去 24 小时内没有有效的 OTX 查询结果": "No valid answer from OTX in the last 24 hours",

  // the terms
  "脉冲名称": "Pulse name",
  "OTX 上的人可以看到。请不要写入与自己或传感器有关的内容。": "People at OTX can see it. Don't write anything about yourself or the sensor.",
  "TLP 标记": "TLP marking",
  "说明收到的人可以把内容转给谁。": "Says who a recipient may pass it on to.",
  "公开共享": "Share publicly",
  "默认不公开。公开的脉冲只能使用 TLP:WHITE 或 TLP:GREEN。": "Off by default. A public pulse can only be TLP:WHITE or TLP:GREEN.",
  "公开后，任何人都可以立即复制这些内容；之后移除也可能无法收回。": "Once it is public, anyone can copy it at once. Removing it later may not undo that.",
  "随所选内容一起发送的固定文字（英文）：": "Fixed texts that are sent with your selection:",
  "首次证据至少在 {n} 小时之前。日期只精确到天。": "The first evidence is at least {n} hours old. Dates are given by the day only.",

  // answers of the route
  "没有发送任何内容：预览之后遮盖列表或仪表盘的配置已更改，请重新预览": "Nothing was sent: the masking list or the dashboard's settings changed after the preview. Make a new preview",
  "没有发送任何内容：名称须为 5 到 64 个字符，且不能含有地址、哈希值、被遮盖的内容或遮盖列表中的值":
    "Nothing was sent: the name needs 5 to 64 characters, without an address, a hash, anything masked or a value on the masking list",
  "没有发送任何内容：所选内容中有些已不能共享，请重新预览": "Nothing was sent: some of the selection can't be shared any more. Make a new preview",
  "没有发送任何内容：安全检查未通过，请重新预览": "Nothing was sent: the safety check failed. Make a new preview",
  "没有发送请求：OTX Key 未设置、被拒绝，或安全检查未通过": "No request was sent: the OTX key isn't set or was refused, or the safety check failed",
  "OTX 没有接受此内容": "OTX didn't take it",
  "此记录已不存在或已处理，请刷新": "This record is gone or already dealt with. Reload the page",
  "尚不清楚 OTX 是否收到了此内容，请先在 OTX 中查找": "It isn't known whether OTX got this. Look for it at OTX first",
  "共享记录文件已损坏。修复之前无法共享或移除任何内容。": "The file with what was shared is damaged. Until it is repaired, nothing can be shared or removed.",

  // what was shared
  "已共享的内容": "What was shared",
  "可以移除单项或整个脉冲。移除时只发送 OTX 的编号，从不发送值。其他人已复制的内容无法收回。":
    "Remove a single item or a whole pulse. Only OTX's own IDs are sent for that, never a value. Copies that others made can't be recalled.",
  "还没有共享任何内容。": "Nothing has been shared yet.",
  "正在发送": "Sending",
  "结果不明": "Outcome unknown",
  "已共享": "Shared",
  "等待移除": "Removal pending",
  "已移除": "Removed",
  "已到期": "Expired",
  "公开": "Public",
  "不公开": "Not public",
  "{n} 项": "Items: {n}",
  "请求结束时没有明确的回答，因此不清楚 OTX 上是否有此脉冲。不会自动重试。": "The request ended without a clear answer, so it isn't known whether OTX has this pulse. It is not tried again by itself.",
  "清除时已从此处删除 {n} 项。": "Items a purge deleted here: {n}.",
  "OTX 仍需移除 {n} 项。": "OTX still has to remove {n}.",
  "现在位于遮盖列表中，或来自列表中的地址，建议移除": "On the masking list by now, or left by an address on it: better remove it",
  "移除 {name}": "Remove {name}",
  "移除脉冲": "Remove pulse",
  "重试移除": "Try removal again",
  "在 OTX 中查找": "Look for it at OTX",
  "删除此记录": "Delete this record",
  "从 OTX 移除整个脉冲？": "Remove the whole pulse from OTX?",
  "其中的内容之后不会再提供共享。其他人已复制的内容无法收回。": "What is in it won't be offered for sharing again. Copies that others made can't be recalled.",
  "OTX 已移除": "OTX removed it",
  "OTX 目前无法处理；内容仍标记为等待移除，可以重试。": "OTX can't do it at the moment. It stays marked for removal, and you can try again.",
  "需要共享时所用 OTX 账户的 Key：现在的 Key 不属于该账户，或无法确认。内容可能仍在 OTX 上。请在配置页设置该账户的 Key，然后重试。":
    "This needs a key of the OTX account it was shared with. The key that is set isn't one, or OTX doesn't say so. What was shared may still be there. Set a key of that account on the Config page, then try again.",
  "已请求 OTX 单独移除，但内容仍在其中。可以重试，或移除整个脉冲。": "OTX was asked to remove this alone, but still has it. Try again, or remove the whole pulse.",
  "已请求 OTX 移除此脉冲，但它仍在那里。请稍后重试。": "OTX was asked to remove the pulse, but still has it. Try again later.",
  "在 OTX 找到了此脉冲": "Found the pulse at OTX",
  "OTX 上有同名的脉冲，但其内容与发送的不符，因此没有更改任何内容。请在 OTX 网站上查看。":
    "OTX has a pulse with this name, but not with what was sent in it, so nothing was changed. Have a look on the OTX website.",
  "OTX 上有多个与此共享完全相同的脉冲，因此没有更改任何内容。请在 OTX 网站上删除多余的脉冲，只保留一个，然后再次查找。":
    "OTX has several pulses that are exactly like this share, so nothing was changed. Delete the extra ones on the OTX website, keep one, then look for it again.",
  "OTX 上有 10 个以上同名的脉冲，无法逐一核对，因此没有更改任何内容。请在 OTX 网站上删除或重命名多余的脉冲，然后再次查找。":
    "OTX has more than 10 pulses with this name, too many to compare, so nothing was changed. Delete or rename the ones you don't need on the OTX website, then look for it again.",
  "OTX 上有一个同名的脉冲是空的，或可能尚未完整列出，因此没有更改任何内容。请在共享 10 分钟之后再次查找。如果它仍是空的，请在 OTX 网站上删除它。":
    "OTX has a pulse with this name that is empty, or may not be listed in full yet, so nothing was changed. Look for it again 10 minutes after the share. If it is still empty then, delete it on the OTX website.",
  "仍要删除此记录？": "Delete this record anyway?",
  "OTX 上可能仍有已清除的内容。删除此记录后，这里不会再提示，也无法再从这里移除它。请先在 OTX 网站上查看您的脉冲。":
    "OTX may still have what was purged. Once this record is deleted, nothing here says so any more, and it can't be removed from here. Look through your pulses on the OTX website first.",
  "用于识别此脉冲的标记已缺失，因此无法再可靠地找到它。OTX 上可能仍有已清除的内容：请在 OTX 网站上查看，然后可以删除此记录。":
    "The marks to know this pulse by are missing, so it can't be found for certain any more. OTX may still have what was purged. Have a look on the OTX website, then you can delete this record.",
  "名称已被清除，因此找到后须移除整个脉冲。": "Its name was purged, so the whole pulse has to go once it is found.",
  "确认 OTX 上没有它之后，才能删除此记录。请在共享 10 分钟之后查找。": "This record can be deleted once it is certain that OTX doesn't have it. Look for it 10 minutes after the share or later.",
  "没有发送任何内容：OTX 没有说明此 Key 属于哪个账户，因此之后无法可靠地移除": "Nothing was sent: OTX doesn't say which account the key belongs to, so it could not be removed for certain later",
  "OTX 创建的脉冲与所选的公开设置或 TLP 标记不符，因此已被移除。在此期间可能已有人看到它": "OTX made the pulse with another visibility or TLP marking than you chose, so it was removed again. Somebody may have seen it in between",
  "OTX 创建的脉冲与所选的公开设置或 TLP 标记不符，而且 OTX 尚未移除它。请在「已共享的内容」中重试移除":
    "OTX made the pulse with another visibility or TLP marking than you chose, and hasn't removed it yet. Try the removal again under “What was shared”",
  "没有生成文件：遮盖列表中的值也出现在文件的固定文字中（例如 TLP 标记），遮盖会损坏文件。请选择其他标记，或更改该条目":
    "No file was made: a value on the masking list is also in the file's fixed texts, such as the TLP marking, and masking it would break the file. Choose another marking, or change that entry",
  "其中有内容已被清除，但 OTX 上可能仍有。请在共享 10 分钟之后用同一 OTX 账户的 Key 查找；确认没有之后才能删除此记录":
    "Something in it was purged, and OTX may still have it. Look for it with a key of the same OTX account, 10 minutes after the share or later. The record can be deleted once OTX doesn't have it",
  "在 OTX 没有找到此脉冲。它可能稍后才出现；请再查找一次，或在 OTX 网站上确认后删除此记录。":
    "The pulse isn't at OTX. It may show up later: look again, or make sure on the OTX website and then delete this record.",

  // the purge
  "OTX 已移除共享的内容。其他人已复制的内容无法收回。": "OTX removed what was shared. Copies that others made can't be recalled.",
  "其中有内容需要共享时所用 OTX 账户的 Key。请先在配置页设置它。": "Some of it needs a key of the OTX account it was shared with. Set that on the Config page first.",
  "OTX 尚未移除共享的内容；此处只保留了用于移除的编号。请在「共享」页面重试。其他人已复制的内容无法收回。":
    "OTX has not removed what was shared yet. Only the IDs for removing it are kept here. Try again on the “Share” page. Copies that others made can't be recalled.",
}

export default d
