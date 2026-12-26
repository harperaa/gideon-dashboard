import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  // Request bodies are held in memory up to this size and cut off after it, on every route:
  // Next.js has no setting per route. Only sample uploads need this much, so
  // src/lib/server/body-gate.ts refuses bodies without the login, and larger ones on other
  // routes, before Next.js reads them. Keep it equal to BODY_BUFFER_BYTES in src/lib/upload.ts.
  experimental: { proxyClientMaxBodySize: 10 * 1024 * 1024 },
  // Keep the dev-mode indicator clear of the sidebar footer controls.
  devIndicators: { position: "bottom-right" },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
      // The bundled decoy pack (src/lib/decoys), imported as text.
      "*.yaml": { condition: { query: "?raw" }, type: "text" },
      // The bundled bait templates (src/lib/bait), likewise.
      "*.tmpl": { condition: { query: "?raw" }, type: "text" },
    },
  },
};

export default nextConfig;
