"use client"

import { Suspense } from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { ActivityIcon, BellRingIcon, BlocksIcon, BookOpenIcon, BotMessageSquareIcon, BrainCircuitIcon, BugIcon, FileSearchIcon, FolderTreeIcon, LayoutDashboardIcon, NetworkIcon, NotebookPenIcon, ServerIcon, SettingsIcon, Share2Icon, WaypointsIcon } from "lucide-react"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
} from "@/components/ui/sidebar"
import { AmpersandIcon } from "@/components/attack-icon"
import { useT } from "@/components/i18n"
import { PurgeButton } from "@/components/purge-button"
import { ThemeToggle } from "@/components/theme-toggle"
import { VoiceAlertsControl } from "@/components/voice-alerts"

const nav = [
  { group: "监控", items: [
    { href: "/", label: "概览", icon: LayoutDashboardIcon },
    { href: "/events", label: "事件日志", icon: ActivityIcon },
    { href: "/sessions", label: "攻击会话", icon: WaypointsIcon },
    { href: "/attack", label: "ATT&CK 技战术", icon: AmpersandIcon },
    { href: "/artifacts", label: "捕获文件", icon: FileSearchIcon },
    { href: "/analyst", label: "分析员", icon: BotMessageSquareIcon },
    { href: "/notebook", label: "事件响应笔记", icon: NotebookPenIcon },
    { href: "/alerts", label: "告警", icon: BellRingIcon },
    { href: "/exposure", label: "暴露面", icon: NetworkIcon },
    { href: "/share", label: "共享", icon: Share2Icon },
  ] },
  { group: "配置", items: [
    { href: "/services", label: "蜜罐服务", icon: ServerIcon },
    { href: "/decoys", label: "诱饵内容", icon: FolderTreeIcon },
    { href: "/infrastructure", label: "基础设施构建器", icon: BlocksIcon },
    { href: "/llm", label: "LLM 模型", icon: BrainCircuitIcon },
    { href: "/settings", label: "核心配置", icon: SettingsIcon },
  ] },
]

function NavGroups({ pathname }: { pathname: string }) {
  const t = useT()
  const isActive = (href: string) => (href === "/" ? pathname === "/" : pathname.startsWith(href))
  return nav.map((g) => (
    <SidebarGroup key={g.group}>
      <SidebarGroupLabel>{t(g.group)}</SidebarGroupLabel>
      <SidebarMenu>
        {g.items.map((item) => (
          <SidebarMenuItem key={item.href}>
            <SidebarMenuButton isActive={isActive(item.href)} tooltip={t(item.label)} render={<Link href={item.href} />}>
              <item.icon />
              <span>{t(item.label)}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        ))}
      </SidebarMenu>
    </SidebarGroup>
  ))
}

function ActiveNavGroups() {
  return <NavGroups pathname={usePathname()} />
}

function DocsLink({ pathname }: { pathname: string }) {
  const t = useT()
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton isActive={pathname === "/docs"} tooltip={t("使用文档")} render={<Link href="/docs" />}>
          <BookOpenIcon />
          <span>{t("使用文档")}</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}

function ActiveDocsLink() {
  return <DocsLink pathname={usePathname()} />
}

export function AppSidebar() {
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" render={<Link href="/" />}>
              <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
                <BugIcon className="size-4" />
              </div>
              <div className="grid flex-1 text-left text-sm leading-tight">
                <span className="truncate font-semibold">Gideon</span>
                <span className="truncate text-xs text-muted-foreground">Honeypot Dashboard</span>
              </div>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <Suspense fallback={<NavGroups pathname="" />}>
          <ActiveNavGroups />
        </Suspense>
      </SidebarContent>
      <SidebarFooter>
        <Suspense fallback={<DocsLink pathname="" />}>
          <ActiveDocsLink />
        </Suspense>
        <PurgeButton />
        <VoiceAlertsControl />
        <ThemeToggle />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  )
}
