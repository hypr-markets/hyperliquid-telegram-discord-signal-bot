import { useCallback, useEffect, useRef, useState } from "react";
import type { EngineStatus, LogEntry, Network, RiskLimits } from "@hypr/core";
import { TERMS_VERSION, type Connection, type HyprApi, type InitData, type Settings, type UpdateInfo } from "../shared.ts";
import { Fields, NumberInput } from "./Fields.tsx";

declare global {
  interface Window {
    hypr: HyprApi;
  }
}
const api = () => window.hypr;

const usd = (n: number | null | undefined, d = 2) =>
  n == null || !Number.isFinite(n) ? "-" : `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
const short = (a: string) => (a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);
const toneOf = (n: number) => (n > 0 ? "up" : n < 0 ? "down" : "");
const time = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

export function App() {
  const [init, setInit] = useState<InitData | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [connection, setConnection] = useState<Connection>({ state: "none" });
  const [status, setStatus] = useState<EngineStatus | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    api()
      .init()
      .then((d) => {
        setInit(d);
        setSettings(d.settings);
        setConnection(d.connection);
        setStatus(d.status);
        setLogs(d.logs);
        document.title = d.app.name;
      })
      .catch((e) => setLoadError(String(e?.message ?? e)));
    const offs = [
      api().on("status", setStatus),
      api().on("log", (l) => setLogs((x) => [...x.slice(-499), l])),
      api().on("connection", setConnection),
      api().on("settings", setSettings),
    ];
    void api().checkUpdate().then(setUpdate);
    return () => offs.forEach((o) => o());
  }, []);

  const save = useCallback(async (patch: Partial<Settings>) => {
    setSettings((s) => (s ? { ...s, ...patch, config: { ...s.config, ...(patch.config ?? {}) }, risk: { ...s.risk, ...(patch.risk ?? {}) } } : s));
    try {
      setSettings(await api().saveSettings(patch));
    } catch (e) {
      alert((e as Error).message.replace(/^Error invoking remote method '\w+': (Error: )?/, ""));
      setSettings((await api().init()).settings);
    }
  }, []);

  if (loadError) return <div className="welcome"><div className="notice error">Could not start: {loadError}</div></div>;
  if (!init || !settings) return <div className="welcome"><span className="spinner" /></div>;

  if (settings.accepted < TERMS_VERSION) {
    return (
      <>
        <Welcome
          init={init}
          onPractice={() => void save({ accepted: TERMS_VERSION, mode: "paper" })}
          onLive={() => {
            void save({ accepted: TERMS_VERSION, mode: "live" });
            setConnectOpen(true);
          }}
        />
        {connectOpen && <ConnectModal init={init} connection={connection} network={settings.network} onClose={() => setConnectOpen(false)} />}
      </>
    );
  }

  return (
    <div className="app">
      <TopBar init={init} settings={settings} connection={connection} status={status} update={update} onMode={(mode) => void save({ mode })} onConnect={() => setConnectOpen(true)} />
      <div className="main">
        <Sidebar init={init} settings={settings} status={status} connection={connection} save={save} onConnect={() => setConnectOpen(true)} />
        <Dashboard init={init} settings={settings} status={status} logs={logs} />
      </div>
      {connectOpen && <ConnectModal init={init} connection={connection} network={settings.network} onClose={() => setConnectOpen(false)} />}
    </div>
  );
}

function Welcome({ init, onPractice, onLive }: { init: InitData; onPractice: () => void; onLive: () => void }) {
  const [agree, setAgree] = useState(false);
  return (
    <div style={{ overflowY: "auto", height: "100%" }}>
      <div className="welcome">
        <div className="brand">
          <div className="logo">H</div>
          <span>
            Hypr Markets <small>free tools for Hyperliquid</small>
          </span>
        </div>
        <div>
          <h1>{init.app.name}</h1>
          <p className="lede" style={{ marginTop: 8 }}>
            {init.app.tagline}
          </p>
        </div>
        <p className="lede">{init.app.description}</p>
        {init.app.howItWorks.length > 0 && (
          <div className="steps">
            {init.app.howItWorks.map((s, i) => {
              const [title, ...rest] = s.split(": ");
              return (
                <div className="step" key={i}>
                  <b>{rest.length ? title : `Step ${i + 1}`}</b>
                  {(() => {
                    const t = rest.length ? rest.join(": ") : s;
                    return t.charAt(0).toUpperCase() + t.slice(1);
                  })()}
                </div>
              );
            })}
          </div>
        )}
        <div className="notice">
          This app is free. When you trade live, each order includes a <b>{init.builder.feePercent}</b> Hypr Markets fee on top of Hyperliquid's own fee. You approve it once on Hyperliquid before anything trades, and you can see it in your trade history. Practice mode is free and uses no money.
        </div>
        <label className="terms">
          <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
          <span>
            I understand that trading with leverage and automated strategies can lose money quickly, that past or practice results do not predict live results, that this app is not financial advice, and that I am responsible for my settings and trades. Hyperliquid may not be available where I live, and it is my responsibility to check.
          </span>
        </label>
        <div className="choices">
          <button className="choice" disabled={!agree} onClick={onPractice}>
            <strong>Start in practice mode</strong>
            <span>Live prices, pretend money ($10,000). Nothing to connect. Recommended first.</span>
          </button>
          <button className="choice" disabled={!agree} onClick={onLive}>
            <strong>Connect my Hyperliquid account</strong>
            <span>Trade for real. The app's key can place orders but can never withdraw your money.</span>
          </button>
        </div>
        <p className="footer-note">
          Version {init.version} · Open source:{" "}
          <a href="#" onClick={(e) => (e.preventDefault(), void api().open(`https://github.com/${init.app.repo}`))}>
            github.com/{init.app.repo}
          </a>
        </p>
      </div>
    </div>
  );
}

