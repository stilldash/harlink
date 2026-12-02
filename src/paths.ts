import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { APP, ENV_PREFIX } from "./name.js";

export function home(): string {
  return process.env.HOME || homedir();
}

/** Root of all state: messages, read markers, pi registry, guard log. */
export function stateDir(): string {
  const override = process.env[`${ENV_PREFIX}_HOME`];
  if (override) return override;
  const xdg = process.env.XDG_STATE_HOME;
  return join(xdg || join(home(), ".local", "state"), APP);
}

export function ensureDir(p: string): string {
  mkdirSync(p, { recursive: true, mode: 0o700 });
  return p;
}

export const sub = (...parts: string[]) => join(stateDir(), ...parts);
