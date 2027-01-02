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

const FAQ_ITEMS = [
  {
    q: 'Is DebtSync free to use?',
    a: 'Yes, DebtSync is completely free and open-source under the MIT license. Track unlimited collaborative groups, shared expenses, loans, interest schedules, and reminders without subscriptions, ads, or bank logins.',
  },
  {
    q: 'Does DebtSync move real money or require bank login?',
    a: 'No. DebtSync is a non-custodial shared ledger and record-keeping app with zero bank login required. You pay friends directly via UPI QR, cash, or bank transfer, then record and confirm the payment inside DebtSync.',
  },
  {
    q: 'How do Collaborative Groups and >50% majority approval work?',
    a: 'Solo groups auto-approve, 2-member groups need 1 teammate, and groups of 3+ require min(n−1, max(2, floor((n−1)/2) + 1)) teammate approvals (at least 2 and strictly >50% of non-spenders: 2 for 3–4, 3 for 5–6, 4 for 7). Expenses auto-reject if reaching majority becomes impossible, and only approved expenses and verified settlements enter the minimum-transfer equalizer.',
  },
  {
    q: 'What if a pending transaction or split bill has a mistake?',
    a: 'Use Counterparty Edit Suggestions instead of declining. Receivers propose changes to the amount, currency, due date, interest rate, or note with a live diff preview; the owner receives an instant alert and accepts or rejects in one tap before final confirmation.',
  },
  {
    q: 'Can strangers search for my friends, phone number, or email?',
    a: 'No. Contacts use privacy-first exact_match and invite_only discovery modes, private per-owner contact placeholders, revocable invite links, and PostgreSQL Row-Level Security so strangers cannot browse your directory or discover your friends.',
  },
  {
    q: 'Which currencies and payment methods are supported?',
    a: 'DebtSync supports 9 currencies — INR (₹), USD ($), EUR (€), GBP (£), JPY (¥), CAD (C$), AUD (A$), SGD (S$), and AED — with live exchange rates and strict per-currency balance separation. Record payments via UPI QR, cash, or bank transfer with reference IDs.',
  },
  {
    q: 'How does optional interest calculation work?',
    a: 'Choose 0% interest-free, Simple APR, or Compound APR (Daily, Weekly, Monthly, or Yearly compounding). Accrued interest updates continuously so both people see the exact same balance.',
  },
  {
    q: 'How is the Network Trust Score (300–850) calculated?',
    a: 'New accounts start unrated until their first confirmed agreement, then build from a 650 baseline on a 300–850 scale. The server weights Repayment Punctuality (38%), Principal Clearance (27%), Peer Breadth (15%), and Dispute-Free Consensus (20%) without exposing private loan amounts.',
  },
  {
    q: 'How do public and private share links differ?',
    a: 'Participants-Only links require signing in as a party on the record. Global Public links are read-only, mask email addresses, hide private notes, and can be revoked by either party anytime.',
  },
  {
    q: 'Can I install DebtSync on my phone?',
    a: 'Yes! On iOS Safari tap Share → Add to Home Screen. On Android Chrome tap Install App to get a standalone icon, swipe bottom sheets, haptic feedback, fast startup, and push alerts.',
  },
  {
    q: 'How can I delete my account and data?',
    a: 'You can permanently delete your account instantly anytime inside Settings → Account once your open balances are settled to zero. If you need assistance, email support@satya-nayak.dev from your registered address as a fallback.',
  },
] as const;

const faqJsonLd = {
  '@context': 'https://schema.org',
  '@type': 'FAQPage',
  mainEntity: FAQ_ITEMS.map((item) => ({
    '@type': 'Question',
    name: item.q,
    acceptedAnswer: {
      '@type': 'Answer',
      text: item.a,
    },
  })),
};

export const metadata: Metadata = {
  title: {
    absolute: 'DebtSync | Split Expenses, Consensus Groups & Personal Loans',
  },
  description:
    'Free, open-source app for collaborative consensus groups with receipt proofs, bill splitting, personal loans, counterparty edit suggestions, optional APR, and private invite-only contacts.',
  alternates: {
    canonical: 'https://debt-sync.satya-nayak.dev/',
  },
};

