import type { FullConfig } from "@playwright/test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
export default async function teardown(config: FullConfig) {
  const path = config.metadata.testData as string;
  if (
    path &&
    resolve(path).startsWith(resolve(tmpdir()) + "/cooldevice-browser-")
  )
    await rm(path, { recursive: true, force: true });
}
