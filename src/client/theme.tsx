import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

export type ThemePreference = 'dark' | 'light' | 'auto';
export type ResolvedTheme = 'dark' | 'light';

export interface ThemeContextValue {
  theme: ThemePreference;
  resolvedTheme: ResolvedTheme;
  setTheme: (next: ThemePreference) => void;
  toggleTheme: () => void;
}

const THEME_STORAGE_KEY = 'stagecut_theme';

function readInitialTheme(): ThemePreference {
  if (typeof window !== 'undefined') {
    try {
      const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === 'dark' || saved === 'light' || saved === 'auto') {
        return saved;
      }
    } catch {
      // Ignore storage access errors in restricted webviews
    }
  }
  return 'auto';
}

function computeResolvedTheme(pref: ThemePreference): ResolvedTheme {
  if (pref === 'light' || pref === 'dark') {
    return pref;
  }
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: light)').matches) {
    return 'light';
  }
  return 'dark';
}

function applyThemeToDocument(pref: ThemePreference): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.setAttribute('data-theme', pref);
  root.setAttribute('data-appearance', computeResolvedTheme(pref));
}

// Apply immediately on module load to avoid initial flash
if (typeof document !== 'undefined') {
  applyThemeToDocument(readInitialTheme());
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [theme, setThemeState] = useState<ThemePreference>(readInitialTheme);
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>(() =>
    computeResolvedTheme(readInitialTheme()),
  );

  useEffect(() => {
    applyThemeToDocument(theme);
    setResolvedTheme(computeResolvedTheme(theme));
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage write errors
    }

    if (theme !== 'auto' || typeof window === 'undefined' || !window.matchMedia) {
      return;
    }

    const mql = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = (): void => {
      applyThemeToDocument(theme);
      setResolvedTheme(mql.matches ? 'light' : 'dark');
    };
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [theme]);

  const setTheme = useCallback((next: ThemePreference) => {
    setThemeState(next);
  }, []);

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => {
      const current = computeResolvedTheme(prev);
      return current === 'dark' ? 'light' : 'dark';
    });
  }, []);

  const value = useMemo<ThemeContextValue>(
    () => ({ theme, resolvedTheme, setTheme, toggleTheme }),
    [theme, resolvedTheme, setTheme, toggleTheme],
  );

  return React.createElement(ThemeContext.Provider, { value }, children);
};

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  const [fallbackTheme, setFallbackTheme] = useState<ThemePreference>(readInitialTheme);

  const setThemeFallback = useCallback((next: ThemePreference) => {
    setFallbackTheme(next);
    applyThemeToDocument(next);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Ignore
    }
  }, []);

  const toggleFallback = useCallback(() => {
    setFallbackTheme((prev) => {
      const next: ThemePreference = computeResolvedTheme(prev) === 'dark' ? 'light' : 'dark';
      applyThemeToDocument(next);
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // Ignore
      }
      return next;
    });
  }, []);

  if (ctx) {
    return ctx;
  }

  return {
    theme: fallbackTheme,
    resolvedTheme: computeResolvedTheme(fallbackTheme),
    setTheme: setThemeFallback,
    toggleTheme: toggleFallback,
  };
}
