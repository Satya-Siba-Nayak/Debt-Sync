'use client';

import { useState, Suspense } from 'react';
import { createClient } from '@/lib/supabase/client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { PhoneInput } from '@/components/ui/PhoneInput';
import { checkIdentifierConflict } from '@/lib/utils/profile-lookup';
import { claimUserProfile, ClaimProfileOptions } from '@/lib/utils/claim-profile';
import { checkAuthRateLimit } from '@/lib/utils/rate-limit';
import { ERROR_CODES, formatErrorWithCode, parseAuthError } from '@/lib/constants/error-codes';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import { BrandLogo } from '@/components/ui/BrandLogo';
import { Modal } from '@/components/ui/Modal';
import { isSameEmail } from '@/lib/utils/email-normalize';

function maskEmailAddress(email?: string | null): string {
  if (!email || !email.includes('@')) return 'Protected Email';
  const [local, domain] = email.split('@');
  if (local.length <= 1) return `${local[0] || '*'}***@${domain}`;
  return `${local[0]}***${local.slice(-1)}@${domain}`;
}

function sanitizeRedirectDest(raw: string | null | undefined): string {
  if (!raw) return '/dash';
  let target = raw.trim().replace(/[\u0000-\u001F\u007F]/g, '');
  try {
    if (
      target.includes('%2F') ||
      target.includes('%2f') ||
      target.includes('%5C') ||
      target.includes('%5c')
    ) {
      target = decodeURIComponent(target);
    }
  } catch {}

  if (target.startsWith('http://') || target.startsWith('https://')) {
    try {
      const parsed = new URL(target);
      const rel = `${parsed.pathname}${parsed.search}${parsed.hash}`;
      if (rel.startsWith('/') && !rel.startsWith('//') && !rel.startsWith('/\\')) {
        return rel === '/' ? '/dash' : rel;
      }
      return '/dash';
    } catch {
      return '/dash';
    }
  }

  if (target.startsWith('/') && !target.startsWith('//') && !target.startsWith('/\\')) {
    return target === '/' ? '/dash' : target;
  }
  return '/dash';
}

function SignupContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const nextUrl = sanitizeRedirectDest(searchParams.get('next'));
  const initialEmail = searchParams.get('email') || '';
  const initialPhone = searchParams.get('phone') || '';

  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState(initialPhone);
  const [showPassword, setShowPassword] = useState(false);
  const [notifyEmail, setNotifyEmail] = useState(true);
  const [notifyPush, setNotifyPush] = useState(true);
  const [optInSmsRcs, setOptInSmsRcs] = useState(false);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [ghostPrompt, setGhostPrompt] = useState<{
    ghostId: string;
    ghostEmail: string;
    cleanEmail: string;
    cleanPhone: string;
  } | null>(null);
  const [resolutionMode, setResolutionMode] = useState<'update' | 'secondary_keep'>('update');

  const supabase = createClient();

  const executeSignup = async (ghostOptions?: ClaimProfileOptions) => {
    setLoading(true);
    setError('');
    setMessage('');

    const cleanEmail = email.trim().toLowerCase();
    const cleanPhone = phone.trim();

    const rateCheck = await checkAuthRateLimit('signup', cleanEmail);
    if (!rateCheck.allowed) {
      setError(
        rateCheck.message ||
          formatErrorWithCode(
            'Rate limit reached. Please try again later.',
            rateCheck.code || ERROR_CODES.AUTH_RATE_LIMIT_SESSION_1H
          )
      );
      setLoading(false);
      return;
    }

    const { data, error: authError } = await supabase.auth.signUp({
      email: cleanEmail,
      password,
      options: {
        emailRedirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(nextUrl)}`,
        data: {
          full_name: fullName.trim(),
          phone: cleanPhone || null,
          notify_email: notifyEmail,
          notify_push: notifyPush,
          opt_in_communications: true,
          opt_in_sms_rcs: cleanPhone ? optInSmsRcs : false,
          resolve_ghost_id: ghostOptions?.ghostIdToMerge || null,
          resolve_mode: ghostOptions?.resolutionMode || null,
          ghost_email: ghostOptions?.ghostEmail || null,
        },
      },
    });

    if (authError) {
      const parsed = parseAuthError(authError);
      setError(formatErrorWithCode(parsed.message, parsed.code));
      setLoading(false);
    } else {
      setGhostPrompt(null);
      if (data.session && data.user) {
        await claimUserProfile(data.user, ghostOptions);
        router.push(nextUrl);
      } else {
        setMessage('Account created! Check your inbox for a confirmation link if needed.');
        setLoading(false);
      }
    }
  };

  const handleSignup = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    setMessage('');

    if (password.length < 6) {
      setError(
        formatErrorWithCode(
          'Password must be at least 6 characters long.',
          ERROR_CODES.AUTH_PASSWORD_TOO_SHORT
        )
      );
      setLoading(false);
      return;
    }

    const cleanEmail = email.trim().toLowerCase();
    const cleanPhone = phone.trim();
    const phoneDigits = cleanPhone.replace(/[^\d]/g, '');

    if (!notifyEmail && !notifyPush) {
      setError('Please keep at least one notification option enabled (Email or Push alerts).');
      setLoading(false);
      return;
    }

    // Phone is optional — only validate format if user entered one
    if (cleanPhone && phoneDigits.length < 7) {
      setError(
        formatErrorWithCode(
          'Please enter a valid phone number with at least 7 digits, or leave it blank.',
          ERROR_CODES.AUTH_INVALID_PHONE
        )
      );
      setLoading(false);
      return;
    }

    // Check identifier conflict cleanly via RPC-backed helper (avoids unnecessary full-table phone scan)
    const conflict = await checkIdentifierConflict(cleanEmail, cleanPhone || undefined);
    if (conflict.hasConflict) {
      if (
        conflict.isGhost &&
        conflict.conflictType === 'phone' &&
        conflict.conflictProfileId &&
        conflict.conflictEmail &&
        !isSameEmail(conflict.conflictEmail, cleanEmail) &&
        !conflict.conflictEmail.endsWith('@phone.debtsync.local')
      ) {
        setGhostPrompt({
          ghostId: conflict.conflictProfileId,
          ghostEmail: conflict.conflictEmail,
          cleanEmail,
          cleanPhone,
        });
        setLoading(false);
        return;
      }

      const code =
        conflict.conflictType === 'phone' || conflict.message?.toLowerCase().includes('phone')
          ? ERROR_CODES.AUTH_PHONE_EXISTS
          : ERROR_CODES.AUTH_EMAIL_EXISTS;
      setError(
        formatErrorWithCode(
          conflict.message || 'An account already exists with this email or phone number.',
          code
        )
      );
      setLoading(false);
      return;
    }

    await executeSignup();
  };

  return (
    <div className="min-h-screen bg-[var(--surface)] flex items-center justify-center p-4 sm:p-6 relative">
      <div className="fixed top-4 right-4 z-50">
        <ThemeToggle />
      </div>
      <div className="w-full max-w-md py-8 sm:py-0">
        {/* Brand Header */}
        <div className="flex flex-col items-center justify-center text-center mb-7">
          <BrandLogo size="xl" href="/" />
        </div>

        <div className="bg-[var(--surface-container-lowest)] rounded-2xl p-6 sm:p-8 border border-[var(--outline-variant)]/40 shadow-xl">
          <h1 className="font-heading text-xl font-bold text-[var(--on-surface)] mb-1">
            Create Account
          </h1>
          <p className="text-sm text-[var(--on-surface-variant)] mb-6">
            Start splitting expenses and tracking personal loans for free
          </p>

          <form onSubmit={handleSignup} className="space-y-4">
            <div>
              <label
                htmlFor="signup-full-name"
                className="text-xs font-semibold text-[var(--on-surface-variant)] block mb-1.5"
              >
                Full Name
              </label>
              <input
                id="signup-full-name"
                type="text"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="e.g. Alex Rivera"
                autoComplete="name"
                required
                className="w-full px-4 py-3 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/50 bg-[var(--surface)] text-[var(--on-surface)] focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--primary)]/20 outline-none transition-all text-base md:text-sm font-medium"
              />
            </div>

            <div>
              <label
                htmlFor="signup-email"
                className="text-xs font-semibold text-[var(--on-surface-variant)] block mb-1.5"
              >
                Email Address
              </label>
              <input
                id="signup-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                autoComplete="email"
                required
                className="w-full px-4 py-3 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/50 bg-[var(--surface)] text-[var(--on-surface)] focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--primary)]/20 outline-none transition-all text-base md:text-sm font-medium"
              />
            </div>

            <div>
              <label
                htmlFor="signup-password"
                className="text-xs font-semibold text-[var(--on-surface-variant)] block mb-1.5"
              >
                Password
              </label>
              <div className="relative">
                <input
                  id="signup-password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="At least 6 characters"
                  autoComplete="new-password"
                  required
                  className="w-full px-4 py-3 pr-12 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/50 bg-[var(--surface)] text-[var(--on-surface)] focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--primary)]/20 outline-none transition-all text-base md:text-sm font-medium"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="w-11 h-11 absolute right-0 top-1/2 -translate-y-1/2 flex items-center justify-center text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[20px]">
                    {showPassword ? 'visibility_off' : 'visibility'}
                  </span>
                </button>
              </div>
            </div>

            <div>
              <label
                htmlFor="signup-phone"
                className="text-xs font-semibold text-[var(--on-surface-variant)] block mb-1.5"
              >
                Phone Number{' '}
                <span className="font-normal text-[var(--on-surface-variant)]/80">(optional)</span>
              </label>
              <PhoneInput
                id="signup-phone"
                value={phone}
                onChange={setPhone}
                defaultCountryCode="+91"
                autoComplete="tel-national"
                ariaDescribedBy="signup-phone-help"
              />
              <p id="signup-phone-help" className="mt-1.5 text-xs text-[var(--on-surface-variant)] leading-snug">
                Helps friends find you and automatically matches records sent to your phone number.
              </p>
            </div>

            {/* Notification Preferences */}
            <div className="p-3.5 rounded-xl bg-[var(--surface-container)]/70 border border-[var(--outline-variant)]/30 space-y-2.5">
              <span className="text-xs font-semibold text-[var(--on-surface)] block">
                Notification Preferences
              </span>

              <div className="space-y-2">
                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={notifyEmail}
                    onChange={(e) => setNotifyEmail(e.target.checked)}
                    className="mt-0.5 w-4 h-4 rounded accent-[var(--primary)] shrink-0 cursor-pointer"
                  />
                  <span className="text-xs text-[var(--on-surface-variant)] leading-snug">
                    <strong className="text-[var(--on-surface)]">Email receipts &amp; alerts</strong>{' '}
                    — confirmation links, reminders &amp; repayment updates
                  </span>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={notifyPush}
                    onChange={(e) => setNotifyPush(e.target.checked)}
                    className="mt-0.5 w-4 h-4 rounded accent-[var(--primary)] shrink-0 cursor-pointer"
                  />
                  <span className="text-xs text-[var(--on-surface-variant)] leading-snug">
                    <strong className="text-[var(--on-surface)]">Browser &amp; mobile push alerts</strong>{' '}
                    — instant updates when someone confirms or repays
                  </span>
                </label>

                {phone.trim().length > 0 && (
                  <label className="flex items-start gap-2.5 pt-2 border-t border-[var(--outline-variant)]/20 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={optInSmsRcs}
                      onChange={(e) => setOptInSmsRcs(e.target.checked)}
                      className="mt-0.5 w-4 h-4 rounded accent-[var(--primary)] shrink-0 cursor-pointer"
                    />
                    <span className="text-xs text-[var(--on-surface-variant)] leading-snug">
                      <strong className="text-[var(--on-surface)]">SMS / WhatsApp alerts (optional)</strong>{' '}
                      — receive ledger notifications on your phone number. Reply STOP anytime.
                    </span>
                  </label>
                )}
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 px-4 min-h-[44px] bg-[var(--primary)] text-[var(--on-primary)] rounded-xl font-bold text-sm hover:opacity-90 active:scale-[0.99] transition-all disabled:opacity-50 shadow-md cursor-pointer mt-2"
            >
              {loading ? 'Creating account...' : 'Create Free Account'}
            </button>

            <p className="text-center text-xs text-[var(--on-surface-variant)] leading-relaxed pt-1">
              By creating an account, you agree to our{' '}
              <Link href="/terms" target="_blank" className="text-[var(--primary)] font-semibold hover:underline">
                Terms
              </Link>{' '}
              and{' '}
              <Link href="/privacy" target="_blank" className="text-[var(--primary)] font-semibold hover:underline">
                Privacy Policy
              </Link>
              . Zero ads or spam.
            </p>
          </form>

          {message && (
            <div className="mt-4 p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-xs space-y-2">
              <div className="flex items-center gap-2 font-bold text-sm">
                <span className="material-symbols-outlined text-emerald-500 text-[18px]">
                  mark_email_read
                </span>
                <span>Check your inbox</span>
              </div>
              <p className="leading-relaxed">{message}</p>
              <p className="text-[11px] opacity-90 leading-relaxed">
                Don&apos;t see it? Check your <strong>Spam / Junk folder</strong> and mark it as not spam for faster delivery.
              </p>
            </div>
          )}

          {error && (
            <div className="mt-4 p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-[var(--error)] text-xs leading-relaxed">
              {error}
            </div>
          )}
        </div>

        {/* Existing Ghost Account Phone Resolution Modal */}
        {ghostPrompt && (
          <Modal
            isOpen={Boolean(ghostPrompt)}
            onClose={() => setGhostPrompt(null)}
            title="Existing Ledger Found"
            subtitle={`Phone: ${ghostPrompt.cleanPhone}`}
            maxWidth="max-w-md"
          >
            <div className="space-y-4 text-xs">
              <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-[var(--on-surface)] space-y-1.5">
                <div className="flex items-center gap-2 font-bold text-sm text-amber-700 dark:text-amber-400">
                  <span className="material-symbols-outlined text-[18px]">contact_phone</span>
                  <span>Previous Activity Matched</span>
                </div>
                <p className="leading-relaxed text-[var(--on-surface-variant)]">
                  We found records linked to <strong>{ghostPrompt.cleanPhone}</strong> under{' '}
                  <strong>{maskEmailAddress(ghostPrompt.ghostEmail)}</strong>. Choose how to link them to{' '}
                  <strong>{ghostPrompt.cleanEmail}</strong>:
                </p>
              </div>

              <div className="space-y-2.5">
                <label
                  className={`p-3 rounded-xl border flex items-start gap-3 cursor-pointer transition-all ${
                    resolutionMode === 'update'
                      ? 'border-[var(--primary)] bg-[var(--primary)]/10 text-[var(--on-surface)]'
                      : 'border-[var(--outline-variant)]/30 bg-[var(--surface-container)] text-[var(--on-surface-variant)] hover:bg-[var(--surface-container-high)]'
                  }`}
                >
                  <input
                    type="radio"
                    name="resolution"
                    value="update"
                    checked={resolutionMode === 'update'}
                    onChange={() => setResolutionMode('update')}
                    className="mt-0.5 accent-[var(--primary)] cursor-pointer"
                  />
                  <div className="space-y-0.5 min-w-0">
                    <div className="font-bold text-xs text-[var(--on-surface)] flex items-center gap-1.5 flex-wrap">
                      <span>Use {ghostPrompt.cleanEmail}</span>
                      <span className="px-1.5 py-0.5 rounded text-[10px] bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 font-bold">
                        Recommended
                      </span>
                    </div>
                    <p className="leading-relaxed">
                      Move all pending loans and contacts directly to your new email address.
                    </p>
                  </div>
                </label>

                <label
                  className={`p-3 rounded-xl border flex items-start gap-3 cursor-pointer transition-all ${
                    resolutionMode === 'secondary_keep'
                      ? 'border-[var(--primary)] bg-[var(--primary)]/10 text-[var(--on-surface)]'
                      : 'border-[var(--outline-variant)]/30 bg-[var(--surface-container)] text-[var(--on-surface-variant)] hover:bg-[var(--surface-container-high)]'
                  }`}
                >
                  <input
                    type="radio"
                    name="resolution"
                    value="secondary_keep"
                    checked={resolutionMode === 'secondary_keep'}
                    onChange={() => setResolutionMode('secondary_keep')}
                    className="mt-0.5 accent-[var(--primary)] cursor-pointer"
                  />
                  <div className="space-y-0.5 min-w-0">
                    <div className="font-bold text-xs text-[var(--on-surface)]">
                      Keep previous email as alternate
                    </div>
                    <p className="leading-relaxed">
                      Set <strong>{ghostPrompt.cleanEmail}</strong> as primary and keep{' '}
                      <strong>{maskEmailAddress(ghostPrompt.ghostEmail)}</strong> linked so records sent to either email appear in your ledger.
                    </p>
                  </div>
                </label>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--outline-variant)]/20">
                <button
                  type="button"
                  onClick={() => setGhostPrompt(null)}
                  className="px-4 min-h-[44px] rounded-xl bg-[var(--surface-container)] hover:bg-[var(--surface-container-high)] text-[var(--on-surface)] font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() =>
                    executeSignup({
                      ghostIdToMerge: ghostPrompt.ghostId,
                      resolutionMode,
                      ghostEmail: ghostPrompt.ghostEmail,
                    })
                  }
                  className="px-4 min-h-[44px] rounded-xl bg-[var(--primary)] hover:opacity-90 text-[var(--on-primary)] font-bold cursor-pointer shadow-xs disabled:opacity-50"
                >
                  {loading ? 'Creating...' : 'Confirm & Create'}
                </button>
              </div>
            </div>
          </Modal>
        )}

        <p className="text-center text-sm text-[var(--on-surface-variant)] mt-6">
          Already have an account?{' '}
          <Link
            href={`/login${nextUrl && nextUrl !== '/dash' ? `?next=${encodeURIComponent(nextUrl)}` : ''}`}
            className="text-[var(--primary)] font-bold hover:underline"
          >
            Sign In
          </Link>
        </p>

        <div className="mt-8 pt-6 border-t border-[var(--outline-variant)]/20 flex flex-wrap items-center justify-center gap-3 text-xs text-[var(--on-surface-variant)]">
          <Link href="/" className="hover:text-[var(--primary)] transition-colors">
            Home
          </Link>
          <span>&bull;</span>
          <Link href="/privacy" className="hover:text-[var(--primary)] transition-colors">
            Privacy
          </Link>
          <span>&bull;</span>
          <Link href="/terms" className="hover:text-[var(--primary)] transition-colors">
            Terms
          </Link>
          <span>&bull;</span>
          <Link href="/contact" className="hover:text-[var(--primary)] transition-colors">
            Contact
          </Link>
        </div>
      </div>
    </div>
  );
}

export default function SignupPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[var(--surface)] flex items-center justify-center text-sm text-[var(--on-surface-variant)]">
          Loading...
        </div>
      }
    >
      <SignupContent />
    </Suspense>
  );
}
