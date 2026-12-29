import React, { useEffect, useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";

export type ThemePref = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

const STORAGE_KEY = "smartbiz-theme";

function getSystemTheme(): ResolvedTheme {
  if (typeof window === "undefined" || !window.matchMedia) return "light";
  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

function readStoredPref(): ThemePref {
  try {
    const val = localStorage.getItem(STORAGE_KEY);
    if (val === "light" || val === "dark" || val === "system") return val;
  } catch {
    // ignore storage errors
  }
  return "system";
}

export function applyTheme(pref: ThemePref): ResolvedTheme {
  const resolved: ResolvedTheme =
    pref === "system" ? getSystemTheme() : pref;
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = resolved;
    document.documentElement.dataset.themePref = pref;
  }
  return resolved;
}

export function useTheme() {
  const [pref, setPrefState] = useState<ThemePref>(() => readStoredPref());
  const [resolved, setResolved] = useState<ResolvedTheme>(() =>
    applyTheme(readStoredPref()),
  );

  useEffect(() => {
    setResolved(applyTheme(pref));
    try {
      localStorage.setItem(STORAGE_KEY, pref);
    } catch {
      // ignore storage errors
    }
  }, [pref]);

  useEffect(() => {
    if (pref !== "system" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const listener = () => setResolved(applyTheme("system"));
    mq.addEventListener("change", listener);
    return () => mq.removeEventListener("change", listener);
  }, [pref]);

  return { pref, resolved, setPref: setPrefState };
}

export function ThemeToggle({
  pref,
  onChange,
  compact = false,
}: {
  pref: ThemePref;
  onChange: (next: ThemePref) => void;
  compact?: boolean;
}) {
  const options: [ThemePref, string, React.ReactNode][] = [
    ["light", "Light theme", <Sun key="l" size={14} />],
    ["dark", "Dark theme", <Moon key="d" size={14} />],
    ["system", "System theme", <Monitor key="s" size={14} />],
  ];
  return (
    <div
      className={`theme-toggle ${compact ? "compact" : ""}`}
      role="group"
      aria-label="Color theme"
    >
      {options.map(([value, label, icon]) => (
        <button
          key={value}
          type="button"
          className={pref === value ? "active" : ""}
          aria-pressed={pref === value}
          title={label}
          aria-label={label}
          onClick={() => onChange(value)}
        >
          {icon}
          {!compact && <span>{value[0].toUpperCase() + value.slice(1)}</span>}
        </button>
      ))}
    </div>
  );
}
