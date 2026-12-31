import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The cost report file builder (Excel and Word). Loaded from node_modules at
  // run time instead of being bundled into the route.
  serverExternalPackages: ["exceljs", "docx"],
};

export default nextConfig;
