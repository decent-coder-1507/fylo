const STORAGE_KEY = "fylo-access-token";
const listeners = new Set<() => void>();
let memoryToken: string | null = null; // Used when the browser blocks localStorage

export const getAccessToken = (): string | null => {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? memoryToken;
  } catch {
    return memoryToken;
  }
};

export const setAccessToken = (token: string | null) => {
  memoryToken = token;
  try {
    if (token) localStorage.setItem(STORAGE_KEY, token);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // memoryToken still covers this tab
  }
  listeners.forEach((listener) => listener());
};

export const subscribeToAccessToken = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
