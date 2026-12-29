import React from 'react';
import { PublicNav, DashboardReturnLink } from '@/components/layout/PublicNav';
import { PublicFooter } from '@/components/layout/PublicFooter';
import { ContactForm } from '@/components/public/ContactForm';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Contact & Support',
  description: 'Get in touch with DebtSync support, report bugs, ask questions, or request account data deletion.',
  alternates: {
    canonical: 'https://debt-sync.satya-nayak.dev/contact',
  },
};

export default function ContactPage() {
  return (
    <div className="min-h-screen bg-[var(--surface)] text-[var(--on-surface)] flex flex-col selection:bg-[var(--primary)] selection:text-[var(--on-primary)] transition-colors">
      <PublicNav currentPath="/contact" />

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-12 md:py-16">
        <div className="border-b border-[var(--outline-variant)]/30 pb-8 mb-10">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-[var(--primary)]/12 text-[var(--primary)] border border-[var(--primary)]/30 mb-4">
            <span className="material-symbols-outlined text-[15px]">contact_support</span>
            <span>Help &amp; Inquiries</span>
          </div>
          <h1 className="font-heading text-3xl sm:text-4xl md:text-5xl font-extrabold text-[var(--on-surface)] tracking-tight">
            Contact &amp; Support
          </h1>
          <p className="mt-3 text-sm sm:text-base text-[var(--on-surface-variant)] leading-relaxed">
            Have a question, feedback, or need help with a shared record? We&apos;re here to help.
          </p>
        </div>

        {/* Form first on mobile, side-by-side with contact cards on desktop */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 mb-14 items-start">
          <div className="order-first lg:order-last lg:col-span-7">
            <ContactForm />
          </div>

          <div className="order-last lg:order-first lg:col-span-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-4">
            <div className="p-5 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30 space-y-2.5">
              <div className="w-10 h-10 rounded-xl bg-blue-500/12 border border-blue-500/25 text-blue-600 dark:text-blue-400 flex items-center justify-center">
                <span className="material-symbols-outlined text-[22px]">support_agent</span>
              </div>
              <h2 className="font-heading text-base font-bold text-[var(--on-surface)]">
                Technical &amp; Account Support
              </h2>
              <p className="text-sm text-[var(--on-surface-variant)] leading-relaxed">
                Questions about login, confirmations, bugs, or account deletion assistance.
              </p>
              <a
                href="mailto:support@satya-nayak.dev"
                className="inline-flex items-center gap-2 min-h-[44px] text-sm font-semibold text-[var(--primary)] hover:underline break-all"
              >
                <span className="material-symbols-outlined text-[18px] shrink-0">mail</span>
                <span>support@satya-nayak.dev</span>
              </a>
            </div>

            <div className="p-5 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30 space-y-2.5">
              <div className="w-10 h-10 rounded-xl bg-emerald-500/12 border border-emerald-500/25 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                <span className="material-symbols-outlined text-[22px]">chat</span>
              </div>
              <h2 className="font-heading text-base font-bold text-[var(--on-surface)]">
                General Inquiries &amp; Ideas
              </h2>
              <p className="text-sm text-[var(--on-surface-variant)] leading-relaxed">
                Open-source collaboration, feature suggestions, or integration questions.
              </p>
              <a
                href="mailto:contact@satya-nayak.dev"
                className="inline-flex items-center gap-2 min-h-[44px] text-sm font-semibold text-[var(--primary)] hover:underline break-all"
              >
                <span className="material-symbols-outlined text-[18px] shrink-0">alternate_email</span>
                <span>contact@satya-nayak.dev</span>
              </a>
            </div>

            <div className="p-5 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30 space-y-2.5">
              <div className="w-10 h-10 rounded-xl bg-purple-500/12 border border-purple-500/25 text-purple-600 dark:text-purple-400 flex items-center justify-center">
                <span className="material-symbols-outlined text-[22px]">bug_report</span>
              </div>
              <h2 className="font-heading text-base font-bold text-[var(--on-surface)]">
                Open-Source Issue Tracker
              </h2>
              <p className="text-sm text-[var(--on-surface-variant)] leading-relaxed">
                Report bugs, submit pull requests, or browse open discussions on GitHub.
              </p>
              <a
                href="https://github.com/Satya-Siba-Nayak/Debt-Sync/issues"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 min-h-[44px] text-sm font-semibold text-[var(--primary)] hover:underline"
              >
                <span>GitHub Issues</span>
                <span className="material-symbols-outlined text-[16px]">open_in_new</span>
              </a>
            </div>

            <div className="p-5 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30 space-y-2.5">
              <div className="w-10 h-10 rounded-xl bg-teal-500/12 border border-teal-500/25 text-teal-600 dark:text-teal-400 flex items-center justify-center">
                <span className="material-symbols-outlined text-[22px]">feedback</span>
              </div>
              <h2 className="font-heading text-base font-bold text-[var(--on-surface)]">
                In-App Feedback Reporter
              </h2>
              <p className="text-sm text-[var(--on-surface-variant)] leading-relaxed">
                Already signed in? Use the &quot;Report&quot; button in the sidebar or menu to attach screenshots directly.
              </p>
              <DashboardReturnLink className="inline-flex items-center gap-1.5 min-h-[44px] text-sm font-semibold text-[var(--primary)] hover:underline">
                <span>Open Dashboard</span>
                <span className="material-symbols-outlined text-[16px]">arrow_forward</span>
              </DashboardReturnLink>
            </div>
          </div>
        </div>

        <div className="space-y-4 border-t border-[var(--outline-variant)]/30 pt-10">
          <h2 className="font-heading text-xl font-bold text-[var(--on-surface)] mb-4">
            Common Questions
          </h2>

          <div className="p-5 rounded-2xl bg-[var(--surface-container)] border border-[var(--outline-variant)]/25 space-y-1.5">
            <h3 className="font-heading font-bold text-sm text-[var(--on-surface)]">
              How do I delete my account or personal records?
            </h3>
            <p className="text-sm text-[var(--on-surface-variant)] leading-relaxed">
              Delete your account instantly anytime inside <strong>Settings &rarr; Account</strong> once your open balances are settled to zero. As a fallback, email{' '}
              <a href="mailto:support@satya-nayak.dev" className="text-[var(--primary)] underline font-semibold">
                support@satya-nayak.dev
              </a>{' '}
              from your registered address with &quot;Account Deletion&quot; and we will process it within 48 hours.
            </p>
          </div>

          <div className="p-5 rounded-2xl bg-[var(--surface-container)] border border-[var(--outline-variant)]/25 space-y-1.5">
            <h3 className="font-heading font-bold text-sm text-[var(--on-surface)]">
              How do I cancel a pending transaction proposal?
            </h3>
            <p className="text-sm text-[var(--on-surface-variant)] leading-relaxed">
              Open the agreement inside your dashboard and tap &quot;Take Back&quot; to cancel it before the other person accepts.
            </p>
          </div>

          <div className="p-5 rounded-2xl bg-[var(--surface-container)] border border-[var(--outline-variant)]/25 space-y-1.5">
            <h3 className="font-heading font-bold text-sm text-[var(--on-surface)]">
              How does the public share link protect my privacy?
            </h3>
            <p className="text-sm text-[var(--on-surface-variant)] leading-relaxed">
              Public links are read-only, mask email addresses (e.g. <span className="font-mono text-[var(--primary)]">s***k@domain.com</span>), hide private notes, and can be disabled anytime by either participant.
            </p>
          </div>
        </div>
      </main>

      <PublicFooter />
    </div>
  );
}
