// Bag Check: reads a Solana wallet, prices it with CoinGecko onchain data and explains the risk of every token.
(function () {
  "use strict";
  const { judge, summarize, tradeForensics, usd } = window.Checks;

  const GT = "https://api.geckoterminal.com/api/v2/networks/solana";
  // Public RPCs that accept browser requests. The official api.mainnet-beta endpoint refuses web pages.
  const PUBLIC_RPCS = ["https://solana-rpc.web.helium.io", "https://solana-rpc.publicnode.com"];
  const DEFAULT_RPC = PUBLIC_RPCS[0];
  const TOKEN_PROGRAMS = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];
  const WSOL = "So11111111111111111111111111111111111111112";
  const MAX_DEEP = 15;      // tokens that get the full check (info + trades); the rest get price and mint rules only
  const GAP_MS = 2200;      // keyless CoinGecko onchain API: stay near 27 calls a minute
  const CACHE_MS = 10 * 60 * 1000;

  // Sample bag for people without a wallet to hand: real tokens, made-up dollar amounts (amounts follow the live price).
  const EXAMPLE = [
    { mint: WSOL, usd: 350, native: true },
    { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", usd: 150 },
    { mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", usd: 80 },
    { mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", usd: 40 },
    { mint: "dhPA9FijgshuK7aG7VrgwY2qCxmxkxSvy2FUe2Wpump", usd: 120 },
    { mint: "8M8o86wSg5Gsx3VjhmMcBBeWF8cfTKj6b3gD2kDspump", usd: 60 },
    { mint: "8ZmmiHB7RCjaSqZaGLzv5xZTFpbvSQ4scyqatuqDzgBa", usd: 90 },
  ];

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (v) => (v == null || v === "" || isNaN(Number(v)) ? null : Number(v));
  const isAddress = (s) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);

  // ---------- CoinGecko onchain API, one call at a time ----------
  let lastCall = 0;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function gt(path, onWait) {
    const key = "bc:" + path;
    try {
      const hit = JSON.parse(localStorage.getItem(key) || "null");
      if (hit && Date.now() - hit.t < CACHE_MS) return hit.d;
    } catch (_) { /* cache is optional */ }
    for (let attempt = 0; attempt < 4; attempt++) {
      const wait = lastCall + GAP_MS - Date.now();
      if (wait > 0) await sleep(wait);
      lastCall = Date.now();
      let r;
      try { r = await fetch(GT + path, { headers: { Accept: "application/json" } }); }
      catch (_) { r = { status: 429 }; } // a rate-limit reply carries no CORS header, so the browser reports a network error
      if (r.status === 429) {
        onWait && onWait();
        await sleep(15000 * (attempt + 1));
        continue;
      }
      if (r.status === 404) return null;
      if (!r.ok) throw new Error("CoinGecko API error " + r.status);
      const d = await r.json();
      try { localStorage.setItem(key, JSON.stringify({ t: Date.now(), d })); } catch (_) { /* storage full */ }
      return d;
    }
    throw new Error("CoinGecko is busy right now. Try again in a minute.");
  }

  // ---------- Solana RPC ----------
  const custom = () => (localStorage.getItem("bc:rpc") || "").trim();
  async function rpc(method, params) {
    const urls = custom() ? [custom()] : PUBLIC_RPCS;
    let last;
    for (const url of urls) {
      try {
        const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
        const d = await r.json();
        if (!d.error) return d.result;
        last = d.error.message || String(d.error.code);
      } catch (e) { last = e.message; }
    }
    throw new Error("The free Solana RPCs refused this request (" + last + "). Very large wallets need your own RPC URL in Settings.");
  }

  async function walletTokens(owner) {
    const [bal, ...lists] = await Promise.all([rpc("getBalance", [owner]), ...TOKEN_PROGRAMS.map((p) => rpc("getTokenAccountsByOwner", [owner, { programId: p }, { encoding: "jsonParsed" }]))]);
    const byMint = new Map();
    let nfts = 0;
    for (const list of lists) for (const acc of list.value || []) {
      const info = acc.account.data.parsed.info, amt = info.tokenAmount;
      if (!Number(amt.amount)) continue;
      if (amt.decimals === 0 && amt.amount === "1") { nfts++; continue; }
      byMint.set(info.mint, (byMint.get(info.mint) || 0) + Number(amt.uiAmountString));
    }
    const out = [...byMint].map(([mint, amount]) => ({ mint, amount }));
    const sol = (bal.value || 0) / 1e9;
    if (sol > 0) out.unshift({ mint: WSOL, amount: sol, native: true });
    return { tokens: out, nfts };
  }

  // Mint rules straight from the chain: one call for up to 100 mints.
  async function mintRules(mints) {
    const out = {};
    for (let i = 0; i < mints.length; i += 100) {
      const batch = mints.slice(i, i + 100);
      let res;
      try { res = await rpc("getMultipleAccounts", [batch, { encoding: "jsonParsed" }]); } catch (e) { batch.forEach((m) => (out[m] = { error: e.message })); continue; }
      res.value.forEach((acc, j) => {
        const info = acc && acc.data && acc.data.parsed && acc.data.parsed.info;
        if (!info) { out[batch[j]] = { error: "unreadable mint" }; return; }
        const exts = [];
        for (const e of info.extensions || []) {
          const s = e.state || {};
          if (e.extension === "transferFeeConfig") {
            const bps = Math.max(num(s.newerTransferFee && s.newerTransferFee.transferFeeBasisPoints) || 0, num(s.olderTransferFee && s.olderTransferFee.transferFeeBasisPoints) || 0);
            if (bps > 0) exts.push(e.extension);
          } else if (e.extension === "permanentDelegate") { if (s.delegate) exts.push(e.extension); }
          else if (e.extension === "transferHook") { if (s.programId) exts.push(e.extension); }
          else if (e.extension === "defaultAccountState") { if (s.accountState === "frozen") exts.push(e.extension); }
          else exts.push(e.extension);
        }
        out[batch[j]] = { mintAuthority: info.mintAuthority || null, freezeAuthority: info.freezeAuthority || null, extensions: exts, program: acc.owner };
      });
    }
    return out;
  }

  async function prices(mints, onWait) {
    const out = {};
    for (let i = 0; i < mints.length; i += 30) {
      const d = await gt("/tokens/multi/" + mints.slice(i, i + 30).join(",") + "?include=top_pools", onWait);
      if (!d) continue;
      const pools = {};
      for (const p of d.included || []) pools[p.id] = p.attributes;
      for (const t of d.data || []) {
        const a = t.attributes, top = ((t.relationships || {}).top_pools || {}).data || [];
        const pa = top.length ? pools[top[0].id] : null;
        out[a.address] = {
          symbol: a.symbol, name: a.name, image: a.image_url && a.image_url !== "missing.png" ? a.image_url : null,
          priceUsd: num(a.price_usd), listed: !!a.coingecko_coin_id,
          pool: pa ? {
            address: pa.address, liquidityUsd: num(pa.reserve_in_usd), createdAt: pa.pool_created_at,
            change24h: num((pa.price_change_percentage || {}).h24),
            buys24h: ((pa.transactions || {}).h24 || {}).buys || 0, sells24h: ((pa.transactions || {}).h24 || {}).sells || 0,
          } : null,
        };
      }
    }
    return out;
  }

  // When the onchain feed has no price for a token, ask CoinGecko's aggregated market data (keyless public API).
  async function fillMissingPrices(mints, px) {
    for (let i = 0; i < mints.length; i += 30) {
      const batch = mints.slice(i, i + 30);
      let d;
      try {
        const r = await fetch("https://api.coingecko.com/api/v3/simple/token_price/solana?vs_currencies=usd&contract_addresses=" + batch.join(","));
        if (!r.ok) continue;
        d = await r.json();
      } catch (_) { continue; }
      for (const m of batch) {
        const v = d && (d[m] || d[m.toLowerCase()]);
        if (v && v.usd) { px[m] = px[m] || {}; px[m].priceUsd = v.usd; px[m].listed = true; }
      }
    }
  }

  async function deepCheck(item, onWait) {
    const info = await gt("/tokens/" + item.mint + "/info", onWait);
    const a = (info && info.data && info.data.attributes) || {};
    item.gtScore = num(a.gt_score);
    item.top10Pct = num(((a.holders || {}).distribution_percentage || {}).top_10);
    item.honeypot = a.is_honeypot;
    if (a.coingecko_coin_id) item.listed = true;
    if (!item.listed && item.pool && item.pool.address) {
      const tr = await gt("/pools/" + item.pool.address + "/trades", onWait);
      item.trades = tradeForensics(((tr && tr.data) || []).map((t) => ({ wallet: t.attributes.tx_from_address, kind: t.attributes.kind, usd: t.attributes.volume_in_usd })));
    }
  }

  // ---------- UI ----------
  let running = false;
  function status(html, isErr) { const s = $("status"); s.hidden = false; s.className = "status" + (isErr ? " err" : ""); s.innerHTML = html; }
  function progress(text, done, total) { status(esc(text) + (total ? '<div class="bar"><i style="width:' + Math.round((100 * done) / total) + '%"></i></div>' : "")); }

  function render(items, note) {
    const sum = summarize(items);
    const share = sum.total ? Math.round((100 * sum.risky) / sum.total) : 0;
    const n = items.length;
    const headline = sum.counts.bad
      ? sum.counts.bad + " of " + n + " tokens could hurt you. " + usd(sum.risky) + " (" + share + "% of your bag) is in high-risk tokens."
      : sum.counts.warn ? "No high-risk tokens, but " + sum.counts.warn + " need care." : "Every token passed the check.";
    $("summary").hidden = false;
    $("summary").innerHTML =
      '<div class="finding ' + (sum.counts.bad ? "bad" : sum.counts.warn ? "warn" : "ok") + '">' +
        '<div class="exposure"><b>' + usd(sum.risky) + "</b><span>in " + sum.counts.bad + " high-risk token" + (sum.counts.bad === 1 ? "" : "s") + "</span></div>" +
        '<p class="headline">' + esc(headline) + "</p></div>" +
      '<div class="line warn"><span>in ' + sum.counts.warn + " be-careful token" + (sum.counts.warn === 1 ? "" : "s") + "</span><b>" + usd(sum.careful) + "</b></div>" +
      '<div class="line total"><span>Bag value' + (note ? "<small>" + esc(note) + "</small>" : "") + "</span><b>" + usd(sum.total) + "</b></div>";
    const order = { bad: 0, warn: 1, ok: 2 };
    items.sort((a, b) => order[a.result.level] - order[b.result.level] || (b.valueUsd || 0) - (a.valueUsd || 0));
    $("list").innerHTML = items.map((it) => {
      const r = it.result;
      const amount = it.amount >= 1e6 ? (it.amount / 1e6).toFixed(2) + "M" : it.amount.toLocaleString("en-US", { maximumFractionDigits: 4 });
      const src = it.native ? "" : '<div class="src">Sources: <a href="https://www.geckoterminal.com/solana/tokens/' + esc(it.mint) + '" target="_blank" rel="noopener">CoinGecko token page</a> · mint account read from Solana</div>';
      return '<article class="entry ' + r.level + '"><div class="top">' +
        '<div class="name"><h2>' + esc(it.symbol || "Unknown token") + "</h2><small>" + esc(it.name || it.mint) + "</small></div>" +
        '<div class="value"><b>' + usd(it.valueUsd) + "</b><small>" + esc(amount) + "</small></div>" +
        '<span class="verdict ' + r.level + '">' + r.label + "</span></div>" +
        '<div class="details"><ul class="reasons">' + r.reasons.map((x) => '<li class="' + x.level + '">' + esc(x.text) + "</li>").join("") + "</ul>" + src + "</div></article>";
    }).join("");
  }

  async function run(source) {
    if (running) return;
    running = true;
    document.querySelectorAll("button").forEach((b) => (b.disabled = true));
    $("summary").hidden = true; $("list").innerHTML = "";
    const onWait = () => status("CoinGecko asked us to slow down. Waiting a few seconds…");
    try {
      let tokens, note = "", nfts = 0;
      if (source === "example") { tokens = EXAMPLE.map((t) => ({ ...t })); note = "example bag, made-up amounts"; }
      else {
        progress("Reading the wallet from Solana…");
        ({ tokens, nfts } = await walletTokens(source));
        if (nfts) note = nfts + " NFT" + (nfts === 1 ? "" : "s") + " skipped";
      }
      if (!tokens.length) { status("This wallet holds no tokens."); return; }
      progress("Reading each token's rules from Solana…");
      const rules = await mintRules(tokens.filter((t) => !t.native).map((t) => t.mint));
      progress("Pricing " + tokens.length + " tokens with CoinGecko…");
      const px = await prices([...new Set(tokens.map((t) => t.mint))], onWait);
      await fillMissingPrices(tokens.filter((t) => !t.native && !(px[t.mint] && px[t.mint].priceUsd)).map((t) => t.mint), px);
      const items = tokens.map((t) => {
        const p = px[t.mint] || {};
        const it = { ...t, ...p, mint: t.mint, amount: t.amount, native: t.native };
        if (t.native) { it.symbol = "SOL"; it.name = "Solana"; it.listed = true; }
        it.mint_ = rules[t.mint];
        if (t.usd) it.amount = it.priceUsd ? t.usd / it.priceUsd : 0;
        it.valueUsd = it.priceUsd != null ? it.priceUsd * it.amount : 0;
        return it;
      });
      items.sort((a, b) => (b.valueUsd || 0) - (a.valueUsd || 0));
      const deep = items.filter((it) => !it.native && it.priceUsd).slice(0, MAX_DEEP);
      for (let i = 0; i < deep.length; i++) {
        progress("Checking " + (deep[i].symbol || "token") + " (" + (i + 1) + " of " + deep.length + "): holders, trust score and the last 300 trades…", i, deep.length);
        try { await deepCheck(deep[i], onWait); } catch (e) { deep[i].deepError = e.message; }
      }
      for (const it of items) {
        it.result = judge({ ...it, mint: it.mint_ });
        if (it.deepError) it.result.reasons.push({ level: "warn", text: "Part of the check failed (" + it.deepError + ")." });
      }
      const skipped = items.filter((it) => !it.native && it.priceUsd).length - deep.length;
      $("status").hidden = true;
      render(items, [note, skipped > 0 ? skipped + " smallest tokens got a quick check only" : ""].filter(Boolean).join(" · "));
    } catch (e) {
      status(esc(e.message || String(e)), true);
    } finally {
      running = false;
      document.querySelectorAll("button").forEach((b) => (b.disabled = false));
    }
  }

  function start(addr) {
    addr = (addr || "").trim();
    if (!isAddress(addr)) { status("That doesn't look like a Solana wallet address.", true); return; }
    $("address").value = addr;
    history.replaceState(null, "", "?address=" + addr);
    run(addr);
  }

  $("form").addEventListener("submit", (e) => { e.preventDefault(); start($("address").value); });
  $("example").addEventListener("click", () => { history.replaceState(null, "", "?example"); run("example"); });
  $("connect").addEventListener("click", async () => {
    const provider = (window.phantom && window.phantom.solana) || window.solana;
    if ((!provider || !provider.connect) && /Android|iPhone|iPad/i.test(navigator.userAgent)) {
      // On a phone, reopen this page inside the Phantom app's browser, where the wallet is available.
      location.href = "https://phantom.app/ul/browse/" + encodeURIComponent(location.href) + "?ref=" + encodeURIComponent(location.origin);
      return;
    }
    if (!provider || !provider.connect) { status('No Solana wallet found in this browser. Install <a href="https://phantom.com" target="_blank" rel="noopener">Phantom</a>, or paste an address instead.', true); return; }
    try { const r = await provider.connect(); start(r.publicKey.toString()); }
    catch (_) { status("Wallet connection was cancelled.", true); }
  });
  $("rpc").value = custom();
  $("rpc").placeholder = "default: free public RPC (" + DEFAULT_RPC + ")";
  $("rpc").addEventListener("change", () => { const v = $("rpc").value.trim(); if (v) localStorage.setItem("bc:rpc", v); else localStorage.removeItem("bc:rpc"); });

  const q = new URLSearchParams(location.search);
  if (q.has("example")) run("example");
  else if (q.get("address")) start(q.get("address"));
})();
