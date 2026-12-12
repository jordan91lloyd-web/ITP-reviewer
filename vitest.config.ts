import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(__dirname, "src") },
  },
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
    // Dummy values so modules that build clients at import time can load.
    // Tests never call real services.
    env: {
      NEXT_PUBLIC_SUPABASE_URL: "http://localhost:54321",
      SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
      MCP_CONFIRM_SECRET: "test-secret",
      FLEEK_COMPANY_ID: "598",
    },
  },
});
