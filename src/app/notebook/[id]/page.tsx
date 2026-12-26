import { Suspense } from "react"
import { InvestigationView } from "@/components/notebook/investigation-view"
import { Skeleton } from "@/components/ui/skeleton"

async function Investigation({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <InvestigationView key={id} id={id} />
}

export default function InvestigationPage({ params }: PageProps<"/notebook/[id]">) {
  return (
    <Suspense fallback={<Skeleton className="m-6 h-96" />}>
      <Investigation params={params} />
    </Suspense>
  )
}
