import React from 'react';
import { PublicNav } from '@/components/layout/PublicNav';
import { PublicFooter } from '@/components/layout/PublicFooter';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Terms of Service',
  description: 'DebtSync terms of service, record-keeping disclaimers, acceptable use guidelines, and open-source licensing.',
  alternates: {
    canonical: 'https://debt-sync.satya-nayak.dev/terms',
  },
};

export default function TermsOfServicePage() {
  const lastUpdated = 'January 2, 2027';

  return (
    <div className="min-h-screen bg-[var(--surface)] text-[var(--on-surface)] flex flex-col selection:bg-[var(--primary)] selection:text-[var(--on-primary)] transition-colors">
      <PublicNav currentPath="/terms" />

      <main className="flex-1 max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-12 md:py-16">
        <div className="border-b border-[var(--outline-variant)]/30 pb-8 mb-10">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-[var(--primary)]/12 text-[var(--primary)] border border-[var(--primary)]/30 mb-4">
            <span className="material-symbols-outlined text-[15px]">contract</span>
            <span>Terms &amp; User Agreement</span>
          </div>
          <h1 className="font-heading text-3xl sm:text-4xl md:text-5xl font-extrabold text-[var(--on-surface)] tracking-tight">
            Terms of Service
          </h1>
          <p className="mt-3 text-sm text-[var(--on-surface-variant)]">
            Effective Date: {lastUpdated} &bull; Applicable to DebtSync (debt-sync.satya-nayak.dev)
          </p>
        </div>

        <div className="space-y-10 text-sm sm:text-base text-[var(--on-surface-variant)] leading-relaxed">
          <section className="space-y-3">
            <h2 className="font-heading text-lg sm:text-xl font-bold text-[var(--on-surface)]">
              1. Acceptance of Terms
            </h2>
            <p>
              By accessing or using DebtSync (&quot;the Service&quot;), hosted at{' '}
              <a href="https://debt-sync.satya-nayak.dev" className="text-[var(--primary)] underline">
                https://debt-sync.satya-nayak.dev
              </a>, you agree to these Terms of Service. If you do not agree, please do not use the Service.
            </p>
          </section>

          <section id="disclaimer" className="scroll-mt-20 space-y-3 p-5 sm:p-6 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-[var(--on-surface)]">
            <div className="flex items-center gap-2 text-amber-700 dark:text-amber-400 font-bold">
              <span className="material-symbols-outlined text-[20px]">warning</span>
              <h2 className="font-heading text-base sm:text-lg">
                2. Informational Record-Keeping Disclaimer
              </h2>
            </div>
            <p className="text-sm leading-relaxed">
              <strong>DebtSync is an informational ledger, expense splitter, and mathematical calculation tool.</strong> DebtSync is <strong>NOT</strong> a bank, NBFC, money transmitter, lender, escrow service, credit bureau, or payment gateway.
            </p>
            <ul className="list-disc pl-5 space-y-1.5 text-sm leading-relaxed">
              <li>DebtSync does <strong>not</strong> hold, transmit, deposit, or disburse real funds.</li>
              <li>DebtSync does <strong>not</strong> originate loans or broker credit.</li>
              <li>All real-world payments (UPI, cash, bank transfer, etc.) happen directly between the people involved.</li>
              <li>DebtSync has no authority to enforce repayments or adjudicate disputes.</li>
            </ul>
          </section>

          <section className="space-y-3">
            <h2 className="font-heading text-lg sm:text-xl font-bold text-[var(--on-surface)]">
              3. User Accounts &amp; Eligibility
            </h2>
            <p>
              To create an account, you must provide a valid email address. Providing a phone number is optional. You are responsible for keeping your account credentials secure and for activity under your account.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="font-heading text-lg sm:text-xl font-bold text-[var(--on-surface)]">
              4. Shared Agreements, Private Contacts &amp; Mutual Confirmation
            </h2>
            <ul className="list-disc pl-5 space-y-2">
              <li>Proposed agreements remain <strong>Pending</strong> until the counterparty reviews and confirms the terms.</li>
              <li><strong>Counterparty Edit Suggestions:</strong> Receivers may propose edits to a pending agreement (amount, currency, due date, interest terms, or notes); proposed changes require approval by the agreement creator before updating the pending record.</li>
              <li><strong>Collaborative Groups &amp; Consensus Approvals:</strong> Group expenses require strictly &gt;50% teammate majority approval (at least 2 teammates in groups of 3+) before entering the group settlement equalizer. Expenses that can no longer reach majority are automatically rejected, and verified settlements require receiver confirmation.</li>
              <li>Contacts remain private through <code className="font-mono text-xs bg-[var(--surface-container-high)] px-1.5 py-0.5 rounded">exact_match</code> and <code className="font-mono text-xs bg-[var(--surface-container-high)] px-1.5 py-0.5 rounded">invite_only</code> discovery controls, private per-owner placeholder contacts, and revocable invite tokens.</li>
              <li>The creator of a pending agreement may edit or cancel it before acceptance.</li>
              <li>Logged repayments require lender verification. Contested receipts are marked <strong>Disputed</strong> to keep mutual records accurate.</li>
            </ul>
          </section>

          <section className="space-y-3">
            <h2 className="font-heading text-lg sm:text-xl font-bold text-[var(--on-surface)]">
              5. Interest Calculation Disclaimer
            </h2>
            <p>
              DebtSync provides calculations for 0%, Simple APR, and Compound APR (with <strong>Daily, Weekly, Monthly, or Yearly</strong> compounding frequencies). These calculations are provided strictly as mathematical estimates for convenience.
            </p>
            <p>
              Users are solely responsible for ensuring any personal loan terms, interest rates, or repayment schedules comply with applicable local, state, and national laws.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="font-heading text-lg sm:text-xl font-bold text-[var(--on-surface)]">
              6. Acceptable Use Policy
            </h2>
            <ul className="list-disc pl-5 space-y-2">
              <li>Do not abuse notification tools (email, push, or messaging) to spam or harass anyone.</li>
              <li>Do not fabricate agreements, impersonate others, or misuse the platform for fraud or unlawful activity.</li>
              <li>Do not attempt to bypass rate limits, Row-Level Security (RLS), or authentication controls.</li>
            </ul>
          </section>

          <section className="space-y-3">
            <h2 className="font-heading text-lg sm:text-xl font-bold text-[var(--on-surface)]">
              7. Dual Link Sharing Terms
            </h2>
            <ul className="list-disc pl-5 space-y-2">
              <li>
                <strong className="text-[var(--on-surface)]">Participants-Only Links:</strong> Restricted to verified members on the transaction.
              </li>
              <li>
                <strong className="text-[var(--on-surface)]">Global Public Links:</strong> Viewable by anyone with the token. Emails are masked and private notes hidden, and either participant can revoke the link at any time.
              </li>
            </ul>
          </section>

          <section className="space-y-3">
            <h2 className="font-heading text-lg sm:text-xl font-bold text-[var(--on-surface)]">
              8. Open Source License (MIT)
            </h2>
            <p>
              The DebtSync source code is licensed under the{' '}
              <a
                href="https://github.com/Satya-Siba-Nayak/Debt-Sync/blob/main/LICENSE"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[var(--primary)] underline font-semibold"
              >
                MIT License
              </a>.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="font-heading text-lg sm:text-xl font-bold text-[var(--on-surface)]">
              9. Disclaimer of Warranties &amp; Limitation of Liability
            </h2>
            <p>
              THE SERVICE IS PROVIDED &quot;AS IS&quot; AND &quot;AS AVAILABLE&quot; WITHOUT WARRANTIES OF ANY KIND, EXPRESS OR IMPLIED. TO THE MAXIMUM EXTENT PERMITTED BY LAW, DEBTSYNC AND ITS MAINTAINERS DISCLAIM ALL WARRANTIES INCLUDING MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, AND NON-INFRINGEMENT.
            </p>
            <p>
              IN NO EVENT SHALL DEBTSYNC OR ITS MAINTAINERS BE LIABLE FOR ANY INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL, OR PUNITIVE DAMAGES ARISING FROM YOUR USE OF THE SERVICE.
            </p>
          </section>

          <section id="termination" className="scroll-mt-20 space-y-3">
            <h2 className="font-heading text-lg sm:text-xl font-bold text-[var(--on-surface)]">
              10. Termination &amp; Self-Service Deletion
            </h2>
            <p>
              You may permanently delete your account instantly anytime inside <strong className="text-[var(--on-surface)]">Settings &rarr; Account</strong> once your open balances are zero, or email{' '}
              <a href="mailto:support@satya-nayak.dev" className="text-[var(--primary)] underline font-semibold">
                support@satya-nayak.dev
              </a>{' '}
              as a fallback. We reserve the right to suspend or terminate accounts that violate these Terms.
            </p>
          </section>

          <section className="space-y-3 border-t border-[var(--outline-variant)]/30 pt-6">
            <h2 className="font-heading text-lg sm:text-xl font-bold text-[var(--on-surface)]">
              11. Contact
            </h2>
            <div className="p-4 rounded-xl bg-[var(--surface-container)] border border-[var(--outline-variant)]/30 space-y-1.5 text-sm">
              <p>
                <strong className="text-[var(--on-surface)]">Support:</strong>{' '}
                <a href="mailto:support@satya-nayak.dev" className="text-[var(--primary)] underline">
                  support@satya-nayak.dev
                </a>
              </p>
              <p>
                <strong className="text-[var(--on-surface)]">Maintainers:</strong> Satya Siba Nayak &amp; Sneha Jaiswal
              </p>
            </div>
          </section>
        </div>
      </main>

      <PublicFooter />
    </div>
  );
}
