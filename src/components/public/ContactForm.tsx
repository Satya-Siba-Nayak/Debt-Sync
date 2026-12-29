'use client';

import React, { useState, useSyncExternalStore } from 'react';
import Link from 'next/link';

const RATE_LIMIT_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_DAILY_INQUIRIES = 2;
const INQUIRY_UPDATED_EVENT = 'debtsync:contact_inquiry_updated';

function subscribeInquiries(callback: () => void) {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(INQUIRY_UPDATED_EVENT, callback);
  window.addEventListener('storage', callback);
  return () => {
    window.removeEventListener(INQUIRY_UPDATED_EVENT, callback);
    window.removeEventListener('storage', callback);
  };
}

function getOrCreateDeviceId(): string {
  if (typeof window === 'undefined') return '';
  let id = localStorage.getItem('debtsync_contact_device_id');
  if (!id) {
    id = 'dev_' + Math.random().toString(36).substring(2, 12) + Date.now().toString(36);
    try {
      localStorage.setItem('debtsync_contact_device_id', id);
    } catch {}
  }
  return id;
}

function getRecentSubmissionTimestamps(): number[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem('debtsync_contact_inquiries');
    if (!raw) return [];
    const timestamps: number[] = JSON.parse(raw);
    const now = Date.now();
    return timestamps.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
  } catch {
    return [];
  }
}

function recordSubmissionTimestamp(): void {
  if (typeof window === 'undefined') return;
  try {
    const recent = getRecentSubmissionTimestamps();
    recent.push(Date.now());
    localStorage.setItem('debtsync_contact_inquiries', JSON.stringify(recent));
  } catch {}
}

const CATEGORY_LABELS: Record<'support' | 'deletion' | 'rcs_sms' | 'general', string> = {
  support: 'Technical & Account Support',
  deletion: 'Account & Data Deletion Request',
  rcs_sms: 'Notifications & Messaging Inquiry',
  general: 'General Feedback & Partnerships',
};

