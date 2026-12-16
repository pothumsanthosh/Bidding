import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { MotionConfig } from 'framer-motion';
import type { PlatformSettings } from '@auction-hub/shared';

interface ThemeContextValue {
  theme: 'dark' | 'light';
  toggleTheme: () => void;
  setTheme: (theme: 'dark' | 'light') => void;
  reducedMotion: boolean;
  setReducedMotion: (value: boolean) => void;
  branding: PlatformSettings;
  setBranding: React.Dispatch<React.SetStateAction<PlatformSettings>>;
}

const DEFAULT_BRANDING: PlatformSettings = {
  id: 'default',
  platformName: 'AUCTION HUB',
  tagline: 'CREATE. COMPETE. CONQUER.',
  logoUrl: null,
  primaryAccent: '#43D9C5',
  allowPublicSignup: true,
  updatedAt: new Date().toISOString(),
};

const ThemeContext = createContext<ThemeContextValue | null>(null);

function safeStorageGet(key: string): string | null {
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.getItem === 'function') {
      return window.localStorage.getItem(key);
    }
  } catch {
    // ignore storage errors in restricted environments
  }
  return null;
}

function safeStorageSet(key: string, value: string): void {
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.setItem === 'function') {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // ignore storage errors
  }
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<'dark' | 'light'>(() => {
    const saved = safeStorageGet('ah_theme');
    return saved === 'light' ? 'light' : 'dark';
  });

  const [reducedMotion, setReducedMotionState] = useState<boolean>(() => {
    const saved = safeStorageGet('ah_reduced_motion');
    if (saved !== null) return saved === 'true';
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }
    return false;
  });

  const [branding, setBranding] = useState<PlatformSettings>(DEFAULT_BRANDING);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    safeStorageSet('ah_theme', theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.setAttribute('data-reduced-motion', String(reducedMotion));
    safeStorageSet('ah_reduced_motion', String(reducedMotion));
  }, [reducedMotion]);

  useEffect(() => {
    if (branding.primaryAccent) {
      document.documentElement.style.setProperty('--accent-primary', branding.primaryAccent);
    }
  }, [branding.primaryAccent]);

  const setTheme = useCallback((next: 'dark' | 'light') => setThemeState(next), []);
  const toggleTheme = useCallback(
    () => setThemeState((prev) => (prev === 'dark' ? 'light' : 'dark')),
    [],
  );
  const setReducedMotion = useCallback((value: boolean) => setReducedMotionState(value), []);

  const value = useMemo(
    () => ({
      theme,
      toggleTheme,
      setTheme,
      reducedMotion,
      setReducedMotion,
      branding,
      setBranding,
    }),
    [theme, toggleTheme, setTheme, reducedMotion, setReducedMotion, branding],
  );

  return (
    <ThemeContext.Provider value={value}>
      <MotionConfig reducedMotion={reducedMotion ? 'always' : 'user'}>{children}</MotionConfig>
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used within ThemeProvider');
  return ctx;
}
