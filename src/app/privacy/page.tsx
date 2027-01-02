import React from 'react';
import { PublicNav } from '@/components/layout/PublicNav';
import { PublicFooter } from '@/components/layout/PublicFooter';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Privacy Policy',
  description: 'DebtSync privacy policy, data collection practices, sub-processors, India DPDP Act compliance, and user rights.',
  alternates: {
    canonical: 'https://debt-sync.satya-nayak.dev/privacy',
  },
};

export default function PrivacyPolicyPage() {
  const lastUpdated = 'January 2, 2027';

  return (
    <div className="min-h-screen bg-[var(--surface)] text-[var(--on-surface)] flex flex-col selection:bg-[var(--primary)] selection:text-[var(--on-primary)] transition-colors">
      <PublicNav currentPath="/privacy" />

      <main className="flex-1 max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-12 md:py-16">
        <div className="border-b border-[var(--outline-variant)]/30 pb-8 mb-10">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30 mb-4">
            <span className="material-symbols-outlined text-[15px]">shield</span>
            <span>Privacy &amp; Data Protection</span>
          </div>
          <h1 className="font-heading text-3xl sm:text-4xl md:text-5xl font-extrabold text-[var(--on-surface)] tracking-tight">
            Privacy Policy
          </h1>
          <p className="mt-3 text-sm text-[var(--on-surface-variant)]">
            Effective Date: {lastUpdated} &bull; Applicable to DebtSync (debt-sync.satya-nayak.dev)
          </p>
        </div>

        <div className="space-y-10 text-sm sm:text-base text-[var(--on-surface-variant)] leading-relaxed">
          <section className="space-y-3">
            <h2 className="font-heading text-lg sm:text-xl font-bold text-[var(--on-surface)]">
              1. Introduction &amp; Core Philosophy
            </h2>
            <p>
              DebtSync (&quot;we&quot;, &quot;our&quot;, or &quot;the platform&quot;) is an open-source app to split expenses and track personal loans, accessible at{' '}
              <a href="https://debt-sync.satya-nayak.dev" className="text-[var(--primary)] underline">
                https://debt-sync.satya-nayak.dev
              </a>.
            </p>
            <p>
              We believe financial record-keeping should be transparent between agreeing parties and invisible to everyone else. We do not sell your personal data, we do not run third-party advertising trackers, and we minimize data collection strictly to what is required to maintain your shared ledgers and send requested notifications.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="font-heading text-lg sm:text-xl font-bold text-[var(--on-surface)]">
              2. Information We Collect
            </h2>
            <p>When you use DebtSync, we collect the following categories of information:</p>
            <ul className="list-disc pl-5 space-y-2">
              <li>
                <strong className="text-[var(--on-surface)]">Account Credentials &amp; Profile:</strong> Your email address, display name, profile avatar, and (if you choose to provide one) your mobile phone number.
              </li>
              <li>
                <strong className="text-[var(--on-surface)]">Private Contacts &amp; Invite Tokens:</strong> Contacts use privacy-first lookup (<code className="font-mono text-xs bg-[var(--surface-container-high)] px-1.5 py-0.5 rounded">exact_match</code> or <code className="font-mono text-xs bg-[var(--surface-container-high)] px-1.5 py-0.5 rounded">invite_only</code>), private per-owner placeholder records visible only to the creator, and revocable invite tokens so strangers cannot browse or enumerate your profile.
              </li>
              <li>
                <strong className="text-[var(--on-surface)]">Transaction &amp; Ledger Records:</strong> Amounts, currency, optional interest rules (Simple or Compound APR), dates, due dates, settlement status, and two-sided notes between participants. Zero bank login credentials are ever collected.
              </li>
              <li>
                <strong className="text-[var(--on-surface)]">Collaborative Groups, Receipt Photos &amp; Edit Suggestions:</strong> Group expenses, consensus votes, and settlement records are visible strictly to fellow members of that group. Uploaded receipt photos (up to 4 per expense, 5 MB limit) are stored in the member-scoped <code className="font-mono text-xs bg-[var(--surface-container-high)] px-1.5 py-0.5 rounded">group-receipts</code> bucket protected by PostgreSQL Row-Level Security. Pending edit suggestion history is visible only to the participants on that transaction.
              </li>
              <li>
                <strong className="text-[var(--on-surface)]">Repayment Receipts:</strong> Recorded repayment amounts, timestamps, verification status, dispute records, and optional payment method tags (UPI, Cash, Bank Transfer, or reference IDs).
              </li>
              <li>
                <strong className="text-[var(--on-surface)]">Notification &amp; Device Tokens:</strong> Web Push subscription endpoints and notification preferences stored to deliver transaction alerts, payment reminders, and due date notices.
              </li>
              <li>
                <strong className="text-[var(--on-surface)]">Support &amp; Bug Reports:</strong> Messages, optional contact details, diagnostic device metadata, and screenshots you explicitly submit through our contact or in-app feedback forms.
              </li>
            </ul>
          </section>

          <section className="space-y-3">
            <h2 className="font-heading text-lg sm:text-xl font-bold text-[var(--on-surface)]">
              3. Purpose &amp; Legal Basis of Processing
            </h2>
            <ul className="list-disc pl-5 space-y-2">
              <li>Facilitating mutual agreement confirmation and repayment tracking between you and your invited contacts.</li>
              <li>Performing real-time interest accrual calculations according to your selected terms.</li>
              <li>Sending agreement invitations, verification alerts, friendly lender reminders, and due date notices.</li>
              <li>Enforcing security rate limits and protecting accounts against abuse or spam.</li>
            </ul>
          </section>

          <section className="space-y-3 p-5 sm:p-6 rounded-2xl bg-[var(--surface-container)] border border-[var(--outline-variant)]/30">
            <h2 className="font-heading text-lg font-bold text-[var(--on-surface)] flex items-center gap-2">
              <span className="material-symbols-outlined text-[20px] text-[var(--primary)]">share</span>
              <span>4. Dual Sharing Privacy Guarantees</span>
            </h2>
            <p>DebtSync offers two distinct link-sharing options with explicit privacy safeguards:</p>
            <ol className="list-decimal pl-5 space-y-2">
              <li>
                <strong className="text-[var(--on-surface)]">Participants-Only Link:</strong> Restricted strictly to authenticated members of the transaction (lender, borrower, or split group participants).
              </li>
              <li>
                <strong className="text-[var(--on-surface)]">Global Public Link:</strong> Generates a read-only link viewable without an account. Email addresses are masked (e.g. <span className="font-mono text-[var(--primary)]">s***k@domain.com</span>) and private notes are withheld. Either participant can revoke the public link at any time.
              </li>
            </ol>
          </section>

          <section className="space-y-3">
            <h2 className="font-heading text-lg sm:text-xl font-bold text-[var(--on-surface)]">
              5. Service Providers &amp; Sub-Processors
            </h2>
            <p>To operate reliably and securely, we use the following infrastructure sub-processors:</p>
            <ul className="list-disc pl-5 space-y-2">
              <li>
                <strong className="text-[var(--on-surface)]">Supabase Inc.:</strong> Cloud PostgreSQL database, user authentication, Row-Level Security (RLS), Supabase Storage (avatars and member-scoped <code className="font-mono text-xs bg-[var(--surface-container-high)] px-1.5 py-0.5 rounded">group-receipts</code>), Realtime, and Edge Functions.
              </li>
              <li>
                <strong className="text-[var(--on-surface)]">Brevo (formerly Sendinblue):</strong> Primary transactional email delivery for account authentication, invitations, and payment reminders.
              </li>
              <li>
                <strong className="text-[var(--on-surface)]">Resend:</strong> Transactional email delivery fallback and reliability sub-processor for receipts and account notices.
              </li>
              <li>
                <strong className="text-[var(--on-surface)]">Support Webhook Provider (Discord):</strong> Internal routing of user-submitted bug reports, feedback attachments, and contact form inquiries directly to the DebtSync maintainer team for triage and support replies.
              </li>
              <li>
                <strong className="text-[var(--on-surface)]">Messaging Gateways (Fast2SMS / Meta):</strong> Optional SMS, RCS, or WhatsApp delivery when users opt in to phone alerts or OTP verification.
              </li>
              <li>
                <strong className="text-[var(--on-surface)]">Cloudflare / Vercel:</strong> DNS, TLS encryption, scheduled cron reminder workers, DDoS protection, and global edge hosting.
              </li>
            </ul>
          </section>

          <section id="dpdp" className="scroll-mt-20 space-y-3 p-5 sm:p-6 rounded-2xl bg-[var(--surface-container)] border border-[var(--outline-variant)]/30">
            <h2 className="font-heading text-lg font-bold text-[var(--on-surface)] flex items-center gap-2">
              <span className="material-symbols-outlined text-[20px] text-emerald-500">gavel</span>
              <span>6. India DPDP Act Compliance</span>
            </h2>
            <p>
              For users in India, we process personal data in compliance with the Digital Personal Data Protection (DPDP) Act, 2023:
            </p>
            <ul className="list-disc pl-5 space-y-2">
              <li>
                <strong className="text-[var(--on-surface)]">Consent &amp; Specific Purpose:</strong> Personal data is processed with your consent strictly for shared ledger management and requested communications.
              </li>
              <li>
                <strong className="text-[var(--on-surface)]">Right to Access:</strong> View all agreements, transactions, and contacts linked to your account inside your dashboard.
              </li>
              <li>
                <strong className="text-[var(--on-surface)]">Right to Correction &amp; Erasure:</strong> Edit, cancel, or request permanent deletion of your account and personal records anytime.
              </li>
              <li>
                <strong className="text-[var(--on-surface)]">Grievance Redressal:</strong> Contact our support team at{' '}
                <a href="mailto:support@satya-nayak.dev" className="text-[var(--primary)] underline font-semibold">
                  support@satya-nayak.dev
                </a>.
              </li>
            </ul>
          </section>

          <section id="data-deletion" className="scroll-mt-20 space-y-3">
            <h2 className="font-heading text-lg sm:text-xl font-bold text-[var(--on-surface)]">
              7. Data Retention &amp; Account Deletion
            </h2>
            <p>
              Your records remain stored while your account is active or until you remove them. You can export your data as CSV, cancel pending agreements, or permanently delete your account instantly anytime inside <strong className="text-[var(--on-surface)]">Settings &rarr; Account</strong> once your open balances are settled to zero.
            </p>
            <p>
              If you cannot sign in or need assistance deleting your account and personal records, email{' '}
              <a href="mailto:support@satya-nayak.dev" className="text-[var(--primary)] underline font-semibold">
                support@satya-nayak.dev
              </a>{' '}
              from your registered email address with the subject &quot;Account Deletion Request&quot; as a fallback. Email requests are processed within 48 hours.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="font-heading text-lg sm:text-xl font-bold text-[var(--on-surface)]">
              8. Security Safeguards
            </h2>
            <p>
              We apply PostgreSQL Row-Level Security (RLS) policies, TLS encryption in transit, salted password hashing, API rate limiting, and strict input sanitization to protect your records.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="font-heading text-lg sm:text-xl font-bold text-[var(--on-surface)]">
              9. Open Source Transparency
            </h2>
            <p>
              Our codebase, database migrations, and notification workers are publicly auditable at{' '}
              <a
                href="https://github.com/Satya-Siba-Nayak/Debt-Sync"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[var(--primary)] underline"
              >
                github.com/Satya-Siba-Nayak/Debt-Sync
              </a>.
            </p>
          </section>

          <section className="space-y-3 border-t border-[var(--outline-variant)]/30 pt-6">
            <h2 className="font-heading text-lg sm:text-xl font-bold text-[var(--on-surface)]">
              10. Contact Us
            </h2>
            <div className="p-4 rounded-xl bg-[var(--surface-container)] border border-[var(--outline-variant)]/30 space-y-1.5 text-sm">
              <p>
                <strong className="text-[var(--on-surface)]">Support:</strong>{' '}
                <a href="mailto:support@satya-nayak.dev" className="text-[var(--primary)] underline">
                  support@satya-nayak.dev
                </a>
              </p>
              <p>
                <strong className="text-[var(--on-surface)]">General Inquiries:</strong>{' '}
                <a href="mailto:contact@satya-nayak.dev" className="text-[var(--primary)] underline">
                  contact@satya-nayak.dev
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
