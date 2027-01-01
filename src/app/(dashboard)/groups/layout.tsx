import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Groups & Projects',
  description:
    'Manage collaborative group ledgers, consensus expense approvals, receipt proofs, and simplified settlements.',
  robots: {
    index: false,
    follow: false,
  },
};

export default function GroupsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
