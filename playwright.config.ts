import { defineConfig } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const testData = mkdtempSync(join(tmpdir(), "cooldevice-browser-"));
export default defineConfig({
  testDir: "./tests/browser",
  timeout: 30000,
  metadata: { testData },
  globalTeardown: "./tests/browser-teardown.ts",
  webServer: {
    command: "npm run dev",
    url: "http://127.0.0.1:4321",
    timeout: 30000,
    reuseExistingServer: false,
    env: {
      PORT: "4321",
      HOST: "127.0.0.1",
      COOLDEVICE_DATA: testData,
      COOLDEVICE_TOKEN: "",
      DSH_BIN: join(process.cwd(), "tests/fixtures/conversation-dsh.cjs"),
      COOLDEVICE_DELIVERY_CONFIG: "",
    },
  },
  use: {
    baseURL: "http://127.0.0.1:4321",
    viewport: { width: 1512, height: 982 },
    headless: true,
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...(process.env.PLAYWRIGHT_CHANNEL === "chromium"
          ? {}
          : { channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" }),
      },
    },
  ],
});
