import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ENV_PREFIX } from "../src/name.js";

/** Point the app's state dir at a fresh temp dir for one test. */
export function tempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "aw-test-"));
  process.env[`${ENV_PREFIX}_HOME`] = dir;
  return dir;
}
