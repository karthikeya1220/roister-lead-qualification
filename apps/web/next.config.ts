import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@roister/shared"],
  serverExternalPackages: ["pdf-parse"],
};

export default nextConfig;
