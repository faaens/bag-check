// Plain-language safety rules for one token. Pure functions: no network, so they run in the browser and in Node tests.
(function (root) {
  "use strict";

  const RISKY_EXTENSIONS = {
    permanentDelegate: "a built-in rule lets one address take tokens out of any wallet, including yours",
    transferHook: "every transfer runs the creator's own program, which can block or change your sales",
    transferFeeConfig: "a fee is taken every time the token moves",
    nonTransferable: "the token cannot be sent or sold",
    defaultAccountState: "new holders start frozen until the creator unfreezes them",
    pausableConfig: "the creator can pause all transfers",
  };

  const LIQ_DANGER = 5000;      // below this almost any sale crashes the price
  const LIQ_THIN = 50000;
  const POSITION_SHARE = 0.02;  // a sale over 2% of the market moves the price noticeably
  const WASH_SHARE = 75;
  const TOP3_BUY_SHARE = 60;
  const TOP10_HOLDERS = 60;
  const DROP_24H = -50;
  const YOUNG_HOURS = 24;

  const usd = (v) => {
    if (v == null || !isFinite(v)) return "—";
    if (v >= 1e9) return "$" + (v / 1e9).toFixed(2) + "B";
    if (v >= 1e6) return "$" + (v / 1e6).toFixed(2) + "M";
    if (v >= 1000) return "$" + Math.round(v).toLocaleString("en-US");
    if (v >= 1) return "$" + v.toFixed(2);
    if (v > 0) return "<$1";
    return "$0";
  };

  // Wallet concentration and two-sided trading in the latest trades of the main pool.
  function tradeForensics(trades) {
    const byWallet = new Map();
    let buyUsd = 0, total = 0;
    for (const t of trades || []) {
      const w = t.wallet, v = Number(t.usd) || 0;
      if (!w || !v) continue;
      const s = byWallet.get(w) || { buy: 0, sell: 0 };
      if (t.kind === "buy") { s.buy += v; buyUsd += v; } else { s.sell += v; }
      byWallet.set(w, s);
      total += v;
    }
    if (!total || byWallet.size === 0) return null;
    const buys = [...byWallet.values()].map((s) => s.buy).sort((a, b) => b - a);
    const top3 = buys.slice(0, 3).reduce((a, b) => a + b, 0);
    let roundtrip = 0;
    // matched volume: a wallet that bought $500 and sold $500 counts $1,000; one that bought $10,000 and sold $1 counts $2
    for (const s of byWallet.values()) roundtrip += 2 * Math.min(s.buy, s.sell);
    return {
      trades: (trades || []).length,
      wallets: byWallet.size,
      top3BuyShare: buyUsd ? (100 * top3) / buyUsd : 0,
      roundtripShare: (100 * roundtrip) / total,
    };
  }

  // t: { symbol, amount, priceUsd, valueUsd, listed, gtScore, top10Pct, honeypot, mint: {mintAuthority, freezeAuthority, extensions, error},
  //      pool: {liquidityUsd, createdAt, change24h, buys24h, sells24h} | null, trades: tradeForensics() | null, native }
  function judge(t, now) {
    const reasons = [];
    const add = (level, text) => reasons.push({ level, text });
    now = now || Date.now();

    if (t.native) {
      add("ok", "SOL is Solana's own coin: nobody can print, freeze or block it.");
      return { level: "ok", label: "Looks OK", reasons };
    }

    if (t.frozenAmount) add("bad", "Your " + t.frozenAmount.toLocaleString("en-US", { maximumFractionDigits: 4 }) + " " + (t.symbol || "tokens") + " in this wallet are frozen. You cannot move or sell them.");
    const m = t.mint || {};
    if (m.error) add("warn", "Couldn't read this token's rules from Solana, so the checks below are incomplete.");
    if (m.mintAuthority) {
      if (t.listed) add("info", "The issuer can still create more tokens. That is normal for big listed tokens and stablecoins, but it is a trust in the issuer.");
      else add("bad", "The creator can still print more of this token, which would make yours worth less.");
    }
    if (m.freezeAuthority) {
      if (t.listed) add("info", "The issuer can freeze wallets. That is normal for regulated stablecoins like USDC.");
      else add("bad", "The creator can freeze your tokens so you can't sell them.");
    }
    for (const ext of m.extensions || []) if (RISKY_EXTENSIONS[ext]) add(t.listed ? "warn" : "bad", "Hidden rule: " + RISKY_EXTENSIONS[ext] + ".");
    if (m.paused) add("bad", "Transfers of this token are paused right now. You cannot sell it.");
    if ((m.extensions || []).includes("nonTransferable")) reasons.forEach((r) => { if (/cannot be sent/.test(r.text)) r.level = "bad"; });
    if (t.honeypot === "yes") add("bad", "CoinGecko flags this token as a honeypot: buyers can't sell.");

    const p = t.pool;
    if (!p && t.listed) {
      // Big listed tokens trade on many venues; a gap in the onchain pool feed is not a selling risk.
      add(t.priceUsd ? "info" : "warn", t.priceUsd
        ? "CoinGecko's onchain feed shows no main pool right now, so the price comes from CoinGecko's market data."
        : "CoinGecko has no price for it right now, so its value is missing from the total.");
    } else if (!p || !t.priceUsd) {
      add("bad", "No active market found on CoinGecko. You probably can't sell this token.");
    } else {
      const liq = p.liquidityUsd;
      if (liq == null) add("warn", "CoinGecko does not report how much money is in its market, so we can't tell how easy it is to sell.");
      else if (liq < LIQ_DANGER) add("bad", "Almost no money in its market (" + usd(liq) + "). Selling would crash the price.");
      else if (t.valueUsd && t.valueUsd > POSITION_SHARE * liq) add("warn", "Your " + usd(t.valueUsd) + " is large next to its market (" + usd(liq) + "). Selling it all would push the price down.");
      else if (liq < LIQ_THIN) add("warn", "Small market: only " + usd(liq) + " to trade against.");
      if (p.change24h != null && p.change24h <= DROP_24H) add("warn", "Price fell " + (p.change24h <= -99 ? "more than 99" : Math.abs(p.change24h).toFixed(0)) + "% in the last 24 hours.");
      if (p.buys24h >= 20 && p.sells24h === 0) add("bad", "Lots of buys and no sells today. Selling may be blocked.");
      if (p.createdAt) {
        const hours = (now - Date.parse(p.createdAt)) / 3.6e6;
        if (hours < YOUNG_HOURS && !t.listed) add("warn", "It started trading " + (hours < 1 ? "less than an hour" : hours < 2 ? "1 hour" : Math.floor(hours) + " hours") + " ago. Most new tokens collapse within a day.");
      }
    }

    const tr = t.trades;
    if (tr && !t.listed && tr.trades >= 20) {
      // Wallets on both sides of the book are the classic pattern of wash trading; we can't prove intent, so we say what we saw.
      if (tr.roundtripShare >= WASH_SHARE) add(tr.trades >= 50 ? "bad" : "warn", Math.round(tr.roundtripShare) + "% of recent volume came from wallets that both bought and sold it. That is how fake volume is usually made.");
      if (tr.top3BuyShare >= TOP3_BUY_SHARE) add("warn", "Three wallets did " + Math.round(tr.top3BuyShare) + "% of the recent buying.");
    }
    if (t.top10Pct != null && t.top10Pct > TOP10_HOLDERS && !t.listed) add("warn", "Ten wallets own " + Math.round(t.top10Pct) + "% of all tokens. If they sell, the price falls.");

    for (const gap of t.missing || []) add("warn", gap);
    if (t.quickOnly) add("warn", "Quick check only: holders, trust score and trades were not checked for this small position.");
    if (t.listed) add("ok", "Listed on CoinGecko.");
    if (t.gtScore != null && t.gtScore >= 50) {
      if (reasons.some((r) => r.level === "bad")) add("info", "CoinGecko's GeckoTerminal trust score is " + Math.round(t.gtScore) + " out of 100, but that score does not catch the problems above.");
      else add("ok", "CoinGecko's GeckoTerminal trust score is " + Math.round(t.gtScore) + " out of 100.");
    }
    if (p && (p.liquidityUsd || 0) >= LIQ_THIN && !reasons.some((r) => r.level === "bad" || r.level === "warn")) add("ok", "Deep market: " + usd(p.liquidityUsd) + " to trade against.");

    const level = reasons.some((r) => r.level === "bad") ? "bad" : reasons.some((r) => r.level === "warn") ? "warn" : "ok";
    const label = { bad: "High risk", warn: "Be careful", ok: "Looks OK" }[level];
    return { level, label, reasons };
  }

  function summarize(items) {
    let total = 0, risky = 0, careful = 0;
    const counts = { bad: 0, warn: 0, ok: 0 };
    for (const it of items) {
      const v = it.valueUsd || 0;
      total += v;
      counts[it.result.level]++;
      if (it.result.level === "bad") risky += v;
      if (it.result.level === "warn") careful += v;
    }
    return { total, risky, careful, counts };
  }

  const api = { judge, summarize, tradeForensics, usd, RISKY_EXTENSIONS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Checks = api;
})(this);
