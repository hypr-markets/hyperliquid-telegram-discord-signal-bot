/**
 * electron-builder afterPack hook.
 *
 * Until the apps have an Apple Developer ID, the Mac build is ad-hoc signed ("codesign --sign -"). Without any
 * signature, Apple silicon Macs report a downloaded app as "damaged"; with an ad-hoc one, macOS shows the normal
 * "cannot verify the developer" message and System Settings > Privacy & Security offers "Open Anyway".
 * For universal builds this runs once on the merged app (the per-arch temp builds are skipped).
 */
const { execFileSync } = require("node:child_process");
const path = require("node:path");

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== "darwin") return;
  const { Arch } = require("builder-util");
  const arch = Arch[context.arch];
  const isTemp = /-temp$/.test(context.appOutDir);
  if (isTemp) return;
  if (process.env.CSC_LINK || process.env.CSC_NAME) return; // a real certificate signs it later
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  console.log(`  • ad-hoc signing ${arch} app ${app}`);
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", app], { stdio: "inherit" });
  execFileSync("codesign", ["--verify", "--deep", "--strict", "--verbose=2", app], { stdio: "inherit" });
};
