import type { NextConfig } from "next";
import pkg from "./package.json";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  // Shown in the dock; only the version string reaches the client bundle.
  env: { NEXT_PUBLIC_APP_VERSION: pkg.version },
  partialPrefetching: true,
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
