'use client';

import { useState, Suspense } from 'react';
import { createClient } from '@/lib/supabase/client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { claimUserProfile } from '@/lib/utils/claim-profile';
import { checkAuthRateLimit, checkAccountStatusForLogin } from '@/lib/utils/rate-limit';
import { ERROR_CODES, formatErrorWithCode, parseAuthError } from '@/lib/constants/error-codes';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import { BrandLogo } from '@/components/ui/BrandLogo';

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

function buildSignupHref(nextUrl: string, emailValue: string): string {
  const qs = new URLSearchParams();
  if (nextUrl && nextUrl !== '/dash') qs.set('next', nextUrl);
  const trimmedEmail = emailValue.trim();
  if (trimmedEmail) qs.set('email', trimmedEmail);
  const query = qs.toString();
  return query ? `/signup?${query}` : '/signup';
}

function LoginContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const nextUrl = sanitizeRedirectDest(searchParams.get('next'));
  const initialEmail = searchParams.get('email') || searchParams.get('identifier') || '';
  const isDeleted = searchParams.get('deleted') === 'true';

  const [authMode, setAuthMode] = useState<'password' | 'magic_link'>('password');
  const [identifier, setIdentifier] = useState(initialEmail);
  const [primaryEmail, setPrimaryEmail] = useState(initialEmail);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState(
    isDeleted ? 'Your DebtSync account and personal records have been permanently deleted.' : ''
  );
  const [error, setError] = useState('');
  const [emailError, setEmailError] = useState('');
  const [emailRecommendation, setEmailRecommendation] = useState<{
    type: 'secondary' | 'not_found' | 'shadow';
    primaryEmail?: string;
  } | null>(null);
  const supabase = createClient();

  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    setMessage('');
    setEmailError('');
    setEmailRecommendation(null);

    const rawId = identifier.trim();
    if (!rawId) {
      setError(
        formatErrorWithCode(
          'Please enter your email or phone number.',
          ERROR_CODES.AUTH_INVALID_CREDENTIALS
        )
      );
      setLoading(false);
      return;
    }

    let targetEmail = rawId.toLowerCase();

    try {
      const { data: resolvedEmail, error: rpcErr } = await supabase.rpc(
        'resolve_login_identifier',
        { p_identifier: rawId }
      );
      if (!rpcErr && resolvedEmail) {
        targetEmail = resolvedEmail;
      }
    } catch {}

    const { data, error: authError } = await supabase.auth.signInWithPassword({
      email: targetEmail,
      password,
    });

    if (authError) {
      const parsed = parseAuthError(authError);
      setError(formatErrorWithCode(parsed.message, parsed.code));
      setLoading(false);
    } else {
      if (data?.user) {
        await claimUserProfile(data.user);
      }
      router.push(nextUrl);
    }
  };

  const handleMagicLinkLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    setMessage('');
    setEmailError('');
    setEmailRecommendation(null);

    const cleanEmail = primaryEmail.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setEmailError('Please enter a valid email address.');
      setLoading(false);
      return;
    }

    const accountStatus = await checkAccountStatusForLogin(cleanEmail);

    if (accountStatus.status === 'not_found') {
      setEmailError(
        formatErrorWithCode(
          'No DebtSync account found with this email',
          ERROR_CODES.AUTH_ACCOUNT_NOT_FOUND
        )
      );
      setEmailRecommendation({ type: 'not_found' });
      setLoading(false);
      return;
    }

    if (accountStatus.status === 'secondary') {
      setEmailError(
        formatErrorWithCode(
          'Please use your primary email address for magic links',
          ERROR_CODES.AUTH_MAGIC_LINK_USE_PRIMARY
        )
      );
      setEmailRecommendation({
        type: 'secondary',
        primaryEmail: accountStatus.primary_email,
      });
      setLoading(false);
      return;
    }

    if (accountStatus.status === 'shadow') {
      setEmailError(
        formatErrorWithCode(
          'Account setup pending. Please sign up to activate.',
          ERROR_CODES.AUTH_SHADOW_SETUP_PENDING
        )
      );
      setEmailRecommendation({ type: 'shadow' });
      setLoading(false);
      return;
    }

    const rateCheck = await checkAuthRateLimit('magic_link', cleanEmail);
    if (!rateCheck.allowed) {
      setError(
        formatErrorWithCode(
          rateCheck.message || 'Too many magic link requests. Please wait a while.',
          rateCheck.code || ERROR_CODES.AUTH_RATE_LIMIT_EMAIL_6H
        )
      );
      setLoading(false);
      return;
    }

    const { error: authError } = await supabase.auth.signInWithOtp({
      email: cleanEmail,
      options: {
        emailRedirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(nextUrl)}`,
      },
    });

    if (authError) {
      const parsed = parseAuthError(authError);
      const errMsg = authError.message.toLowerCase();
      if (errMsg.includes('not found') || errMsg.includes('invalid') || errMsg.includes('user')) {
        setEmailError(
          formatErrorWithCode(
            'No account found with this email address',
            ERROR_CODES.AUTH_ACCOUNT_NOT_FOUND
          )
        );
        setEmailRecommendation({ type: 'not_found' });
      } else {
        setError(formatErrorWithCode(parsed.message, parsed.code));
      }
    } else {
      setMessage('Check your email for the magic sign-in link!');
    }
    setLoading(false);
  };

  const handleForgotPassword = async () => {
    const rawId = identifier.trim();
    if (!rawId) {
      setError(
        formatErrorWithCode(
          'Enter your email or phone number first to reset your password.',
          ERROR_CODES.AUTH_INVALID_CREDENTIALS
        )
      );
      return;
    }
    setLoading(true);
    setError('');
    setMessage('');
    setEmailRecommendation(null);

    let targetEmail = rawId.toLowerCase();
    try {
      const { data: resolved } = await supabase.rpc('resolve_login_identifier', {
        p_identifier: rawId,
      });
      if (resolved) targetEmail = resolved;
    } catch {}

    const accountStatus = await checkAccountStatusForLogin(targetEmail);
    if (accountStatus.status === 'not_found') {
      setError(
        formatErrorWithCode(
          'No account found with this email or phone. Please sign up to create an account.',
          ERROR_CODES.AUTH_ACCOUNT_NOT_FOUND
        )
      );
      setLoading(false);
      return;
    }

    const rateCheck = await checkAuthRateLimit('password_reset', targetEmail);
    if (!rateCheck.allowed) {
      setError(
        formatErrorWithCode(
          rateCheck.message || 'Too many password reset requests. Please wait a while.',
          rateCheck.code || ERROR_CODES.AUTH_RATE_LIMIT_EMAIL_6H
        )
      );
      setLoading(false);
      return;
    }

    const { error: resetError } = await supabase.auth.resetPasswordForEmail(targetEmail, {
      redirectTo: `${window.location.origin}/auth/callback?next=/settings&recovery=1`,
    });

    if (resetError) {
      const parsed = parseAuthError(resetError);
      setError(formatErrorWithCode(parsed.message, parsed.code));
    } else {
      setMessage('Password reset instructions have been sent to your primary email.');
    }
    setLoading(false);
  };

  const signupEmailSeed = authMode === 'magic_link' ? primaryEmail : identifier;

  return (
    <div className="min-h-screen bg-[var(--surface)] flex items-center justify-center p-4 sm:p-6 relative">
      <div className="fixed top-4 right-4 z-50">
        <ThemeToggle />
      </div>
      <div className="w-full max-w-md py-8 sm:py-0">
        {/* Brand Header */}
        <div className="flex flex-col items-center justify-center text-center mb-8">
          <BrandLogo size="xl" href="/" />
        </div>

        {/* Card */}
        <div className="bg-[var(--surface-container-lowest)] rounded-2xl p-6 sm:p-8 border border-[var(--outline-variant)]/40 shadow-xl">
          {/* Auth Mode Toggle Tabs */}
          <div className="flex bg-[var(--surface-container)] p-1 rounded-xl mb-6 border border-[var(--outline-variant)]/20">
            <button
              type="button"
              onClick={() => {
                setAuthMode('password');
                setError('');
                setMessage('');
              }}
              className={`flex-1 min-h-[40px] py-1.5 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                authMode === 'password'
                  ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-sm'
                  : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
              }`}
            >
              Password
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthMode('magic_link');
                setError('');
                setMessage('');
              }}
              className={`flex-1 min-h-[40px] py-1.5 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                authMode === 'magic_link'
                  ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-sm'
                  : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
              }`}
            >
              Magic Link
            </button>
          </div>

          <h1 className="font-heading text-xl font-bold text-[var(--on-surface)] mb-1">
            Sign In
          </h1>
          <p className="text-sm text-[var(--on-surface-variant)] mb-6">
            {authMode === 'password'
              ? 'Enter your credentials to access your shared ledger'
              : 'Enter your email to receive a one-tap sign-in link'}
          </p>

          <form
            onSubmit={authMode === 'password' ? handlePasswordLogin : handleMagicLinkLogin}
            className="space-y-4"
          >
            {authMode === 'password' ? (
              <div>
                <label
                  htmlFor="login-identifier"
                  className="text-xs font-semibold text-[var(--on-surface-variant)] block mb-1.5"
                >
                  Email or Phone
                </label>
                <input
                  id="login-identifier"
                  type="text"
                  value={identifier}
                  onChange={(e) => {
                    setIdentifier(e.target.value);
                    if (error) setError('');
                  }}
                  placeholder="name@example.com or phone"
                  required
                  autoComplete="username"
                  className="w-full px-4 py-3 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/50 bg-[var(--surface)] text-[var(--on-surface)] focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--primary)]/20 outline-none transition-all text-base md:text-sm font-medium"
                />
              </div>
            ) : (
              <div>
                <label
                  htmlFor="login-magic-email"
                  className="text-xs font-semibold text-[var(--on-surface-variant)] block mb-1.5"
                >
                  Email Address
                </label>
                <input
                  id="login-magic-email"
                  type="email"
                  value={primaryEmail}
                  onChange={(e) => {
                    setPrimaryEmail(e.target.value);
                    if (emailError) setEmailError('');
                    if (error) setError('');
                  }}
                  placeholder="name@example.com"
                  required
                  autoComplete="email"
                  className={`w-full px-4 py-3 min-h-[44px] rounded-xl border ${
                    emailError
                      ? 'border-[var(--error)] ring-1 ring-[var(--error)]/40'
                      : 'border-[var(--outline-variant)]/50'
                  } bg-[var(--surface)] text-[var(--on-surface)] focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--primary)]/20 outline-none transition-all text-base md:text-sm font-medium`}
                />
                {emailError && (
                  <p className="text-xs text-[var(--error)] mt-1.5 flex items-center gap-1 animate-fadeIn">
                    <span className="material-symbols-outlined text-[15px]">error</span>
                    <span>{emailError}</span>
                  </p>
                )}

                {emailRecommendation?.type === 'not_found' && (
                  <div className="mt-2.5 p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-[var(--on-surface)] space-y-1 animate-fadeIn">
                    <div className="flex items-center gap-1.5 font-bold text-amber-700 dark:text-amber-400">
                      <span className="material-symbols-outlined text-[16px]">person_off</span>
                      <span>No Account Found</span>
                    </div>
                    <p className="text-[var(--on-surface-variant)] leading-relaxed">
                      No DebtSync account is registered to this email.{' '}
                      <Link
                        href={buildSignupHref(nextUrl, signupEmailSeed)}
                        className="text-[var(--primary)] font-bold hover:underline"
                      >
                        Create account
                      </Link>
                      , or sign in with your primary email and add this one in Settings.
                    </p>
                  </div>
                )}

                {emailRecommendation?.type === 'secondary' && (
                  <div className="mt-2.5 p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-[var(--on-surface)] space-y-1 animate-fadeIn">
                    <div className="flex items-center gap-1.5 font-bold text-amber-700 dark:text-amber-400">
                      <span className="material-symbols-outlined text-[16px]">alternate_email</span>
                      <span>Secondary Email Address</span>
                    </div>
                    <p className="text-[var(--on-surface-variant)] leading-relaxed">
                      This address is linked as a secondary email
                      {emailRecommendation.primaryEmail ? ` for ${emailRecommendation.primaryEmail}` : ''}.
                      Magic links go to your primary address. Switch to the{' '}
                      <button
                        type="button"
                        onClick={() => {
                          setAuthMode('password');
                          setIdentifier(primaryEmail);
                          setEmailRecommendation(null);
                        }}
                        className="text-[var(--primary)] font-bold hover:underline cursor-pointer"
                      >
                        Password tab
                      </button>{' '}
                      to sign in with it.
                    </p>
                  </div>
                )}

                {emailRecommendation?.type === 'shadow' && (
                  <div className="mt-2.5 p-3 rounded-xl bg-[var(--primary)]/10 border border-[var(--primary)]/30 text-xs text-[var(--on-surface)] space-y-1 animate-fadeIn">
                    <div className="flex items-center gap-1.5 font-bold text-[var(--primary)]">
                      <span className="material-symbols-outlined text-[16px]">mail</span>
                      <span>Invitation Pending</span>
                    </div>
                    <p className="text-[var(--on-surface-variant)] leading-relaxed">
                      A friend has already recorded a shared item with you.{' '}
                      <Link
                        href={buildSignupHref(nextUrl, signupEmailSeed)}
                        className="text-[var(--primary)] font-bold hover:underline"
                      >
                        Create account
                      </Link>{' '}
                      to activate it and view your shared ledger.
                    </p>
                  </div>
                )}
              </div>
            )}

            {authMode === 'password' && (
              <div>
                <div className="flex justify-between items-center mb-1.5">
                  <label
                    htmlFor="login-password"
                    className="text-xs font-semibold text-[var(--on-surface-variant)]"
                  >
                    Password
                  </label>
                  <button
                    type="button"
                    onClick={handleForgotPassword}
                    className="text-xs font-semibold text-[var(--primary)] hover:underline cursor-pointer"
                  >
                    Forgot password?
                  </button>
                </div>
                <div className="relative">
                  <input
                    id="login-password"
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (error) setError('');
                    }}
                    placeholder="••••••••"
                    autoComplete="current-password"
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
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 px-4 min-h-[44px] bg-[var(--primary)] text-[var(--on-primary)] rounded-xl font-bold text-sm hover:opacity-90 active:scale-[0.99] transition-all disabled:opacity-50 shadow-md cursor-pointer mt-2"
            >
              {loading
                ? 'Processing...'
                : authMode === 'password'
                ? 'Sign In'
                : 'Send Magic Link'}
            </button>
          </form>

          {message && (
            <div className="mt-4 p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-xs space-y-2">
              <div className="flex items-center gap-2 font-bold text-sm">
                <span className="material-symbols-outlined text-emerald-500 text-[18px]">
                  mark_email_read
                </span>
                <span>Email Sent</span>
              </div>
              <p className="leading-relaxed">{message}</p>
              <p className="text-[11px] opacity-90 leading-relaxed">
                Can&apos;t find it? Check your <strong>Spam / Junk folder</strong> and mark it as not spam for instant delivery next time.
              </p>
            </div>
          )}
          {error && (
            <div className="mt-4 p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-[var(--error)] text-xs leading-relaxed">
              {error}
            </div>
          )}
        </div>

        <p className="text-center text-sm text-[var(--on-surface-variant)] mt-6">
          Don&apos;t have an account?{' '}
          <Link
            href={buildSignupHref(nextUrl, signupEmailSeed)}
            className="text-[var(--primary)] font-bold hover:underline"
          >
            Sign Up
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

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[var(--surface)] flex items-center justify-center text-sm text-[var(--on-surface-variant)]">
          Loading...
        </div>
      }
    >
      <LoginContent />
    </Suspense>
  );
}
