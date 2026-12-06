import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

const STORAGE_KEY = 'arch.theme.v1';

interface ThemeContextValue {
  preference: ThemePreference;
  resolvedTheme: ResolvedTheme;
  setPreference: (pref: ThemePreference) => void;
  setWorkspaceDefaultTheme: (theme?: string | null) => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  preference: 'system',
  resolvedTheme: 'light',
  setPreference: () => {},
  setWorkspaceDefaultTheme: () => {},
});

function readStoredPreference(): ThemePreference | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  } catch {
    // 忽略沙盒存储不可用
  }
  return null;
}

function getSystemTheme(): ResolvedTheme {
  if (typeof window === 'undefined' || !window.matchMedia) return 'light';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [hasExplicitPref, setHasExplicitPref] = useState<boolean>(() => readStoredPreference() !== null);
  const [preference, setPreferenceState] = useState<ThemePreference>(
    () => readStoredPreference() ?? 'system'
  );
  const [workspaceDefault, setWorkspaceDefault] = useState<ResolvedTheme | null>(null);
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(() => getSystemTheme());

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (ev: MediaQueryListEvent) => setSystemTheme(ev.matches ? 'dark' : 'light');
    setSystemTheme(mq.matches ? 'dark' : 'light');
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const setPreference = useCallback((pref: ThemePreference) => {
    setHasExplicitPref(true);
    setPreferenceState(pref);
    try {
      window.localStorage.setItem(STORAGE_KEY, pref);
    } catch {
      // 忽略沙盒存储写入失败
    }
  }, []);

  const setWorkspaceDefaultTheme = useCallback((theme?: string | null) => {
    if (theme === 'dark' || theme === 'light') {
      setWorkspaceDefault(theme);
    } else {
      setWorkspaceDefault(null);
    }
  }, []);

  const resolvedTheme: ResolvedTheme = useMemo(() => {
    if (hasExplicitPref) {
      return preference === 'system' ? systemTheme : preference;
    }
    if (workspaceDefault) return workspaceDefault;
    return preference === 'system' ? systemTheme : preference;
  }, [hasExplicitPref, preference, systemTheme, workspaceDefault]);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = resolvedTheme;
    root.classList.toggle('dark', resolvedTheme === 'dark');
    root.style.colorScheme = resolvedTheme;
  }, [resolvedTheme]);

  const value = useMemo<ThemeContextValue>(
    () => ({
      preference,
      resolvedTheme,
      setPreference,
      setWorkspaceDefaultTheme,
    }),
    [preference, resolvedTheme, setPreference, setWorkspaceDefaultTheme]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
