import { cn } from "cn"

/**
 * Attribution the geolocation data's licence (CC BY 4.0) requires wherever its location
 * or ASN data is shown. A plain link: no image, script or request is loaded from it.
 * Render it only when geo data is actually loaded.
 */
export function GeoAttribution({ className }: { className?: string }) {
  return (
    <p className={cn("text-[11px] text-muted-foreground", className)}>
      IP Geolocation by{" "}
      <a href="https://db-ip.com" target="_blank" rel="noopener noreferrer" className="underline-offset-2 hover:text-foreground hover:underline">
        DB-IP
      </a>
    </p>
  )
}
