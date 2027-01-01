import { isElectronApp } from './desktopBridge';

// ============================================================================
// WEB AI MODE TOGGLE
// Change `true` to `false` below to turn off AI Mode on the WEB app.
//
// Electron desktop builds ALWAYS ignore this flag and stay 100% offline.
// ============================================================================
export const SHOW_AI_MODE_ON_WEB: boolean = true;

// Kept for backwards compatibility with existing imports
export const SHOW_LOCAL_MODE: boolean = true;

/**
 * True only when running on the web (not Electron desktop / not electron build)
 * AND `SHOW_AI_MODE_ON_WEB` is enabled above.
 */
export function isWebAiModeEnabled(): boolean {
  if (import.meta.env.VITE_BUILD_TARGET === 'electron') {
    return false;
  }
  if (isElectronApp()) {
    return false;
  }
  return SHOW_AI_MODE_ON_WEB;
}

