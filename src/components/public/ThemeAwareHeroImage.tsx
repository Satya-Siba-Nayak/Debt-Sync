'use client';

import React, { useSyncExternalStore } from 'react';

function subscribeToTheme(callback: () => void) {
  if (typeof document === 'undefined') return () => {};
  const observer = new MutationObserver(callback);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
  return () => observer.disconnect();
}

function getThemeSnapshot() {
  if (typeof document === 'undefined') return true;
  return document.documentElement.classList.contains('dark');
}

function getThemeServerSnapshot() {
  return true;
}

export function ThemeAwareHeroImage() {
  const isThemeDark = useSyncExternalStore(
    subscribeToTheme,
    getThemeSnapshot,
    getThemeServerSnapshot
  );

  return (
    <img
      src={isThemeDark ? '/screenshots/dashboard-desktop.png' : '/screenshots/dashboard-light.png'}
      alt="DebtSync Portfolio Dashboard showing active peer loans, net position, and live interest ticker"
      className="w-full h-auto object-cover"
      loading="eager"
    />
  );
}
