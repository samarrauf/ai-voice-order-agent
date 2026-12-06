import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // P10: the offline service worker is registered as /sw.js?v=<this>, so every deploy gets a fresh worker and clean caches.
  env: { NEXT_PUBLIC_APP_VERSION: (process.env.VERCEL_GIT_COMMIT_SHA ?? "dev").slice(0, 12) },
  /* config options here */
  cacheComponents: true,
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
