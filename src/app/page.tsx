import React from 'react';
import type { Metadata } from 'next';
import { PublicNav } from '@/components/layout/PublicNav';
import { PublicFooter } from '@/components/layout/PublicFooter';
import { LandingSessionHandler } from '@/components/public/LandingSessionHandler';
import { LandingAuthCtas } from '@/components/public/LandingAuthCtas';
import { ThemeAwareHeroImage } from '@/components/public/ThemeAwareHeroImage';
import { LandingPreviewShowcase } from '@/components/public/LandingPreviewShowcase';
import { CopyReceiptButton } from '@/components/public/CopyReceiptButton';

const SAMPLE_PUBLIC_SHARE_URL =
  'https://debt-sync.satya-nayak.dev/share?id=81d9115e-d237-49eb-8be5-16bb3a9ea408&token=gsh_hitjra5bqn7dy2tsdf';

export const metadata: Metadata = {
  title: {
    absolute: 'DebtSync | Free Shared Debt & Personal Loan Tracker',
  },
  description:
    'A free, open-source shared debt tracker for personal loans and group expenses. Both people confirm terms and repayments, with optional simple or compound APR.',
  alternates: {
    canonical: 'https://debt-sync.satya-nayak.dev/',
  },
};

export default function LandingPage() {
  return (
    <div className="min-h-screen bg-[var(--surface)] text-[var(--on-surface)] flex flex-col selection:bg-[var(--primary)] selection:text-[var(--on-primary)] transition-colors">
      {/* Client-only logged-in banner & ?home=true redirect guard (does not block static HTML) */}
      <LandingSessionHandler />

      <PublicNav currentPath="/" />

      <main className="flex-1">
        {/* Hero Section */}
        <section className="relative overflow-hidden pt-12 pb-20 md:pt-20 md:pb-28">
          {/* Subtle Ambient Glow */}
          <div
            className="absolute top-1/4 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[600px] h-[350px] bg-gradient-to-tr from-[var(--primary)]/15 via-teal-500/10 to-transparent blur-3xl pointer-events-none rounded-full"
            aria-hidden="true"
          />

          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 relative z-10 text-center">
            {/* Open Source / Version Badge */}
            <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-[var(--surface-container-high)] border border-[var(--outline-variant)]/40 font-mono text-xs text-[var(--on-surface-variant)] mb-8 shadow-xs">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              <span className="font-semibold text-[var(--on-surface)]">Free &amp; Open Source</span>
              <span>•</span>
              <a
                href="https://github.com/Satya-Siba-Nayak/Debt-Sync"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[var(--primary)] hover:underline font-bold inline-flex items-center gap-1"
              >
                <span>MIT on GitHub</span>
                <span className="material-symbols-outlined text-[13px]">open_in_new</span>
              </a>
            </div>

            {/* Main Headline */}
            <h1 className="font-heading text-4xl sm:text-5xl md:text-6xl font-extrabold tracking-tight text-[var(--on-surface)] max-w-4xl mx-auto leading-tight">
              Track loans between friends.{' '}
              <span className="bg-gradient-to-r from-[var(--primary)] via-teal-700 to-emerald-700 dark:via-teal-400 dark:to-emerald-400 bg-clip-text text-transparent">
                Agree on every repayment.
              </span>
            </h1>

            {/* Tagline */}
            <p className="mt-6 text-base sm:text-lg md:text-xl text-[var(--on-surface-variant)] max-w-2xl mx-auto leading-relaxed">
              A free shared debt tracker for personal loans and group expenses. Both people confirm terms and repayments—with optional simple or compound APR.
            </p>

            {/* CTAs */}
            <LandingAuthCtas variant="hero" samplePublicShareUrl={SAMPLE_PUBLIC_SHARE_URL} />

            {/* Trust Points */}
            <div className="mt-12 pt-8 border-t border-[var(--outline-variant)]/20 grid grid-cols-2 md:grid-cols-4 gap-4 text-xs font-mono text-[var(--on-surface-variant)] max-w-4xl mx-auto">
              <div className="flex items-center justify-center gap-2">
                <span className="material-symbols-outlined text-[16px] text-emerald-500">verified_user</span>
                <span>Both Sides Confirm</span>
              </div>
              <div className="flex items-center justify-center gap-2">
                <span className="material-symbols-outlined text-[16px] text-blue-500">schedule</span>
                <span>Optional Live APR</span>
              </div>
              <div className="flex items-center justify-center gap-2">
                <span className="material-symbols-outlined text-[16px] text-purple-500">notifications_active</span>
                <span>Quota-Limited Reminders</span>
              </div>
              <div className="flex items-center justify-center gap-2">
                <span className="material-symbols-outlined text-[16px] text-amber-500">lock</span>
                <span>Zero Ads • Open Source</span>
              </div>
            </div>

            {/* Hero Main Mockup Frame */}
            <div className="mt-14 relative mx-auto max-w-5xl rounded-2xl border border-[var(--outline-variant)]/30 bg-[var(--surface-container-lowest)] p-2 sm:p-3 shadow-2xl">
              <div className="flex items-center justify-between px-3 py-2 border-b border-[var(--outline-variant)]/20 mb-2">
                <div className="flex items-center gap-1.5">
                  <div className="w-3 h-3 rounded-full bg-red-500/80" />
                  <div className="w-3 h-3 rounded-full bg-amber-500/80" />
                  <div className="w-3 h-3 rounded-full bg-emerald-500/80" />
                </div>
                <div className="font-mono text-[11px] text-[var(--on-surface-variant)] px-3 py-1 rounded-md bg-[var(--surface-container)] flex items-center gap-1.5 truncate max-w-xs sm:max-w-md">
                  <span className="material-symbols-outlined text-[13px] text-emerald-500">lock</span>
                  <span>debt-sync.satya-nayak.dev/dash</span>
                </div>
                <div className="w-12" />
              </div>

              <div className="relative rounded-xl overflow-hidden border border-[var(--outline-variant)]/20 bg-[var(--surface-container)]">
                <ThemeAwareHeroImage />
              </div>
            </div>
          </div>
        </section>

        {/* Core Features Grid */}
        <section id="features" className="py-20 bg-[var(--surface-container-low)] border-y border-[var(--outline-variant)]/20">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="text-center max-w-3xl mx-auto mb-16">
              <p className="text-xs font-bold text-[var(--primary)] uppercase tracking-wider mb-2 font-mono">
                Architected for Transparency
              </p>
              <h2 className="font-heading text-3xl sm:text-4xl font-extrabold text-[var(--on-surface)] tracking-tight">
                Everything you need to keep peer finances crystal clear.
              </h2>
              <p className="mt-3 text-sm text-[var(--on-surface-variant)] font-mono">
                No messy spreadsheets, forgotten IOU messages, or awkward confrontations.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {/* Feature 1 */}
              <div className="p-6 rounded-2xl bg-[var(--surface)] border border-[var(--outline-variant)]/30 space-y-3 shadow-xs hover:border-[var(--primary)]/40 transition-colors">
                <div className="w-10 h-10 rounded-xl bg-blue-500/10 border border-blue-500/20 text-blue-500 flex items-center justify-center">
                  <span className="material-symbols-outlined text-2xl">handshake</span>
                </div>
                <h3 className="font-heading text-lg font-bold text-[var(--on-surface)]">
                  Two-Sided Agreement Consensus
                </h3>
                <p className="text-xs font-mono text-[var(--on-surface-variant)] leading-relaxed">
                  Agreements start as pending proposals. Borrowers review terms, interest rates, and notes before accepting. Both sides maintain full auditability.
                </p>
              </div>

              {/* Feature 2 */}
              <div className="p-6 rounded-2xl bg-[var(--surface)] border border-[var(--outline-variant)]/30 space-y-3 shadow-xs hover:border-[var(--primary)]/40 transition-colors">
                <div className="w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-500 flex items-center justify-center">
                  <span className="material-symbols-outlined text-2xl">calculate</span>
                </div>
                <h3 className="font-heading text-lg font-bold text-[var(--on-surface)]">
                  Precision Second-by-Second APR
                </h3>
                <p className="text-xs font-mono text-[var(--on-surface-variant)] leading-relaxed">
                  Support for 0%, Simple, and Compound interest engines. Interest is computed down to the second with live tickers and transparent breakdown of principal vs accrued interest.
                </p>
              </div>

              {/* Feature 3 */}
              <div className="p-6 rounded-2xl bg-[var(--surface)] border border-[var(--outline-variant)]/30 space-y-3 shadow-xs hover:border-[var(--primary)]/40 transition-colors">
                <div className="w-10 h-10 rounded-xl bg-purple-500/10 border border-purple-500/20 text-purple-500 flex items-center justify-center">
                  <span className="material-symbols-outlined text-2xl">alarm</span>
                </div>
                <h3 className="font-heading text-lg font-bold text-[var(--on-surface)]">
                  Lender Reminders &amp; Due Date Alerts
                </h3>
                <p className="text-xs font-mono text-[var(--on-surface-variant)] leading-relaxed">
                  Lenders can trigger reminders with strict rolling weekly quotas (Email max 2/wk, Push max 3/wk) to prevent spam, plus automated 1-day due date notifications.
                </p>
              </div>

              {/* Feature 4 */}
              <div className="p-6 rounded-2xl bg-[var(--surface)] border border-[var(--outline-variant)]/30 space-y-3 shadow-xs hover:border-[var(--primary)]/40 transition-colors">
                <div className="w-10 h-10 rounded-xl bg-teal-500/10 border border-teal-500/20 text-teal-500 flex items-center justify-center">
                  <span className="material-symbols-outlined text-2xl">share</span>
                </div>
                <h3 className="font-heading text-lg font-bold text-[var(--on-surface)]">
                  Dual Sharing (Public &amp; Private)
                </h3>
                <p className="text-xs font-mono text-[var(--on-surface-variant)] leading-relaxed">
                  Share read-only public receipts with masked emails and hidden notes for anyone to view without logging in, or private cryptographic links restricted to verified members.
                </p>
              </div>

              {/* Feature 5 */}
              <div className="p-6 rounded-2xl bg-[var(--surface)] border border-[var(--outline-variant)]/30 space-y-3 shadow-xs hover:border-[var(--primary)]/40 transition-colors">
                <div className="w-10 h-10 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-500 flex items-center justify-center">
                  <span className="material-symbols-outlined text-2xl">call_split</span>
                </div>
                <h3 className="font-heading text-lg font-bold text-[var(--on-surface)]">
                  Group Expense Splitting
                </h3>
                <p className="text-xs font-mono text-[var(--on-surface-variant)] leading-relaxed">
                  Split dinners, group trips, and shared household bills across any number of participants with individual share amounts and designated bill payer tags.
                </p>
              </div>

              {/* Feature 6 */}
              <div className="p-6 rounded-2xl bg-[var(--surface)] border border-[var(--outline-variant)]/30 space-y-3 shadow-xs hover:border-[var(--primary)]/40 transition-colors">
                <div className="w-10 h-10 rounded-xl bg-cyan-500/10 border border-cyan-500/20 text-cyan-500 flex items-center justify-center">
                  <span className="material-symbols-outlined text-2xl">contacts</span>
                </div>
                <h3 className="font-heading text-lg font-bold text-[var(--on-surface)]">
                  People Directory &amp; Bilateral Ledgers
                </h3>
                <p className="text-xs font-mono text-[var(--on-surface-variant)] leading-relaxed">
                  Automatic reciprocal debt offsetting between mutual obligations. View net balances with every peer and initiate instant 1-tap net settlement.
                </p>
              </div>

              {/* Feature 7 */}
              <div className="p-6 rounded-2xl bg-[var(--surface)] border border-[var(--outline-variant)]/30 space-y-3 shadow-xs hover:border-[var(--primary)]/40 transition-colors">
                <div className="w-10 h-10 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-500 flex items-center justify-center">
                  <span className="material-symbols-outlined text-2xl">devices</span>
                </div>
                <h3 className="font-heading text-lg font-bold text-[var(--on-surface)]">
                  Desktop &amp; Mobile Workspaces
                </h3>
                <p className="text-xs font-mono text-[var(--on-surface-variant)] leading-relaxed">
                  Clean, streamlined desktop sidebar without redundant buttons, paired with a mobile-optimized 1-tap quick action sheet and responsive filter controls.
                </p>
              </div>

              {/* Feature 8 */}
              <div className="p-6 rounded-2xl bg-[var(--surface)] border border-[var(--outline-variant)]/30 space-y-3 shadow-xs hover:border-[var(--primary)]/40 transition-colors">
                <div className="w-10 h-10 rounded-xl bg-indigo-500/10 border border-indigo-500/20 text-indigo-500 flex items-center justify-center">
                  <span className="material-symbols-outlined text-2xl">install_mobile</span>
                </div>
                <h3 className="font-heading text-lg font-bold text-[var(--on-surface)]">
                  Progressive Web App (PWA)
                </h3>
                <p className="text-xs font-mono text-[var(--on-surface-variant)] leading-relaxed">
                  Install straight to iOS Safari or Android Chrome home screens. Frame-0 instant load from persistent caches, full offline shell, and Web Push notifications.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Use-Case Comparison: Loans vs Group Expenses */}
        <section className="py-16 border-b border-[var(--outline-variant)]/20">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="text-center max-w-3xl mx-auto mb-12">
              <p className="text-xs font-bold text-[var(--primary)] uppercase tracking-wider mb-2 font-mono">
                Built for Two Kinds of Shared Money
              </p>
              <h2 className="font-heading text-2xl sm:text-3xl md:text-4xl font-extrabold text-[var(--on-surface)] tracking-tight">
                More than splitting the dinner bill.
              </h2>
              <p className="mt-3 text-sm text-[var(--on-surface-variant)] font-mono">
                Basic bill splitters stop at &ldquo;who paid for pizza.&rdquo; DebtSync handles everyday group splits and real personal loans where terms, repayments, and optional interest matter.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 max-w-5xl mx-auto">
              <div className="p-6 sm:p-8 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30 space-y-4">
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-[11px] font-mono font-bold bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30">
                  <span className="material-symbols-outlined text-[14px]">call_split</span>
                  <span>Group Expenses &amp; Trips</span>
                </div>
                <h3 className="font-heading text-xl font-bold text-[var(--on-surface)]">
                  Split dinners, rent, and shared bills
                </h3>
                <ul className="space-y-2.5 text-xs font-mono text-[var(--on-surface-variant)]">
                  <li className="flex items-start gap-2">
                    <span className="material-symbols-outlined text-[16px] text-emerald-500 shrink-0 mt-0.5">check_circle</span>
                    <span>Divide expenses equally or by custom share amounts across any group.</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="material-symbols-outlined text-[16px] text-emerald-500 shrink-0 mt-0.5">check_circle</span>
                    <span>Automatically net out reciprocal debts between the same two friends.</span>
                  </li>
                </ul>
                <div className="pt-2">
                  <a href="#screenshots" className="text-xs font-mono font-bold text-[var(--primary)] hover:underline inline-flex items-center gap-1">
                    <span>Try the Split Bills preview</span>
                    <span className="material-symbols-outlined text-[14px]">arrow_forward</span>
                  </a>
                </div>
              </div>

              <div className="p-6 sm:p-8 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--primary)]/30 space-y-4 shadow-xs">
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-[11px] font-mono font-bold bg-[var(--primary)]/15 text-[var(--primary)] border border-[var(--primary)]/30">
                  <span className="material-symbols-outlined text-[14px]">handshake</span>
                  <span>Personal Loans &amp; Agreements</span>
                </div>
                <h3 className="font-heading text-xl font-bold text-[var(--on-surface)]">
                  Confirm terms, APR, and every repayment
                </h3>
                <ul className="space-y-2.5 text-xs font-mono text-[var(--on-surface-variant)]">
                  <li className="flex items-start gap-2">
                    <span className="material-symbols-outlined text-[16px] text-emerald-500 shrink-0 mt-0.5">check_circle</span>
                    <span>Both lender and borrower explicitly review and accept terms before a loan becomes active.</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="material-symbols-outlined text-[16px] text-emerald-500 shrink-0 mt-0.5">check_circle</span>
                    <span>Choose 0%, Simple, or Compound APR plus 1-tap verified repayment receipts and shareable proof links.</span>
                  </li>
                </ul>
                <div className="pt-2">
                  <a href="#screenshots" className="text-xs font-mono font-bold text-[var(--primary)] hover:underline inline-flex items-center gap-1">
                    <span>Try the Agreement &amp; Receipt preview</span>
                    <span className="material-symbols-outlined text-[14px]">arrow_forward</span>
                  </a>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Interactive App Previews & Screenshots Section */}
        <section id="screenshots" className="py-20">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="text-center max-w-3xl mx-auto mb-12">
              <p className="text-xs font-bold text-[var(--primary)] uppercase tracking-wider mb-2 font-mono">
                Interactive Previews &amp; Live Sandboxes
              </p>
              <h2 className="font-heading text-3xl sm:text-4xl font-extrabold text-[var(--on-surface)] tracking-tight">
                Test-drive the real interface live.
              </h2>
              <p className="mt-3 text-sm text-[var(--on-surface-variant)] font-mono">
                Click buttons, toggle filters, and experience DebtSync&apos;s mutual consensus engine directly in your browser.
              </p>
            </div>

            <LandingPreviewShowcase samplePublicShareUrl={SAMPLE_PUBLIC_SHARE_URL} />
          </div>
        </section>

        {/* How It Works in 3 Steps */}
        <section id="how-it-works" className="py-20 bg-[var(--surface-container-low)] border-y border-[var(--outline-variant)]/20">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="text-center max-w-3xl mx-auto mb-16">
              <p className="text-xs font-bold text-[var(--primary)] uppercase tracking-wider mb-2 font-mono">
                Simple Workflow
              </p>
              <h2 className="font-heading text-3xl sm:text-4xl font-extrabold text-[var(--on-surface)] tracking-tight">
                How DebtSync Works in 3 Steps
              </h2>
              <p className="mt-3 text-sm text-[var(--on-surface-variant)] font-mono">
                No complex bookkeeping. Just mutual agreement and automatic synchronization.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
              {/* Step 1 */}
              <div className="p-6 rounded-2xl bg-[var(--surface)] border border-[var(--outline-variant)]/30 space-y-4 shadow-xs relative">
                <div className="w-10 h-10 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] font-mono font-extrabold flex items-center justify-center text-sm shadow-sm">
                  01
                </div>
                <h3 className="font-heading text-lg font-bold text-[var(--on-surface)]">
                  Record Agreement
                </h3>
                <p className="text-xs font-mono text-[var(--on-surface-variant)] leading-relaxed">
                  Specify whether you lent or borrowed, set the principal, select optional interest (Simple or Compound APR), choose a due date, and attach agreement notes.
                </p>
              </div>

              {/* Step 2 */}
              <div className="p-6 rounded-2xl bg-[var(--surface)] border border-[var(--outline-variant)]/30 space-y-4 shadow-xs relative">
                <div className="w-10 h-10 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] font-mono font-extrabold flex items-center justify-center text-sm shadow-sm">
                  02
                </div>
                <h3 className="font-heading text-lg font-bold text-[var(--on-surface)]">
                  Counterparty Accepts
                </h3>
                <p className="text-xs font-mono text-[var(--on-surface-variant)] leading-relaxed">
                  Your peer receives an instant email notification or acceptance link. They review the terms and accept. Once agreed, the transaction transitions to Active.
                </p>
              </div>

              {/* Step 3 */}
              <div className="p-6 rounded-2xl bg-[var(--surface)] border border-[var(--outline-variant)]/30 space-y-4 shadow-xs relative">
                <div className="w-10 h-10 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] font-mono font-extrabold flex items-center justify-center text-sm shadow-sm">
                  03
                </div>
                <h3 className="font-heading text-lg font-bold text-[var(--on-surface)]">
                  Track &amp; Verify Repayments
                </h3>
                <p className="text-xs font-mono text-[var(--on-surface-variant)] leading-relaxed">
                  Borrower submits repayments with payment method tags (UPI, Cash, Bank Transfer). Lender verifies receipt with 1 tap until balance is fully settled.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Live Public Share Link Demo Showcase */}
        <section id="live-demo" className="py-20">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="p-8 md:p-12 rounded-3xl bg-gradient-to-br from-[var(--surface-container)] via-[var(--surface-container-low)] to-[var(--surface)] border border-[var(--primary)]/30 shadow-xl space-y-6">
              <div className="max-w-3xl space-y-3">
                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[10px] font-mono font-bold bg-blue-500/15 text-blue-700 dark:text-blue-400 border border-blue-500/30">
                  <span className="material-symbols-outlined text-[13px]">receipt_long</span>
                  <span>Public Share Receipt Example</span>
                </div>
                <h2 className="font-heading text-2xl sm:text-3xl md:text-4xl font-extrabold text-[var(--on-surface)]">
                  Inspect a Live Public Share Receipt
                </h2>
                <p className="font-mono text-xs sm:text-sm text-[var(--on-surface-variant)] leading-relaxed">
                  Notice: this live sample link is specifically a demonstration of a <strong>read-only Public Share Receipt</strong>. It showcases how DebtSync enables lenders and borrowers to provide verified ledger proof to outside parties without compromising account security: sensitive emails are masked (<span className="text-[var(--primary)]">s***k@domain.com</span>), private counterparty notes remain withheld, and transaction controls are disabled.
                </p>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 pt-2">
                <a
                  href={SAMPLE_PUBLIC_SHARE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-6 py-3.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] font-mono text-xs font-bold hover:opacity-90 active:scale-95 transition-all shadow-md flex items-center justify-center gap-2 min-h-[48px]"
                >
                  <span className="material-symbols-outlined text-[18px]">receipt_long</span>
                  <span>Open Sample Public Receipt</span>
                </a>
                <CopyReceiptButton url={SAMPLE_PUBLIC_SHARE_URL} />
              </div>
            </div>
          </div>
        </section>

        {/* Frequently Asked Questions (FAQ) */}
        <section id="faq" className="py-20 bg-[var(--surface-container-low)] border-t border-[var(--outline-variant)]/20">
          <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="text-center mb-16">
              <p className="text-xs font-bold text-[var(--primary)] uppercase tracking-wider mb-2 font-mono">
                Got Questions?
              </p>
              <h2 className="font-heading text-3xl sm:text-4xl font-extrabold text-[var(--on-surface)] tracking-tight">
                Frequently Asked Questions
              </h2>
            </div>

            <div className="space-y-4 font-mono text-xs">
              <div className="p-5 rounded-2xl bg-[var(--surface)] border border-[var(--outline-variant)]/30 space-y-2">
                <h3 className="font-heading text-sm font-bold text-[var(--on-surface)]">
                  Is DebtSync free to use?
                </h3>
                <p className="text-[var(--on-surface-variant)] leading-relaxed">
                  Yes, DebtSync is completely free and open-source under the MIT license. You can sign up, track unlimited peer ledgers, calculate interest, and send notifications without paying a subscription.
                </p>
              </div>

              <div className="p-5 rounded-2xl bg-[var(--surface)] border border-[var(--outline-variant)]/30 space-y-2">
                <h3 className="font-heading text-sm font-bold text-[var(--on-surface)]">
                  Does DebtSync move real money or process payments?
                </h3>
                <p className="text-[var(--on-surface-variant)] leading-relaxed">
                  No. DebtSync is an informational ledger, record-keeping, and interest calculation platform. You settle funds directly with your counterparty via UPI, cash, or bank transfer, and record verified receipts on DebtSync to keep mutual records accurate.
                </p>
              </div>

              <div className="p-5 rounded-2xl bg-[var(--surface)] border border-[var(--outline-variant)]/30 space-y-2">
                <h3 className="font-heading text-sm font-bold text-[var(--on-surface)]">
                  How does the interest calculation work?
                </h3>
                <p className="text-[var(--on-surface-variant)] leading-relaxed">
                  You can specify 0% interest, Simple Interest, or Compounding Interest (Daily, Weekly, Monthly, or Yearly compounding). DebtSync calculates accrued interest continuously down to the second, updating live on both parties&apos; dashboards.
                </p>
              </div>

              <div className="p-5 rounded-2xl bg-[var(--surface)] border border-[var(--outline-variant)]/30 space-y-2">
                <h3 className="font-heading text-sm font-bold text-[var(--on-surface)]">
                  How is the Network Trust Score (300–850) calculated?
                </h3>
                <p className="text-[var(--on-surface-variant)] leading-relaxed">
                  Your Network Trust Score is dynamically computed on the server across 4 calibrated pillars: Repayment Punctuality (38%), Principal Clearance &amp; Capital Velocity (27%), Verified Peer Network Breadth (15%), and Dispute-Free Consensus (20%). Because it is server-calibrated using UTC calendar dates, every counterparty and device sees the exact same score without exposing private individual debt amounts.
                </p>
              </div>

              <div className="p-5 rounded-2xl bg-[var(--surface)] border border-[var(--outline-variant)]/30 space-y-2">
                <h3 className="font-heading text-sm font-bold text-[var(--on-surface)]">
                  How does bilateral net settlement work?
                </h3>
                <p className="text-[var(--on-surface-variant)] leading-relaxed">
                  If you and a friend frequently lend and borrow from each other, DebtSync consolidates all active obligations into a single bilateral net balance in the People Directory. You can execute a 1-tap settlement that balances mutual obligations instantly without calculating manual cross-offsets.
                </p>
              </div>

              <div className="p-5 rounded-2xl bg-[var(--surface)] border border-[var(--outline-variant)]/30 space-y-2">
                <h3 className="font-heading text-sm font-bold text-[var(--on-surface)]">
                  How does the public share link keep my data safe?
                </h3>
                <p className="text-[var(--on-surface-variant)] leading-relaxed">
                  Public links use rotated cryptographic tokens. They are read-only, sensitive email addresses are strictly masked (e.g. <span className="text-[var(--primary)]">s***k@domain.com</span>), and creator/counterparty private notes are completely stripped. Either participant can revoke the public link at any time.
                </p>
              </div>

              <div className="p-5 rounded-2xl bg-[var(--surface)] border border-[var(--outline-variant)]/30 space-y-2">
                <h3 className="font-heading text-sm font-bold text-[var(--on-surface)]">
                  Can I install DebtSync as an app on my phone?
                </h3>
                <p className="text-[var(--on-surface-variant)] leading-relaxed">
                  Yes! DebtSync is a full Progressive Web App (PWA). On iOS, tap &quot;Share&quot; → &quot;Add to Home Screen&quot;. On Android, tap the install banner or browser menu → &quot;Install App&quot;. You get an app icon, standalone fullscreen view, and push notifications.
                </p>
              </div>

              <div className="p-5 rounded-2xl bg-[var(--surface)] border border-[var(--outline-variant)]/30 space-y-2">
                <h3 className="font-heading text-sm font-bold text-[var(--on-surface)]">
                  How can I request account or data deletion?
                </h3>
                <p className="text-[var(--on-surface-variant)] leading-relaxed">
                  We respect user privacy under the Digital Personal Data Protection (DPDP) Act. You can purge agreements directly or email <a href="mailto:support@satya-nayak.dev" className="text-[var(--primary)] underline">support@satya-nayak.dev</a> to request complete account deletion within 48 hours.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Final CTA Banner */}
        <section className="py-20 text-center relative overflow-hidden">
          <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6">
            <h2 className="font-heading text-3xl sm:text-4xl md:text-5xl font-extrabold text-[var(--on-surface)] tracking-tight">
              Ready to track shared loans clearly?
            </h2>
            <p className="font-mono text-xs sm:text-sm text-[var(--on-surface-variant)] max-w-xl mx-auto leading-relaxed">
              Join DebtSync for free. Zero ads, open source, and mutual confirmation on every repayment.
            </p>
            <LandingAuthCtas variant="footer" samplePublicShareUrl={SAMPLE_PUBLIC_SHARE_URL} />
          </div>
        </section>
      </main>

      <PublicFooter />
    </div>
  );
}
