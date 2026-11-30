# Stockbrief

Tokenized stocks on Base, explained plainly. Live at https://0xkhingx.github.io/stockbrief/

Every six hours a scheduled job:

1. Reads every tokenized stock record from the public Tokenized Stocks API (supply, shares per token, reference value).
2. Looks up where each one trades on Base (price, 24-hour change, volume, pool depth) through DexScreener.
3. Compares the result with the previous run and records what changed.
4. Hands the data to an analyst agent that decides what to look into, can search the web for causes, and writes a short brief.
5. Commits `data.json`, which the static page reads.

Stockbrief is read-only. It has no wallet, holds no funds and executes no trades.

## The analyst

`analyst.mjs` gives a language model five tools: an overview, a ranked list, a single-stock lookup, web search and `publish_brief`. The model chooses what to call and in what order.

`publish_brief` is the guardrail. It rejects a brief when:

- a figure in the headline or points matches nothing the tools returned (within rounding),
- a note carries a figure without a source link,
- the text contains advice or a price prediction,
- a note names a ticker that is not listed, or a link is not `https`.

The model sees the rejection and tries again. If it never publishes, or the model call fails, the run still ships the data with the previous brief. Without an API key the page shows a rule-based summary instead.

The model run is skipped when nothing new happened and the last brief is under a day old.

## Run it

```
npm ci
npm test
node agent.mjs            # writes data.json
npx serve .               # or any static server
```

Set `ANTHROPIC_API_KEY` to enable the analyst. In GitHub Actions it is read from a repository secret of the same name.

## Files

| File | Purpose |
|---|---|
| `agent.mjs` | Fetch, value, compare with the last run, write `data.json` |
| `analyst.mjs` | The tool-using analyst and its publishing checks |
| `agent.test.mjs` | Tests for both |
| `index.html`, `style.css`, `app.js` | The page. No build step, no third-party scripts |
| `.github/workflows/brief.yml` | The six-hourly job |

## Limits

- Market prices come from pools on Base and are indicative. Stocks with under $25,000 in their pools are shown without a price.
- Reference values only update while US markets are open. Market holidays are not accounted for.
- The brief is checked for figures, not for reasoning. It can be wrong about why something happened.

Not affiliated with Coinbase or Base. Information only, not financial advice.
