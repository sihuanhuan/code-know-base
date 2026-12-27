import { mkdirSync, realpathSync } from "node:fs";

import { spawn } from "node:child_process";
import { homedir } from "node:os";
import "dotenv/config";
const data = process.env.COOLDEVICE_DATA || ".cooldevice";
mkdirSync(data, { recursive: true, mode: 0o700 });
const child = spawn(
  process.env.DSH_BIN || "dsh",
  ["web", "--port", "3080", ...process.argv.slice(2)],
  {
    stdio: "inherit",
    cwd: homedir(),
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) => !key.startsWith("COOLDEVICE_"),
        ),
      ),
      CODEBASE_DATA: realpathSync(data),
    },
  },
);
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
child.on("exit", (code) => (process.exitCode = code ?? 1));
