import { LiveIndicator } from "@/components/live"
import { SearchBar, SearchChip } from "@/components/search"
import { Separator } from "@/components/ui/separator"
import { SidebarTrigger } from "@/components/ui/sidebar"

export function PageHeader({ title, description, children }: { title: string; description?: string; children?: React.ReactNode }) {
  return (
    <header className="sticky top-0 z-10 shrink-0 border-b bg-background/95 backdrop-blur">
      {/* Controls that don't fit beside the title wrap below it instead of widening the page. */}
      <div className="flex min-h-14 flex-wrap items-center gap-2 px-4 py-2">
        <SidebarTrigger className="-ml-1" />
        <Separator orientation="vertical" className="mr-2 h-4 data-vertical:self-center" />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-sm font-semibold">{title}</h1>
          {description && <p className="truncate text-xs text-muted-foreground">{description}</p>}
        </div>
        <LiveIndicator />
        <SearchBar />
        <div className="flex flex-wrap items-center gap-2">{children}</div>
      </div>
      <SearchChip />
    </header>
  )
}
