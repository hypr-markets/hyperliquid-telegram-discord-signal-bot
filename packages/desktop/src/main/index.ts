import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, safeStorage, shell, Tray } from "electron";
import { join } from "node:path";
import {
  addressOf,
  BotEngine,
  BUILDER_ADDRESS,
  BUILDER_FEE_PERCENT,
  checkConnection,
  connectLink,
  DEFAULT_RISK,
  HlExchange,
  makeInfo,
  MarketData,
  newTradingKey,
  PaperExchange,
  SITE_URL,
  type AppDefinition,
  type EngineSnapshot,
  type Exchange,
  type Network,
  type PaperState,
} from "@hypr/core";
import { keyStore, readJson, removeFile, writeJson } from "./store.ts";
import type { Connection, InitData, MarketOption, Settings, UpdateInfo } from "../shared.ts";

export interface RunOptions {
  /** GitHub "owner/repo" for update checks and the source link. */
  repo: string;
  version: string;
  /** The app's page on hypr.markets (package.json "homepage"); the Help link opens it. */
  homepage?: string;
}

/**
 * Starts a Hypr desktop app around one strategy. Everything that is the same for every app lives here: the
 * window, settings, the encrypted trading key, the connect flow, practice mode, start/stop, resume after restart,
 * the tray, and the update check.
 */
