globalThis.APP_CONFIG = Object.freeze({
  VERSION: 'v2.83',
  STORAGE_PREFIX: 'gesundheitslog',
  BACKUP_VERSION: 3,
  PIN_LENGTH: 4,
  /** PBKDF2 iterations for the unlock PIN hash (auth only). */
  PIN_HASH_ITERATIONS: 120000,
  /** PBKDF2 iterations for deriving the AES data-encryption key. */
  DATA_ENCRYPTION_ITERATIONS: 310000,
  SESSION_TTL_MS: 60 * 60 * 1000,
  AUTO_SAVE_DEBOUNCE_MS: 2000,
  INTERNAL_BACKUP_DEBOUNCE_MS: 5000,
  INTERNAL_BACKUP_KEEP: 2
});
