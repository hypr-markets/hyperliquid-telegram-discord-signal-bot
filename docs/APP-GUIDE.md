# Building a Hypr app

Every app is one strategy on the shared engine. `apps/grid-bot` is the reference: copy its shape.

```
apps/<id>/
  package.json        name hypr-<id>, productName, version, repository "hypr-markets/hypr-<id>", electron-builder "build" block
  src/strategy.ts     the Strategy class + config type + validate()
  src/app.ts          the AppDefinition (name, settings fields, defaults, warnings, howItWorks)
  src/main.ts         runApp(app, { repo: pkg.repository, version: pkg.version })
  test/*.test.ts      vitest, against PaperExchange + the fake market in packages/core/test/fixtures.ts
  README.md           what it does, download links, how to run from source, the builder fee, risks
```

## Rules

- **Never send orders except through `ctx.ex`.** It adds the safety limits and (live) the Hypr Markets builder
  code. Do not import `@nktkas/hyperliquid` in an app.
- **Strategy memory goes in `stateOf(ctx, init)`.** It is saved after every tick and survives restarts. Keep it
  JSON-safe (no Maps, no class instances).
- `start()` runs once on Start (not on resume). `tick()` runs every `intervalMs`; throwing is fine (logged, retried
  with backoff, the bot stops after 12 errors in a row). `ctx.requestStop(reason)` ends the run cleanly.
- `listen()` is for long-lived connections (Telegram, Discord, a local webhook). Return a stop function.
- `status()` is pure: build the dashboard (headline, metrics, tables, notes) from state. No awaits.
- `validate()` returns plain-English problems. Check Hyperliquid's $10 minimum order and that settings make sense.
- Orders: `type: "market"` (IOC at mid ± slippage), `"limit"` (Gtc/Alo/Ioc), `"trigger"` (stop-loss / take-profit
  kept on Hyperliquid, `triggerPx` + `tpsl`, usually `reduceOnly: true`). Sizes are in coins; the core rounds them.
- Market keys: perps by coin (`"BTC"`), spot by Hyperliquid's key (`"@142"` = UBTC/USDC). `ctx.market.perp("btc")`,
  `ctx.market.spot("BTC")` resolve typed names. `ctx.market.mid(coin)`, `mids()`, `funding()`, `candles()`,
  `traderAccount(addr)`, `traderFills(addr, since)`.
- Copy rules: plain words, no hype, never promise profit. Say what can go wrong. Fields carry a one-line `help`.
- Tests: use `fakeMarket()` / `withTraderData()` from `packages/core/test/fixtures.ts` and move `info.mids` to
  simulate prices; run the engine with `new BotEngine({ app, exchange: new PaperExchange(market, 10_000), market })`
  and call `engine.tick()` yourself.

## Commands

```
npx vitest run apps/<id>                       # tests
npx tsc -p tsconfig.json --noEmit              # types (whole repo)
node scripts/build-app.mjs <id>                # bundle into apps/<id>/dist
HYPR_USER_DATA=<tmp> HYPR_SCREENSHOT=<png> npx electron apps/<id>   # render once offscreen and save a screenshot
```
