/**
 * The browser's preferences (localStorage), read and written without failing in private mode.
 * With no imports: state.js reads the board's filter and range with them, and Cronum Work's shell
 * loads state.js through fresh.js without the drawing. util.js passes
 * them on.
 */

/** Reads a browser preference, or `fallback` when there is none. */
export function readStored(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    if (value != null) return value;
  } catch { /* private mode */ }
  return fallback;
}

export function writeStored(key, value) {
  try { localStorage.setItem(key, value); } catch { /* private mode */ }
}

export function removeStored(...keys) {
  try { for (const key of keys) localStorage.removeItem(key); } catch { /* private mode */ }
}