function TopBar({ init, settings, connection, status, update, onMode, onConnect }: { init: InitData; settings: Settings; connection: Connection; status: EngineStatus | null; update: UpdateInfo | null; onMode: (m: "paper" | "live") => void; onConnect: () => void }) {
  const running = !!status?.running;
  return (
    <div className="topbar">
      <div className="brand">
        <div className="logo">H</div>
        <span>{init.app.name}</span>
      </div>
      <div className="seg" title={running ? "Stop the bot to switch" : ""}>
        <button className={settings.mode === "paper" ? "on" : ""} disabled={running} onClick={() => onMode("paper")}>
          Practice
        </button>
        <button className={settings.mode === "live" ? "on" : ""} disabled={running} onClick={() => onMode("live")}>
          Live
        </button>
      </div>
      {settings.mode === "live" &&
        (connection.state === "ready" ? (
          <span className="pill live" title={connection.user}>
            <span className="dot on" /> {short(connection.user)}
            {settings.network === "testnet" ? " · testnet" : ""}
          </span>
        ) : (
          <button className="btn" onClick={onConnect}>
            Connect account
          </button>
        ))}
      {settings.mode === "paper" && <span className="pill paper">Practice money</span>}
      <div className="spacer" />
      {update?.newer && (
        <button className="pill" style={{ cursor: "pointer", color: "var(--accent)" }} onClick={() => void api().open(update.url)}>
          Version {update.latest} is out
        </button>
      )}
      {status?.account && <span className="num">{usd(status.account.equity)}</span>}
      <span className="pill">
        <span className={`dot ${running ? "on" : status?.lastError ? "err" : ""}`} />
        {running ? "Running" : "Stopped"}
      </span>
      <button className="btn link" onClick={() => void api().open(init.siteUrl)}>
        Help
      </button>
    </div>
  );
}

