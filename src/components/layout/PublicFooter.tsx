'use client';

import React, { useSyncExternalStore } from 'react';
import Link from 'next/link';
import { BrandLogo } from '@/components/ui/BrandLogo';

function subscribeStorage(callback: () => void) {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener('storage', callback);
  return () => window.removeEventListener('storage', callback);
}

function getKeepHomeQuerySnapshot(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  const hasHome =
    params.get('home') === 'true' ||
    params.get('stay') === 'true' ||
    params.get('preview') === 'true';
  let stored = false;
  let hasCachedProfile = false;
  try {
    stored = sessionStorage.getItem('debtsync_viewing_public_site') === 'true';
  } catch {}
  try {
    hasCachedProfile = Boolean(localStorage.getItem('debtsync_cached_profile'));
  } catch {}
  return hasHome || stored || hasCachedProfile;
}

export function PublicFooter() {
  const shouldKeepHomeQuery = useSyncExternalStore(
    subscribeStorage,
    getKeepHomeQuerySnapshot,
    () => false
  );

  const homeHref = shouldKeepHomeQuery ? '/?home=true' : '/';
  const privacyHref = shouldKeepHomeQuery ? '/privacy?home=true' : '/privacy';
  const termsHref = shouldKeepHomeQuery ? '/terms?home=true' : '/terms';
  const contactHref = shouldKeepHomeQuery ? '/contact?home=true' : '/contact';

  return (
    <footer className="border-t border-[var(--outline-variant)]/25 bg-[var(--surface-container-low)] text-[var(--on-surface-variant)] pb-[env(safe-area-inset-bottom,0px)] transition-colors">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 md:py-16">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-8 md:gap-12">
          {/* Brand Info & Mission */}
          <div className="col-span-2 md:col-span-1 space-y-4">
            <BrandLogo size="md" tagline="Synced Ledgers" href={homeHref} />
            <p className="text-sm leading-relaxed text-[var(--on-surface-variant)]">
              Free, open-source app to split everyday expenses and track personal loans with friends—with mutual confirmation and zero awkwardness.
            </p>
            <div className="flex items-center gap-2 pt-1">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                <span>Open Source &bull; MIT</span>
              </span>
            </div>
          </div>

          {/* Product Links — distinct anchor targets */}
          <div className="space-y-3 text-sm">
            <h2 className="font-heading font-bold text-sm text-[var(--on-surface)] tracking-wide">
              Product
            </h2>
            <ul className="space-y-2">
              <li>
                <Link
                  href={shouldKeepHomeQuery ? '/?home=true#whats-new' : '/#whats-new'}
                  className="hover:text-[var(--primary)] transition-colors"
                >
                  What&apos;s New
                </Link>
              </li>
              <li>
                <Link
                  href={shouldKeepHomeQuery ? '/?home=true#features' : '/#features'}
                  className="hover:text-[var(--primary)] transition-colors"
                >
                  Features &amp; Split Bills
                </Link>
              </li>
              <li>
                <Link
                  href={shouldKeepHomeQuery ? '/?home=true#screenshots-groups' : '/#screenshots-groups'}
                  className="hover:text-[var(--primary)] transition-colors"
                >
                  Groups &amp; Consensus
                </Link>
              </li>
              <li>
                <Link
                  href={shouldKeepHomeQuery ? '/?home=true#screenshots' : '/#screenshots'}
                  className="hover:text-[var(--primary)] transition-colors"
                >
                  Interactive Preview
                </Link>
              </li>
              <li>
                <Link
                  href={shouldKeepHomeQuery ? '/?home=true#how-it-works' : '/#how-it-works'}
                  className="hover:text-[var(--primary)] transition-colors"
                >
                  How It Works
                </Link>
              </li>
              <li>
                <Link
                  href={shouldKeepHomeQuery ? '/?home=true#live-demo' : '/#live-demo'}
                  className="hover:text-[var(--primary)] transition-colors"
                >
                  Sample Receipt Link
                </Link>
              </li>
              <li>
                <Link
                  href={shouldKeepHomeQuery ? '/?home=true#faq' : '/#faq'}
                  className="hover:text-[var(--primary)] transition-colors"
                >
                  Trust Score &amp; FAQ
                </Link>
              </li>
            </ul>
          </div>

          {/* Legal & Governance */}
          <div className="space-y-3 text-sm">
            <h2 className="font-heading font-bold text-sm text-[var(--on-surface)] tracking-wide">
              Trust &amp; Legal
            </h2>
            <ul className="space-y-2">
              <li>
                <Link href={privacyHref} className="hover:text-[var(--primary)] transition-colors">
                  Privacy Policy
                </Link>
              </li>
              <li>
                <Link href={termsHref} className="hover:text-[var(--primary)] transition-colors">
                  Terms of Service
                </Link>
              </li>
              <li>
                <Link
                  href={shouldKeepHomeQuery ? '/privacy?home=true#dpdp' : '/privacy#dpdp'}
                  className="hover:text-[var(--primary)] transition-colors"
                >
                  DPDP Act Compliance
                </Link>
              </li>
              <li>
                <Link
                  href={shouldKeepHomeQuery ? '/privacy?home=true#data-deletion' : '/privacy#data-deletion'}
                  className="hover:text-[var(--primary)] transition-colors"
                >
                  Account Deletion
                </Link>
              </li>
              <li>
                <Link
                  href={shouldKeepHomeQuery ? '/terms?home=true#disclaimer' : '/terms#disclaimer'}
                  className="hover:text-[var(--primary)] transition-colors"
                >
                  Ledger Disclaimer
                </Link>
              </li>
            </ul>
          </div>

          {/* Support & Community */}
          <div className="col-span-2 md:col-span-1 space-y-3 text-sm">
            <h2 className="font-heading font-bold text-sm text-[var(--on-surface)] tracking-wide">
              Support &amp; Community
            </h2>
            <ul className="space-y-2">
              <li>
                <Link href={contactHref} className="hover:text-[var(--primary)] transition-colors">
                  Contact Support
                </Link>
              </li>
              <li>
                <a
                  href="mailto:support@satya-nayak.dev"
                  className="hover:text-[var(--primary)] transition-colors flex items-center gap-1.5"
                >
                  <span className="material-symbols-outlined text-[15px]">mail</span>
                  <span>support@satya-nayak.dev</span>
                </a>
              </li>
              <li>
                <a
                  href="mailto:contact@satya-nayak.dev"
                  className="hover:text-[var(--primary)] transition-colors flex items-center gap-1.5"
                >
                  <span className="material-symbols-outlined text-[15px]">alternate_email</span>
                  <span>contact@satya-nayak.dev</span>
                </a>
              </li>
              <li>
                <a
                  href="https://github.com/Satya-Siba-Nayak/Debt-Sync"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:text-[var(--primary)] transition-colors flex items-center gap-1.5"
                >
                  <span className="material-symbols-outlined text-[15px]">code</span>
                  <span>GitHub Repository</span>
                </a>
              </li>
              <li>
                <a
                  href="https://github.com/Satya-Siba-Nayak/Debt-Sync/issues"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:text-[var(--primary)] transition-colors flex items-center gap-1.5"
                >
                  <span className="material-symbols-outlined text-[15px]">bug_report</span>
                  <span>Report an Issue</span>
                </a>
              </li>
            </ul>
          </div>
        </div>

        {/* Bottom Bar */}
        <div className="mt-10 md:mt-12 pt-6 md:pt-8 border-t border-[var(--outline-variant)]/20 flex flex-col md:flex-row items-center justify-between gap-4 text-xs">
          <p className="text-[var(--on-surface-variant)] text-center md:text-left">
            &copy; {new Date().getFullYear()} DebtSync. Built by{' '}
            <a
              href="https://github.com/Satya-Siba-Nayak"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[var(--primary)] font-semibold hover:underline"
            >
              Satya Siba Nayak
            </a>{' '}
            and{' '}
            <a
              href="https://github.com/jaiswalsneha7"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[var(--primary)] font-semibold hover:underline"
            >
              Sneha Jaiswal
            </a>
            .
          </p>
          <div className="flex flex-wrap items-center justify-center gap-4 text-xs text-[var(--on-surface-variant)]">
            <Link href={privacyHref} className="hover:text-[var(--primary)] hover:underline">
              Privacy
            </Link>
            <span>&bull;</span>
            <Link href={termsHref} className="hover:text-[var(--primary)] hover:underline">
              Terms
            </Link>
            <span>&bull;</span>
            <Link href={contactHref} className="hover:text-[var(--primary)] hover:underline">
              Contact
            </Link>
            <span>&bull;</span>
            <a
              href="/llms.txt"
              className="hover:text-[var(--primary)] hover:underline"
            >
              llms.txt
            </a>
            <span>&bull;</span>
            <a
              href="https://debt-sync.satya-nayak.dev/share?id=81d9115e-d237-49eb-8be5-16bb3a9ea408&token=gsh_hitjra5bqn7dy2tsdf"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[var(--primary)] font-medium hover:underline"
            >
              Sample Receipt
            </a>
          </div>
        </div>
      </div>
    </footer>
  );
}
