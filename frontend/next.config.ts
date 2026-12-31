import type { NextConfig } from "next";

const backendUrl = process.env.NEXT_PUBLIC_SERVER_URL || "http://127.0.0.1:5000";

const nextConfig: NextConfig = {
  turbopack: {
    root: process.cwd(),
  },
  async rewrites() {
    return [
      {
        source: "/socket.io/:path*",
        destination: `${backendUrl}/socket.io/:path*`,
      },
    ];
  },
};

export default nextConfig;
