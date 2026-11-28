import { app, safeStorage } from "electron";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Small JSON files in the app's own data folder. Writes go to a temp file first so a crash never corrupts them. */
export function dataDir(): string {
  const dir = app.getPath("userData");
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

export function readJson<T>(name: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(join(dataDir(), name), "utf8")) as T;
  } catch {
    return fallback;
  }
}

export function writeJson(name: string, value: unknown): void {
  const file = join(dataDir(), name);
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
  renameSync(tmp, file);
}

export function removeFile(name: string): void {
  rmSync(join(dataDir(), name), { force: true });
}

/**
 * The trading key, encrypted with the operating system's key store (Keychain on Mac, DPAPI on Windows) through
 * Electron's safeStorage. If the OS cannot encrypt (rare Linux setups), the app refuses to save the key.
 */
export const keyStore = {
  load(): `0x${string}` | null {
    try {
      const buf = readFileSync(join(dataDir(), "trading-key.bin"));
      const key = safeStorage.decryptString(buf);
      return /^0x[0-9a-fA-F]{64}$/.test(key) ? (key as `0x${string}`) : null;
    } catch {
      return null;
    }
  },
  save(key: `0x${string}`): void {
    if (!safeStorage.isEncryptionAvailable()) throw new Error("This computer cannot encrypt the trading key, so it is not saved.");
    const file = join(dataDir(), "trading-key.bin");
    writeFileSync(`${file}.tmp`, safeStorage.encryptString(key));
    renameSync(`${file}.tmp`, file);
  },
  clear(): void {
    removeFile("trading-key.bin");
  },
};
