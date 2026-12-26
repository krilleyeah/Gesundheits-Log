/* Gesundheits-Log – Crypto Web Worker
 * PBKDF2 / SHA-256 / AES-GCM off the UI thread.
 * Every message is validated; failures always return { ok:false, error, code }.
 */
'use strict';

// Error codes returned to the main thread in { ok:false, code }.
const ERROR = {
  INVALID_MESSAGE: 'INVALID_MESSAGE',
  UNKNOWN_TYPE: 'UNKNOWN_TYPE',
  INVALID_PAYLOAD: 'INVALID_PAYLOAD',
  CRYPTO_UNSUPPORTED: 'CRYPTO_UNSUPPORTED',
  CRYPTO_FAILED: 'CRYPTO_FAILED',
  DECODE_FAILED: 'DECODE_FAILED'
};

// Throws an Error carrying a machine-readable code; the message handler converts it into a reply.
function fail(code, message) {
  const err = new Error(message || code);
  err.code = code;
  throw err;
}

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(value) {
  if (typeof value !== 'string' || !value) {
    fail(ERROR.INVALID_PAYLOAD, 'Base64-Wert fehlt oder ist ungültig.');
  }
  try {
    return Uint8Array.from(atob(value), c => c.charCodeAt(0));
  } catch (e) {
    fail(ERROR.DECODE_FAILED, 'Base64 konnte nicht dekodiert werden.');
  }
}

function requireSubtle() {
  if (!globalThis.crypto || !crypto.subtle) {
    fail(ERROR.CRYPTO_UNSUPPORTED, 'Web Crypto ist im Worker nicht verfügbar.');
  }
}

// Hex-encoded SHA-256 of a string.
async function sha256Hex(text) {
  requireSubtle();
  if (typeof text !== 'string') {
    fail(ERROR.INVALID_PAYLOAD, 'SHA-256 erwartet einen Text.');
  }
  try {
    const bytes = new TextEncoder().encode(text);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
  } catch (e) {
    fail(ERROR.CRYPTO_FAILED, 'SHA-256 fehlgeschlagen: ' + (e && e.message ? e.message : e));
  }
}

// Derives bitLength bits from the PIN with PBKDF2-SHA-256 and a base64 salt; returns them as base64.
async function pbkdf2Bits(pin, saltB64, iterations, bitLength) {
  requireSubtle();
  if (typeof pin !== 'string' || !pin) {
    fail(ERROR.INVALID_PAYLOAD, 'PIN fehlt.');
  }
  const iter = Number(iterations);
  if (!Number.isFinite(iter) || iter < 1) {
    fail(ERROR.INVALID_PAYLOAD, 'Ungültige Iterationszahl.');
  }
  const length = Number(bitLength) || 256;
  if (length < 128 || length > 512) {
    fail(ERROR.INVALID_PAYLOAD, 'Ungültige Bitlänge.');
  }
  let salt;
  try {
    salt = saltB64 ? base64ToBytes(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  } catch (e) {
    if (e && e.code) throw e;
    fail(ERROR.DECODE_FAILED, 'Salt ungültig.');
  }
  try {
    const material = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(pin),
      'PBKDF2',
      false,
      ['deriveBits']
    );
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' },
      material,
      length
    );
    return {
      bitsB64: bytesToBase64(new Uint8Array(bits)),
      saltB64: bytesToBase64(salt)
    };
  } catch (e) {
    if (e && e.code) throw e;
    fail(ERROR.CRYPTO_FAILED, 'PBKDF2 fehlgeschlagen: ' + (e && e.message ? e.message : e));
  }
}

// AES-GCM encryption with a fresh random IV; returns base64 ciphertext and IV.
async function aesGcmEncrypt(plaintext, keyBitsB64) {
  requireSubtle();
  if (typeof plaintext !== 'string') {
    fail(ERROR.INVALID_PAYLOAD, 'Klartext fehlt.');
  }
  try {
    const key = await crypto.subtle.importKey(
      'raw',
      base64ToBytes(keyBitsB64),
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt']
    );
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      new TextEncoder().encode(plaintext)
    );
    return {
      iv: bytesToBase64(iv),
      ciphertext: bytesToBase64(new Uint8Array(ciphertext))
    };
  } catch (e) {
    if (e && e.code) throw e;
    fail(ERROR.CRYPTO_FAILED, 'AES-Verschlüsselung fehlgeschlagen.');
  }
}

// Decrypts AES-GCM data; a wrong key or tampered data fails authentication and is reported as an error.
async function aesGcmDecrypt(ciphertextB64, ivB64, keyBitsB64) {
  requireSubtle();
  try {
    const key = await crypto.subtle.importKey(
      'raw',
      base64ToBytes(keyBitsB64),
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt']
    );
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: base64ToBytes(ivB64) },
      key,
      base64ToBytes(ciphertextB64)
    );
    return new TextDecoder().decode(plain);
  } catch (e) {
    if (e && e.code) throw e;
    fail(ERROR.CRYPTO_FAILED, 'AES-Entschlüsselung fehlgeschlagen.');
  }
}

// Posts the reply for request `id`; errors always carry a message and, if known, a code.
function reply(id, ok, result, error, code) {
  const message = { id, ok };
  if (ok) message.result = result;
  else {
    message.error = error || 'Unbekannter Worker-Fehler';
    if (code) message.code = code;
  }
  try {
    self.postMessage(message);
  } catch (postError) {
    // Last resort: cannot post structured error – nothing more we can do.
  }
}

// Dispatches by message type; every request gets exactly one reply.
self.onmessage = async event => {
  let id = null;
  try {
    const msg = event && event.data;
    if (!msg || typeof msg !== 'object') {
      fail(ERROR.INVALID_MESSAGE, 'Ungültige Worker-Nachricht.');
    }
    id = msg.id;
    const type = msg.type;
    const payload = msg.payload || {};
    if (id == null) {
      fail(ERROR.INVALID_MESSAGE, 'Nachrichten-ID fehlt.');
    }
    let result;
    switch (type) {
      case 'ping':
        result = { ok: true, ts: Date.now() };
        break;
      case 'sha256':
        result = await sha256Hex(payload.text);
        break;
      case 'pbkdf2':
        result = await pbkdf2Bits(
          payload.pin,
          payload.saltB64 || null,
          payload.iterations || 120000,
          payload.bitLength || 256
        );
        break;
      case 'aes-encrypt':
        result = await aesGcmEncrypt(payload.plaintext, payload.keyBitsB64);
        break;
      case 'aes-decrypt':
        result = await aesGcmDecrypt(payload.ciphertext, payload.iv, payload.keyBitsB64);
        break;
      default:
        fail(ERROR.UNKNOWN_TYPE, 'Unbekannter Worker-Befehl: ' + type);
    }
    reply(id, true, result);
  } catch (error) {
    reply(
      id,
      false,
      null,
      error && error.message ? error.message : String(error),
      error && error.code ? error.code : ERROR.CRYPTO_FAILED
    );
  }
};

self.onmessageerror = event => {
  reply(
    null,
    false,
    null,
    'Worker konnte eine Nachricht nicht deserialisieren.',
    ERROR.INVALID_MESSAGE
  );
};
