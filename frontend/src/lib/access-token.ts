const STORAGE_KEY = "fylo-access-token";
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

/** Used only when the browser blocks localStorage. Otherwise a tab would stay open after another one locked the vault. */
let memoryToken: string | null = null;

export const getAccessToken = (): string | null => {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? memoryToken;
  } catch {
    return memoryToken;
  }
};

export const setAccessToken = (token: string | null) => {
  memoryToken = null;
  try {
    if (token) localStorage.setItem(STORAGE_KEY, token);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    memoryToken = token;
  }
  notify();
};

/** Also tells about changes made in other tabs, so locking one locks them all. */
const handleStorage = ({ key }: StorageEvent) => {
  // The key is null when everything was cleared
  if (key === STORAGE_KEY || key === null) notify();
};

export const subscribeToAccessToken = (listener: () => void) => {
  if (listeners.size === 0) window.addEventListener("storage", handleStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("storage", handleStorage);
  };
};
