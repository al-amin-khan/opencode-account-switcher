import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { dayKey } from "./state.js";
import { storedTokens, addTokens, totalTokens } from "./tokens.js";

const page = () => readFileSync(new URL("./dashboard.html", import.meta.url), "utf8");
const number = value => Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0;
const count = (state, day, id) => {
  const value = state.days?.[day]?.accounts?.[id];
  const tokens = storedTokens(value?.tokens);
  return { requests: number(value?.requests), limited: number(value?.limited), tokens: {...tokens,total:totalTokens(tokens)} };
};
const sum = rows => {
  const totals = rows.reduce((r, v) => ({ requests: r.requests + v.requests, limited: r.limited + v.limited,
    tokens: addTokens(r.tokens, v.tokens) }), {requests: 0, limited: 0, tokens: storedTokens()});
  return {...totals, tokens: {...totals.tokens,total:totalTokens(totals.tokens)}};
};

// Explicitly allowlist metadata. Never send credential IDs, keys, hashes or raw ledger.
export function dashboardSnapshot(entries, state, now = new Date()) {
  const dates = Array.from({length: 30}, (_, i) => {
    const date = new Date(now); date.setDate(date.getDate() - 29 + i); return dayKey(date);
  });
  return {
    updatedAt: now.getTime(), dates,
    accounts: entries.map(({id, integrationID, label, active}) => {
      const history = dates.map(d => count(state, d, id));
      const until = number(state.spent?.[id]?.until);
      return {provider: String(integrationID ?? "unknown"), name: String(label ?? "Unnamed"), active: active === true,
        limitedUntil: until > now.getTime() ? until : null,
        today: history.at(-1), week: sum(history.slice(-7)), month: sum(history), history};
    }),
  };
}

// Lazy, ephemeral, read-only server. Loopback + random route + exact Host; no CORS.
export async function createUsageDashboard(readSnapshot) {
  const secret = randomBytes(24).toString("hex");
  const nonce = randomBytes(18).toString("base64");
  const root = "/" + secret + "/";
  let port;
  let closed = false;
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'nonce-" + nonce + "'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    if (req.method !== "GET" || req.headers.host !== "127.0.0.1:" + port) {res.writeHead(404).end();return;}
    try {
      if (req.url === root) {
        res.writeHead(200, {"Content-Type":"text/html; charset=utf-8"});
        res.end(page().replaceAll("{{NONCE}}", nonce));
      } else if (req.url === root + "data") {
        const snapshot = await readSnapshot();
        res.writeHead(200, {"Content-Type":"application/json; charset=utf-8"});
        res.end(JSON.stringify(snapshot));
      } else res.writeHead(404).end();
    } catch {res.writeHead(503, {"Content-Type":"application/json"}).end('{"error":"Usage snapshot unavailable"}');}
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject); server.listen(0, "127.0.0.1", resolve);
  });
  port = server.address().port;
  server.unref();
  return { url: "http://127.0.0.1:" + port + root, close: () => { if (!closed) { closed = true; server.close(); server.closeAllConnections?.(); } } };
}

export function openDashboard(url) {
  const command = process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open";
  return new Promise((resolve, reject) => {
    const child = spawn(command, [url], {detached:true, stdio:"ignore", windowsHide:true});
    child.once("error", reject);
    child.once("spawn", () => {child.unref(); resolve();});
  });
}
