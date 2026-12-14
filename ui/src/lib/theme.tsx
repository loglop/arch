import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react';
import { getMcpHostTheme, subscribeMcpHostTheme } from './mcpRuntime';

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

function readStoredPreference(): ThemePreference {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  } catch {
    // 忽略沙盒存储不可用
  }
  return 'system';
}

function getSystemTheme(): ResolvedTheme {
  if (
    import.meta.env.VITE_ARCH_MODE === 'mcp' ||
    import.meta.env.VITE_ARCH_MODE === 'mcp-inline'
  ) {
    const hostTheme = getMcpHostTheme();
    if (hostTheme) return hostTheme;
  }
  if (typeof window === 'undefined' || !window.matchMedia) return 'light';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function applyResolvedTheme(resolvedTheme: ResolvedTheme) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.theme = resolvedTheme;
  root.classList.toggle('dark', resolvedTheme === 'dark');
  root.style.colorScheme = resolvedTheme;
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [preference, setPreferenceState] = useState<ThemePreference>(() => readStoredPreference());
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(() => getSystemTheme());

  useEffect(() => {
    if (
      import.meta.env.VITE_ARCH_MODE !== 'mcp' &&
      import.meta.env.VITE_ARCH_MODE !== 'mcp-inline'
    ) {
      return;
    }
    return subscribeMcpHostTheme((hostTheme) => {
      setSystemTheme(hostTheme);
    });
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const syncSystem = () => setSystemTheme(mq.matches ? 'dark' : 'light');
    const onMediaChange = (ev: MediaQueryListEvent) =>
      setSystemTheme(ev.matches ? 'dark' : 'light');
    const onVisibility = () => {
      if (document.visibilityState === 'visible') syncSystem();
    };
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === STORAGE_KEY) {
        setPreferenceState(readStoredPreference());
      }
    };

    syncSystem();
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onMediaChange);
    } else if (typeof mq.addListener === 'function') {
      mq.addListener(onMediaChange);
    }
    window.addEventListener('focus', syncSystem);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('storage', onStorage);

    return () => {
      if (typeof mq.removeEventListener === 'function') {
        mq.removeEventListener('change', onMediaChange);
      } else if (typeof mq.removeListener === 'function') {
        mq.removeListener(onMediaChange);
      }
      window.removeEventListener('focus', syncSystem);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const setPreference = useCallback((pref: ThemePreference) => {
    setPreferenceState(pref);
    if (pref === 'system') {
      setSystemTheme(getSystemTheme());
    }
    try {
      window.localStorage.setItem(STORAGE_KEY, pref);
    } catch {
      // 忽略沙盒存储写入失败
    }
  }, []);

  // Workspace `theme:` metadata does not override user/default `system` OS theme following.
  const setWorkspaceDefaultTheme = useCallback((_theme?: string | null) => {}, []);

  const resolvedTheme: ResolvedTheme = preference === 'system' ? systemTheme : preference;

  useLayoutEffect(() => {
    applyResolvedTheme(resolvedTheme);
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
