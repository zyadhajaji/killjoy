// Optional link to the KILLJOY desktop app (agent service on 127.0.0.1:47600). When the PC is
// locked by a rule, AI agents are blocked too. Read-only: the MCP server never changes the
// desktop rulebook. No desktop app installed = this returns null and nothing else changes.
import fs from "node:fs";

function desktopConfig() {
  const p = process.env.KILLJOY_CONFIG || (process.platform === "win32" ? "C:\\ProgramData\\Killjoy\\killjoy.toml" : "/Library/Application Support/Killjoy/killjoy.toml");
  try {
    const text = fs.readFileSync(p, "utf8");
    const addr = (text.match(/^\s*http_addr\s*=\s*"([^"]*)"/m) || [])[1];
    return { addr: addr || "127.0.0.1:47600" };
  } catch {
    return process.env.KILLJOY_AGENT ? { addr: process.env.KILLJOY_AGENT } : null;
  }
}

/** { locked, reasons } from the desktop agent, or null if it isn't there. */
export async function desktopLock() {
  const c = desktopConfig();
  if (!c || !c.addr) return null;
  try {
    const r = await fetch(`http://${c.addr}/v1/state`, { signal: AbortSignal.timeout(800) });
    if (!r.ok) return null;
    const j = await r.json();
    // "no_rulebook" on a fresh desktop install shouldn't stop the agents.
    const reasons = (j.reasons || []).filter((x) => x !== "no_rulebook");
    return { locked: reasons.length > 0, reasons };
  } catch {
    return null;
  }
}
