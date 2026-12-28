"use client";

import { useSyncExternalStore } from "react";
import { THEME_STORAGE_KEY } from "./theme-script";

export type ThemeChoice = "system" | "light" | "dark";

const listeners = new Set<() => void>();
let memoryChoice: ThemeChoice = "system"; // Used when the browser blocks localStorage

const prefersDark = () => window.matchMedia("(prefers-color-scheme: dark)");

function getChoice(): ThemeChoice {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    return saved === "light" || saved === "dark" ? saved : "system";
  } catch {
    return memoryChoice;
  }
}

const isDarkNow = () => (getChoice() === "system" ? prefersDark().matches : getChoice() === "dark");

function apply() {
  document.documentElement.classList.toggle("dark", isDarkNow());
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) prefersDark().addEventListener("change", apply);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) prefersDark().removeEventListener("change", apply);
  };
}

export function setTheme(choice: ThemeChoice) {
  memoryChoice = choice;
  try {
    if (choice === "system") localStorage.removeItem(THEME_STORAGE_KEY);
    else localStorage.setItem(THEME_STORAGE_KEY, choice);
  } catch {
    // memoryChoice still covers this tab
  }
  apply();
}

export function useTheme() {
  const choice = useSyncExternalStore<ThemeChoice>(subscribe, getChoice, () => "system");
  const isDark = useSyncExternalStore(subscribe, isDarkNow, () => false);
  return { choice, isDark };
}
