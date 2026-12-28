// Separate from theme.ts, because the server puts this into the page and can't import client code
export const THEME_STORAGE_KEY = "fylo-theme";

/** Runs in <head> before the first paint, so the page never flashes the wrong colours. */
export const THEME_SCRIPT = `(function () {
  var choice = null;
  try { choice = localStorage.getItem("${THEME_STORAGE_KEY}"); } catch (e) {}
  var dark = choice === "dark" || (choice !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
})();`;
