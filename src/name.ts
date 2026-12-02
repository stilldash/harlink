/** The one place the app's name lives. Package, bin, MCP server, env prefix and state dir derive from it. */
export const APP = "agent-wake-wip";
export const ENV_PREFIX = APP.toUpperCase().replace(/[^A-Z0-9]/g, "_");
export const VERSION = "0.1.0";
