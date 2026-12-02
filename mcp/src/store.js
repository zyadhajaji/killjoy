// Files under KILLJOY_HOME (default ~/.killjoy):
//   agent-rules.json     { sealed: {rules, hash, sealed_at}, pending: {rules, hash, loosened, effective_at} }
//   agent-journal.jsonl  one JSON line per event: check | open | close | kill_switch | rules
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { blankRules, validate, compare, tradingDay, COOLING_OFF_H } from "./engine.js";

export function home() {
  return process.env.KILLJOY_HOME || path.join(os.homedir(), ".killjoy");
}
const rulesFile = () => path.join(home(), "agent-rules.json");
const journalFile = () => path.join(home(), "agent-journal.jsonl");
export const hashOf = (r) => crypto.createHash("sha256").update(JSON.stringify(r)).digest("hex").slice(0, 8);

export function loadStore(now = new Date()) {
  let st = { sealed: null, pending: null };
  try { st = JSON.parse(fs.readFileSync(rulesFile(), "utf8")); } catch { /* no rules yet */ }
  // A loosening whose cooling-off is over comes into force.
  if (st.pending && Date.parse(st.pending.effective_at) <= now.getTime()) {
    st.sealed = { rules: st.pending.rules, hash: st.pending.hash, sealed_at: st.sealed?.sealed_at || st.pending.effective_at };
    appendJournal({ type: "rules", what: "loosening_in_force", hash: st.pending.hash, loosened: st.pending.loosened }, now, st.sealed.rules);
    st.pending = null;
    saveStore(st);
  }
  return st;
}
export function saveStore(st) {
  fs.mkdirSync(home(), { recursive: true });
  fs.writeFileSync(rulesFile(), JSON.stringify(st, null, 2));
}
export function rulesInForce(st) {
  return { ...blankRules(), ...(st.sealed ? st.sealed.rules : {}) };
}

/**
 * Change the rules. `who` is "human" (CLI) or "agent" (MCP tool).
 * First rulebook: sealed at once (human only). Afterwards: tighter parts at once, looser parts
 * after COOLING_OFF_H hours (human only; an agent can never loosen).
 */
export function submitRules(proposed, who, now = new Date()) {
  const st = loadStore(now);
  const cur = rulesInForce(st);
  const next = { ...cur, ...proposed };
  const errs = validate(next);
  if (errs.length) return { ok: false, error: "invalid_rules", detail: errs };

  if (!st.sealed) {
    if (who !== "human") return { ok: false, error: "not_sealed", detail: "No rulebook yet. The human seals the first one: node mcp/src/index.js rules set <file.json>" };
    st.sealed = { rules: next, hash: hashOf(next), sealed_at: now.toISOString() };
    saveStore(st);
    appendJournal({ type: "rules", what: "sealed", hash: st.sealed.hash, by: who }, now, next);
    return { ok: true, result: "sealed", hash: st.sealed.hash };
  }
  const { tightened, loosened, merged } = compare(cur, next);
  if (loosened.length && who !== "human") {
    return { ok: false, error: "agents_cannot_loosen", loosened, detail: "Agents can only make rules stricter. A human can loosen from the terminal, with a 24 h cooling-off." };
  }
  if (!tightened.length && !loosened.length) return { ok: true, result: "unchanged", hash: st.sealed.hash };
  st.sealed = { rules: merged, hash: hashOf(merged), sealed_at: st.sealed.sealed_at };
  let out = { ok: true, result: "applied", tightened, hash: st.sealed.hash };
  if (loosened.length) {
    const eff = new Date(now.getTime() + COOLING_OFF_H * 3600000);
    st.pending = { rules: next, hash: hashOf(next), loosened, requested_at: now.toISOString(), effective_at: eff.toISOString() };
    out = { ...out, result: "pending", loosened, effective_at: st.pending.effective_at };
  } else st.pending = null;
  saveStore(st);
  appendJournal({ type: "rules", what: out.result, tightened, loosened, by: who }, now, merged);
  return out;
}

export function cancelPending(now = new Date()) {
  const st = loadStore(now);
  if (!st.pending) return { ok: true, result: "nothing_pending" };
  st.pending = null;
  saveStore(st);
  return { ok: true, result: "cancelled" };
}

export function readJournal() {
  try {
    return fs.readFileSync(journalFile(), "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}
export function appendJournal(entry, now = new Date(), rules = null) {
  fs.mkdirSync(home(), { recursive: true });
  const e = { ts: now.getTime(), day: tradingDay(now, (rules || {}).day_reset || "00:00"), ...entry };
  fs.appendFileSync(journalFile(), JSON.stringify(e) + "\n");
  return e;
}
