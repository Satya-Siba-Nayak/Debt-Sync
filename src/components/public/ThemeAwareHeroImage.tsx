import React from 'react';

export function ThemeAwareHeroImage() {
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/screenshots/dashboard-desktop.png"
        alt="DebtSync dashboard showing active shared loans, net balance, live interest tracker, and groups strip"
        width={2880}
        height={1800}
        fetchPriority="high"
        loading="eager"
        className="w-full h-auto aspect-[16/10] object-cover hidden dark:block"
      />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/screenshots/dashboard-light.png"
        alt="DebtSync light theme dashboard showing active shared loans, net balance, live interest tracker, and groups strip"
        width={2880}
        height={1800}
        fetchPriority="high"
        loading="eager"
        className="w-full h-auto aspect-[16/10] object-cover block dark:hidden"
      />
    </>
  );
}
