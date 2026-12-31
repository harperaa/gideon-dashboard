// Sharing to OpenCTI: the preview, the record of it, and what a test says about it. The rest of sharing is in ./share.
const d: Record<string, string> = {
  // on the card of the server (lib/opencti.ts)
  "共享到 OpenCTI": "Sharing to OpenCTI",
  "可用": "possible",
  "令牌缺少删除知识（Delete knowledge）的权限：共享的内容之后无法从这里移除。": "The token lacks the permission Delete knowledge: what is shared can't be removed from here afterwards.",
  "测试不会写入任何内容，因此无法检查服务器的排除列表、必填字段，以及此用户看不到的条目。":
    "The test writes nothing, so it can't check the server's exclusion lists, its mandatory fields, or entries that this user isn't shown.",
  "只能共享到 7.261224.0 及之后的 7.x 版本；更早的版本未经测试": "Only versions 7.x from 7.261224.0 on can be shared to; older ones aren't tested",
  "共享之前需要再次测试连接：上次测试没有把此版本视为受支持的版本": "The connection has to be tested again before anything can be shared: the last test didn't count this version as supported",
  "令牌缺少所需的权限：创建和更新知识（Create / Update knowledge）": "The token lacks a permission that is needed: Create / Update knowledge",
  "令牌的用户不能使用 TLP:AMBER 标记": "The token's user isn't allowed the marking TLP:AMBER",
  "令牌的用户没有设置最高置信度": "The token's user has no maximum confidence level",
  "无法读取共享所需的权限，请再次测试": "The permissions needed for sharing couldn't be read. Test again",

  // the preview
  "共享到 OTX 或 OpenCTI": "Share to OTX or OpenCTI",
  "共享到": "Share to",
  "可共享到": "Can go to",
  "过去 24 小时内没有有效的 OpenCTI 查询结果": "No valid OpenCTI result from the last 24 hours",
  "正在 OpenCTI 查询 {n} 项；稍后重新预览即可看到结果。": "Looking up {n} at OpenCTI; preview again in a while to see the results.",
  "不会发送任何内容，原因：": "Nothing is sent, because:",
  "目前无法共享到 OpenCTI：": "Sharing to OpenCTI isn't possible now:",
  "此令牌不能删除：共享到 OpenCTI 的内容之后无法从这里移除，会一直标记为等待移除。": "This token can't delete: what you share to OpenCTI can't be removed from here afterwards, and stays marked as waiting for removal.",
  "未设置 OTX Key，因此没有核对 OTX 的误报标记和白名单。每一项只在过去 24 小时内向 OpenCTI 查询过。下载文件需要 OTX Key。":
    "No OTX key is set, so OTX's false positive and whitelist flags weren't checked. Each item was only looked up at OpenCTI in the last 24 hours. The file download needs an OTX key.",
  "发送到 OpenCTI 的内容": "What is sent to OpenCTI",
  "每一项成为一个 STIX 指标，名称就是该值本身，始终标记为 TLP:AMBER。不会创建其他对象，脉冲名称也不会发送。":
    "Each item becomes one STIX indicator, named after the value itself and always marked TLP:AMBER. No other objects are created, and the pulse name isn't sent.",
  "IP 地址在 {n} 天后到期。哈希值的有效期由服务器决定。": "IP addresses expire after {n} days. How long a hash stays valid is up to the server.",
  "服务器上已有且此令牌的用户能看到的指标会跳过，不作更改。": "Indicators that this token's user can see at the server already are skipped and not changed.",
  "服务器可能会把这些内容转给它自己的扩充服务，例如公开的查询服务。": "The server may pass these on to its own enrichment services, such as public lookup services.",
  "每次最多可共享 {n} 项到 OpenCTI。": "At most {n} items can be shared to OpenCTI at a time.",
  "共享 {m} 项到 OpenCTI": "Share {m} to OpenCTI",
  "共享 {n} 项到 OTX、{m} 项到 OpenCTI": "Share {n} to OTX and {m} to OpenCTI",
  "公开共享 {n} 项到 OTX，并共享 {m} 项到 OpenCTI": "Share {n} publicly to OTX, and {m} to OpenCTI",

  // what came of it
  "已共享 {n} 项到 OpenCTI": "Shared {n} to OpenCTI",
  "{n} 项已存在，未作更改": "{n} were there already and are unchanged",
  "{n} 项未被接受": "{n} weren't accepted",
  "{n} 项结果不明": "{n} with an unclear result",
  "{n} 项的到期日期与设定的不同": "{n} with another expiry date than the one that was set",
  "{n} 项未尝试": "{n} not tried",
  "OpenCTI 没有响应": "OpenCTI didn't answer",
  "OpenCTI 没有给出明确的回答。请在「已共享到 OpenCTI」中查找，不会自动重试": "OpenCTI gave no clear answer. Look for it under “Shared to OpenCTI”; it isn't tried again by itself",
  "遮盖列表、日志或服务器在此期间发生了变化。请重新预览": "The masking list, the log or the server changed meanwhile. Preview again",
  "令牌缺少创建指标的权限": "The token isn't allowed to create indicators",
  "OpenCTI 没有确认 TLP:AMBER 标记，而且该条目尚未移除。请在「已共享到 OpenCTI」中重试移除":
    "OpenCTI didn't confirm the marking TLP:AMBER, and the entry isn't removed yet. Retry the removal under “Shared to OpenCTI”",
  "时间已用完": "The time ran out",
  "没有发送请求：OpenCTI 未设置、未通过测试，或安全检查未通过": "Nothing was sent: OpenCTI isn't set or tested, or the safety check failed",
  "没有共享任何内容：OpenCTI 没有响应": "Nothing was shared: OpenCTI didn't answer",
  "没有共享任何内容：OpenCTI 的令牌或版本不满足共享的要求。请在核心配置页测试连接": "Nothing was shared: the OpenCTI token or version doesn't meet what sharing needs. Test the connection on the core config page",
  "OpenCTI 的共享记录文件已损坏。修复之前无法共享到 OpenCTI，也无法从那里移除任何内容。": "The record of what was shared to OpenCTI is damaged. Until it is repaired, nothing can be shared to OpenCTI or removed from there.",

  // the record
  "已共享到 OpenCTI": "Shared to OpenCTI",
  "移除时只发送 OpenCTI 的编号，从不发送值。只会移除由此仪表盘创建且无人使用的内容。其他人已复制的内容无法收回。":
    "A removal only sends OpenCTI's IDs, never a value. Only what this dashboard created and nobody else uses is removed. Copies that others made can't be taken back.",
  "此令牌不能删除，因此这里的内容会一直标记为等待移除。": "This token can't delete, so what is removed here stays marked as waiting for removal.",
  "共享于{when}": "Shared {when}",
  "这些内容是用另一个服务器或用户共享的，或服务器已移除。它们可能仍在那里，只有用原来的设置才能移除。":
    "These were shared with another server or user, or the server was removed here. They may still be there, and can only be removed with the settings from then.",
  "服务器或令牌更换后尚未测试，因此还无法确认这些内容是否由现在设置的用户共享。请先在核心配置页测试连接。":
    "The server or the token is new and hasn't been tested, so it can't be told yet whether these were shared with the user that is set now. Test the connection on the core config page first.",
  "OpenCTI 仍需移除 {n} 项。": "OpenCTI still has to remove {n}.",
  "其中 {n} 项不清楚是否在 OpenCTI 上。请在共享 10 分钟之后查找。": "For {n} of them it isn't clear whether OpenCTI has them. Look for them 10 minutes after sharing.",
  "其中 {n} 项仍在服务器的回收站中。": "{n} of them are still in the server's trash.",
  "其中 {n} 项可能仍在 OpenCTI 上：他人已使用或更改，或此用户已看不到。": "{n} of them may still be at OpenCTI: others have used or changed them, or this user can't see them any more.",
  "已删除，但仍在服务器的回收站中": "Deleted, but still in the server's trash",
  "保留：他人已使用或更改，或无法确认由谁创建": "Stays there: others have used or changed it, or it isn't clear who created it",
  "看不到：可能对此用户隐藏，或已被他人删除": "Can't be seen: it may be hidden from this user, or somebody else deleted it",
  "有效期至 {date}": "valid until {date}",
  "有效期未知": "expiry unknown",
  "全部移除": "Remove all",
  "在 OpenCTI 中查找": "Look for it in OpenCTI",
  "从 OpenCTI 移除此项？": "Remove this from OpenCTI?",
  "从 OpenCTI 移除此次共享的全部内容？": "Remove everything in this share from OpenCTI?",
  "这是最终操作：内容也会从服务器的回收站中删除，无法恢复。之后不会再提供共享。他人使用过的内容会保留。":
    "This is final: it is deleted from the server's trash too and can't be restored. It won't be offered for sharing again. What others have used stays.",
  "永久移除": "Remove for good",
  "OpenCTI 已移除": "OpenCTI removed it",
  "OpenCTI 已删除，但无法从它的回收站中清除。内容仍在回收站里，直到服务器自行清空。": "OpenCTI deleted it, but it couldn't be cleared from its trash. It stays there until the server empties it.",
  "其中有内容他人已使用或更改，因此没有删除，会留在 OpenCTI 上。": "Others have used or changed some of it, so that wasn't deleted and stays at OpenCTI.",
  "OpenCTI 不再向此用户显示其中的一些内容，也无法确认是由这里删除的。它们可能仍在那里。":
    "OpenCTI doesn't show some of it to this user any more, and it isn't certain that it was deleted from here. It may still be there.",
  "已请求 OpenCTI 移除，但内容仍在那里。": "OpenCTI was asked to remove it, but it is still there.",
  "此令牌没有删除或查看所需的权限。内容仍在 OpenCTI 上，并标记为等待移除。": "This token isn't allowed to delete or to see what is needed for it. It is still at OpenCTI, marked as waiting for removal.",
  "需要共享时所用的服务器和用户：现在设置的不同，或无法确认。内容可能仍在那里。": "This needs the server and the user it was shared with: another one is set now, or that can't be confirmed. It may still be there.",
  "OpenCTI 没有响应；内容仍标记为等待移除，可以重试。": "OpenCTI didn't answer; it stays marked as waiting for removal, and you can retry.",
  "在 OpenCTI 找到了结果不明的条目": "Found at OpenCTI what had an unclear result",
  "在 OpenCTI 找到了结果不明的条目，但其中有内容他人也创建过，因此会留在那里，无法从这里移除。":
    "Found at OpenCTI what had an unclear result, but others created some of it too, so that stays there and can't be removed from here.",
  "在 OpenCTI 找到了结果不明的条目，但到期日期与设定的不同，或无法确认。": "Found at OpenCTI what had an unclear result, but its expiry date isn't the one that was set, or couldn't be confirmed.",
  "在 OpenCTI 找到了条目，但没有确认的 TLP:AMBER 标记，因此已将其移除。可以重新共享。": "Found at OpenCTI, but without a confirmed marking TLP:AMBER, so it was removed. It can be shared again.",
  "在 OpenCTI 找到了条目，但没有确认的 TLP:AMBER 标记，而且尚未完全移除。请查看各项的状态，并重试移除。":
    "Found at OpenCTI, but without a confirmed marking TLP:AMBER, and not all of it is removed yet. See the state of each item, and retry the removal.",
  "就此用户所能看到的范围，在 OpenCTI 没有找到。它可能稍后才出现；请在共享 10 分钟之后再查找一次。": "Not found at OpenCTI, as far as this user can see. It may show up later; look again 10 minutes after sharing.",
  "用于识别其中一些内容的标记已缺失，因此无法查找它们。它们可能仍在 OpenCTI 上。": "The marks to know some of these by are missing, so they can't be looked for. OpenCTI may still have them.",
  "此用户在那段时间内创建的指标太多，无法逐一核对，也没有找到这些内容。请在 OpenCTI 中查看。":
    "This user created too many indicators in that time to compare them all, and these weren't found. Have a look in OpenCTI.",
  "其中的内容可能仍在 OpenCTI 上。删除此记录后，这里不会再提示，也无法再从这里移除它们，而且它们可能会再次提供共享。":
    "What is in it may still be at OpenCTI. Once this record is deleted, nothing here says so any more, it can't be removed from here, and it may be offered for sharing again.",

  // a purge
  "{n} 条共享到 OTX 或 OpenCTI 的记录": "{n} records of what was shared to OTX or OpenCTI",
  "其中有内容已共享到 OTX 或 OpenCTI。确认后，仪表盘会先在此处删除，再请对方移除；其他人已复制的内容无法收回。":
    "Some of this was shared to OTX or OpenCTI. After you confirm, the dashboard deletes it here first and then asks them to remove it; copies that others made can't be taken back.",
  "OpenCTI 已移除共享的内容。其他人已复制的内容无法收回。": "OpenCTI removed what was shared. Copies that others made can't be taken back.",
  "OpenCTI 尚未移除共享的内容；此处只保留了用于移除的编号。请在「共享」页面重试。其他人已复制的内容无法收回。":
    "OpenCTI hasn't removed what was shared yet; only the IDs needed for that are kept here. Retry on the Share page. Copies that others made can't be taken back.",
  "部分内容会留在或可能仍在 OpenCTI 上：他人已使用或更改，此用户已看不到，仍在服务器的回收站中，或其共享记录已在此期间删除。":
    "Some of it stays or may still be at OpenCTI: others have used or changed it, this user can't see it any more, it is still in the server's trash, or the record of the share was deleted meanwhile.",
  "其中有内容需要共享时所用的服务器和用户。请先在配置页设置它们。": "Some of it needs the server and the user it was shared with. Set them on the config page first.",
}

export default d
