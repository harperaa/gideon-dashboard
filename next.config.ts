import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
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
    },
  },
};

export default nextConfig;
