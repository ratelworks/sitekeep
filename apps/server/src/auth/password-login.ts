/**
 * CDE_PASSWORD_LOGIN=off: e-mail and password sign-in is closed (a Google-only deployment such as CASK).
 * Read per request so tests and restarts see the current value. Tokens (MCP, sync) are not affected.
 */
export function passwordLoginOpen(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.CDE_PASSWORD_LOGIN ?? "").trim().toLowerCase() !== "off";
}
