import { useEffect, useLayoutEffect, useState } from 'react';

type ThemePreference = 'light' | 'dark' | 'system';
const storageKey = 'docintel.theme';
const darkQuery = '(prefers-color-scheme: dark)';
const parsePreference = (value: string | null): ThemePreference =>
  value === 'light' || value === 'dark' ? value : 'system';
function savedPreference(): ThemePreference {
  try {
    return parsePreference(localStorage.getItem(storageKey));
  } catch {
    return 'system';
  }
}

export function ThemeControl() {
  const [preference, setPreference] = useState(savedPreference);
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia?.(darkQuery).matches ?? false,
  );
  const theme = preference === 'system' ? (systemDark ? 'dark' : 'light') : preference;
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  useEffect(() => {
    const media = window.matchMedia?.(darkQuery);
    const changed = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    const stored = (event: StorageEvent) => {
      if (event.key === storageKey || event.key === null) setPreference(savedPreference());
    };
    media?.addEventListener('change', changed);
    window.addEventListener('storage', stored);
    return () => {
      media?.removeEventListener('change', changed);
      window.removeEventListener('storage', stored);
    };
  }, []);
  return (
    <label className="theme-control">
      <span>Theme</span>
      <select
        aria-label="Color theme"
        value={preference}
        onChange={(event) => {
          const next = parsePreference(event.target.value);
          setPreference(next);
          try {
            localStorage.setItem(storageKey, next);
          } catch {
            // Preserve the in-memory choice even if persistence is blocked.
          }
        }}
      >
        <option value="light">Light</option>
        <option value="dark">Dark</option>
        <option value="system">System</option>
      </select>
    </label>
  );
}