export function runApp<C extends object>(def: AppDefinition<C>, opts: RunOptions): void {
  if (process.env.HYPR_USER_DATA) app.setPath("userData", process.env.HYPR_USER_DATA);
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.setName(def.name);
  if (process.platform === "win32") app.setAppUserModelId(`markets.hypr.${def.id}`);

  let win: BrowserWindow | null = null;
  let tray: Tray | null = null;
  let quitting = false;

  const defaults: Settings<C> = {
    mode: "paper",
    network: "mainnet",
    config: def.defaults,
    risk: { ...DEFAULT_RISK, ...def.riskDefaults },
    accepted: 0,
    warningsAccepted: false,
    autoResume: true,
    paperBalance: 10_000,
  };
  // Secret fields (bot tokens, webhook keys) are stored encrypted with the OS key store, never as plain text.
  const secretKeys = def.fields.filter((f) => f.type === "secret").map((f) => f.key);
  const sealConfig = (config: C): C => {
    const out = { ...config } as Record<string, unknown>;
    for (const k of secretKeys) {
      const v = out[k];
      if (typeof v === "string" && v && safeStorage.isEncryptionAvailable()) out[k] = `enc:${safeStorage.encryptString(v).toString("base64")}`;
    }
    return out as C;
  };
  const openConfig = (config: C): C => {
    const out = { ...config } as Record<string, unknown>;
    for (const k of secretKeys) {
      const v = out[k];
      if (typeof v === "string" && v.startsWith("enc:")) {
        try {
          out[k] = safeStorage.decryptString(Buffer.from(v.slice(4), "base64"));
        } catch {
          out[k] = "";
        }
      }
    }
    return out as C;
  };
  const saved = readJson<Partial<Settings<C>>>("settings.json", {});
  let settings: Settings<C> = { ...defaults, ...saved, config: openConfig({ ...def.defaults, ...(saved.config ?? {}) }), risk: { ...defaults.risk, ...(saved.risk ?? {}) } };
  const saveSettings = () => writeJson("settings.json", { ...settings, config: sealConfig(settings.config) });

  // Market data always comes from mainnet for practice mode; live uses the chosen network.
  const mainnetInfo = makeInfo("mainnet");
  const markets: Record<Network, MarketData> = {
    mainnet: new MarketData(mainnetInfo as never),
    testnet: new MarketData(makeInfo("testnet") as never),
  };

  // ── Connection ───────────────────────────────────────────────────────────
  let connection: Connection = { state: "none" };
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  const conn = readJson<{ user?: string; network?: Network } | null>("connection.json", null);

  async function refreshConnection(): Promise<Connection> {
    const key = keyStore.load();
    if (!key) return setConnection({ state: "none" });
    const agent = addressOf(key);
    const link = connectLink({ app: def.id, agentAddress: agent, agentName: def.agentName, network: settings.network, version: opts.version });
    try {
      const r = await checkConnection(makeInfo(settings.network) as never, agent);
      if (r.state === "ready") {
        writeJson("connection.json", { user: r.user, network: settings.network });
        return setConnection({ state: "ready", agent, user: r.user });
      }
      if (r.state === "needs-fee") return setConnection({ state: "needs-fee", agent, link, user: r.user });
      return setConnection({ state: "waiting", agent, link });
    } catch {
      // Offline: trust the last known approval so a running bot is not interrupted by one failed check.
      if (conn?.user && conn.network === settings.network) return setConnection({ state: "ready", agent, user: conn.user });
      return setConnection({ state: "waiting", agent, link });
    }
  }

  function setConnection(c: Connection): Connection {
    connection = c;
    win?.webContents.send("connection", c);
    if (c.state === "ready" || c.state === "none") stopPolling();
    return c;
  }

  function startPolling() {
    stopPolling();
    const started = Date.now();
    pollTimer = setInterval(() => {
      if (Date.now() - started > 30 * 60_000) return stopPolling();
      void refreshConnection();
    }, 4000);
  }
  function stopPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
  }

  // ── Engine ───────────────────────────────────────────────────────────────
  let engine: BotEngine<C> | null = null;
  let paper: PaperExchange | null = null;

  function buildExchange(): Exchange {
    if (settings.mode === "paper") {
      const state = readJson<PaperState | null>("practice.json", null);
      paper = new PaperExchange(markets.mainnet, settings.paperBalance, state ?? undefined);
      return paper;
    }
    paper = null;
    const key = keyStore.load();
    if (!key || connection.state !== "ready") throw new Error("Connect your Hyperliquid account first.");
    return new HlExchange({ network: settings.network, user: connection.user as `0x${string}`, agentKey: key, market: markets[settings.network] });
  }

  function buildEngine(): BotEngine<C> {
    const exchange = buildExchange();
    const market = settings.mode === "paper" ? markets.mainnet : markets[settings.network];
    return new BotEngine<C>({
      app: def,
      exchange,
      market,
      persist: (snap) => {
        writeJson("run.json", { mode: settings.mode, network: settings.network, snap: { ...snap, config: sealConfig(snap.config) } });
        if (paper) writeJson("practice.json", paper.snapshot());
      },
      onLog: (entry) => win?.webContents.send("log", entry),
      onStatus: (status) => {
        win?.webContents.send("status", status);
        updateTray(status.running);
      },
    });
  }

  async function startBot(): Promise<{ ok: true } | { ok: false; error: string }> {
    try {
      if (engine?.running) return { ok: false, error: "The bot is already running." };
      if (settings.mode === "live") {
        await refreshConnection();
        if (connection.state !== "ready") return { ok: false, error: "Finish connecting your Hyperliquid account first (both approvals on the connect page)." };
      }
      engine = buildEngine();
      await engine.start(settings.config, settings.risk);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  async function stopBot(close: boolean) {
    await engine?.stop("Stopped by you", { cancelOrders: true, closePositions: close });
  }

  /** On launch: show the last run's numbers, and continue it if it was running and auto-resume is on. */
  async function restoreRun() {
    const run = readJson<{ mode: string; network: Network; snap: EngineSnapshot<C> } | null>("run.json", null);
    if (!run?.snap || run.mode !== settings.mode) return;
    run.snap.config = openConfig(run.snap.config);
    try {
      if (settings.mode === "live") await refreshConnection();
      engine = buildEngine();
      if (run.snap.running && settings.autoResume && (settings.mode === "paper" || connection.state === "ready")) {
        await engine.resume(run.snap);
      } else {
        engine.restoreStopped(run.snap);
        await engine.refresh().catch(() => undefined);
        engine.emitStatus();
      }
    } catch (e) {
      engine?.log(`Could not resume: ${(e as Error).message}`, "error");
    }
  }

  // ── Window ───────────────────────────────────────────────────────────────
  function createWindow() {
    // Screenshot runs size the page itself (not the outer frame) so every capture has the same logical size.
    const shotSize = process.env.HYPR_SCREENSHOT ? (process.env.HYPR_SCREENSHOT_SIZE ?? "1280x820").split("x").map(Number) : null;
    win = new BrowserWindow({
      width: shotSize?.[0] || 1280,
      height: shotSize?.[1] || 820,
      useContentSize: !!shotSize,
      minWidth: 960,
      minHeight: 640,
      title: def.name,
      backgroundColor: "#191C22",
      show: false,
      autoHideMenuBar: true,
      webPreferences: { preload: join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    if (process.env.HYPR_SCREENSHOT) {
      // Test hook: render, optionally run a script in the page, save a PNG, quit. Used by scripts/screenshots.mjs (HYPR_SCREENSHOT_SIZE sets the page size, default 1280x820).
      win.webContents.once("did-finish-load", () => {
        // A hidden window paints rarely, so entrance animations would be caught on their first frame.
        void win?.webContents.insertCSS("*, *::before, *::after { animation-duration: 0s !important; animation-delay: 0s !important; transition: none !important; }");
        setTimeout(async () => {
          try {
            if (process.env.HYPR_SCREENSHOT_JS) await win!.webContents.executeJavaScript(process.env.HYPR_SCREENSHOT_JS);
            await new Promise((r) => setTimeout(r, Number(process.env.HYPR_SCREENSHOT_WAIT ?? 2500)));
            const img = await win!.webContents.capturePage();
            (await import("node:fs")).writeFileSync(process.env.HYPR_SCREENSHOT!, img.toPNG());
          } finally {
            quitting = true;
            app.exit(0);
          }
        }, 1500);
      });
    }
    win.once("ready-to-show", () => {
      if (!process.env.HYPR_SCREENSHOT) win?.show();
    });
    // Links open in the browser, never inside the app.
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https:\/\//.test(url)) void shell.openExternal(url);
      return { action: "deny" };
    });
    win.webContents.on("will-navigate", (e) => e.preventDefault());
    void win.loadFile(join(__dirname, "renderer", "index.html"));
    win.on("close", (e) => {
      if (quitting || !engine?.running) return;
      // A running bot keeps running in the background (system tray / menu bar).
      e.preventDefault();
      win?.hide();
      if (process.platform === "darwin") app.dock?.hide();
      tray?.displayBalloon?.({ title: def.name, content: "Still running in the background. Use the tray icon to open or stop it." });
    });
    win.on("closed", () => (win = null));
  }

  function showWindow() {
    if (process.platform === "darwin") void app.dock?.show();
    if (!win) createWindow();
    win?.show();
    win?.focus();
  }

  function updateTray(running: boolean) {
    if (!tray) return;
    tray.setToolTip(`${def.name}: ${running ? "running" : "stopped"}`);
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: `${def.name} (${running ? "running" : "stopped"})`, enabled: false },
        { label: "Open", click: showWindow },
        { type: "separator" },
        { label: "Stop the bot", enabled: running, click: () => void stopBot(false) },
        { label: "Quit", click: () => void quit() },
      ]),
    );
  }

  async function quit() {
    if (engine?.running) {
      const r = await dialog.showMessageBox({
        type: "question",
        buttons: ["Leave orders and quit", "Cancel the bot's orders and quit", "Keep running"],
        defaultId: 2,
        cancelId: 2,
        message: "The bot is running.",
        detail: "Quitting stops it. Orders already on Hyperliquid stay there unless you cancel them. It continues when you open the app again (if “Continue after restart” is on).",
      });
      if (r.response === 2) return;
      if (r.response === 1) await engine.stop("Stopped by you (quit)", { cancelOrders: true, closePositions: false });
    }
    quitting = true;
    app.quit();
  }

  // ── IPC ──────────────────────────────────────────────────────────────────
  function marketOptions(): MarketOption[] {
    const m = settings.mode === "paper" ? markets.mainnet : markets[settings.network];
    return [...m.perps(), ...m.spots().filter((s) => s.label.endsWith("/USDC"))].map((x) => ({ coin: x.coin, label: x.label, kind: x.kind }));
  }

  ipcMain.handle("init", async (): Promise<InitData> => {
    await Promise.all([markets.mainnet.load().catch(() => undefined), settings.network === "testnet" ? markets.testnet.load().catch(() => undefined) : null]);
    return {
      app: {
        id: def.id,
        name: def.name,
        tagline: def.tagline,
        description: def.description,
        fields: def.fields,
        warnings: def.warnings ?? [],
        howItWorks: def.howItWorks ?? [],
        repo: opts.repo,
      },
      version: opts.version,
      platform: process.platform,
      builder: { address: BUILDER_ADDRESS, feePercent: BUILDER_FEE_PERCENT },
      siteUrl: opts.homepage ?? `${SITE_URL}/${def.id}`,
      settings: settings as Settings,
      connection,
      markets: marketOptions(),
      status: engine?.status() ?? null,
      logs: engine?.recentLogs() ?? [],
    };
  });

  ipcMain.handle("saveSettings", async (_e, patch: Partial<Settings<C>>) => {
    const modeChanged = (patch.mode && patch.mode !== settings.mode) || (patch.network && patch.network !== settings.network);
    if (modeChanged && engine?.running) throw new Error("Stop the bot before switching between practice and live.");
    settings = { ...settings, ...patch, config: { ...settings.config, ...(patch.config ?? {}) }, risk: { ...settings.risk, ...(patch.risk ?? {}) } };
    saveSettings();
    if (patch.risk && engine?.running) engine.updateRisk(settings.risk);
    if (modeChanged) {
      engine = null;
      if (settings.mode === "live") void refreshConnection();
      await (settings.mode === "paper" ? markets.mainnet : markets[settings.network]).load().catch(() => undefined);
    }
    return settings;
  });

  ipcMain.handle("connect", async (_e, network: Network) => {
    if (network !== settings.network) {
      settings = { ...settings, network };
      saveSettings();
    }
    let key = keyStore.load();
    if (!key) {
      key = newTradingKey().privateKey;
      keyStore.save(key);
    }
    const c = await refreshConnection();
    if (c.state === "waiting" || c.state === "needs-fee") {
      void shell.openExternal(c.link);
      startPolling();
    }
    return c;
  });

  ipcMain.handle("disconnect", async () => {
    if (engine?.running && settings.mode === "live") throw new Error("Stop the bot first.");
    keyStore.clear();
    removeFile("connection.json");
    engine = null;
    return setConnection({ state: "none" });
  });

  ipcMain.handle("start", () => startBot());
  ipcMain.handle("stop", (_e, close: boolean) => stopBot(!!close));
  ipcMain.handle("resetPractice", async () => {
    if (engine?.running) throw new Error("Stop the bot first.");
    removeFile("practice.json");
    removeFile("run.json");
    engine = null;
    paper = null;
  });
  ipcMain.handle("open", (_e, url: string) => {
    if (/^https:\/\//.test(url)) return shell.openExternal(url);
  });
  ipcMain.handle("validate", async (_e, config?: Partial<C>): Promise<string[]> => {
    const m = settings.mode === "paper" ? markets.mainnet : markets[settings.network];
    try {
      await m.load();
      return await def.validate({ ...def.defaults, ...settings.config, ...(config ?? {}) } as C, m);
    } catch (e) {
      // Market data is missing (offline): say so instead of pretending the settings are fine.
      return [`Could not check the settings: ${(e as Error).message}`];
    }
  });
  ipcMain.handle("checkUpdate", async (): Promise<UpdateInfo | null> => {
    try {
      const r = await fetch(`https://api.github.com/repos/${opts.repo}/releases/latest`, { headers: { accept: "application/vnd.github+json" } });
      if (!r.ok) return null;
      const j = (await r.json()) as { tag_name: string; html_url: string };
      const latest = j.tag_name.replace(/^v/, "");
      return { latest, url: j.html_url, newer: isNewer(latest, opts.version) };
    } catch {
      return null;
    }
  });

  // ── Lifecycle ────────────────────────────────────────────────────────────
  app.on("second-instance", showWindow);
  app.on("activate", showWindow);
  app.on("before-quit", (e) => {
    if (!quitting && engine?.running) {
      e.preventDefault();
      void quit();
    }
  });
  app.on("window-all-closed", () => {
    if (!engine?.running) {
      quitting = true;
      app.quit();
    }
  });

  void app.whenReady().then(async () => {
    Menu.setApplicationMenu(
      process.platform === "darwin"
        ? Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "windowMenu" }])
        : null,
    );
    const icon = nativeImage.createFromPath(join(__dirname, "tray.png"));
    tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon.resize({ width: 16, height: 16 }));
    tray.on("click", showWindow);
    updateTray(false);
    createWindow();
    await refreshConnection().catch(() => undefined);
    await restoreRun();
  });
}

export function isNewer(latest: string, current: string): boolean {
  const a = latest.split(".").map(Number);
  const b = current.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) > (b[i] ?? 0)) return true;
    if ((a[i] ?? 0) < (b[i] ?? 0)) return false;
  }
  return false;
}
