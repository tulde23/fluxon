/**
 * electron-builder's afterPack hook: signs the macOS app ad hoc (2026-11-30).
 *
 * WHY
 *   Fluxon has no Developer ID, so electron-builder signs nothing (`identity: null`).
 *   Packaging changes the app (its Info.plist, the asar), which breaks the signature
 *   Electron's own binary came with, and Apple Silicon refuses to run code whose
 *   signature does not hold. An ad hoc signature (`codesign --sign -`) holds without any
 *   certificate. Gatekeeper still doesn't know who made it, so the first open of a
 *   downloaded copy needs right-click → Open (or `xattr -cr Fluxon.app`).
 *
 * electron-builder has no ad hoc identity of its own (26.x), hence this hook. It runs
 * after the app is assembled and before the dmg and zip are made from it, so both carry
 * the signed app. On Windows and Linux it does nothing.
 */
'use strict';

const { execFileSync } = require('node:child_process');
const path = require('node:path');

exports.default = async function adhocSign(context) {
  if (context.electronPlatformName !== 'darwin') {
    return;
  }

  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);

  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
};