function Sidebar({ init, settings, status, connection, save, onConnect }: { init: InitData; settings: Settings; status: EngineStatus | null; connection: Connection; save: (p: Partial<Settings>) => Promise<void>; onConnect: () => void }) {
  const running = !!status?.running;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmWarn, setConfirmWarn] = useState(false);
  const [stopAsk, setStopAsk] = useState(false);
  const needConnect = settings.mode === "live" && connection.state !== "ready";

  const start = async () => {
    if (init.app.warnings.length && !settings.warningsAccepted) return setConfirmWarn(true);
    setBusy(true);
    setError(null);
    const r = await api().start();
    setBusy(false);
    if (!r.ok) setError(r.error);
  };

  const risk = settings.risk;
  const setRisk = (patch: Partial<RiskLimits>) => void save({ risk: { ...risk, ...patch } });

  return (
    <aside className="sidebar">
      <div className="card">
        <div className="card-head">
          <h2>Settings</h2>
          {running && <span className="pill">Locked while running</span>}
        </div>
        <Fields fields={init.app.fields} values={settings.config} markets={init.markets} disabled={running} onChange={(key, value) => void save({ config: { [key]: value } })} />
      </div>

      <div className="card">
        <h2>Safety limits</h2>
        <div className="fields">
          <div className="field">
            <label>Stop if I lose more than</label>
            <NumberInput value={risk.maxLossUsd} unit="USDC" min={0} onChange={(v) => setRisk({ maxLossUsd: v })} />
            <div className="help">Measured from your equity when the bot starts. 0 = no limit.</div>
          </div>
          <div className="field">
            <label>Largest single order</label>
            <NumberInput value={risk.maxOrderUsd} unit="USDC" min={0} onChange={(v) => setRisk({ maxOrderUsd: v })} />
          </div>
          <div className="field">
            <label>Largest position per market</label>
            <NumberInput value={risk.maxPositionUsd} unit="USDC" min={0} onChange={(v) => setRisk({ maxPositionUsd: v })} />
            <div className="help">0 = no limit. Orders that would break a limit are not sent.</div>
          </div>
          <label className="toggle">
            <input type="checkbox" checked={risk.closeOnStop} onChange={(e) => setRisk({ closeOnStop: e.target.checked })} />
            Close the bot's positions when it stops
          </label>
          <label className="toggle">
            <input type="checkbox" checked={settings.autoResume} onChange={(e) => void save({ autoResume: e.target.checked })} />
            Continue after the app restarts
          </label>
        </div>
      </div>

      <div className="card" style={{ position: "sticky", bottom: 0 }}>
        {error && <div className="notice error">{error}</div>}
        {needConnect ? (
          <button className="btn primary big" onClick={onConnect}>
            Connect your Hyperliquid account
          </button>
        ) : running ? (
          <button className="btn danger big" onClick={() => setStopAsk(true)}>
            Stop
          </button>
        ) : (
          <button className="btn primary big" disabled={busy} onClick={() => void start()}>
            {busy ? <span className="spinner" /> : settings.mode === "paper" ? "Start in practice mode" : "Start trading live"}
          </button>
        )}
        {settings.mode === "paper" && !running && (
          <button className="btn link" onClick={() => void api().resetPractice().then(() => location.reload())}>
            Reset practice money
          </button>
        )}
      </div>

      {confirmWarn && (
        <div className="backdrop">
          <div className="modal">
            <h2>Before you start</h2>
            {init.app.warnings.map((w, i) => (
              <div className="notice warn" key={i}>
                {w}
              </div>
            ))}
            <div className="row" style={{ justifyContent: "flex-end" }}>
              <button className="btn" onClick={() => setConfirmWarn(false)}>
                Cancel
              </button>
              <button
                className="btn primary"
                onClick={() => {
                  setConfirmWarn(false);
                  void save({ warningsAccepted: true }).then(start);
                }}
              >
                I understand, start
              </button>
            </div>
          </div>
        </div>
      )}
      {stopAsk && (
        <div className="backdrop">
          <div className="modal">
            <h2>Stop the bot?</h2>
            <p style={{ color: "var(--muted)" }}>The bot's open orders are cancelled either way. You can also close the positions it opened at market price.</p>
            <div className="row" style={{ justifyContent: "flex-end" }}>
              <button className="btn" onClick={() => setStopAsk(false)}>
                Keep running
              </button>
              <button className="btn" onClick={() => (setStopAsk(false), void api().stop(false))}>
                Stop, keep positions
              </button>
              <button className="btn danger" onClick={() => (setStopAsk(false), void api().stop(true))}>
                Stop and close positions
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}

function Dashboard({ init, settings, status, logs }: { init: InitData; settings: Settings; status: EngineStatus | null; logs: LogEntry[] }) {
  const acct = status?.account;
  const pnl = acct && status?.startEquity != null ? acct.equity - status.startEquity : null;
  const s = status?.strategy;
  return (
    <main className="content">
      {status?.stopReason && !status.running && status.stopReason !== "Stopped by you" && <div className="notice warn">{status.stopReason}</div>}
      {status?.lastError && status.running && <div className="notice error">Last error: {status.lastError} (retrying)</div>}
      {!status && (
        <div className="card">
          <h2>Ready when you are</h2>
          <p style={{ color: "var(--muted)" }}>
            Choose your settings on the left and press Start. {settings.mode === "paper" ? "Practice mode uses live Hyperliquid prices and pretend money, so you can see how the bot behaves before risking anything." : "The bot trades your Hyperliquid account through the trading key you approved."}
          </p>
        </div>
      )}
      <div className="metrics">
        <Metric label="Equity" value={usd(acct?.equity)} hint={settings.mode === "paper" ? "Practice money" : acct?.unified ? "Unified account" : undefined} />
        <Metric label="Change since start" value={pnl == null ? "-" : usd(pnl)} tone={pnl == null ? "" : toneOf(pnl)} />
        <Metric label="Bot trades" value={String(status?.trades ?? 0)} hint={status ? `${usd(status.volume, 0)} volume` : undefined} />
        <Metric label="Realized P&L" value={usd(status?.realizedPnl ?? 0)} tone={toneOf(status?.realizedPnl ?? 0)} hint="Before fees" />
        <Metric label="Fees paid" value={usd((status?.fees ?? 0) + (status?.builderFees ?? 0))} hint={`incl. ${usd(status?.builderFees ?? 0)} Hypr fee`} />
        <Metric label="Open orders" value={String(status?.openOrders ?? 0)} />
      </div>

      {s && (s.headline || s.metrics?.length || s.tables?.length || s.notes?.length) ? (
        <div className="card">
          {s.headline && <div className="headline">{s.headline}</div>}
          {!!s.metrics?.length && (
            <div className="metrics">
              {s.metrics.map((m, i) => (
                <Metric key={i} label={m.label} value={m.value} tone={m.tone === "neutral" ? "" : m.tone} hint={m.hint} />
              ))}
            </div>
          )}
          {s.tables?.map((t, i) => (
            <div key={i} className="fields" style={{ gap: 6 }}>
              <h3>{t.title}</h3>
              {t.rows.length ? (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        {t.columns.map((c) => (
                          <th key={c}>{c}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {t.rows.map((r, j) => (
                        <tr key={j}>
                          {r.map((c, k) => (
                            <td key={k}>{c}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="empty">{t.empty ?? "Nothing yet."}</div>
              )}
            </div>
          ))}
          {s.notes?.map((n, i) => (
            <div key={i} className="footer-note">
              {n}
            </div>
          ))}
        </div>
      ) : null}

      <div className="card">
        <h2>Positions</h2>
        {acct?.positions.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Market</th>
                  <th>Size</th>
                  <th>Entry</th>
                  <th>Unrealized P&L</th>
                  <th>Liquidation</th>
                </tr>
              </thead>
              <tbody>
                {acct.positions.map((p) => (
                  <tr key={p.coin}>
                    <td>{init.markets.find((m) => m.coin === p.coin)?.label ?? p.coin}</td>
                    <td className={p.size > 0 ? "up" : "down"}>{p.size}</td>
                    <td>{p.entryPx}</td>
                    <td className={toneOf(p.unrealizedPnl)}>{usd(p.unrealizedPnl)}</td>
                    <td>{p.liquidationPx ?? "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">No open positions.</div>
        )}
        {acct && acct.spot.filter((b) => b.token !== "USDC").length > 0 && (
          <div className="footer-note">Spot: {acct.spot.filter((b) => b.token !== "USDC").map((b) => `${+b.total.toFixed(6)} ${b.token}`).join(" · ")}</div>
        )}
      </div>

      <div className="card">
        <h2>Activity</h2>
        <LogView logs={logs} />
      </div>
      <p className="footer-note">
        {init.app.name} {init.version} · Every live order includes the {init.builder.feePercent} Hypr Markets builder fee ({short(init.builder.address)}), which keeps this app free. ·{" "}
        <a href="#" onClick={(e) => (e.preventDefault(), void api().open(`https://github.com/${init.app.repo}`))}>
          Source code
        </a>
      </p>
    </main>
  );
}

function Metric({ label, value, tone, hint }: { label: string; value: string; tone?: string; hint?: string }) {
  return (
    <div className="metric">
      <div className="label">{label}</div>
      <div className={`value ${tone ?? ""}`}>{value}</div>
      {hint && <div className="hint">{hint}</div>}
    </div>
  );
}

function LogView({ logs }: { logs: LogEntry[] }) {
  const ref = useRef<HTMLDivElement>(null);
  if (!logs.length) return <div className="empty">The bot's actions show here.</div>;
  return (
    <div className="log" ref={ref}>
      {[...logs].reverse().map((l, i) => (
        <div key={i} className={`log-line ${l.level}`}>
          <span>{time(l.time)}</span>
          <span>{l.message}</span>
        </div>
      ))}
    </div>
  );
}

function ConnectModal({ init, connection, network, onClose }: { init: InitData; connection: Connection; network: Network; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [net, setNet] = useState<Network>(network);
  const [advanced, setAdvanced] = useState(false);
  useEffect(() => {
    if (connection.state === "ready") {
      const t = setTimeout(onClose, 1500);
      return () => clearTimeout(t);
    }
  }, [connection.state, onClose]);

  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      await api().connect(net);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };

  return (
    <div className="backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal">
        <h2>Connect your Hyperliquid account</h2>
        {connection.state === "ready" ? (
          <div className="notice ok">Connected to {short(connection.user)}. You can start trading.</div>
        ) : (
          <>
            <ol>
              <li>The app creates a trading key on this computer. It stays here, encrypted.</li>
              <li>Your browser opens the Hypr Markets connect page. Connect the wallet you use on Hyperliquid.</li>
              <li>
                Sign two approvals: this trading key (it can place and cancel orders, but can never withdraw or move your money), and the {init.builder.feePercent} Hypr Markets fee.
              </li>
              <li>Come back here. The app notices the approvals within a few seconds.</li>
            </ol>
            {connection.state === "waiting" && (
              <div className="notice">
                <span className="spinner" /> Waiting for your approval on the connect page…{" "}
                <button className="btn link" onClick={() => void api().open(connection.link)}>
                  Open it again
                </button>
              </div>
            )}
            {connection.state === "needs-fee" && (
              <div className="notice warn">
                The trading key is approved for {short(connection.user)}, but the {init.builder.feePercent} fee is not yet.{" "}
                <button className="btn link" onClick={() => void api().open(connection.link)}>
                  Approve the fee
                </button>
              </div>
            )}
            {"agent" in connection && (
              <div className="footer-note">
                Trading key: <span className="mono">{connection.agent}</span>
              </div>
            )}
            {error && <div className="notice error">{error}</div>}
            {advanced && (
              <div className="field">
                <label>Network</label>
                <div className="seg">
                  <button className={net === "mainnet" ? "on" : ""} onClick={() => setNet("mainnet")}>
                    Mainnet
                  </button>
                  <button className={net === "testnet" ? "on" : ""} onClick={() => setNet("testnet")}>
                    Testnet
                  </button>
                </div>
              </div>
            )}
          </>
        )}
        <div className="row" style={{ justifyContent: "space-between" }}>
          <div className="row">
            {connection.state !== "none" && (
              <button className="btn link" onClick={() => void api().disconnect().catch((e) => setError((e as Error).message))}>
                Forget this key
              </button>
            )}
            {connection.state !== "ready" && (
              <button className="btn link" onClick={() => setAdvanced((a) => !a)}>
                {advanced ? "Hide" : "Advanced"}
              </button>
            )}
          </div>
          <div className="row">
            <button className="btn" onClick={onClose}>
              {connection.state === "ready" ? "Done" : "Later"}
            </button>
            {connection.state !== "ready" && (
              <button className="btn primary" disabled={busy} onClick={() => void go()}>
                {busy ? <span className="spinner" /> : connection.state === "none" ? "Open the connect page" : "Check again"}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
