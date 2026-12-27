import type { Metadata } from "next"
import { Geist, Geist_Mono } from "next/font/google"
import { headers } from "next/headers"
import { Suspense } from "react"
import { ThemeProvider } from "next-themes"
import { AppSidebar } from "@/components/app-sidebar"
import { DrillProvider } from "@/components/drill/drill"
import { LangSync } from "@/components/i18n"
import { LiveProvider } from "@/components/live"
import { NotebookProvider } from "@/components/notebook/provider"
import { VoiceAlertsEngine } from "@/components/voice-alerts"
import { SearchSync } from "@/components/search"
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import "./globals.css"

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] })
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] })

export const metadata: Metadata = {
  title: "Gideon Dashboard",
  description: "Honeypot analytics and configuration",
}

// The CSP (src/proxy.ts) uses a per-request script nonce, which a build-time static
// shell cannot carry. Reading the request headers here renders every page per request,
// so Next.js stamps the nonce on its own scripts; `instant = false` allows that
// blocking render under Cache Components.
export const instant = false

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const nonce = (await headers()).get("x-nonce") ?? undefined
  return (
    <html lang="en" suppressHydrationWarning className={`${geistSans.variable} ${geistMono.variable} antialiased`}>
      <body>
        <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange nonce={nonce}>
          <TooltipProvider>
            <LiveProvider>
              <SidebarProvider>
                <AppSidebar />
                <SidebarInset>
                  <NotebookProvider>
                    <DrillProvider>{children}</DrillProvider>
                  </NotebookProvider>
                </SidebarInset>
              </SidebarProvider>
              <VoiceAlertsEngine />
            </LiveProvider>
            <Toaster richColors />
            <LangSync />
            <Suspense>
              <SearchSync />
            </Suspense>
          </TooltipProvider>
        </ThemeProvider>
      </body>
    </html>
  )
}
