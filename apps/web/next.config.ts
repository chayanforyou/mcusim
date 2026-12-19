import type { NextConfig } from "next";
import pkg from "./package.json";

// A static export for GitHub Pages (`npm run build:pages`): no server, and the
// site lives under the repository name. Unset, the build serves from `/`.
// Next does not export with Cache Components, so the export turns them off.
const basePath = process.env.PAGES_BASE_PATH;
const exported = basePath !== undefined;

const nextConfig: NextConfig = {
  ...(exported && { output: "export", basePath, images: { unoptimized: true } }),
  cacheComponents: !exported,
  // Shown in the dock; only the version string reaches the client bundle.
  env: { NEXT_PUBLIC_APP_VERSION: pkg.version },
  partialPrefetching: !exported,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
