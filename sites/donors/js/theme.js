/**
 * The light and dark themes: follows the system until the visitor picks one with the
 * #theme-toggle button, then remembers the choice in this browser. Works on every page
 * that has the button; pages without it just follow the saved choice.
 */
const KEY = "alderbrook-circle-theme";

function saved() {
  try {
    return globalThis.localStorage?.getItem(KEY) || null;
  } catch (error) {
    return null;
  }
}

function show(theme) {
  const root = document.documentElement;
  if (theme) {
    root.setAttribute("data-theme", theme);
  } else {
    root.removeAttribute("data-theme");
  }
  const dark = theme ? theme === "dark" : Boolean(globalThis.matchMedia?.("(prefers-color-scheme: dark)").matches);
  const button = document.getElementById("theme-toggle");
  if (button) {
    button.setAttribute("aria-pressed", String(dark));
    button.textContent = dark ? "☀ Light" : "☾ Dark";
    button.setAttribute("aria-label", dark ? "Switch to the light theme" : "Switch to the dark theme");
  }
}

show(saved());
document.getElementById("theme-toggle")?.addEventListener("click", () => {
  const next = document.getElementById("theme-toggle").getAttribute("aria-pressed") === "true" ? "light" : "dark";
  show(next);
  try {
    globalThis.localStorage?.setItem(KEY, next);
  } catch (error) {
    // Private windows may refuse storage; the theme still changes for this visit.
  }
});
