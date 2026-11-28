import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { EngineStatus, LogEntry, Network, RiskLimits, StatusMetric, StatusTable } from "@hypr/core";
import { SITE_HOME, TERMS_VERSION, TOOLS, TOOLS_HUB, toolUrl, type Connection, type HyprApi, type InitData, type Settings, type UpdateInfo } from "../shared.ts";
import { Fields, NumberInput } from "./Fields.tsx";
import { I, Logo, ToolGlyph } from "./Icons.tsx";

declare global {
  interface Window {
    hypr: HyprApi;
  }
}
const api = () => window.hypr;

// ── Formatting ─────────────────────────────────────────────────────────────
const usd = (n: number | null | undefined, d = 2) =>
  n == null || !Number.isFinite(n) ? "-" : `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
const signedUsd = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? "-" : `${n > 0 ? "+" : n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const signedPct = (n: number) => (Math.abs(n) < 0.005 ? "0.00%" : `${n > 0 ? "+" : "-"}${Math.abs(n).toFixed(Math.abs(n) < 1 ? 2 : 1)}%`);
const fmtNum = (n: number | null | undefined) => {
  if (n == null || !Number.isFinite(n)) return "-";
  const a = Math.abs(n);
  const d = a >= 1000 ? 2 : a >= 1 ? 4 : a >= 0.01 ? 5 : 7;
  return n.toLocaleString("en-US", { maximumFractionDigits: d });
};
const short = (a: string) => (a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);
const toneOf = (n: number | null | undefined) => (n == null ? "" : n > 0 ? "up" : n < 0 ? "down" : "");
const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const duration = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${s}s`;
};
const ago = (t: number, now: number) => {
  const s = Math.max(0, Math.round((now - t) / 1000));
  return s < 5 ? "just now" : s < 60 ? `${s}s ago` : `${Math.floor(s / 60)}m ago`;
};
const cleanError = (m: string) => m.replace(/^Error invoking remote method '\w+': (Error: )?/, "");

function useNow(ms = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** Links back to Hypr Markets carry the app id so the site knows which app sent the visit. */
function useLinks(init: InitData | null) {
  return useMemo(() => {
    const id = init?.app.id ?? "hypr-app";
    const tag = (url: string) => {
      try {
        const u = new URL(url);
        u.searchParams.set("utm_source", id);
        u.searchParams.set("utm_medium", "desktop-app");
        return u.toString();
      } catch {
        return url;
      }
    };
    const open = (url: string) => void api().open(url);
    return {
      home: () => open(tag(SITE_HOME)),
      page: () => open(tag(init?.siteUrl ?? SITE_HOME)),
      hub: () => open(tag(TOOLS_HUB)),
      tool: (slug: string) => open(tag(toolUrl(slug))),
      source: () => init && open(`https://github.com/${init.app.repo}`),
      raw: open,
    };
  }, [init]);
}
type Links = ReturnType<typeof useLinks>;

interface EquityPoint {
  t: number;
  v: number;
}
interface History {
  run: number | null;
  pts: EquityPoint[];
}

// ── App ────────────────────────────────────────────────────────────────────
export function App() {
  const [init, setInit] = useState<InitData | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [connection, setConnection] = useState<Connection>({ state: "none" });
  const [status, setStatusRaw] = useState<EngineStatus | null>(null);
  const [history, setHistory] = useState<History>({ run: null, pts: [] });
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[] | null>(null);
  const links = useLinks(init);

  const setStatus = useCallback((s: EngineStatus | null) => {
    setStatusRaw(s);
    if (!s?.startedAt || !s.account) return;
    const equity = s.account.equity;
    setHistory((h) => {
      const fresh = h.run !== s.startedAt;
      if (!fresh && !s.running) return h;
      const pts = fresh ? (s.startEquity != null ? [{ t: s.startedAt!, v: s.startEquity }] : []) : h.pts;
      const t = s.lastTickAt ?? Date.now();
      const last = pts[pts.length - 1];
      if (last && t <= last.t) return fresh ? { run: s.startedAt, pts } : h;
      return { run: s.startedAt, pts: [...pts, { t, v: equity }].slice(-720) };
    });
  }, []);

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
  }, [setStatus]);

  // Check the settings with the app's own rules while the trader edits them (debounced).
  const configKey = settings ? JSON.stringify(settings.config) + settings.mode + settings.network : "";
  useEffect(() => {
    if (!settings || settings.accepted < TERMS_VERSION) return;
    let live = true;
    const t = setTimeout(() => {
      api()
        .validate(settings.config as Record<string, unknown>)
        .then((p) => live && setProblems(p))
        .catch(() => live && setProblems(null));
    }, 350);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configKey, settings?.accepted]);

  const save = useCallback(async (patch: Partial<Settings>) => {
    setSettings((s) => (s ? { ...s, ...patch, config: { ...s.config, ...(patch.config ?? {}) }, risk: { ...s.risk, ...(patch.risk ?? {}) } } : s));
    try {
      setSettings(await api().saveSettings(patch));
    } catch (e) {
      alert(cleanError((e as Error).message));
      setSettings((await api().init()).settings);
    }
  }, []);

  if (loadError)
    return (
      <div className="loading">
        <div className="notice error" style={{ maxWidth: 520 }}>
          <I.alertCircle />
          <span>The app could not start: {loadError}</span>
        </div>
      </div>
    );
  if (!init || !settings)
    return (
      <div className="loading">
        <div className="row" style={{ flexDirection: "column", gap: 14 }}>
          <Logo size={44} />
          <span className="spinner" />
        </div>
      </div>
    );

  const connectModal = connectOpen && <ConnectModal connection={connection} network={settings.network} onClose={() => setConnectOpen(false)} />;

  if (settings.accepted < TERMS_VERSION) {
    return (
      <>
        <Welcome
          init={init}
          links={links}
          onPractice={() => void save({ accepted: TERMS_VERSION, mode: "paper" })}
          onLive={() => {
            void save({ accepted: TERMS_VERSION, mode: "live" });
            setConnectOpen(true);
          }}
        />
        {connectModal}
      </>
    );
  }

  return (
    <div className="app">
      <Header
        init={init}
        links={links}
        settings={settings}
        connection={connection}
        status={status}
        update={update}
        onAbout={() => setAboutOpen(true)}
        onConnect={() => setConnectOpen(true)}
        onMode={(mode) => {
          void save({ mode });
          if (mode === "live" && connection.state !== "ready") setConnectOpen(true);
        }}
      />
      <div className="main">
        <SettingsPanel init={init} settings={settings} status={status} connection={connection} problems={problems} save={save} onConnect={() => setConnectOpen(true)} />
        <Dashboard init={init} settings={settings} status={status} logs={logs} history={history} />
      </div>
      <StatusBar init={init} links={links} settings={settings} status={status} />
      {connectModal}
      {aboutOpen && <AboutModal init={init} links={links} onClose={() => setAboutOpen(false)} />}
    </div>
  );
}

