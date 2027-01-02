import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The cost report file builder (Excel and Word). Loaded from node_modules at
  // run time instead of being bundled into the route.
  serverExternalPackages: ["exceljs", "docx"],
  // No other site may show Holdpoint inside a frame, browsers must not guess
  // file types, and the address of a Holdpoint page is not passed to other sites.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