export function ContactForm() {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [category, setCategory] = useState<'support' | 'deletion' | 'rcs_sms' | 'general'>('support');
  const [message, setMessage] = useState('');
  const [optInCommunications, setOptInCommunications] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const inquiriesToday = useSyncExternalStore(
    subscribeInquiries,
    () => getRecentSubmissionTimestamps().length,
    () => 0
  );

  const hasPhone = phone.trim().length > 0;
  const remainingDaily = Math.max(0, MAX_DAILY_INQUIRIES - inquiriesToday);
  const isDailyLimitReached = remainingDaily === 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (isDailyLimitReached) {
      setError('Daily limit reached: You can submit at most 2 inquiries per day from this device.');
      return;
    }

    if (!email.trim() || !email.includes('@')) {
      setError('Please provide a valid email address so we can reply.');
      return;
    }

    if (!message.trim()) {
      setError('Please enter your message.');
      return;
    }

    if (hasPhone && !optInCommunications) {
      setError('Please confirm consent to reply to your phone number, or leave the phone field blank.');
      return;
    }

    setSubmitting(true);

    try {
      const deviceId = getOrCreateDeviceId();
      const payload = {
        fullName: fullName.trim() || undefined,
        email: email.trim(),
        phone: phone.trim() || undefined,
        category,
        message: message.trim(),
        optInCommunications: Boolean(optInCommunications),
      };

      const res = await fetch('/api/contact', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-device-id': deviceId,
        },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        let errorMsg = 'Failed to submit inquiry. Please try again.';
        try {
          const text = await res.text();
          const d = text ? JSON.parse(text) : {};
          if (d.error) errorMsg = d.error;
        } catch {}
        throw new Error(errorMsg);
      }

      recordSubmissionTimestamp();
      window.dispatchEvent(new CustomEvent(INQUIRY_UPDATED_EVENT));
      setSubmitting(false);
      setSubmitted(true);
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'An unexpected error occurred while sending your inquiry.'
      );
      setSubmitting(false);
    }
  };

  if (submitted) {
    return (
      <div className="p-8 rounded-2xl bg-[var(--surface-container)] border border-emerald-500/40 text-center space-y-4 shadow-md">
        <div className="w-12 h-12 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto">
          <span className="material-symbols-outlined text-2xl">check_circle</span>
        </div>
        <h3 className="font-heading text-lg font-bold text-[var(--on-surface)]">
          Message Sent to Our Team
        </h3>
        <p className="text-sm text-[var(--on-surface-variant)] max-w-md mx-auto leading-relaxed">
          Thank you{fullName ? `, ${fullName}` : ''}! Your message regarding{' '}
          <span className="text-[var(--primary)] font-semibold">
            {CATEGORY_LABELS[category]}
          </span>{' '}
          has been delivered to our support team. We&apos;ll reply to <strong>{email}</strong>.
        </p>
        <div className="text-xs text-[var(--on-surface-variant)]/80">
          Daily inquiries used:{' '}
          <span className="font-mono tabular-nums">
            {inquiriesToday}/{MAX_DAILY_INQUIRIES}
          </span>
        </div>
        <div className="pt-2">
          {remainingDaily > 0 ? (
            <button
              type="button"
              onClick={() => {
                setSubmitted(false);
                setMessage('');
              }}
              className="px-4 min-h-[44px] rounded-xl bg-[var(--surface-container-high)] text-[var(--on-surface)] hover:bg-[var(--surface-container-highest)] text-xs font-semibold border border-[var(--outline-variant)]/30 transition-colors cursor-pointer"
            >
              Send Another Message ({remainingDaily} left today)
            </button>
          ) : (
            <span className="text-xs text-amber-600 dark:text-amber-400 font-medium">
              Daily limit reached for this device (2/2).
            </span>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="p-6 sm:p-8 rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 shadow-md">
      <div className="mb-6 flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[var(--outline-variant)]/20 pb-4">
        <div>
          <h2 className="font-heading text-lg sm:text-xl font-bold text-[var(--on-surface)] flex items-center gap-2">
            <span className="material-symbols-outlined text-[20px] text-[var(--primary)]">
              outgoing_mail
            </span>
            <span>Send Us a Message</span>
          </h2>
          <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
            Messages go directly to the DebtSync support team.
          </p>
        </div>

        {inquiriesToday > 0 && (
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs bg-[var(--surface-container)] border border-[var(--outline-variant)]/30 text-[var(--on-surface-variant)] self-start sm:self-center">
            <span
              className={`w-2 h-2 rounded-full ${
                isDailyLimitReached ? 'bg-red-500' : 'bg-emerald-500'
              }`}
            />
            <span>
              <span className="font-mono tabular-nums font-bold text-[var(--on-surface)]">
                {remainingDaily}/{MAX_DAILY_INQUIRIES}
              </span>{' '}
              left today
            </span>
          </div>
        )}
      </div>

      {isDailyLimitReached && (
        <div className="mb-5 p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-400 text-xs flex items-center gap-2.5">
          <span className="material-symbols-outlined text-[18px] shrink-0">hourglass_top</span>
          <span>
            Daily limit reached (2 submissions per 24 hours). For urgent issues, email{' '}
            <a href="mailto:support@satya-nayak.dev" className="underline font-bold">
              support@satya-nayak.dev
            </a>
            .
          </span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label
              htmlFor="contact-name"
              className="block text-xs font-semibold text-[var(--on-surface-variant)] mb-1.5"
            >
              Full Name <span className="font-normal opacity-75">(optional)</span>
            </label>
            <input
              id="contact-name"
              type="text"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="e.g. Alex Sharma"
              autoComplete="name"
              disabled={isDailyLimitReached}
              className="w-full px-3.5 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/45 bg-[var(--surface-container-low)] text-[var(--on-surface)] focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--primary)]/20 outline-none text-base md:text-sm disabled:opacity-50"
            />
          </div>

          <div>
            <label
              htmlFor="contact-email"
              className="block text-xs font-semibold text-[var(--on-surface-variant)] mb-1.5"
            >
              Email Address <span className="text-[var(--primary)]">*</span>
            </label>
            <input
              id="contact-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              autoComplete="email"
              disabled={isDailyLimitReached}
              className="w-full px-3.5 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/45 bg-[var(--surface-container-low)] text-[var(--on-surface)] focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--primary)]/20 outline-none text-base md:text-sm disabled:opacity-50"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label
              htmlFor="contact-phone"
              className="block text-xs font-semibold text-[var(--on-surface-variant)] mb-1.5"
            >
              Phone Number <span className="font-normal opacity-75">(optional)</span>
            </label>
            <input
              id="contact-phone"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+91 98765 43210"
              autoComplete="tel"
              disabled={isDailyLimitReached}
              className="w-full px-3.5 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/45 bg-[var(--surface-container-low)] text-[var(--on-surface)] focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--primary)]/20 outline-none text-base md:text-sm disabled:opacity-50"
            />
          </div>

          <div>
            <label
              htmlFor="contact-subject"
              className="block text-xs font-semibold text-[var(--on-surface-variant)] mb-1.5"
            >
              Topic <span className="text-[var(--primary)]">*</span>
            </label>
            <select
              id="contact-subject"
              value={category}
              onChange={(e) => setCategory(e.target.value as 'support' | 'deletion' | 'rcs_sms' | 'general')}
              disabled={isDailyLimitReached}
              className="w-full px-3.5 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/45 bg-[var(--surface-container-low)] text-[var(--on-surface)] focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--primary)]/20 outline-none text-base md:text-sm disabled:opacity-50"
            >
              <option value="support">Technical &amp; Account Support</option>
              <option value="deletion">Account &amp; Data Deletion Request</option>
              <option value="rcs_sms">Notifications &amp; Messaging Inquiry</option>
              <option value="general">General Feedback &amp; Partnerships</option>
            </select>
          </div>
        </div>

        <div>
          <label
            htmlFor="contact-message"
            className="block text-xs font-semibold text-[var(--on-surface-variant)] mb-1.5"
          >
            Message <span className="text-[var(--primary)]">*</span>
          </label>
          <textarea
            id="contact-message"
            required
            rows={4}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            disabled={isDailyLimitReached}
            placeholder="Describe your question or issue in detail..."
            className="w-full px-3.5 py-2.5 rounded-xl border border-[var(--outline-variant)]/45 bg-[var(--surface-container-low)] text-[var(--on-surface)] focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--primary)]/20 outline-none text-base md:text-sm leading-relaxed disabled:opacity-50"
          />
        </div>

        {/* Optional SMS/WhatsApp consent (only required when a phone number is entered) */}
        <div
          className={`p-3.5 rounded-xl border transition-colors space-y-2 ${
            optInCommunications
              ? 'bg-[var(--surface-container)] border-[var(--primary)]/40'
              : 'bg-[var(--surface-container)]/60 border-[var(--outline-variant)]/35'
          }`}
        >
          <label className="flex items-start gap-2.5 cursor-pointer select-none">
            <input
              type="checkbox"
              required={hasPhone}
              checked={optInCommunications}
              onChange={(e) => setOptInCommunications(e.target.checked)}
              disabled={isDailyLimitReached}
              className="mt-0.5 w-4 h-4 rounded accent-[var(--primary)] shrink-0 cursor-pointer disabled:opacity-50"
            />
            <div className="text-xs leading-relaxed min-w-0 text-[var(--on-surface)]">
              <span className="font-semibold block">
                Phone reply consent{' '}
                {hasPhone ? (
                  <span className="text-[var(--primary)]">*</span>
                ) : (
                  <span className="font-normal text-[var(--on-surface-variant)]">(optional)</span>
                )}
              </span>
              <span className="text-[var(--on-surface-variant)] block mt-0.5">
                If I include a phone number, I agree to receive replies via SMS, RCS, or WhatsApp. Zero spam — reply STOP anytime.
              </span>
            </div>
          </label>
          <div className="pt-1.5 border-t border-[var(--outline-variant)]/20 text-[11px] text-[var(--on-surface-variant)]">
            See our{' '}
            <Link href="/terms" target="_blank" className="text-[var(--primary)] underline hover:opacity-80">
              Terms of Service
            </Link>{' '}
            and{' '}
            <Link href="/privacy" target="_blank" className="text-[var(--primary)] underline hover:opacity-80">
              Privacy Policy
            </Link>
            .
          </div>
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-[var(--error)] text-xs">
            {error}
          </div>
        )}

        <button
          type="submit"
          disabled={submitting || isDailyLimitReached}
          className="w-full py-3 px-5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] font-bold text-sm hover:opacity-90 active:scale-[0.99] transition-all disabled:opacity-50 shadow-md cursor-pointer flex items-center justify-center gap-2 min-h-[44px]"
        >
          {submitting ? (
            <>
              <span className="material-symbols-outlined text-[18px] animate-spin">
                progress_activity
              </span>
              <span>Sending...</span>
            </>
          ) : isDailyLimitReached ? (
            <span>Daily Limit Reached (2/2)</span>
          ) : (
            <>
              <span className="material-symbols-outlined text-[18px]">send</span>
              <span>Send Message</span>
            </>
          )}
        </button>
      </form>
    </div>
  );
}
