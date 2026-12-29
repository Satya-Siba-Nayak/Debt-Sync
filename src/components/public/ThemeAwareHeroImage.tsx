import React from 'react';

export function ThemeAwareHeroImage() {
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/screenshots/dashboard-desktop.png"
        alt="DebtSync dashboard showing active shared loans, net balance, and live interest tracker"
        width={1901}
        height={1063}
        fetchPriority="high"
        loading="eager"
        className="w-full h-auto aspect-[1901/1063] object-cover hidden dark:block"
      />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/screenshots/dashboard-light.png"
        alt="DebtSync dashboard showing active shared loans, net balance, and live interest tracker"
        width={1901}
        height={1063}
        fetchPriority="high"
        loading="eager"
        className="w-full h-auto aspect-[1901/1063] object-cover block dark:hidden"
      />
    </>
  );
}
