import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  // Request bodies are held in memory up to this size (before auth, too) and cut off after
  // it. Sample uploads depend on it: keep it equal to BODY_BUFFER_BYTES in src/lib/upload.ts.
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
