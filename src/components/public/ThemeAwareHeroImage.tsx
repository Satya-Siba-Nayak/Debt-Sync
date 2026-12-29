'use client';

import React, { useEffect, useState } from 'react';

export function ThemeAwareHeroImage() {
  const [isDark, setIsDark] = useState<boolean | null>(null);

  useEffect(() => {
    const syncTheme = () => {
      setIsDark(document.documentElement.classList.contains('dark'));
    };
    syncTheme();

    const observer = new MutationObserver(syncTheme);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme'],
    });
    return () => observer.disconnect();
  }, []);

  // Defer image src until client theme is known so Light Mode never double-downloads the Dark image
  if (isDark === null) {
    return (
      <div
        className="w-full aspect-[1901/1063] bg-[var(--surface-container-low)] animate-pulse"
        aria-label="Loading DebtSync dashboard preview"
      />
    );
  }

  return (
    /* eslint-disable-next-line @next/next/no-img-element */
    <img
      src={isDark ? '/screenshots/dashboard-desktop.png' : '/screenshots/dashboard-light.png'}
      alt="DebtSync dashboard showing active shared loans, net balance, and live interest tracker"
      width={1901}
      height={1063}
      fetchPriority="high"
      className="w-full h-auto aspect-[1901/1063] object-cover block"
      loading="eager"
    />
  );
}
