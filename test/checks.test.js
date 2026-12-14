const test = require("node:test");
const assert = require("node:assert");
const { judge, summarize, tradeForensics, usd } = require("../checks.js");

const NOW = Date.parse("2026-12-14T12:00:00Z");
const deepPool = { liquidityUsd: 2e6, createdAt: "2024-01-01T00:00:00Z", change24h: 1, buys24h: 500, sells24h: 480 };
const texts = (r) => r.reasons.map((x) => x.level + ": " + x.text).join("\n");

test("native SOL is always OK", () => {
  assert.strictEqual(judge({ native: true }, NOW).level, "ok");
});

test("a listed token with a deep market looks OK", () => {
  const r = judge({ priceUsd: 1, valueUsd: 100, listed: true, gtScore: 90, mint: { extensions: [] }, pool: deepPool }, NOW);
  assert.strictEqual(r.level, "ok", texts(r));
});

test("an unlisted token whose creator can print more is high risk", () => {
  const r = judge({ priceUsd: 1, valueUsd: 10, listed: false, mint: { mintAuthority: "X", extensions: [] }, pool: deepPool }, NOW);
  assert.strictEqual(r.level, "bad");
  assert.match(texts(r), /print more/);
});

test("USDC-style issuer powers are information, not a red flag", () => {
  const r = judge({ priceUsd: 1, valueUsd: 10, listed: true, mint: { mintAuthority: "X", freezeAuthority: "Y", extensions: [] }, pool: deepPool }, NOW);
  assert.strictEqual(r.level, "ok", texts(r));
  assert.strictEqual(r.reasons.filter((x) => x.level === "info").length, 2);
});

test("a permanent delegate on an unlisted token is high risk", () => {
  const r = judge({ priceUsd: 1, valueUsd: 10, listed: false, mint: { extensions: ["permanentDelegate"] }, pool: deepPool }, NOW);
  assert.strictEqual(r.level, "bad");
  assert.match(texts(r), /take tokens out of any wallet/);
});

test("no market means you probably can't sell", () => {
  assert.strictEqual(judge({ priceUsd: null, listed: false, mint: { extensions: [] } }, NOW).level, "bad");
});

test("a thin market is high risk and a big position is a warning", () => {
  assert.strictEqual(judge({ priceUsd: 1, valueUsd: 10, listed: false, mint: {}, pool: { ...deepPool, liquidityUsd: 3000 } }, NOW).level, "bad");
  const r = judge({ priceUsd: 1, valueUsd: 100000, listed: true, mint: {}, pool: { ...deepPool, liquidityUsd: 1e6 } }, NOW);
  assert.strictEqual(r.level, "warn");
  assert.match(texts(r), /large next to its market/);
});

test("a young unlisted pool gets a warning", () => {
  const r = judge({ priceUsd: 1, valueUsd: 10, listed: false, mint: {}, pool: { ...deepPool, createdAt: "2026-12-14T09:30:00Z" } }, NOW);
  assert.match(texts(r), /started trading 2 hours ago/);
});

test("buys with no sells hint at a honeypot", () => {
  const r = judge({ priceUsd: 1, valueUsd: 10, listed: false, mint: {}, pool: { ...deepPool, buys24h: 40, sells24h: 0 } }, NOW);
  assert.strictEqual(r.level, "bad");
});

test("wash trading is caught and the trust score is not shown as a pass", () => {
  const trades = tradeForensics([
    { wallet: "a", kind: "buy", usd: 500 }, { wallet: "a", kind: "sell", usd: 500 },
    { wallet: "b", kind: "buy", usd: 300 }, { wallet: "b", kind: "sell", usd: 300 },
  ]);
  assert.strictEqual(Math.round(trades.roundtripShare), 100);
  const r = judge({ priceUsd: 1, valueUsd: 10, listed: false, gtScore: 84, mint: {}, pool: deepPool, trades }, NOW);
  assert.strictEqual(r.level, "bad");
  assert.ok(!r.reasons.some((x) => x.level === "ok" && /trust score/.test(x.text)));
});

test("a fall over 99% reads as more than 99%", () => {
  const r = judge({ priceUsd: 1, valueUsd: 10, listed: true, mint: {}, pool: { ...deepPool, change24h: -99.8 } }, NOW);
  assert.match(texts(r), /more than 99%/);
});

test("summary adds value by verdict", () => {
  const s = summarize([{ valueUsd: 10, result: { level: "bad" } }, { valueUsd: 5, result: { level: "warn" } }, { valueUsd: 1, result: { level: "ok" } }]);
  assert.deepStrictEqual([s.total, s.risky, s.careful, s.counts.bad], [16, 10, 5, 1]);
});

test("usd formatting", () => {
  assert.deepStrictEqual([usd(0.5), usd(12.345), usd(4500), usd(2.5e6), usd(null)], ["<$1", "$12.35", "$4,500", "$2.50M", "—"]);
});

test("a listed token missing from the onchain feed is not called unsellable", () => {
  const r = judge({ priceUsd: 1, valueUsd: 150, listed: true, mint: {}, pool: null }, NOW);
  assert.strictEqual(r.level, "ok", texts(r));
  assert.strictEqual(judge({ priceUsd: null, listed: true, mint: {}, pool: null }, NOW).level, "warn");
  assert.strictEqual(judge({ priceUsd: null, listed: false, mint: {}, pool: null }, NOW).level, "bad");
});
