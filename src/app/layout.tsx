import type { Metadata, Viewport } from "next";
import "./globals.css";
import { ThemeInitializer } from "@/components/ui/ThemeInitializer";
import { ToastProvider } from "@/components/ui/ToastProvider";

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f8f9ff" },
    { media: "(prefers-color-scheme: dark)", color: "#0d1117" },
  ],
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
  userScalable: true,
  viewportFit: "cover",
};

export const metadata: Metadata = {
  metadataBase: new URL('https://debt-sync.satya-nayak.dev'),
  title: {
    default: 'DebtSync | Free Shared Debt & Personal Loan Tracker',
    template: '%s • DebtSync',
  },
  description: 'Free, open-source shared expense splitter, consensus group ledger with receipt proofs, and personal loan tracker. Mutual confirmation, edit suggestions, optional APR, and privacy-first contacts.',
  applicationName: 'DebtSync',
  authors: [{ name: 'Satya Nayak', url: 'https://debt-sync.satya-nayak.dev' }],
  keywords: [
    'DebtSync',
    'shared debt tracker',
    'personal loan tracker',
    'peer-to-peer ledger',
    'IOU tracker',
    'consensus groups',
    'group expense tracker',
    'counterparty edit suggestions',
    'private contacts',
    'UPI QR settlement',
    'multi-currency expense splitter',
    'network trust score',
    'interest calculator',
    'split bills',
    'shared expenses',
    'repayment tracking',
    'open source finance',
  ],
  creator: 'Satya Nayak',
  publisher: 'DebtSync',
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      'max-video-preview': -1,
      'max-image-preview': 'large',
      'max-snippet': -1,
    },
  },
  openGraph: {
    type: 'website',
    locale: 'en_US',
    url: 'https://debt-sync.satya-nayak.dev',
    siteName: 'DebtSync',
    title: 'DebtSync | Free Shared Debt & Personal Loan Tracker',
    description: 'Free, open-source shared expense splitter, consensus group ledger with receipts, and personal loan tracker with mutual confirmation, edit suggestions, and optional APR.',
    images: [
      {
        url: '/screenshots/dashboard-desktop.png',
        width: 2880,
        height: 1800,
        type: 'image/png',
        alt: 'DebtSync — Shared Debt, Consensus Groups & Personal Loan Tracker Dashboard',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'DebtSync | Free Shared Debt & Personal Loan Tracker',
    description: 'Free, open-source shared expense splitter, consensus group ledger with receipts, and personal loan tracker with mutual confirmation, edit suggestions, and optional APR.',
    images: ['/screenshots/dashboard-desktop.png'],
  },
  manifest: '/manifest.json',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'DebtSync',
  },
  icons: {
    icon: [
      { url: '/favicon.svg', type: 'image/svg+xml' },
      { url: '/favicon.png', sizes: '32x32', type: 'image/png' },
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
    ],
    apple: [
      { url: '/icons/apple-touch-icon.png', sizes: '180x180', type: 'image/png' },
    ],
  },
};

