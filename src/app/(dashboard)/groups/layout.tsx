import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Groups & Projects',
  description:
    'Manage collaborative group ledgers, majority consensus expense approvals, receipt proofs, and simplified minimum-transfer settlements.',
  alternates: {
    canonical: 'https://debt-sync.satya-nayak.dev/groups',
  },
  robots: {
    index: false,
    follow: false,
    googleBot: {
      index: false,
      follow: false,
    },
  },
  openGraph: {
    title: 'DebtSync — Groups & Projects',
    description:
      'Manage collaborative group ledgers, majority consensus expense approvals, receipt proofs, and simplified minimum-transfer settlements.',
    url: 'https://debt-sync.satya-nayak.dev/groups',
    images: [
      {
        url: '/screenshots/groups-desktop.png',
        width: 2880,
        height: 1800,
        alt: 'DebtSync Consensus Groups & Projects',
      },
    ],
  },
};

export default function GroupsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
