# Bag Check

**Is your Solana wallet safe?** Paste a wallet address or connect Phantom. Bag Check reads every token you hold and tells you, in plain words, which ones could hurt you and why.

**Live app:** https://fogvale.github.io/bag-check/ · try it with the **example bag** button, no wallet needed.

![Bag Check summary for the example bag](docs/summary.png)

## Who it is for

People who hold a few memecoins next to SOL and USDC and have no way to read mint authorities, Token-2022 extensions or trade logs. Wallets show a balance. Bag Check shows what the balance is exposed to:

- **Can someone take it away?** Can the creator still print more, freeze holders, or move and tax tokens through a hidden Token-2022 rule?
- **Can you sell it?** How much money sits in the token's main market, and how big your position is next to it.
- **Is the trading real?** Are the same wallets buying and selling to each other?
- **Who owns it?** Do ten wallets own most of the supply? Is the token listed on CoinGecko?

Each token gets **High risk**, **Be careful** or **Looks OK**, with the reasons and a link to its CoinGecko page. The summary says how many dollars of your bag sit in risky tokens.

Bag Check is read-only. It never asks you to sign or send anything and has no backend. Your browser keeps a 10-minute cache of public API answers and, if you set one, your own RPC URL; the wallet you check goes in the page address so you can share or reload the report.

| Phone | Full report |
| --- | --- |
| ![Mobile](docs/mobile.png) | ![Full report for the example bag](docs/example-full.png) |

## How Coingecko API is used

All market data comes from the CoinGecko onchain API (GeckoTerminal, keyless tier), called straight from the browser:

| Endpoint | What Bag Check takes from it |
| --- | --- |
| `GET /networks/solana/tokens/multi/{up to 30 mints}?include=top_pools` | Price, name, logo, CoinGecko listing and the main pool for every token in one call per 30 tokens. From the pool: liquidity, creation time, 24h price change, 24h buys and sells. |
| `GET /networks/solana/tokens/{mint}/info` | GeckoTerminal trust score (`gt_score`), top-10 holder share, honeypot flag, CoinGecko listing. |
| `GET /networks/solana/pools/{pool}/trades` | The last 300 trades of an unlisted token's main pool. Bag Check measures how much volume came from wallets that both bought and sold (wash trading) and how much of the buying came from three wallets. |

If the onchain feed has no price for a token, Bag Check asks CoinGecko's aggregated market data (`GET api.coingecko.com/api/v3/simple/token_price/solana`, keyless) before calling the value unknown. Tokens without any price are shown as "Unknown" and left out of the total.

The 15 largest positions get all three calls; smaller ones get price and mint checks only and are marked "Quick check only". When a call fails or CoinGecko has no data for a check, the token says which check is missing and cannot get "Looks OK". Calls are spaced about 2.2 seconds apart to stay inside the keyless rate limit, and a 429 answer makes the app wait and retry.

## How Solana is used

Bag Check reads the chain directly through public Solana mainnet RPC, from the browser:

- `getBalance` and `getTokenAccountsByOwner` for both token programs (SPL Token and Token-2022) list what the wallet holds. Token accounts that are already frozen are reported as high risk with the frozen amount. Single-unit, zero-decimal holdings (NFTs) are skipped and counted.
- `getMultipleAccounts` (jsonParsed) reads every mint account in one call: `mintAuthority`, `freezeAuthority`, and Token-2022 extensions such as `permanentDelegate`, `transferHook`, `transferFeeConfig` (only when the fee in force and its cap are above zero), `nonTransferable`, `defaultAccountState` (frozen) and `pausableConfig` (high risk when transfers are paused now).
- **Connect Phantom** uses the wallet's `connect()` only to read the public address. On a phone without a wallet extension, the button reopens the page inside the Phantom app's browser.

The official `api.mainnet-beta.solana.com` endpoint refuses requests from web pages, so Bag Check uses public RPCs that allow them, and falls back from one to the next. Very large wallets need a private RPC URL, which you can paste in **Settings**; it is kept in your browser only.

Mint and freeze authorities are a red flag on an unknown token but normal on USDC-style stablecoins, so for tokens listed on CoinGecko they are shown as information, not as a failure.

## Run it locally

No build step, no dependencies, no API key.

```sh
python -m http.server 8000   # then open http://localhost:8000/?example
node --test                  # rule tests (Node 20+)
```

`.env.example` is empty on purpose: the keyless CoinGecko onchain API and public RPC need no secrets. A private RPC URL goes in the app's Settings, never in the repo.

## Files

- `checks.js`: the rules, pure functions shared by the browser and the tests.
- `app.js`: wallet reading, API calls, caching and rendering.
- `index.html`, `style.css`: the page.
- `test/checks.test.js`: tests for the verdict rules (the network code is exercised by hand and in the demo).

## Limits

- It is a quick safety check, not financial advice. A token that looks OK can still lose value.
- Trade forensics use the last 300 trades of the main pool only, and need at least 20 of them. "Wallets that both bought and sold" is the usual pattern of fake volume, but Bag Check cannot prove intent.
- Being listed on CoinGecko softens issuer powers (USDC can freeze wallets by design) and skips the trade-pattern check, because big tokens trade through bots on both sides. It does not skip liquidity, frozen-balance or Token-2022 checks.
- Public RPCs and the keyless API can be slow or busy; a full check of 15 tokens takes about a minute.

## License

MIT