const jsonLd = {
  '@context': 'https://schema.org',
  '@type': ['WebApplication', 'SoftwareApplication'],
  name: 'DebtSync',
  url: 'https://debt-sync.satya-nayak.dev',
  description: 'Free, open-source shared expense splitter, collaborative consensus group ledger, and personal loan tracker with mutual agreement confirmation, counterparty edit suggestions, privacy-first contacts, and optional simple or compound APR.',
  applicationCategory: 'FinanceApplication',
  operatingSystem: 'All',
  isAccessibleForFree: true,
  license: 'https://github.com/Satya-Siba-Nayak/Debt-Sync/blob/main/LICENSE',
  codeRepository: 'https://github.com/Satya-Siba-Nayak/Debt-Sync',
  offers: {
    '@type': 'Offer',
    price: '0',
    priceCurrency: 'USD',
  },
  featureList: [
    'Collaborative Groups & Projects with >50% majority teammate consensus',
    'Compressed receipt photo proofs (up to 4 photos, 5 MB limit) with RLS storage',
    'Automatic minimum-transfer Who Pays Whom settlement equalizer',
    'Counterparty Edit Suggestions on pending loans and split bills with live diff preview',
    'Mutual two-sided confirmation for loans, bill splits, and repayments',
    'Optional 0%, Simple, and Compound APR (daily, weekly, monthly, yearly)',
    'Multi-currency support across 9 currencies (INR, USD, EUR, GBP, JPY, CAD, AUD, SGD, AED)',
    'Privacy-first invite-only contacts with exact_match and invite_only lookup',
    'Server-calibrated Network Trust Score (300–850 from 650 baseline)',
    'UPI QR settlement, Balance Privacy Blur, and Dual Cryptographic Share Links',
    'Installable PWA with native mobile bottom sheets, haptics, and weekly-capped reminders',
    'CSV export and instant self-service account deletion',
  ],
  screenshot: [
    'https://debt-sync.satya-nayak.dev/screenshots/dashboard-desktop.png',
    'https://debt-sync.satya-nayak.dev/screenshots/groups-desktop.png',
    'https://debt-sync.satya-nayak.dev/screenshots/directory-desktop.png',
    'https://debt-sync.satya-nayak.dev/screenshots/debt-detail-upscroll-desktop.png',
  ],
  author: {
    '@type': 'Person',
    name: 'Satya Nayak',
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="en"
      className="w-full max-w-full overflow-x-hidden"
      suppressHydrationWarning
    >
      <head>
        <link rel="preload" as="font" type="font/woff2" href="/fonts/hanken-grotesk-latin.woff2" crossOrigin="anonymous" />
        <link rel="preload" as="font" type="font/woff2" href="/fonts/material-symbols-subset.woff2" crossOrigin="anonymous" />
        <link rel="alternate" type="text/plain" title="LLMs.txt" href="/llms.txt" />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
        />
        <meta name="mobile-web-app-capable" content="yes" />
        <script
          dangerouslySetInnerHTML={{
            __html: `
              (function() {
                try {
                  var theme = null;
                  try {
                    theme = localStorage.getItem('debtsync_theme_v2') || localStorage.getItem('debtsync_theme');
                  } catch (e) {}

                  if (!theme) {
                    try {
                      var cookies = document.cookie.split(';');
                      for (var i = 0; i < cookies.length; i++) {
                        var c = cookies[i].trim();
                        if (c.indexOf('debtsync_theme_v2=') === 0) {
                          theme = decodeURIComponent(c.substring(18));
                          break;
                        } else if (c.indexOf('debtsync_theme=') === 0 && !theme) {
                          theme = decodeURIComponent(c.substring(15));
                        }
                      }
                    } catch (e) {}
                  }

                  var isDark = false;
                  if (theme === 'dark') {
                    isDark = true;
                  } else if (theme === 'light') {
                    isDark = false;
                  } else {
                    try {
                      isDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
                    } catch (e) {
                      isDark = false;
                    }
                  }

                  var root = document.documentElement;
                  if (isDark) {
                    root.classList.add('dark');
                    root.setAttribute('data-theme', 'dark');
                    root.style.colorScheme = 'dark';
                  } else {
                    root.classList.remove('dark');
                    root.setAttribute('data-theme', 'light');
                    root.style.colorScheme = 'light';
                  }

                  try {
                    var themeColor = isDark ? '#0d1117' : '#f8f9ff';
                    var metaTags = document.querySelectorAll('meta[name="theme-color"]');
                    for (var m = 0; m < metaTags.length; m++) {
                      metaTags[m].setAttribute('content', themeColor);
                    }
                  } catch (e) {}

                  if (window.MutationObserver) {
                    var observer = new MutationObserver(function() {
                      if (isDark) {
                        if (!root.classList.contains('dark')) root.classList.add('dark');
                        if (root.getAttribute('data-theme') !== 'dark') root.setAttribute('data-theme', 'dark');
                      } else {
                        if (root.classList.contains('dark')) root.classList.remove('dark');
                        if (root.getAttribute('data-theme') !== 'light') root.setAttribute('data-theme', 'light');
                      }
                    });
                    observer.observe(root, { attributes: true, attributeFilter: ['class', 'data-theme'] });
                    window.__debtsync_theme_observer = observer;
                    setTimeout(function() {
                      observer.disconnect();
                      if (window.__debtsync_theme_observer === observer) {
                        window.__debtsync_theme_observer = null;
                      }
                    }, 3500);
                  }
                } catch (_) {}

                if ('serviceWorker' in navigator) {
                  if (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
                    navigator.serviceWorker.getRegistrations().then(function(regs) {
                      for (var i = 0; i < regs.length; i++) regs[i].unregister();
                    });
                  } else {
                    window.addEventListener('load', function() {
                      navigator.serviceWorker.register('/sw.js').then(
                        function() {},
                        function() {}
                      );
                    });
                  }
                }
              })();
            `,
          }}
        />
      </head>
      <body className="min-h-[100dvh] bg-[var(--surface)] text-[var(--on-surface)] antialiased w-full max-w-full overflow-x-hidden font-sans">
        <ThemeInitializer />
        <ToastProvider>
          {children}
        </ToastProvider>
      </body>
    </html>
  );
}
