#!/usr/bin/env node
/**
 * Builds one app for Electron: the main process and preload with esbuild (everything bundled, so the installed
 * app needs no node_modules), plus the shared window UI from packages/desktop.
 *
 *   node scripts/build-app.mjs grid-bot            # build into apps/grid-bot/dist
 *   node scripts/build-app.mjs grid-bot --package  # also make the installer for this OS (electron-builder)
 */
import { build } from "esbuild";
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { execSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const id = process.argv[2];
if (!id) throw new Error("usage: build-app.mjs <app-id> [--package]");
const appDir = join(root, "apps", id);
if (!existsSync(appDir)) throw new Error(`No app at ${appDir}`);
const dist = join(appDir, "dist");
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

const rendererOut = join(root, "packages/desktop/dist/renderer");
if (!existsSync(join(rendererOut, "index.html")) || process.argv.includes("--renderer")) {
  execSync("npx vite build --config packages/desktop/vite.config.ts", { cwd: root, stdio: "inherit" });
}
cpSync(rendererOut, join(dist, "renderer"), { recursive: true });

const alias = {
  "@hypr/core": join(root, "packages/core/src/index.ts"),
  "@hypr/desktop": join(root, "packages/desktop/src"),
};
const common = {
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  sourcemap: false,
  minify: false,
  legalComments: "none",
  alias,
  logLevel: "warning",
  // Optional native speedups some libraries try to load; they all fall back to plain JS.
  external: ["electron", "bufferutil", "utf-8-validate", "zlib-sync", "erlpack", "@discordjs/opus", "ffmpeg-static"],
};
await build({ ...common, entryPoints: [join(appDir, "src/main.ts")], outfile: join(dist, "main.cjs") });
await build({ ...common, entryPoints: [join(root, "packages/desktop/src/preload/index.ts")], outfile: join(dist, "preload.cjs") });
const tray = join(appDir, "build/tray.png");
if (existsSync(tray)) cpSync(tray, join(dist, "tray.png"));
console.log(`built ${id} -> ${dist}`);

if (process.argv.includes("--package")) {
  const extra = process.argv.includes("--publish") ? "--publish always" : "--publish never";
  const hook = join(root, "scripts", "after-pack.cjs").replaceAll("\\", "/");
  execSync(`npx electron-builder --projectDir "${appDir}" -c.afterPack="${hook}" ${extra}`, { cwd: root, stdio: "inherit" });
}
