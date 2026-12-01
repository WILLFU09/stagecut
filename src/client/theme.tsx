import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { runViewTransition } from './motion';

export type ThemePreference = 'dark' | 'light' | 'auto';
export type ResolvedTheme = 'dark' | 'light';
export type AccentPreset = 'blue' | 'rose' | 'teal' | 'amber' | 'iris';

export interface AccentPresetOption {
  id: AccentPreset;
  labelZh: string;
  labelEn: string;
  swatch: string;
}

export const ACCENT_PRESETS: readonly AccentPresetOption[] = [
  { id: 'blue', labelZh: '晴空蓝', labelEn: 'Studio Blue', swatch: '#006ce0' },
  { id: 'rose', labelZh: '绯红', labelEn: 'Crimson Rose', swatch: '#e11d48' },
  { id: 'teal', labelZh: '松石青', labelEn: 'Mineral Teal', swatch: '#0d8276' },
  { id: 'amber', labelZh: '琥珀金', labelEn: 'Cinema Amber', swatch: '#b45309' },
  { id: 'iris', labelZh: '鸢尾紫', labelEn: 'Iris Violet', swatch: '#6338c9' },
] as const;

export interface ThemeContextValue {
  theme: ThemePreference;
  resolvedTheme: ResolvedTheme;
  accent: AccentPreset;
  setTheme: (next: ThemePreference) => void;
  toggleTheme: () => void;
  setAccent: (next: AccentPreset) => void;
}

const THEME_STORAGE_KEY = 'stagecut_theme';
const ACCENT_STORAGE_KEY = 'stagecut_accent';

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
  // Apple Porcelain UI defaults to warm porcelain light canvas
  return 'light';
}

function readInitialAccent(): AccentPreset {
  if (typeof window !== 'undefined') {
    try {
      const saved = window.localStorage.getItem(ACCENT_STORAGE_KEY);
      if (
        saved === 'blue' ||
        saved === 'rose' ||
        saved === 'teal' ||
        saved === 'amber' ||
        saved === 'iris'
      ) {
        return saved;
      }
    } catch {
      // Ignore storage access errors
    }
  }
  return 'blue';
}

function computeResolvedTheme(pref: ThemePreference): ResolvedTheme {
  if (pref === 'light' || pref === 'dark') {
    return pref;
  }
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

function applyThemeToDocument(pref: ThemePreference): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.setAttribute('data-theme', pref);
  root.setAttribute('data-appearance', computeResolvedTheme(pref));
}

function applyAccentToDocument(accent: AccentPreset): void {
  if (typeof document === 'undefined') return;
  document.documentElement.setAttribute('data-accent', accent);
}

// Apply immediately on module load to avoid initial flash
if (typeof document !== 'undefined') {
  applyThemeToDocument(readInitialTheme());
  applyAccentToDocument(readInitialAccent());
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [theme, setThemeState] = useState<ThemePreference>(readInitialTheme);
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>(() =>
    computeResolvedTheme(readInitialTheme()),
  );
  const [accent, setAccentState] = useState<AccentPreset>(readInitialAccent);
  const themeRef = useRef<ThemePreference>(theme);
  themeRef.current = theme;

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

    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (): void => {
      applyThemeToDocument(theme);
      setResolvedTheme(mql.matches ? 'dark' : 'light');
    };
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [theme]);

  useEffect(() => {
    applyAccentToDocument(accent);
    try {
      window.localStorage.setItem(ACCENT_STORAGE_KEY, accent);
    } catch {
      // Ignore storage write errors
    }
  }, [accent]);

  const setTheme = useCallback((next: ThemePreference) => {
    themeRef.current = next;
    runViewTransition('theme', () => {
      applyThemeToDocument(next);
      setThemeState(next);
      setResolvedTheme(computeResolvedTheme(next));
    });
  }, []);

  const toggleTheme = useCallback(() => {
    const next: ThemePreference = computeResolvedTheme(themeRef.current) === 'dark' ? 'light' : 'dark';
    themeRef.current = next;
    runViewTransition('theme', () => {
      applyThemeToDocument(next);
      setThemeState(next);
      setResolvedTheme(next);
    });
  }, []);

  const setAccent = useCallback((next: AccentPreset) => {
    applyAccentToDocument(next);
    setAccentState(next);
  }, []);

  const value = useMemo<ThemeContextValue>(
    () => ({ theme, resolvedTheme, accent, setTheme, toggleTheme, setAccent }),
    [theme, resolvedTheme, accent, setTheme, toggleTheme, setAccent],
  );

  return React.createElement(ThemeContext.Provider, { value }, children);
};

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  const [fallbackTheme, setFallbackTheme] = useState<ThemePreference>(readInitialTheme);
  const [fallbackAccent, setFallbackAccent] = useState<AccentPreset>(readInitialAccent);

  const setThemeFallback = useCallback((next: ThemePreference) => {
    runViewTransition('theme', () => {
      setFallbackTheme(next);
      applyThemeToDocument(next);
    });
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Ignore
    }
  }, []);

  const toggleFallback = useCallback(() => {
    runViewTransition('theme', () => {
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
    });
  }, []);

  const setAccentFallback = useCallback((next: AccentPreset) => {
    setFallbackAccent(next);
    applyAccentToDocument(next);
    try {
      window.localStorage.setItem(ACCENT_STORAGE_KEY, next);
    } catch {
      // Ignore
    }
  }, []);

  if (ctx) {
    return ctx;
  }

  return {
    theme: fallbackTheme,
    resolvedTheme: computeResolvedTheme(fallbackTheme),
    accent: fallbackAccent,
    setTheme: setThemeFallback,
    toggleTheme: toggleFallback,
    setAccent: setAccentFallback,
  };
}
