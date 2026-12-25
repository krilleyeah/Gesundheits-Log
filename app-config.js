// Central, frozen app configuration. Only keys that the code really reads live here
// (STORAGE_PREFIX, BACKUP_VERSION and PIN_LENGTH were never used and were removed).
globalThis.APP_CONFIG = Object.freeze({
  VERSION: 'v2.111',                    // bump on EVERY release: it triggers the update check and renames the SW cache
  SESSION_TTL_MS: 15 * 60 * 1000,      // lock after this much inactivity or time in the background
  AUTO_SAVE_DEBOUNCE_MS: 2000,         // delay between the last keystroke and the diary auto-save
  INTERNAL_BACKUP_DEBOUNCE_MS: 5000,   // delay between a data change and the internal snapshot
  INTERNAL_BACKUP_KEEP: 2              // number of encrypted internal snapshots that are kept
});
