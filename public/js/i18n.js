// Minimal bilingual (English default + Vietnamese) helper for the Workboard UI.
// No external dependencies, live switching without reloading.

function readStoredLang() {
  try {
    return localStorage.getItem('workboard.lang') === 'vi' ? 'vi' : 'en';
  } catch {
    return 'en';
  }
}

let current = readStoredLang();

function syncDoc() {
  try {
    if (globalThis.document?.documentElement) globalThis.document.documentElement.lang = current;
  } catch {}
}
syncDoc();

/** Current UI language: 'en' (default) or 'vi'. */
export const lang = () => current;
export const isVi = () => current === 'vi';

/** Switch the UI language ('en' or 'vi'). Returns true when it actually changed. */
export function setLang(next) {
  const value = next === 'vi' ? 'vi' : 'en';
  if (value === current) return false;
  current = value;
  try {
    localStorage.setItem('workboard.lang', value);
  } catch {}
  syncDoc();
  return true;
}

/** Pick between English (default) and Vietnamese strings inline. */
export const t = (en, vi) => (current === 'vi' ? vi : en);

/**
 * Live bilingual object proxy: reads properties from the English or Vietnamese
 * table depending on the active language, so exported constants stay reactive.
 */
export function bi(en, vi) {
  const pick = () => (current === 'vi' ? vi : en);
  return new Proxy(en, {
    get(_, k) {
      return Reflect.get(pick(), k);
    },
    has(_, k) {
      return Reflect.has(pick(), k);
    },
    ownKeys() {
      return Reflect.ownKeys(pick());
    },
    getOwnPropertyDescriptor(_, k) {
      return Reflect.getOwnPropertyDescriptor(pick(), k);
    },
  });
}
