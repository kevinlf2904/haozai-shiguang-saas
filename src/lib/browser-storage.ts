// Browser storage can be blocked or full, and even reading window.localStorage may
// throw. Pages keep working without it; they only forget things sooner.

type Kind = "localStorage" | "sessionStorage";

export function readStored(key: string, kind: Kind = "localStorage"): string | null {
  try { return window[kind].getItem(key); } catch { return null; }
}

/** null removes the entry. */
export function writeStored(key: string, value: string | null, kind: Kind = "localStorage") {
  try {
    if (value === null) window[kind].removeItem(key); else window[kind].setItem(key, value);
  } catch { /* keep it for this visit only */ }
}