// ── Shared bits ────────────────────────────────────────────────────────────
function Menu({ label, icon, children }: { label: string; icon: ReactNode; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div className="menu-anchor" ref={ref}>
      <button className="icon-btn" title={label} aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {icon}
      </button>
      {open && (
        <div className="menu" role="menu">
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

function Modal({ children, onClose, narrow, label }: { children: ReactNode; onClose: () => void; narrow?: boolean; label: string }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${narrow ? "narrow" : ""}`} role="dialog" aria-modal="true" aria-label={label}>
        {children}
      </div>
    </div>
  );
}

// ── Welcome ────────────────────────────────────────────────────────────────
function splitStep(s: string, i: number) {
  const [title, ...rest] = s.split(": ");
  const body = rest.length ? rest.join(": ") : s;
  return { title: rest.length ? title! : `Step ${i + 1}`, body: body.charAt(0).toUpperCase() + body.slice(1) };
}

function Welcome({ init, links, onPractice, onLive }: { init: InitData; links: Links; onPractice: () => void; onLive: () => void }) {
  const [agree, setAgree] = useState(false);
  return (
    <div className="welcome-shell">
      <div className="welcome">
        <div className="topline">
          <Logo size={34} />
          <span className="brandname">Hypr Markets</span>
          <span className="tag">Free desktop app</span>
          <div className="spacer" />
          <button className="btn ghost sm" onClick={links.page}>
            App guide <I.external />
          </button>
        </div>

        <div className="intro">
          <h1>{init.app.name}</h1>
          <p className="tagline">{init.app.tagline}</p>
          <p className="desc">{init.app.description}</p>
          {init.app.howItWorks.length > 0 && (
            <>
              <div className="how-title">How it works</div>
              <ol className="how">
                {init.app.howItWorks.map((s, i) => {
                  const st = splitStep(s, i);
                  return (
                    <li className="how-step" key={i}>
                      <span className="n">{i + 1}</span>
                      <div>
                        <b>{st.title}</b>
                        <span>{st.body}</span>
                      </div>
                    </li>
                  );
                })}
              </ol>
            </>
          )}
        </div>

        <div className="start-card">
          <h2>Get started</h2>
          <p className="sub">Watch it trade with pretend money first, or connect your account to trade for real.</p>
          <label className={`ack ${agree ? "on" : ""}`}>
            <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
            <span>
              I understand that trading with leverage and automated strategies can lose money quickly, that past or practice results do not predict live results, that this app is not financial advice, and that I am responsible for my settings and trades. Hyperliquid may not be available where I live, and it is my responsibility to check.
            </span>
          </label>
          <button className="choice primary" disabled={!agree} onClick={onPractice}>
            <span className="ic">
              <I.flask />
            </span>
            <span className="txt">
              <strong>
                Start in practice mode <span className="badge">Recommended</span>
              </strong>
              <span>Live Hyperliquid prices and $10,000 of pretend money. Nothing to connect.</span>
            </span>
            <span className="arrow">
              <I.arrow />
            </span>
          </button>
          <button className="choice" disabled={!agree} onClick={onLive}>
            <span className="ic">
              <I.wallet />
            </span>
            <span className="txt">
              <strong>Connect my Hyperliquid account</strong>
              <span>Trade for real. You approve a trading key that can place orders but can never withdraw your money.</span>
            </span>
            <span className="arrow">
              <I.arrow />
            </span>
          </button>
          {!agree && <p className="subtle" style={{ fontSize: 12 }}>Tick the box above to continue.</p>}
          <div className="reassure">
            <I.shield />
            <span>Open source. The trading key is created and stored encrypted on this computer, and you can switch between practice and live at any time.</span>
          </div>
        </div>

        <div className="foot">
          <span>Version {init.version}</span>
          <button onClick={links.home}>hypr.markets</button>
          <button onClick={links.hub}>More free tools</button>
          <button onClick={links.source}>Source code</button>
        </div>
      </div>
    </div>
  );
}

// ── Header ─────────────────────────────────────────────────────────────────
function runState(status: EngineStatus | null): { kind: "idle" | "running" | "warning" | "stopped" | "alert"; label: string } {
  if (!status) return { kind: "idle", label: "Not started" };
  if (status.running) return status.lastError ? { kind: "warning", label: "Running, retrying" } : { kind: "running", label: "Running" };
  if (status.stopReason && !status.stopReason.startsWith("Stopped by you")) return { kind: "alert", label: "Stopped" };
  return { kind: "stopped", label: "Stopped" };
}

function Header({ init, links, settings, connection, status, update, onMode, onConnect, onAbout }: { init: InitData; links: Links; settings: Settings; connection: Connection; status: EngineStatus | null; update: UpdateInfo | null; onMode: (m: "paper" | "live") => void; onConnect: () => void; onAbout: () => void }) {
  const running = !!status?.running;
  const paper = settings.mode === "paper";
  const now = useNow(1000);
  const rs = runState(status);
  return (
    <header className={`header ${paper ? "" : "is-live"}`}>
      <div className="app-id">
        <Logo size={32} />
        <div className="names">
          <strong>{init.app.name}</strong>
          <button onClick={links.home} title="Open hypr.markets">
            by Hypr Markets
          </button>
        </div>
      </div>
      <div className="vsep" />
      <div className="seg" role="radiogroup" aria-label="Trading mode" title={running ? "Stop the bot to switch between practice and live" : undefined}>
        <button role="radio" aria-checked={paper} className={paper ? "on paper" : ""} disabled={running && !paper} onClick={() => !paper && onMode("paper")}>
          <I.flask /> Practice
        </button>
        <button role="radio" aria-checked={!paper} className={!paper ? "on live" : ""} disabled={running && paper} onClick={() => paper && onMode("live")}>
          <span className={`dot ${!paper ? "warn" : ""}`} /> Live
        </button>
      </div>
      {paper ? (
        <span className="chip accent conn-text" title="Practice mode: live prices, pretend money">
          Pretend money · live prices
        </span>
      ) : connection.state === "ready" ? (
        <span className="chip ok" title={`Trading account ${connection.user}`}>
          <span className="dot" style={{ background: "var(--up)" }} />
          <span className="num">{short(connection.user)}</span>
          {settings.network === "testnet" && <b>testnet</b>}
        </span>
      ) : (
        <button className="btn sm live" onClick={onConnect}>
          <I.plug /> {connection.state === "none" ? "Connect account" : "Finish connecting"}
        </button>
      )}
      <div className="spacer" />
      {update?.newer && (
        <button className="chip accent clickable" onClick={() => links.raw(update.url)}>
          <I.refresh /> Update {update.latest}
        </button>
      )}
      {status?.account && (
        <div className="equity" title={paper ? "Practice account value" : "Account value"}>
          <span>{paper ? "Practice equity" : "Equity"}</span>
          <b className="num">{usd(status.account.equity)}</b>
        </div>
      )}
      <span className={`chip ${rs.kind === "running" ? "ok" : rs.kind === "warning" ? "warn" : rs.kind === "alert" ? "err" : ""}`} role="status">
        <span className={`dot ${rs.kind === "running" ? "on" : rs.kind === "warning" ? "warn" : rs.kind === "alert" ? "err" : ""}`} />
        {rs.label}
        {running && status?.startedAt ? <span className="num subtle">{duration(now - status.startedAt)}</span> : null}
      </span>
      <Menu label="More free tools" icon={<I.apps />}>
        {(close) => (
          <>
            <div className="menu-title">More free tools from Hypr Markets</div>
            {TOOLS.filter((t) => t.id !== init.app.id).map((t) => (
              <button key={t.id} className="menu-item" role="menuitem" onClick={() => (close(), links.tool(t.slug))}>
                <span className="glyph">
                  <ToolGlyph id={t.id} />
                </span>
                <span className="txt">
                  {t.name}
                  <small>{t.blurb}</small>
                </span>
              </button>
            ))}
            <div className="menu-sep" />
            <button className="menu-item" role="menuitem" onClick={() => (close(), links.hub())}>
              <span className="glyph">
                <I.apps />
              </span>
              <span className="txt">See all free tools</span>
              <span className="ext">
                <I.external className="ext-ic" />
              </span>
            </button>
          </>
        )}
      </Menu>
      <Menu label="Help and about" icon={<I.help />}>
        {(close) => (
          <>
            <button className="menu-item" role="menuitem" onClick={() => (close(), links.page())}>
              <span className="glyph">
                <I.book />
              </span>
              <span className="txt">
                How {init.app.name.replace(/^Hypr /, "the ")} works
                <small>Guide and answers on the app's page</small>
              </span>
            </button>
            <button className="menu-item" role="menuitem" onClick={() => (close(), links.home())}>
              <span className="glyph">
                <I.globe />
              </span>
              <span className="txt">
                hypr.markets
                <small>Hypr Markets website</small>
              </span>
            </button>
            <button className="menu-item" role="menuitem" onClick={() => (close(), links.source())}>
              <span className="glyph">
                <I.code />
              </span>
              <span className="txt">
                Source code
                <small>Open source on GitHub</small>
              </span>
            </button>
            <div className="menu-sep" />
            <button className="menu-item" role="menuitem" onClick={() => (close(), onAbout())}>
              <span className="glyph">
                <I.info />
              </span>
              <span className="txt">About {init.app.name}</span>
            </button>
          </>
        )}
      </Menu>
    </header>
  );
}

function StatusBar({ init, links, settings, status }: { init: InitData; links: Links; settings: Settings; status: EngineStatus | null }) {
  const now = useNow(1000);
  return (
    <footer className="statusbar">
      <button className="brandlink" onClick={links.home}>
        <Logo size={14} tile={false} /> Hypr Markets
      </button>
      <span className="sep" />
      <button onClick={links.page}>App guide</button>
      <span className="sep" />
      <button onClick={links.hub}>More free tools</button>
      <div className="spacer" />
      <span>
        {settings.mode === "paper" ? "Practice · prices from Hyperliquid" : `Live · Hyperliquid ${settings.network}`}
        {status?.running && status.lastTickAt ? ` · updated ${ago(status.lastTickAt, now)}` : ""}
      </span>
      <span className="sep" />
      <button onClick={links.source}>Source code</button>
      <span className="sep" />
      <span>v{init.version}</span>
    </footer>
  );
}

// ── Settings panel ─────────────────────────────────────────────────────────
function SettingsPanel({ init, settings, status, connection, problems, save, onConnect }: { init: InitData; settings: Settings; status: EngineStatus | null; connection: Connection; problems: string[] | null; save: (p: Partial<Settings>) => Promise<void>; onConnect: () => void }) {
  const running = !!status?.running;
  const paper = settings.mode === "paper";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmWarn, setConfirmWarn] = useState(false);
  const [stopAsk, setStopAsk] = useState(false);
  const [stopping, setStopping] = useState(false);
  const needConnect = !paper && connection.state !== "ready";
  const blocked = !!problems?.length;

  useEffect(() => setError(null), [settings.config, settings.mode]);

  const start = async () => {
    if (init.app.warnings.length && !settings.warningsAccepted) return setConfirmWarn(true);
    setBusy(true);
    setError(null);
    const r = await api().start();
    setBusy(false);
    if (!r.ok) setError(r.error);
  };
  const stop = async (close: boolean) => {
    setStopAsk(false);
    setStopping(true);
    try {
      await api().stop(close);
    } catch (e) {
      setError(cleanError((e as Error).message));
    }
    setStopping(false);
  };

  const risk = settings.risk;
  const setRisk = (patch: Partial<RiskLimits>) => void save({ risk: { ...risk, ...patch } });

  return (
    <aside className="side" aria-label="Settings">
      <div className="side-scroll">
        <div className="side-head">
          <h2>Settings</h2>
          <span className="subtle" style={{ fontSize: 12 }}>
            Saved as you type
          </span>
        </div>
        {running && (
          <div className="lock-note">
            <I.lock /> Strategy settings are locked while the bot runs. Safety limits can still be changed.
          </div>
        )}
        <Fields fields={init.app.fields} values={settings.config} markets={init.markets} disabled={running} onChange={(key, value) => void save({ config: { [key]: value } })} />

        <section className="section" aria-label="Safety limits">
          <div className="section-head">
            <h3>Safety limits</h3>
            <span className="count">
              <I.shield className="inline-ic" />
            </span>
          </div>
          <div className="field">
            <label htmlFor="risk-loss">Stop if the loss reaches</label>
            <NumberInput id="risk-loss" value={risk.maxLossUsd} unit="USDC" min={0} onChange={(v) => setRisk({ maxLossUsd: v })} />
            <div className="help">Measured from your account value when the bot starts. 0 = no limit.</div>
          </div>
          <div className="field">
            <label htmlFor="risk-order">Largest single order</label>
            <NumberInput id="risk-order" value={risk.maxOrderUsd} unit="USDC" min={0} onChange={(v) => setRisk({ maxOrderUsd: v })} />
            <div className="help">Order value, not margin. 0 = no limit.</div>
          </div>
          <div className="field">
            <label htmlFor="risk-pos">Largest position per market</label>
            <NumberInput id="risk-pos" value={risk.maxPositionUsd} unit="USDC" min={0} onChange={(v) => setRisk({ maxPositionUsd: v })} />
            <div className="help">0 = no limit. Orders that would break a limit are not sent.</div>
          </div>
          <label className="switch-row">
            <input type="checkbox" className="switch" role="switch" checked={risk.closeOnStop} onChange={(e) => setRisk({ closeOnStop: e.target.checked })} />
            <span className="switch-text">
              Close the bot's positions when it stops
              <span className="help">At market price, when a limit or the strategy stops the bot. You choose again when you press Stop.</span>
            </span>
          </label>
          <label className="switch-row">
            <input type="checkbox" className="switch" role="switch" checked={settings.autoResume} onChange={(e) => void save({ autoResume: e.target.checked })} />
            <span className="switch-text">
              Continue after the app restarts
              <span className="help">A running bot picks up where it left off when you open the app again.</span>
            </span>
          </label>
        </section>
      </div>

      <div className="action-bar">
        {error && (
          <div className="notice error" role="alert">
            <I.alertCircle />
            <span>{error}</span>
          </div>
        )}
        {!running && !needConnect && blocked && (
          <div className="checks" role="status">
            <b>
              <I.alert className="inline-ic" /> {problems!.length === 1 ? "Fix this to start" : `Fix these ${problems!.length} things to start`}
            </b>
            <ul>
              {problems!.map((p, i) => (
                <li key={i}>{p}</li>
              ))}
            </ul>
          </div>
        )}
        {!running && !needConnect && problems && !blocked && !error && (
          <div className="ready-line">
            <I.check /> {paper ? "Settings look good. Practice runs use pretend money." : "Settings look good. Live runs place real orders."}
          </div>
        )}
        {needConnect && !running ? (
          <button className="btn primary big" onClick={onConnect}>
            <I.plug /> Connect your Hyperliquid account
          </button>
        ) : running ? (
          <button className="btn danger big" disabled={stopping} onClick={() => setStopAsk(true)}>
            {stopping ? <span className="spinner" /> : <I.stop />} {stopping ? "Stopping…" : "Stop the bot"}
          </button>
        ) : (
          <button className={`btn big ${paper ? "primary" : "live"}`} data-action="start" disabled={busy || blocked} onClick={() => void start()}>
            {busy ? <span className="spinner" /> : <I.play />} {busy ? "Starting…" : paper ? "Start practice run" : "Start live trading"}
          </button>
        )}
        {paper && !running && (
          <div className="action-links">
            <button className="linkbtn muted" onClick={() => void api().resetPractice().then(() => location.reload())}>
              Reset practice money
            </button>
            <span className="subtle">Starts again with $10,000</span>
          </div>
        )}
      </div>

      {confirmWarn && (
        <Modal label="Before you start" onClose={() => setConfirmWarn(false)}>
          <div className="modal-head">
            <div>
              <h2>Before you start</h2>
              <p>Please read these once. They apply every time {init.app.name} runs.</p>
            </div>
          </div>
          <div className="warn-list">
            {init.app.warnings.map((w, i) => (
              <div className="notice warn" key={i}>
                <I.alert />
                <span>{w}</span>
              </div>
            ))}
          </div>
          <div className="modal-foot">
            <button className="btn" onClick={() => setConfirmWarn(false)}>
              Cancel
            </button>
            <button
              className="btn primary"
              autoFocus
              onClick={() => {
                setConfirmWarn(false);
                void save({ warningsAccepted: true }).then(start);
              }}
            >
              I understand, start
            </button>
          </div>
        </Modal>
      )}
      {stopAsk && (
        <Modal label="Stop the bot" narrow onClose={() => setStopAsk(false)}>
          <div className="modal-head">
            <div>
              <h2>Stop the bot?</h2>
              <p>The bot's open orders are cancelled either way. You can also close the positions it opened, at market price.</p>
            </div>
          </div>
          <div className="modal-foot">
            <button className="btn ghost" autoFocus onClick={() => setStopAsk(false)}>
              Keep running
            </button>
            <button className="btn" onClick={() => void stop(false)}>
              Stop, keep positions
            </button>
            <button className="btn solid-danger" onClick={() => void stop(true)}>
              Stop and close positions
            </button>
          </div>
        </Modal>
      )}
    </aside>
  );
}

// ── Dashboard ──────────────────────────────────────────────────────────────
function Dashboard({ init, settings, status, logs, history }: { init: InitData; settings: Settings; status: EngineStatus | null; logs: LogEntry[]; history: History }) {
  const s = status?.strategy;
  const hasStrategy = !!s && !!(s.headline || s.metrics?.length || s.tables?.length || s.notes?.length);
  return (
    <main className="content" aria-label="Dashboard">
      {status ? <Hero status={status} history={history} /> : <IdleCard paper={settings.mode === "paper"} name={init.app.name} />}
      {hasStrategy && <StrategyCard s={s!} />}
      {status && <PositionsCard init={init} status={status} />}
      <ActivityCard logs={logs} />
    </main>
  );
}

function IdleCard({ paper, name }: { paper: boolean; name: string }) {
  return (
    <section className="card idle">
      <div className="hero-state">
        <span className="state-badge">
          <span className="dot" /> Not started
        </span>
        <span className="hero-meta">{paper ? "Practice mode" : "Live mode"}</span>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <h2>Ready when you are</h2>
        <p>
          {paper
            ? `Practice mode runs ${name} against live Hyperliquid prices with $10,000 of pretend money, so you can see how it behaves before any real money is involved.`
            : `${name} trades your Hyperliquid account through the trading key you approved. Every order it sends is real.`}
        </p>
      </div>
      <div className="idle-steps">
        <div className="idle-step">
          <b>
            <i>1</i>Check the settings
          </b>
          Every field explains itself. Anything that needs fixing shows above the Start button.
        </div>
        <div className="idle-step">
          <b>
            <i>2</i>Set your safety limits
          </b>
          A loss limit and size caps stop the bot or block orders before they go too far.
        </div>
        <div className="idle-step">
          <b>
            <i>3</i>Press Start
          </b>
          Profit and loss, positions and every action the bot takes appear here.
        </div>
      </div>
    </section>
  );
}

function Hero({ status, history }: { status: EngineStatus; history: History }) {
  const now = useNow(1000);
  const acct = status.account;
  const pnl = acct && status.startEquity != null ? acct.equity - status.startEquity : null;
  const pnlPct = pnl != null && status.startEquity ? (pnl / status.startEquity) * 100 : null;
  const rs = runState(status);
  const badge = rs.kind === "running" ? "running" : rs.kind === "warning" ? "warning" : rs.kind === "alert" ? "warning" : "";
  const pts = history.run === status.startedAt ? history.pts : [];
  const fees = status.fees + status.builderFees;
  return (
    <section className="card hero" aria-label="Run status">
      <div className="hero-top">
        <div style={{ minWidth: 0 }}>
          <div className="hero-state">
            <span className={`state-badge ${badge}`}>
              <span className={`dot ${rs.kind === "running" ? "on" : rs.kind === "warning" || rs.kind === "alert" ? "warn" : ""}`} />
              {rs.label}
            </span>
            <span className="hero-meta">
              <span>{status.mode === "paper" ? "Practice mode" : "Live trading"}</span>
              {status.startedAt && (
                <>
                  <span className="sep" />
                  <span className="num">{status.running ? `Running for ${duration(now - status.startedAt)}` : `Started ${new Date(status.startedAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`}</span>
                </>
              )}
              {status.running && status.lastTickAt && (
                <>
                  <span className="sep" />
                  <span>Updated {ago(status.lastTickAt, now)}</span>
                </>
              )}
            </span>
          </div>
          <div className="hero-pnl">
            <div className="label">Profit and loss since start</div>
            <div className="big num">
              <span className={toneOf(pnl)}>{signedUsd(pnl)}</span>
              {pnlPct != null && <span className={`pct ${Math.abs(pnlPct) < 0.005 ? "" : toneOf(pnl)}`}>{signedPct(pnlPct)}</span>}
            </div>
            <div className="subtle" style={{ fontSize: 12, marginTop: 2 }}>
              Change in account value, after fees and including open positions.
            </div>
          </div>
          {status.running && status.lastError && (
            <div className="hero-reason error">Last error: {status.lastError}. The bot keeps trying.</div>
          )}
          {!status.running && rs.kind === "alert" && <div className="hero-reason">{status.stopReason}</div>}
        </div>
        <div className="spark">
          <div className="spark-head">
            <span>Account value</span>
            <b className="num">{usd(acct?.equity)}</b>
          </div>
          <Sparkline pts={pts} base={status.startEquity} />
          <div className="spark-head">
            <span className="num">{pts.length > 1 ? clock(pts[0]!.t) : ""}</span>
            <span className="num">{pts.length > 1 ? clock(pts[pts.length - 1]!.t) : ""}</span>
          </div>
        </div>
      </div>
      <div className="kpis">
        <Kpi label="Start value" value={usd(status.startEquity)} hint={status.mode === "paper" ? "Practice money" : acct?.unified ? "Unified account" : "Account value"} />
        <Kpi label="Realized P&L" value={signedUsd(status.realizedPnl)} tone={toneOf(status.realizedPnl)} hint="Before fees" />
        <Kpi label="Fees paid" value={usd(fees)} hint="Trading fees" />
        <Kpi label="Bot trades" value={String(status.trades)} hint={`${usd(status.volume, 0)} volume`} />
        <Kpi label="Open orders" value={String(status.openOrders)} hint="Placed by the bot" />
        <Kpi label="Free margin" value={usd(acct?.available)} hint="Available to trade" />
      </div>
    </section>
  );
}

function Kpi({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: string }) {
  return (
    <div className="kpi">
      <div className="label">{label}</div>
      <div className={`value ${tone ?? ""}`}>{value}</div>
      {hint && <div className="hint">{hint}</div>}
    </div>
  );
}

function Sparkline({ pts, base }: { pts: EquityPoint[]; base: number | null }) {
  const id = `sp${useId().replace(/:/g, "")}`;
  if (pts.length < 2) return <div className="empty-spark">The account value line draws here while the bot runs.</div>;
  const W = 300;
  const H = 86;
  const t0 = pts[0]!.t;
  const t1 = pts[pts.length - 1]!.t;
  const vals = pts.map((p) => p.v).concat(base != null ? [base] : []);
  // Keep at least 0.2% of the account in view so a few cents of fees do not look like a crash.
  let lo = Math.min(...vals);
  let hi = Math.max(...vals);
  const span = Math.max((hi - lo) * 1.3, Math.abs(base ?? hi) * 0.002, 0.02);
  const mid = (hi + lo) / 2;
  lo = mid - span / 2;
  hi = mid + span / 2;
  const x = (t: number) => (t1 === t0 ? W : ((t - t0) / (t1 - t0)) * W);
  const y = (v: number) => H - ((v - lo) / (hi - lo)) * H;
  const line = pts.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(" ");
  const area = `${line} L${W},${H} L0,${H} Z`;
  const last = pts[pts.length - 1]!.v;
  const color = base == null || last >= base ? "var(--up)" : "var(--down)";
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="Account value over this run">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity="0.16" />
          <stop offset="0.85" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      {base != null && <line x1="0" x2={W} y1={y(base)} y2={y(base)} stroke="#454b55" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" />}
      <path d={area} fill={`url(#${id})`} />
      <path d={line} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function StrategyCard({ s }: { s: NonNullable<EngineStatus["strategy"]> }) {
  return (
    <section className="card" aria-label="Strategy">
      <div className="card-head">
        <h2>Strategy</h2>
        <span className="sub">What the bot is doing now</span>
      </div>
      {s.headline && (
        <div className="headline">
          <I.pulse />
          <span>{s.headline}</span>
        </div>
      )}
      {!!s.metrics?.length && (
        <div className="metrics">
          {s.metrics.map((m, i) => (
            <MetricTile key={i} m={m} />
          ))}
        </div>
      )}
      {s.tables?.map((t, i) => (
        <div key={i} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div className="subhead">
            {t.title}
            {t.rows.length > 0 && <span className="count">{t.rows.length}</span>}
          </div>
          {t.rows.length ? <DataTable table={t} /> : <Empty text={t.empty ?? "Nothing yet."} />}
        </div>
      ))}
      {!!s.notes?.length && (
        <div className="notes">
          {s.notes.map((n, i) => (
            <div key={i} className="note">
              <I.info />
              <span>{n}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function MetricTile({ m }: { m: StatusMetric }) {
  const tone = m.tone === "neutral" || !m.tone ? "" : m.tone;
  return (
    <div className={`metric ${tone === "warn" ? "warn" : ""}`}>
      <div className="label">{m.label}</div>
      <div className={`value ${tone === "up" || tone === "down" ? tone : ""}`}>{m.value}</div>
      {m.hint && <div className="hint">{m.hint}</div>}
    </div>
  );
}

const BLANK = new Set(["", "-", "–", "—"]);
const NUMERIC = /^[+\-−]?\$?\d[\d,]*(\.\d+)?\s?(%|×|x|s|m|h|d|pp|bps|USDC)?$/i;
const SIDE_WORD = /^(buy|sell|long|short)$/i;

function cellTone(v: string): string {
  if (/^(buy|long)\b/i.test(v)) return "up";
  if (/^(sell|short)\b/i.test(v)) return "down";
  if (/^\+\$\d/.test(v)) return "up";
  if (/^[-−]\$\d/.test(v)) return "down";
  return "";
}

/** Strategy tables: numbers right-aligned and on one line, long text wraps, buy/sell and +/- dollar values coloured. */
function DataTable({ table }: { table: StatusTable }) {
  const rows = table.rows.map((r) => r.map((c) => (typeof c === "number" ? fmtNum(c) : String(c))));
  const numeric = table.columns.map((_, k) => rows.some((r) => !BLANK.has(r[k] ?? "")) && rows.every((r) => BLANK.has(r[k] ?? "") || NUMERIC.test(r[k] ?? "")));
  const long = table.columns.map((_, k) => !numeric[k] && rows.some((r) => (r[k] ?? "").length > 36));
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {table.columns.map((c, k) => (
              <th key={c + k} className={numeric[k] && k > 0 ? "r" : ""}>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, j) => (
            <tr key={j}>
              {r.map((c, k) => {
                const tone = cellTone(c);
                return (
                  <td key={k} className={numeric[k] ? `n ${k > 0 ? "r" : ""} ${tone}` : `t ${long[k] ? "long" : ""} ${tone && !SIDE_WORD.test(c) ? tone : ""}`}>
                    {SIDE_WORD.test(c) ? <span className={`side-tag ${tone}`}>{c}</span> : c}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return (
    <div className="empty-row">
      <I.inbox />
      <span>{text}</span>
    </div>
  );
}

function PositionsCard({ init, status }: { init: InitData; status: EngineStatus }) {
  const acct = status.account;
  const positions = acct?.positions ?? [];
  const spot = (acct?.spot ?? []).filter((b) => b.token !== "USDC" && b.total > 0);
  const label = (coin: string) => init.markets.find((m) => m.coin === coin)?.label ?? coin;
  const upnl = positions.reduce((a, p) => a + p.unrealizedPnl, 0);
  return (
    <section className="card" aria-label="Positions">
      <div className="card-head">
        <h2>Positions</h2>
        <span className="sub">{positions.length ? `${positions.length} open` : "None open"}</span>
        {positions.length > 0 && (
          <span className="tools">
            <span className="subtle" style={{ fontSize: 12.5 }}>
              Unrealized
            </span>
            <b className={`num ${toneOf(upnl)}`}>{signedUsd(upnl)}</b>
          </span>
        )}
      </div>
      {positions.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Market</th>
                <th>Side</th>
                <th className="r">Size</th>
                <th className="r">Entry price</th>
                <th className="r">Leverage</th>
                <th className="r">Margin</th>
                <th className="r">Unrealized P&L</th>
                <th className="r">Liq. price</th>
              </tr>
            </thead>
            <tbody>
              {positions.map((p) => (
                <tr key={p.coin}>
                  <td className="t" style={{ fontWeight: 600 }}>
                    {label(p.coin)}
                  </td>
                  <td className="t">
                    <span className={`side-tag ${p.size > 0 ? "up" : "down"}`}>{p.size > 0 ? "Long" : "Short"}</span>
                  </td>
                  <td className="n r">{fmtNum(Math.abs(p.size))}</td>
                  <td className="n r">{fmtNum(p.entryPx)}</td>
                  <td className="n r">{p.leverage ? `${p.leverage}×` : "-"}</td>
                  <td className="n r">{usd(p.marginUsed)}</td>
                  <td className={`n r ${toneOf(p.unrealizedPnl)}`}>{signedUsd(p.unrealizedPnl)}</td>
                  <td className="n r">{p.liquidationPx ? fmtNum(p.liquidationPx) : "-"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty text={status.running ? "No open positions right now. Positions the bot opens show here." : "No open positions."} />
      )}
      {spot.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div className="subhead">Spot balances</div>
          <div className="balances">
            {spot.map((b) => (
              <span className="balance" key={b.token}>
                <b className="num">{fmtNum(b.total)}</b>
                <span>{b.token}</span>
              </span>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

const FILTERS = [
  { key: "all", label: "All" },
  { key: "trade", label: "Trades" },
  { key: "warn", label: "Warnings" },
  { key: "error", label: "Errors" },
] as const;

function ActivityCard({ logs }: { logs: LogEntry[] }) {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["key"]>("all");
  const counts = useMemo(() => {
    const c = { all: logs.length, trade: 0, warn: 0, error: 0, info: 0 };
    for (const l of logs) c[l.level]++;
    return c;
  }, [logs]);
  const shown = useMemo(() => [...logs].reverse().filter((l) => filter === "all" || l.level === filter), [logs, filter]);
  return (
    <section className="card" aria-label="Activity">
      <div className="card-head">
        <h2>Activity</h2>
        <span className="sub">Newest first</span>
        <div className="tools filters" role="tablist" aria-label="Filter activity">
          {FILTERS.map((f) => (
            <button key={f.key} role="tab" aria-selected={filter === f.key} className={`filter ${filter === f.key ? "on" : ""}`} onClick={() => setFilter(f.key)}>
              {f.label}
              <span className="n">{counts[f.key]}</span>
            </button>
          ))}
        </div>
      </div>
      {shown.length ? (
        <div className="log" role="log">
          {shown.map((l, i) => (
            <div key={`${l.time}-${i}`} className={`log-line ${l.level}`}>
              <time>{clock(l.time)}</time>
              <span className="lvl">{l.level === "warn" ? "Warn" : l.level}</span>
              <span className="msg">{l.message}</span>
            </div>
          ))}
        </div>
      ) : (
        <Empty text={logs.length ? "Nothing in this filter yet." : "Every order, fill and decision the bot makes is listed here."} />
      )}
    </section>
  );
}

// ── Connect ────────────────────────────────────────────────────────────────
type StepState = "done" | "active" | "next" | "todo";

function ConnectModal({ connection, network, onClose }: { connection: Connection; network: Network; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [net, setNet] = useState<Network>(network);
  const [advanced, setAdvanced] = useState(false);
  useEffect(() => {
    if (connection.state === "ready") {
      const t = setTimeout(onClose, 1800);
      return () => clearTimeout(t);
    }
  }, [connection.state, onClose]);

  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      await api().connect(net);
    } catch (e) {
      setError(cleanError((e as Error).message));
    }
    setBusy(false);
  };

  const st = connection.state;
  const steps: { title: string; body: string; state: StepState }[] = [
    {
      title: "Create a trading key on this computer",
      body: "Stored encrypted here. It can place and cancel orders, but it can never withdraw or move your money.",
      state: st === "none" ? (busy ? "active" : "next") : "done",
    },
    {
      title: "Approve the trading key in your wallet",
      body: "Your browser opens the Hypr Markets connect page. Connect the wallet you use on Hyperliquid and sign.",
      state: st === "waiting" ? "active" : st === "needs-fee" || st === "ready" ? "done" : "todo",
    },
    {
      title: "Approve the Hypr Markets builder code",
      body: "A second signature on the same page. Your wallet shows it as a builder fee approval.",
      state: st === "needs-fee" ? "active" : st === "ready" ? "done" : "todo",
    },
    {
      title: "Come back here",
      body: "The app notices both approvals within a few seconds. Nothing else to copy or paste.",
      state: st === "ready" ? "done" : "todo",
    },
  ];

  return (
    <Modal label="Connect your Hyperliquid account" onClose={onClose}>
      <div className="modal-head">
        <div>
          <h2>Connect your Hyperliquid account</h2>
          <p>Two signatures in your wallet. No deposit, and the app never sees your wallet's private key.</p>
        </div>
        <button className="icon-btn" aria-label="Close" onClick={onClose}>
          <I.x />
        </button>
      </div>
      <ol className="steps">
        {steps.map((s, i) => (
          <li key={i} className={`cstep ${s.state}`}>
            <span className="mark">{s.state === "done" ? <I.check /> : s.state === "active" ? <span className="spinner" /> : i + 1}</span>
            <div className="body">
              <b>{s.title}</b>
              <span>{s.body}</span>
            </div>
          </li>
        ))}
      </ol>
      {st === "ready" && (
        <div className="notice ok">
          <I.check />
          <span>Connected to {short(connection.user)}. You can start trading live.</span>
        </div>
      )}
      {st === "waiting" && (
        <div className="notice info">
          <I.info />
          <span>
            Waiting for your approvals on the connect page.{" "}
            <button className="linkbtn" onClick={() => void api().open(connection.link)}>
              Open it again
            </button>
          </span>
        </div>
      )}
      {st === "needs-fee" && (
        <div className="notice warn">
          <I.alert />
          <span>
            The trading key is approved for {short(connection.user)}. One approval left: the builder code.{" "}
            <button className="linkbtn" onClick={() => void api().open(connection.link)}>
              Open the connect page
            </button>
          </span>
        </div>
      )}
      {"agent" in connection && (
        <div className="subtle" style={{ fontSize: 12 }}>
          Trading key <span className="mono">{connection.agent}</span>
        </div>
      )}
      {error && (
        <div className="notice error">
          <I.alertCircle />
          <span>{error}</span>
        </div>
      )}
      {advanced && st !== "ready" && (
        <div className="field">
          <span className="label">Network</span>
          <div className="seg" style={{ alignSelf: "flex-start" }}>
            <button className={net === "mainnet" ? "on" : ""} onClick={() => setNet("mainnet")}>
              Mainnet
            </button>
            <button className={net === "testnet" ? "on" : ""} onClick={() => setNet("testnet")}>
              Testnet
            </button>
          </div>
          <span className="help">Testnet uses Hyperliquid's test exchange and test funds.</span>
        </div>
      )}
      <div className="modal-foot">
        <div className="left">
          {st !== "none" && (
            <button className="linkbtn muted" onClick={() => void api().disconnect().catch((e) => setError(cleanError((e as Error).message)))}>
              Forget this key
            </button>
          )}
          {st !== "ready" && (
            <button className="linkbtn muted" onClick={() => setAdvanced((a) => !a)}>
              Network: {net === "mainnet" ? "Mainnet" : "Testnet"}
            </button>
          )}
        </div>
        <button className="btn ghost" onClick={onClose}>
          {st === "ready" ? "Done" : "Later"}
        </button>
        {st !== "ready" && (
          <button className="btn primary" disabled={busy} onClick={() => void go()}>
            {busy ? <span className="spinner" /> : <I.external />} {st === "none" ? "Open the connect page" : "Check again"}
          </button>
        )}
      </div>
    </Modal>
  );
}

// ── About ──────────────────────────────────────────────────────────────────
function AboutModal({ init, links, onClose }: { init: InitData; links: Links; onClose: () => void }) {
  const platform = init.platform === "win32" ? "Windows" : init.platform === "darwin" ? "macOS" : init.platform === "linux" ? "Linux" : init.platform;
  return (
    <Modal label={`About ${init.app.name}`} narrow onClose={onClose}>
      <div className="modal-head">
        <div className="about-hero">
          <Logo size={48} />
          <div>
            <h2>{init.app.name}</h2>
            <p>A free desktop app by Hypr Markets</p>
          </div>
        </div>
        <button className="icon-btn" aria-label="Close" onClick={onClose}>
          <I.x />
        </button>
      </div>
      <p className="muted" style={{ fontSize: 13 }}>
        {init.app.tagline}
      </p>
      <dl className="kv">
        <dt>Version</dt>
        <dd className="num">
          {init.version} · {platform}
        </dd>
        <dt>Website</dt>
        <dd>
          <button className="linkbtn" onClick={links.home}>
            hypr.markets
          </button>
        </dd>
        <dt>App page</dt>
        <dd>
          <button className="linkbtn" onClick={links.page}>
            {init.siteUrl.replace(/^https:\/\//, "")}
          </button>
        </dd>
        <dt>Source code</dt>
        <dd>
          <button className="linkbtn" onClick={links.source}>
            github.com/{init.app.repo}
          </button>
        </dd>
        <dt>Market data</dt>
        <dd>Hyperliquid public API</dd>
      </dl>
      <p className="subtle" style={{ fontSize: 12 }}>
        Not financial advice. Trading carries risk, and automated strategies can lose money quickly. Your trading key and settings stay on this computer.
      </p>
      <div className="modal-foot">
        <button className="btn" onClick={links.hub}>
          More free tools
        </button>
        <button className="btn primary" autoFocus onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}