export default function LandingPage() {
  return (
    <div className="min-h-screen bg-[var(--surface)] text-[var(--on-surface)] flex flex-col selection:bg-[var(--primary)] selection:text-[var(--on-primary)] transition-colors">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(faqJsonLd) }}
      />
      <LandingSessionHandler />

      <PublicNav currentPath="/" />

      <main className="flex-1">
        {/* Hero Section */}
        <section className="relative overflow-x-clip pt-12 pb-20 md:pt-20 md:pb-28">
          <div
            className="absolute top-1/4 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[640px] h-[360px] bg-gradient-to-tr from-[var(--primary)]/15 via-emerald-500/10 to-transparent blur-3xl pointer-events-none rounded-full"
            aria-hidden="true"
          />

          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 relative z-10 text-center">
            <div className="inline-flex flex-wrap items-center justify-center gap-2 px-3.5 py-1.5 rounded-full bg-[var(--surface-container-high)] border border-[var(--outline-variant)]/40 text-xs text-[var(--on-surface-variant)] mb-8 shadow-xs">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              <span className="font-semibold text-[var(--on-surface)]">Free &amp; Open Source</span>
              <span>&bull;</span>
              <a
                href="#whats-new"
                className="text-emerald-700 dark:text-emerald-400 hover:underline font-bold"
              >
                New: Consensus Groups &amp; Edit Suggestions
              </a>
              <span>&bull;</span>
              <a
                href="https://github.com/Satya-Siba-Nayak/Debt-Sync"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[var(--primary)] hover:underline font-bold inline-flex items-center gap-1"
              >
                <span>MIT License</span>
                <span className="material-symbols-outlined text-[14px]">open_in_new</span>
              </a>
            </div>

            <h1 className="font-heading text-4xl sm:text-5xl md:text-6xl font-extrabold tracking-tight text-[var(--on-surface)] max-w-4xl mx-auto leading-[1.1]">
              Split expenses, run groups &amp; track{' '}
              <span className="bg-gradient-to-r from-[var(--primary)] via-teal-600 to-emerald-600 dark:via-teal-400 dark:to-emerald-400 bg-clip-text text-transparent">
                personal loans with friends.
              </span>
            </h1>

            <p className="mt-6 text-base sm:text-lg md:text-xl text-[var(--on-surface-variant)] max-w-2xl mx-auto leading-relaxed">
              Collaborative groups with &gt;50% majority approval and receipt proofs, counterparty edit suggestions, private invite-only contacts, and optional simple or compound APR—zero bank login required.
            </p>

            {/* Streamlined 2 CTAs: Get Started Free + Try Live Demo */}
            <LandingAuthCtas variant="hero" samplePublicShareUrl={SAMPLE_PUBLIC_SHARE_URL} />

            {/* Trust Row */}
            <div className="mt-12 pt-8 border-t border-[var(--outline-variant)]/20 grid grid-cols-2 md:grid-cols-4 gap-4 text-xs sm:text-sm text-[var(--on-surface-variant)] font-medium max-w-4xl mx-auto">
              <div className="flex items-center justify-center gap-2">
                <span className="material-symbols-outlined text-[18px] text-emerald-500">groups</span>
                <span>&gt;50% Group Consensus</span>
              </div>
              <div className="flex items-center justify-center gap-2">
                <span className="material-symbols-outlined text-[18px] text-[var(--primary)]">edit_note</span>
                <span>Edit Suggestions &amp; Mutual Proof</span>
              </div>
              <div className="flex items-center justify-center gap-2">
                <span className="material-symbols-outlined text-[18px] text-teal-500">qr_code_2</span>
                <span>9 Currencies &bull; UPI QR</span>
              </div>
              <div className="flex items-center justify-center gap-2">
                <span className="material-symbols-outlined text-[18px] text-amber-500">lock</span>
                <span>Invite-Only Privacy &bull; $0</span>
              </div>
            </div>

            {/* Hero Frame */}
            <div className="mt-14 relative mx-auto max-w-5xl rounded-2xl border border-[var(--outline-variant)]/35 bg-[var(--surface-container-lowest)] p-2 sm:p-3 shadow-2xl">
              <div className="flex items-center justify-between px-3 py-2 border-b border-[var(--outline-variant)]/20 mb-2">
                <div className="flex items-center gap-1.5">
                  <div className="w-2.5 h-2.5 rounded-full bg-red-400" />
                  <div className="w-2.5 h-2.5 rounded-full bg-amber-400" />
                  <div className="w-2.5 h-2.5 rounded-full bg-emerald-400" />
                </div>
                <div className="font-mono text-[11px] text-[var(--on-surface-variant)] px-3 py-1 rounded-md bg-[var(--surface-container)] flex items-center gap-1.5 truncate max-w-xs sm:max-w-md">
                  <span className="material-symbols-outlined text-[13px] text-emerald-500">lock</span>
                  <span>debt-sync.satya-nayak.dev/dash</span>
                </div>
                <div className="w-10" />
              </div>

              <div className="relative rounded-xl overflow-hidden border border-[var(--outline-variant)]/20 bg-[var(--surface-container)]">
                <ThemeAwareHeroImage />
              </div>
            </div>
          </div>
        </section>

        {/* What's New Release Spotlight */}
        <section id="whats-new" className="scroll-mt-20 py-20 border-t border-[var(--outline-variant)]/20">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="text-center max-w-3xl mx-auto mb-14">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-[var(--primary)]/12 text-[var(--primary)] border border-[var(--primary)]/25 mb-3">
                <span className="material-symbols-outlined text-[15px]">auto_awesome</span>
                <span>What&apos;s New in DebtSync</span>
              </div>
              <h2 className="font-heading text-3xl sm:text-4xl font-extrabold text-[var(--on-surface)] tracking-tight">
                Major upgrades for groups, fairness &amp; privacy.
              </h2>
              <p className="mt-3 text-sm sm:text-base text-[var(--on-surface-variant)]">
                Everything recently shipped—live on desktop and installable mobile PWA.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <article className="p-6 sm:p-7 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--primary)]/30 space-y-4 shadow-xs hover:border-[var(--primary)]/50 transition-colors flex flex-col justify-between">
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="w-10 h-10 rounded-xl border bg-[var(--primary)]/12 text-[var(--primary)] border-[var(--primary)]/25 flex items-center justify-center">
                      <span className="material-symbols-outlined text-[22px]">groups</span>
                    </div>
                    <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[var(--primary)]/12 text-[var(--primary)] border border-[var(--primary)]/25">
                      New &bull; /groups
                    </span>
                  </div>
                  <h3 className="font-heading text-xl font-bold text-[var(--on-surface)]">
                    Collaborative Groups &amp; Projects (&gt;50% Consensus)
                  </h3>
                  <p className="text-sm text-[var(--on-surface-variant)] leading-relaxed">
                    Run trips, shared flats, or team projects with QR/code invites (<code className="font-mono text-xs bg-[var(--surface-container-high)] px-1.5 py-0.5 rounded">/groups?join=&lt;code&gt;</code>), up to 4 compressed receipt photos per expense with lightbox viewing, and strict majority teammate voting (<code className="font-mono text-xs bg-[var(--surface-container-high)] px-1.5 py-0.5 rounded">min(n−1, max(2, floor((n−1)/2)+1))</code> for 3+). Unreachable items auto-reject, and the integer-cent &ldquo;Who Pays Whom&rdquo; equalizer calculates the fewest UPI QR, cash, or bank settlements.
                  </p>
                </div>
                <div className="pt-1">
                  <a href="#screenshots-groups" className="text-sm font-bold text-[var(--primary)] hover:underline inline-flex items-center gap-1 min-h-[44px]">
                    <span>Explore Groups demo</span>
                    <span className="material-symbols-outlined text-[16px]">arrow_forward</span>
                  </a>
                </div>
              </article>

              <article className="p-6 sm:p-7 rounded-2xl bg-[var(--surface-container-low)] border border-emerald-500/30 space-y-4 shadow-xs hover:border-emerald-500/50 transition-colors flex flex-col justify-between">
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="w-10 h-10 rounded-xl border bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 border-emerald-500/25 flex items-center justify-center">
                      <span className="material-symbols-outlined text-[22px]">edit_note</span>
                    </div>
                    <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25">
                      New
                    </span>
                  </div>
                  <h3 className="font-heading text-xl font-bold text-[var(--on-surface)]">
                    Counterparty Edit Suggestions
                  </h3>
                  <p className="text-sm text-[var(--on-surface-variant)] leading-relaxed">
                    Instead of rejecting a pending loan or split bill over a typo, receivers can propose changes to amount, currency, due date, interest terms, or notes with a live side-by-side diff preview. Owners get notified immediately and approve or reject in 1 tap right from the notification center, dashboard strip, or detail modal before final acceptance.
                  </p>
                </div>
                <div className="pt-1">
                  <a href="#screenshots-detail" className="text-sm font-bold text-[var(--primary)] hover:underline inline-flex items-center gap-1 min-h-[44px]">
                    <span>Explore Receipts demo</span>
                    <span className="material-symbols-outlined text-[16px]">arrow_forward</span>
                  </a>
                </div>
              </article>

              <article className="p-6 sm:p-7 rounded-2xl bg-[var(--surface-container-low)] border border-teal-500/30 space-y-4 shadow-xs hover:border-teal-500/50 transition-colors flex flex-col justify-between">
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="w-10 h-10 rounded-xl border bg-teal-500/12 text-teal-600 dark:text-teal-400 border-teal-500/25 flex items-center justify-center">
                      <span className="material-symbols-outlined text-[22px]">shield</span>
                    </div>
                    <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-teal-500/12 text-teal-700 dark:text-teal-300 border border-teal-500/25">
                      Hardened
                    </span>
                  </div>
                  <h3 className="font-heading text-xl font-bold text-[var(--on-surface)]">
                    Privacy-First Invite-Only Contacts
                  </h3>
                  <p className="text-sm text-[var(--on-surface-variant)] leading-relaxed">
                    Global directory enumeration is blocked at the database layer with PostgreSQL Row-Level Security. Choose <code className="font-mono text-xs bg-[var(--surface-container-high)] px-1.5 py-0.5 rounded">exact_match</code> or <code className="font-mono text-xs bg-[var(--surface-container-high)] px-1.5 py-0.5 rounded">invite_only</code> discovery, keep unregistered friends as private per-owner placeholders, share revocable invite links, and view signed proposed balances clearly before confirmation.
                  </p>
                </div>
                <div className="pt-1">
                  <a href="#screenshots-directory" className="text-sm font-bold text-[var(--primary)] hover:underline inline-flex items-center gap-1 min-h-[44px]">
                    <span>Explore People demo</span>
                    <span className="material-symbols-outlined text-[16px]">arrow_forward</span>
                  </a>
                </div>
              </article>

              <article className="p-6 sm:p-7 rounded-2xl bg-[var(--surface-container-low)] border border-indigo-500/30 space-y-4 shadow-xs hover:border-indigo-500/50 transition-colors flex flex-col justify-between">
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="w-10 h-10 rounded-xl border bg-indigo-500/12 text-indigo-600 dark:text-indigo-400 border-indigo-500/25 flex items-center justify-center">
                      <span className="material-symbols-outlined text-[22px]">devices</span>
                    </div>
                    <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 border border-indigo-500/25">
                      Refined UI
                    </span>
                  </div>
                  <h3 className="font-heading text-xl font-bold text-[var(--on-surface)]">
                    Native Mobile Sheets &amp; Crisp Desktop Precision
                  </h3>
                  <p className="text-sm text-[var(--on-surface-variant)] leading-relaxed">
                    On mobile, enjoy swipe-to-dismiss bottom sheets, haptic feedback, safe-area insets, and 44px touch targets. On desktop, enjoy the restored slate-teal Dark &amp; Light themes, Hanken Grotesk typography with proportional ₹ glyphs, layered crisp icons, Balance Privacy Blur, and compact header quick actions (<strong className="text-[var(--on-surface)]">Split Bill</strong> &amp; <strong className="text-[var(--on-surface)]">+ New Entry</strong>).
                  </p>
                </div>
                <div className="pt-1">
                  <a href="#screenshots-dashboard" className="text-sm font-bold text-[var(--primary)] hover:underline inline-flex items-center gap-1 min-h-[44px]">
                    <span>Explore Dashboard demo</span>
                    <span className="material-symbols-outlined text-[16px]">arrow_forward</span>
                  </a>
                </div>
              </article>
            </div>
          </div>
        </section>

        {/* Core Features Grid */}
        <section id="features" className="scroll-mt-20 py-20 bg-[var(--surface-container-low)] border-y border-[var(--outline-variant)]/20">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="text-center max-w-3xl mx-auto mb-16">
              <p className="text-xs font-bold text-[var(--primary)] uppercase tracking-wider mb-2">
                Built for Real Life
              </p>
              <h2 className="font-heading text-3xl sm:text-4xl font-extrabold text-[var(--on-surface)] tracking-tight">
                Everything you need to keep shared money crystal clear.
              </h2>
              <p className="mt-3 text-sm sm:text-base text-[var(--on-surface-variant)]">
                From splitting dinner tonight to managing a multi-month group trip or personal loan—no bank login required.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5">
              {[
                {
                  icon: 'call_split',
                  color: 'bg-amber-500/12 text-amber-600 dark:text-amber-400 border-amber-500/25',
                  title: 'Group Bill Splitting',
                  desc: 'Split dinners, trips, rent, and shared bills equally or by exact custom shares across any group size with automatic net offsetting.',
                },
                {
                  icon: 'handshake',
                  color: 'bg-[var(--primary)]/12 text-[var(--primary)] border-[var(--primary)]/25',
                  title: 'Mutual Two-Sided Confirmation',
                  desc: 'Every shared expense or loan starts pending until both friends review and confirm—keeping both ledgers identical.',
                },
                {
                  icon: 'person_add',
                  color: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 border-emerald-500/25',
                  title: 'Private Invite-Only Contacts',
                  desc: 'Zero directory scraping. Use exact_match or invite_only discovery, private placeholders, revocable invites, and auto-merge on signup.',
                },
                {
                  icon: 'calculate',
                  color: 'bg-teal-500/12 text-teal-600 dark:text-teal-400 border-teal-500/25',
                  title: 'Optional Live APR Engine',
                  desc: 'Keep it 0% interest-free or add Simple or Compound APR (Daily, Weekly, Monthly, or Yearly) with live accrual breakdowns.',
                },
                {
                  icon: 'currency_exchange',
                  color: 'bg-purple-500/12 text-purple-600 dark:text-purple-400 border-purple-500/25',
                  title: '9 Currencies & UPI QR',
                  desc: 'Track INR, USD, EUR, GBP, JPY, CAD, AUD, SGD, and AED with separate per-currency totals. Settle via UPI QR, cash, or bank transfer.',
                },
                {
                  icon: 'analytics',
                  color: 'bg-cyan-500/12 text-cyan-600 dark:text-cyan-400 border-cyan-500/25',
                  title: 'Network Trust Score (300–850)',
                  desc: 'Server-calibrated from a 650 baseline across punctuality, clearance pace, peer breadth, and dispute cleanliness—without exposing amounts.',
                },
                {
                  icon: 'visibility_off',
                  color: 'bg-rose-500/12 text-rose-600 dark:text-rose-400 border-rose-500/25',
                  title: 'Privacy Blur & Dual Share Links',
                  desc: 'Blur balances in public with one tap. Share Participants-Only links or read-only Global Public links with masked emails and hidden notes.',
                },
                {
                  icon: 'install_mobile',
                  color: 'bg-indigo-500/12 text-indigo-600 dark:text-indigo-400 border-indigo-500/25',
                  title: 'PWA, Reminders & Full Control',
                  desc: 'Install to your home screen with offline shell, polite reminders (Email 2/wk, Push 3/wk), CSV export, and instant self-service deletion.',
                },
              ].map((feat) => (
                <div
                  key={feat.title}
                  className="p-6 rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 space-y-3 shadow-xs hover:border-[var(--primary)]/40 transition-colors"
                >
                  <div className={`w-10 h-10 rounded-xl border flex items-center justify-center ${feat.color}`}>
                    <span className="material-symbols-outlined text-[22px]">{feat.icon}</span>
                  </div>
                  <h3 className="font-heading text-base font-bold text-[var(--on-surface)]">
                    {feat.title}
                  </h3>
                  <p className="text-sm text-[var(--on-surface-variant)] leading-relaxed">
                    {feat.desc}
                  </p>
                </div>
              ))}
            </div>

            {/* Highlighted Flagship Capabilities */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5 mt-5">
              <div className="p-6 rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--primary)]/35 space-y-3 shadow-xs hover:border-[var(--primary)]/55 transition-colors">
                <div className="flex items-center justify-between gap-2">
                  <div className="w-10 h-10 rounded-xl border bg-[var(--primary)]/12 text-[var(--primary)] border-[var(--primary)]/25 flex items-center justify-center">
                    <span className="material-symbols-outlined text-[22px]">groups</span>
                  </div>
                  <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[var(--primary)]/12 text-[var(--primary)] border border-[var(--primary)]/25">
                    New
                  </span>
                </div>
                <h3 className="font-heading text-base font-bold text-[var(--on-surface)]">
                  Collaborative Groups &amp; Projects
                </h3>
                <p className="text-sm text-[var(--on-surface-variant)] leading-relaxed">
                  Attach up to 4 compressed receipt photos per expense (5 MB limit), require &gt;50% teammate approval (at least 2 of 3+), auto-reject unreachable expenses, and simplify group settlements into minimum &ldquo;who pays whom&rdquo; transfers.
                </p>
              </div>

              <div className="p-6 rounded-2xl bg-[var(--surface-container-lowest)] border border-emerald-500/35 space-y-3 shadow-xs hover:border-emerald-500/55 transition-colors">
                <div className="flex items-center justify-between gap-2">
                  <div className="w-10 h-10 rounded-xl border bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 border-emerald-500/25 flex items-center justify-center">
                    <span className="material-symbols-outlined text-[22px]">edit_note</span>
                  </div>
                  <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25">
                    New
                  </span>
                </div>
                <h3 className="font-heading text-base font-bold text-[var(--on-surface)]">
                  Counterparty Edit Suggestions
                </h3>
                <p className="text-sm text-[var(--on-surface-variant)] leading-relaxed">
                  Spot a typo in a pending transaction amount, currency, interest rule, or due date? Suggest an edit with a live diff preview—the owner gets notified and approves with one tap before final acceptance.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Everything Included — At a Glance Specs */}
        <section id="specs" className="scroll-mt-20 py-16 border-b border-[var(--outline-variant)]/20">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="text-center max-w-3xl mx-auto mb-12">
              <p className="text-xs font-bold text-[var(--primary)] uppercase tracking-wider mb-2">
                Full Specification Sheet
              </p>
              <h2 className="font-heading text-2xl sm:text-3xl md:text-4xl font-extrabold text-[var(--on-surface)] tracking-tight">
                Everything included — at a glance.
              </h2>
              <p className="mt-3 text-sm sm:text-base text-[var(--on-surface-variant)]">
                Exact thresholds, supported currencies, security guarantees, and ownership tools.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
              <div className="p-6 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30 space-y-3">
                <div className="flex items-center gap-2 text-[var(--primary)] font-heading font-bold text-sm">
                  <span className="material-symbols-outlined text-[18px]">how_to_vote</span>
                  <span>Consensus &amp; Groups</span>
                </div>
                <ul className="space-y-2 text-xs sm:text-sm text-[var(--on-surface-variant)]">
                  <li className="flex items-start gap-2">
                    <span className="material-symbols-outlined text-[15px] text-emerald-500 shrink-0 mt-0.5">check_circle</span>
                    <span>1 member: auto &bull; 2: 1 vote</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="material-symbols-outlined text-[15px] text-emerald-500 shrink-0 mt-0.5">check_circle</span>
                    <span>3–4: 2 votes &bull; 5–6: 3 &bull; 7: 4</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="material-symbols-outlined text-[15px] text-emerald-500 shrink-0 mt-0.5">check_circle</span>
                    <span>Up to 4 receipt photos / 5 MB each</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="material-symbols-outlined text-[15px] text-emerald-500 shrink-0 mt-0.5">check_circle</span>
                    <span>Min-transfer integer-cent equalizer</span>
                  </li>
                </ul>
              </div>

              <div className="p-6 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30 space-y-3">
                <div className="flex items-center gap-2 text-teal-600 dark:text-teal-400 font-heading font-bold text-sm">
                  <span className="material-symbols-outlined text-[18px]">currency_exchange</span>
                  <span>Currencies &amp; Interest</span>
                </div>
                <ul className="space-y-2 text-xs sm:text-sm text-[var(--on-surface-variant)]">
                  <li className="flex items-start gap-2">
                    <span className="material-symbols-outlined text-[15px] text-emerald-500 shrink-0 mt-0.5">check_circle</span>
                    <span>INR ₹, USD $, EUR €, GBP £, JPY ¥</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="material-symbols-outlined text-[15px] text-emerald-500 shrink-0 mt-0.5">check_circle</span>
                    <span>CAD C$, AUD A$, SGD S$, AED</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="material-symbols-outlined text-[15px] text-emerald-500 shrink-0 mt-0.5">check_circle</span>
                    <span>0%, Simple &amp; Compound APR (D/W/M/Y)</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="material-symbols-outlined text-[15px] text-emerald-500 shrink-0 mt-0.5">check_circle</span>
                    <span>Smart Avalanche bulk settlement</span>
                  </li>
                </ul>
              </div>

              <div className="p-6 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30 space-y-3">
                <div className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400 font-heading font-bold text-sm">
                  <span className="material-symbols-outlined text-[18px]">lock</span>
                  <span>Privacy &amp; Security</span>
                </div>
                <ul className="space-y-2 text-xs sm:text-sm text-[var(--on-surface-variant)]">
                  <li className="flex items-start gap-2">
                    <span className="material-symbols-outlined text-[15px] text-emerald-500 shrink-0 mt-0.5">check_circle</span>
                    <span>exact_match &amp; invite_only lookup</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="material-symbols-outlined text-[15px] text-emerald-500 shrink-0 mt-0.5">check_circle</span>
                    <span>PostgreSQL Row-Level Security</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="material-symbols-outlined text-[15px] text-emerald-500 shrink-0 mt-0.5">check_circle</span>
                    <span>Masked public links &amp; Privacy Blur</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="material-symbols-outlined text-[15px] text-emerald-500 shrink-0 mt-0.5">check_circle</span>
                    <span>India DPDP Act 2023 compliant</span>
                  </li>
                </ul>
              </div>

              <div className="p-6 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30 space-y-3">
                <div className="flex items-center gap-2 text-indigo-600 dark:text-indigo-400 font-heading font-bold text-sm">
                  <span className="material-symbols-outlined text-[18px]">notifications_active</span>
                  <span>Notifications &amp; Ownership</span>
                </div>
                <ul className="space-y-2 text-xs sm:text-sm text-[var(--on-surface-variant)]">
                  <li className="flex items-start gap-2">
                    <span className="material-symbols-outlined text-[15px] text-emerald-500 shrink-0 mt-0.5">check_circle</span>
                    <span>Capped Email 2/wk &amp; Push 3/wk</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="material-symbols-outlined text-[15px] text-emerald-500 shrink-0 mt-0.5">check_circle</span>
                    <span>Installable PWA + offline shell</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="material-symbols-outlined text-[15px] text-emerald-500 shrink-0 mt-0.5">check_circle</span>
                    <span>CSV export &amp; instant deletion</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="material-symbols-outlined text-[15px] text-emerald-500 shrink-0 mt-0.5">check_circle</span>
                    <span>MIT Open Source &bull; $0 forever</span>
                  </li>
                </ul>
              </div>
            </div>
          </div>
        </section>

        {/* Use-Case Comparison */}
        <section className="py-16 border-b border-[var(--outline-variant)]/20">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="text-center max-w-3xl mx-auto mb-12">
              <p className="text-xs font-bold text-[var(--primary)] uppercase tracking-wider mb-2">
                Three Ways People Share Money
              </p>
              <h2 className="font-heading text-2xl sm:text-3xl md:text-4xl font-extrabold text-[var(--on-surface)] tracking-tight">
                More than splitting the dinner bill.
              </h2>
              <p className="mt-3 text-sm sm:text-base text-[var(--on-surface-variant)]">
                Handle casual splits, multi-person trips and projects, or personal loans with agreed terms and interest.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 max-w-6xl mx-auto">
              <div className="p-6 sm:p-7 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30 space-y-4">
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-bold bg-amber-500/15 text-amber-700 dark:text-amber-400 border border-amber-500/30">
                  <span className="material-symbols-outlined text-[15px]">call_split</span>
                  <span>Quick Bill Splits</span>
                </div>
                <h3 className="font-heading text-xl font-bold text-[var(--on-surface)]">
                  Split dinners, rent, and shared bills
                </h3>
                <ul className="space-y-2.5 text-sm text-[var(--on-surface-variant)]">
                  <li className="flex items-start gap-2.5">
                    <span className="material-symbols-outlined text-[18px] text-emerald-500 shrink-0 mt-0.5">check_circle</span>
                    <span>Divide expenses equally or by custom share amounts across any group.</span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="material-symbols-outlined text-[18px] text-emerald-500 shrink-0 mt-0.5">check_circle</span>
                    <span>Automatically net out reciprocal IOUs between the same two friends.</span>
                  </li>
                </ul>
                <div className="pt-2">
                  <a href="#screenshots-split" className="text-sm font-bold text-[var(--primary)] hover:underline inline-flex items-center gap-1 min-h-[44px]">
                    <span>Try the Split Bills demo</span>
                    <span className="material-symbols-outlined text-[16px]">arrow_forward</span>
                  </a>
                </div>
              </div>

              <div className="p-6 sm:p-7 rounded-2xl bg-[var(--surface-container-low)] border border-emerald-500/35 space-y-4 shadow-xs">
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                  <span className="material-symbols-outlined text-[15px]">groups</span>
                  <span>Groups &amp; Projects</span>
                </div>
                <h3 className="font-heading text-xl font-bold text-[var(--on-surface)]">
                  Shared trips with majority consensus
                </h3>
                <ul className="space-y-2.5 text-sm text-[var(--on-surface-variant)]">
                  <li className="flex items-start gap-2.5">
                    <span className="material-symbols-outlined text-[18px] text-emerald-500 shrink-0 mt-0.5">check_circle</span>
                    <span>Attach receipt photos and require &gt;50% teammate approval (at least 2 of 3+).</span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="material-symbols-outlined text-[18px] text-emerald-500 shrink-0 mt-0.5">check_circle</span>
                    <span>Auto-calculate the fewest &ldquo;who pays whom&rdquo; transfers to settle the whole group.</span>
                  </li>
                </ul>
                <div className="pt-2">
                  <a href="#screenshots-groups" className="text-sm font-bold text-[var(--primary)] hover:underline inline-flex items-center gap-1 min-h-[44px]">
                    <span>Try the Groups demo</span>
                    <span className="material-symbols-outlined text-[16px]">arrow_forward</span>
                  </a>
                </div>
              </div>

              <div className="p-6 sm:p-7 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--primary)]/35 space-y-4 shadow-xs">
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-bold bg-[var(--primary)]/12 text-[var(--primary)] border border-[var(--primary)]/30">
                  <span className="material-symbols-outlined text-[15px]">handshake</span>
                  <span>Personal Loans &amp; Agreements</span>
                </div>
                <h3 className="font-heading text-xl font-bold text-[var(--on-surface)]">
                  Confirm terms, edits, and every repayment
                </h3>
                <ul className="space-y-2.5 text-sm text-[var(--on-surface-variant)]">
                  <li className="flex items-start gap-2.5">
                    <span className="material-symbols-outlined text-[18px] text-emerald-500 shrink-0 mt-0.5">check_circle</span>
                    <span>Suggest edits to an amount or date—the owner approves with one tap before acceptance.</span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="material-symbols-outlined text-[18px] text-emerald-500 shrink-0 mt-0.5">check_circle</span>
                    <span>Choose 0%, Simple, or Compound APR plus verified repayment receipts and shareable proof links.</span>
                  </li>
                </ul>
                <div className="pt-2">
                  <a href="#screenshots-detail" className="text-sm font-bold text-[var(--primary)] hover:underline inline-flex items-center gap-1 min-h-[44px]">
                    <span>Try the Receipts demo</span>
                    <span className="material-symbols-outlined text-[16px]">arrow_forward</span>
                  </a>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Interactive Demo Sandbox */}
        <section id="screenshots" className="scroll-mt-20 py-20">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="text-center max-w-3xl mx-auto mb-10">
              <p className="text-xs font-bold text-[var(--primary)] uppercase tracking-wider mb-2">
                Interactive Demo
              </p>
              <h2 className="font-heading text-3xl sm:text-4xl font-extrabold text-[var(--on-surface)] tracking-tight">
                Try DebtSync right in your browser.
              </h2>
              <p className="mt-3 text-sm sm:text-base text-[var(--on-surface-variant)]">
                Switch across all 8 tabs—approve group expenses, adjust split totals, inspect analytics, and verify receipts—no signup required.
              </p>
            </div>

            <LandingPreviewShowcase samplePublicShareUrl={SAMPLE_PUBLIC_SHARE_URL} />
          </div>
        </section>

        {/* How It Works */}
        <section id="how-it-works" className="scroll-mt-20 py-20 bg-[var(--surface-container-low)] border-y border-[var(--outline-variant)]/20">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="text-center max-w-3xl mx-auto mb-16">
              <p className="text-xs font-bold text-[var(--primary)] uppercase tracking-wider mb-2">
                Simple Workflow
              </p>
              <h2 className="font-heading text-3xl sm:text-4xl font-extrabold text-[var(--on-surface)] tracking-tight">
                How DebtSync works in 3 steps
              </h2>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              {[
                {
                  step: '01',
                  title: 'Add a Loan, Split Bill, or Group Expense',
                  desc: 'Enter the amount in any of 9 currencies, pick private contacts or create a group, attach receipt photos, and optionally set a due date or APR.',
                },
                {
                  step: '02',
                  title: 'Confirm, Vote, or Suggest Edits',
                  desc: 'Friends review the exact terms or receipt—suggest edits on pending loans in one tap, or reach >50% majority teammate approval inside groups.',
                },
                {
                  step: '03',
                  title: 'Record & Verify Settlements',
                  desc: 'Pay directly via UPI QR, cash, or bank transfer using the fewest auto-calculated transfers, log the reference tag, and confirm with 1 tap.',
                },
              ].map((item) => (
                <div
                  key={item.step}
                  className="p-6 rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 space-y-3 shadow-xs"
                >
                  <div className="w-10 h-10 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] font-mono font-bold flex items-center justify-center text-sm shadow-sm">
                    {item.step}
                  </div>
                  <h3 className="font-heading text-lg font-bold text-[var(--on-surface)]">
                    {item.title}
                  </h3>
                  <p className="text-sm text-[var(--on-surface-variant)] leading-relaxed">
                    {item.desc}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Live Public Share Receipt Demo */}
        <section id="live-demo" className="scroll-mt-20 py-20">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="p-8 md:p-12 rounded-3xl bg-gradient-to-br from-[var(--surface-container)] via-[var(--surface-container-low)] to-[var(--surface-container-lowest)] border border-[var(--primary)]/30 shadow-xl space-y-6">
              <div className="max-w-3xl space-y-3">
                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-[var(--primary)]/12 text-[var(--primary)] border border-[var(--primary)]/25">
                  <span className="material-symbols-outlined text-[15px]">receipt_long</span>
                  <span>Live Receipt Example</span>
                </div>
                <h2 className="font-heading text-2xl sm:text-3xl md:text-4xl font-extrabold text-[var(--on-surface)]">
                  See a Real Public Share Receipt
                </h2>
                <p className="text-sm sm:text-base text-[var(--on-surface-variant)] leading-relaxed">
                  Anyone with a public share link can inspect verified repayment history without logging in. Email addresses stay masked (<span className="font-mono text-[var(--primary)]">s***k@domain.com</span>) and private notes remain hidden.
                </p>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 pt-2">
                <a
                  href={SAMPLE_PUBLIC_SHARE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-6 py-3.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-sm font-bold hover:opacity-90 active:scale-95 transition-all shadow-md flex items-center justify-center gap-2 min-h-[48px]"
                >
                  <span className="material-symbols-outlined text-[18px]">receipt_long</span>
                  <span>Open Sample Receipt</span>
                </a>
                <CopyReceiptButton url={SAMPLE_PUBLIC_SHARE_URL} />
              </div>
            </div>
          </div>
        </section>

        {/* FAQ */}
        <section id="faq" className="scroll-mt-20 py-20 bg-[var(--surface-container-low)] border-t border-[var(--outline-variant)]/20">
          <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="text-center mb-12">
              <p className="text-xs font-bold text-[var(--primary)] uppercase tracking-wider mb-2">
                Questions &amp; Answers
              </p>
              <h2 className="font-heading text-3xl sm:text-4xl font-extrabold text-[var(--on-surface)] tracking-tight">
                Frequently Asked Questions
              </h2>
            </div>

            <div className="space-y-3">
              {FAQ_ITEMS.map((item, idx) => (
                <details
                  key={item.q}
                  open={idx === 0}
                  className="group rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 open:border-[var(--primary)]/40 transition-colors overflow-hidden"
                >
                  <summary className="list-none [&::-webkit-details-marker]:hidden cursor-pointer px-5 sm:px-6 py-4 min-h-[56px] flex items-center justify-between gap-4 font-heading text-base font-bold text-[var(--on-surface)] hover:bg-[var(--surface-container-low)]/60 transition-colors">
                    <span>{item.q}</span>
                    <span className="material-symbols-outlined text-[20px] text-[var(--on-surface-variant)] shrink-0 transition-transform duration-200 group-open:rotate-180">
                      expand_more
                    </span>
                  </summary>
                  <div className="px-5 sm:px-6 pb-5 pt-1 text-sm text-[var(--on-surface-variant)] leading-relaxed border-t border-[var(--outline-variant)]/15">
                    {item.a}
                  </div>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* Final CTA */}
        <section className="py-20 text-center relative overflow-hidden">
          <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6">
            <h2 className="font-heading text-3xl sm:text-4xl md:text-5xl font-extrabold text-[var(--on-surface)] tracking-tight">
              Ready to keep shared money simple?
            </h2>
            <p className="text-sm sm:text-base text-[var(--on-surface-variant)] max-w-xl mx-auto leading-relaxed">
              Join DebtSync free. Run consensus groups, split bills, log loans, suggest edits, and verify every settlement.
            </p>
            <LandingAuthCtas variant="footer" samplePublicShareUrl={SAMPLE_PUBLIC_SHARE_URL} />
          </div>
        </section>
      </main>

      <PublicFooter />
    </div>
  );
}
