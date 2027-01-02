'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { applyTheme, getStoredTheme, Theme } from '@/lib/utils/theme';

interface ThemeToggleProps {
  compact?: boolean;
}

const emptySubscribe = () => () => {};

function subscribeTheme(callback: () => void) {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener('debtsync:theme_change', callback);
  window.addEventListener('storage', callback);
  return () => {
    window.removeEventListener('debtsync:theme_change', callback);
    window.removeEventListener('storage', callback);
  };
}

function subscribeSystemDark(callback: () => void) {
  if (typeof window === 'undefined') return () => {};
  const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
  mediaQuery.addEventListener('change', callback);
  return () => mediaQuery.removeEventListener('change', callback);
}

function getSystemDarkSnapshot(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function ThemeToggle({ compact = false }: ThemeToggleProps) {
  const currentTheme = useSyncExternalStore<Theme>(
    subscribeTheme,
    getStoredTheme,
    () => 'system'
  );
  const isSystemDark = useSyncExternalStore(
    subscribeSystemDark,
    getSystemDarkSnapshot,
    () => false
  );
  const hydrated = useSyncExternalStore(emptySubscribe, () => true, () => false);

  useEffect(() => {
    applyTheme(currentTheme);

    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleMediaChange = () => {
      if (getStoredTheme() === 'system') {
        applyTheme('system');
      }
    };

    mediaQuery.addEventListener('change', handleMediaChange);
    return () => {
      mediaQuery.removeEventListener('change', handleMediaChange);
    };
  }, [currentTheme]);

  const handleToggle = (theme: Theme) => {
    applyTheme(theme);
  };

  const effectiveIsDark = currentTheme === 'dark' || (currentTheme === 'system' && isSystemDark);

  if (compact) {
    return (
      <button
        type="button"
        onClick={() => handleToggle(effectiveIsDark ? 'light' : 'dark')}
        className="w-11 h-11 rounded-xl flex items-center justify-center text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] hover:bg-[var(--surface-container)] transition-colors cursor-pointer shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)]/40 active:scale-90"
        title={effectiveIsDark ? 'Switch to light mode' : 'Switch to dark mode'}
        aria-label={effectiveIsDark ? 'Switch to light mode' : 'Switch to dark mode'}
        aria-pressed={hydrated ? effectiveIsDark : undefined}
      >
        <span className="material-symbols-outlined text-[20px]">
          {hydrated ? (effectiveIsDark ? 'light_mode' : 'dark_mode') : 'contrast'}
        </span>
      </button>
    );
  }

  return (
    <div
      role="radiogroup"
      aria-label="Color theme"
      className="flex items-center bg-[var(--surface-container-high)] p-0.5 rounded-lg border border-[var(--outline-variant)]/30 text-xs"
    >
      <button
        type="button"
        role="radio"
        aria-checked={hydrated && currentTheme === 'light'}
        aria-label="Light mode"
        onClick={() => handleToggle('light')}
        className={`h-7 px-2 rounded-md flex items-center justify-center transition-all cursor-pointer ${
          hydrated && currentTheme === 'light'
            ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] font-bold shadow-sm'
            : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
        }`}
        title="Light Mode"
      >
        <span className="material-symbols-outlined text-[15px]">light_mode</span>
      </button>

      <button
        type="button"
        role="radio"
        aria-checked={hydrated && currentTheme === 'dark'}
        aria-label="Dark mode"
        onClick={() => handleToggle('dark')}
        className={`h-7 px-2 rounded-md flex items-center justify-center transition-all cursor-pointer ${
          hydrated && currentTheme === 'dark'
            ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] font-bold shadow-sm'
            : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
        }`}
        title="Dark Mode"
      >
        <span className="material-symbols-outlined text-[15px]">dark_mode</span>
      </button>

      <button
        type="button"
        role="radio"
        aria-checked={hydrated && currentTheme === 'system'}
        aria-label="System default theme"
        onClick={() => handleToggle('system')}
        className={`h-7 px-2 rounded-md flex items-center justify-center transition-all cursor-pointer ${
          hydrated && currentTheme === 'system'
            ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] font-bold shadow-sm'
            : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
        }`}
        title="System Default"
      >
        <span className="material-symbols-outlined text-[15px]">settings_brightness</span>
      </button>
    </div>
  );
}
