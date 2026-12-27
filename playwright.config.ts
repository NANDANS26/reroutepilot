import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  expect: {
    timeout: 15_000,
  },
  fullyParallel: false,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: "http://localhost:5173",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    viewport: { width: 1440, height: 900 },
  },
  webServer: [
    {
      command: "npm run dev",
      url: "http://localhost:5173",
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      command:
        process.platform === "win32"
          ? "ml\\.venv\\Scripts\\python.exe -m uvicorn reroutepilot_ml.inference.app:app --app-dir ml\\src --host 127.0.0.1 --port 8000"
          : "ml/.venv/bin/python -m uvicorn reroutepilot_ml.inference.app:app --app-dir ml/src --host 127.0.0.1 --port 8000",
      url: "http://127.0.0.1:8000/health",
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
});
