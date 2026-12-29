import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Shared Transaction Receipt',
  description: 'Read-only shared transaction receipt and agreement verification summary on DebtSync.',
  robots: {
    index: false,
    follow: false,
  },
  alternates: {
    canonical: 'https://debt-sync.satya-nayak.dev/share',
  },
  openGraph: {
    title: 'DebtSync — Shared Transaction Receipt',
    description: 'Read-only shared transaction receipt and agreement verification summary on DebtSync.',
    url: 'https://debt-sync.satya-nayak.dev/share',
    images: [
      {
        url: '/screenshots/dashboard-desktop.png',
        width: 1200,
        height: 630,
        alt: 'DebtSync Shared Transaction Receipt',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'DebtSync — Shared Transaction Receipt',
    description: 'Read-only shared transaction receipt and agreement verification summary on DebtSync.',
    images: ['/screenshots/dashboard-desktop.png'],
  },
};

export default function ShareLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
