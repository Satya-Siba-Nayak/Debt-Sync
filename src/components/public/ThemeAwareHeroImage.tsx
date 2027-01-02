import React from 'react';

export function ThemeAwareHeroImage() {
  return (
    <>
      <picture>
        <source
          type="image/webp"
          srcSet="/screenshots/dashboard-desktop-1280.webp 1280w, /screenshots/dashboard-desktop.webp 2880w"
          sizes="(max-width: 1024px) 100vw, 1024px"
        />
        <img
          src="/screenshots/dashboard-desktop.png"
          alt="DebtSync dashboard showing active shared loans, net balance, live interest tracker, and groups strip"
          width={1440}
          height={900}
          loading="lazy"
          fetchPriority="high"
          decoding="async"
          className="w-full h-auto aspect-[16/10] object-cover hidden dark:block"
        />
      </picture>
      <picture>
        <source
          type="image/webp"
          srcSet="/screenshots/dashboard-light-1280.webp 1280w, /screenshots/dashboard-light.webp 2880w"
          sizes="(max-width: 1024px) 100vw, 1024px"
        />
        <img
          src="/screenshots/dashboard-light.png"
          alt="DebtSync light theme dashboard showing active shared loans, net balance, live interest tracker, and groups strip"
          width={1440}
          height={900}
          loading="lazy"
          fetchPriority="high"
          decoding="async"
          className="w-full h-auto aspect-[16/10] object-cover block dark:hidden"
        />
      </picture>
    </>
  );
}
