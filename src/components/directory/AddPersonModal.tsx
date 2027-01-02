'use client';

import React, { useState, useId, useCallback } from 'react';
import { Modal } from '../ui/Modal';
import { PhoneInput } from '../ui/PhoneInput';
import { createClient } from '@/lib/supabase/client';
import { addOrInviteContact } from '@/lib/utils/profile-lookup';
import { useToast } from '../ui/ToastProvider';

interface AddPersonModalProps {
  isOpen: boolean;
  onClose: () => void;
  onPersonAdded?: () => void;
}

type ModalTab = 'add' | 'invite';

function isMissingColumnError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  return (
    err.code === '42703' ||
    err.code === '42883' ||
    (typeof err.message === 'string' && err.message.includes('does not exist'))
  );
}

export function AddPersonModal({
  isOpen,
  onClose,
  onPersonAdded,
}: AddPersonModalProps) {
  if (!isOpen) return null;
  return <AddPersonModalContent onClose={onClose} onPersonAdded={onPersonAdded} />;
}

function AddPersonModalContent({
  onClose,
  onPersonAdded,
}: Omit<AddPersonModalProps, 'isOpen'>) {
  const { toast } = useToast();
  const supabase = createClient();

  const nameId = useId();
  const emailId = useId();
  const phoneId = useId();
  const nicknameId = useId();

  const [activeTab, setActiveTab] = useState<ModalTab>('add');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [nickname, setNickname] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const [inviteFallbackUrl, setInviteFallbackUrl] = useState<string | null>(null);
  const [defaultCountryCode] = useState(() => {
    if (typeof window === 'undefined') return '+91';
    try {
      return localStorage.getItem('debtsync_default_country_code') || '+91';
    } catch {
      return '+91';
    }
  });

  // Personal Invite Link & QR state
  const [inviteLoading, setInviteLoading] = useState(false);
  const [inviteToken, setInviteToken] = useState<string | null>(null);
  const [inviteUnavailableMsg, setInviteUnavailableMsg] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const loadPersonalInvite = useCallback(async () => {
    setInviteLoading(true);
    setInviteUnavailableMsg(null);
    try {
      const { data: authData } = await supabase.auth.getUser();
      const uid = authData?.user?.id;
      if (!uid) {
        setInviteUnavailableMsg('Please sign in to access your personal invite link.');
        return;
      }

      const { data, error: profErr } = await supabase
        .from('profiles')
        .select('invite_token')
        .eq('id', uid)
        .maybeSingle();

      if (profErr) {
        if (isMissingColumnError(profErr)) {
          setInviteUnavailableMsg(
            'Personal invite links and QR codes are currently being upgraded on the server. You can still add contacts by name, email, or phone.'
          );
          return;
        }
        setInviteUnavailableMsg(profErr.message || 'Could not load your invite link.');
        return;
      }

      const token = (data as { invite_token?: string | null } | null)?.invite_token || null;
      if (!token) {
        setInviteUnavailableMsg(
          'Your personal invite link is not provisioned yet. Please check back shortly after database sync completes.'
        );
        return;
      }

      setInviteToken(token);
      const origin = typeof window !== 'undefined' ? window.location.origin : 'https://debt-sync.satya-nayak.dev';
      const url = `${origin}/directory?invite=${encodeURIComponent(token)}`;
      try {
        const { default: QRCode } = await import('qrcode');
        const dataUrl = await QRCode.toDataURL(url, {
          width: 220,
          margin: 2,
          color: { dark: '#0f172a', light: '#ffffff' },
        });
        setQrDataUrl(dataUrl);
      } catch {
        setQrDataUrl(null);
      }
    } catch {
      setInviteUnavailableMsg('Could not load your invite link right now.');
    } finally {
      setInviteLoading(false);
    }
  }, [supabase]);

  const handleSelectInviteTab = () => {
    setActiveTab('invite');
    if (!inviteToken && !inviteUnavailableMsg && !inviteLoading) {
      void loadPersonalInvite();
    }
  };

  const inviteUrl = inviteToken
    ? `${typeof window !== 'undefined' ? window.location.origin : 'https://debt-sync.satya-nayak.dev'}/directory?invite=${encodeURIComponent(inviteToken)}`
    : '';

  const handleCopyInvite = async () => {
    const target = inviteUrl || inviteFallbackUrl;
    if (!target) return;
    try {
      await navigator.clipboard.writeText(target);
      setCopied(true);
      toast.success('Invite link copied to clipboard.');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Could not copy link. Please copy it manually.');
    }
  };

  const handleShareInvite = async () => {
    const target = inviteUrl || inviteFallbackUrl;
    if (!target) return;
    const shareText = `Connect with me on DebtSync to track shared expenses and settle balances cleanly.\n${target}`;

    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'Connect with me on DebtSync',
          text: shareText,
          url: target,
        });
        return;
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
      }
    }
    await handleCopyInvite();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccessMessage('');
    setInviteFallbackUrl(null);

    const cleanName = fullName.trim();
    const cleanEmail = email.trim().toLowerCase();
    const cleanPhone = phone.trim();
    const phoneDigits = cleanPhone.replace(/[^\d]/g, '');

    if (!cleanName) {
      setError('Please enter your contact’s name.');
      return;
    }

    if (!cleanEmail && phoneDigits.length < 7) {
      setError('Please provide an email address or a valid phone number.');
      return;
    }

    setLoading(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Please sign in to add contacts.');

      if (cleanEmail && user.email && cleanEmail === user.email.toLowerCase()) {
        throw new Error('You cannot add your own account as a contact.');
      }

      const result = await addOrInviteContact({
        fullName: cleanName,
        email: cleanEmail || undefined,
        phone: phoneDigits.length >= 7 ? cleanPhone : undefined,
        nickname: nickname.trim() || undefined,
      });

      if (result.status === 'already_contact') {
        toast.info(result.message);
        onPersonAdded?.();
        onClose();
        return;
      }

      setSuccessMessage(result.message);
      if (result.inviteUrl) {
        setInviteFallbackUrl(result.inviteUrl);
      }

      if (result.status === 'request_sent') {
        toast.success(result.message);
      } else {
        toast.success('Private contact added.');
      }

      onPersonAdded?.();

      if (!result.inviteUrl) {
        setTimeout(() => {
          onClose();
        }, 1200);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add contact.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      title="Add or Invite Person"
      subtitle="Privately add a contact or share your personal invite link"
    >
      {/* Tab Switcher */}
      <div
        role="tablist"
        aria-label="Add person methods"
        className="flex bg-[var(--surface-container)] p-1 rounded-xl border border-[var(--outline-variant)]/25 mb-5"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'add'}
          onClick={() => setActiveTab('add')}
          className={`flex-1 min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
            activeTab === 'add'
              ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-xs'
              : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
          }`}
        >
          <span className="material-symbols-outlined text-[16px]">person_add</span>
          <span>Add Contact</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'invite'}
          onClick={handleSelectInviteTab}
          className={`flex-1 min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
            activeTab === 'invite'
              ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-xs'
              : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
          }`}
        >
          <span className="material-symbols-outlined text-[16px]">qr_code_2</span>
          <span>Invite Link &amp; QR</span>
        </button>
      </div>

      {activeTab === 'add' ? (
        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-red-500/10 text-[var(--error)] text-xs font-medium border border-[var(--error)]/25"
            >
              {error}
            </div>
          )}

          {successMessage && (
            <div className="p-3.5 rounded-xl bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-xs border border-emerald-500/30 space-y-2.5">
              <p className="font-medium leading-relaxed">{successMessage}</p>
              {inviteFallbackUrl && (
                <div className="flex items-center gap-2 flex-wrap pt-1">
                  <button
                    type="button"
                    onClick={() => void handleCopyInvite()}
                    className="min-h-[40px] px-3 py-1.5 rounded-lg bg-[var(--surface-container-lowest)] border border-emerald-500/30 text-[var(--on-surface)] text-xs font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[15px]">
                      {copied ? 'check' : 'content_copy'}
                    </span>
                    <span>{copied ? 'Copied' : 'Copy Invite Link'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleShareInvite()}
                    className="min-h-[40px] px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[15px]">share</span>
                    <span>Share</span>
                  </button>
                </div>
              )}
            </div>
          )}

          <div>
            <label
              htmlFor={nameId}
              className="text-xs font-semibold text-[var(--on-surface-variant)] block mb-1.5"
            >
              Full Name <span className="text-[var(--error)]">*</span>
            </label>
            <input
              id={nameId}
              type="text"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="e.g. Sarah Jenkins"
              className="w-full px-4 py-2.5 rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)] min-h-[44px]"
            />
          </div>

          <div className="rounded-xl p-3 bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/20 space-y-3.5">
            <p className="text-[11px] font-medium text-[var(--on-surface-variant)] flex items-center gap-1.5">
              <span className="material-symbols-outlined text-[15px] text-[var(--primary)]">shield</span>
              <span>Provide either email or phone (at least one required). Strangers&apos; details stay private until accepted.</span>
            </p>

            <div>
              <label
                htmlFor={emailId}
                className="text-xs font-semibold text-[var(--on-surface-variant)] block mb-1.5"
              >
                Email Address
              </label>
              <input
                id={emailId}
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="e.g. sarah@example.com"
                className="w-full px-4 py-2.5 rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface-container-lowest)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)] min-h-[44px]"
              />
            </div>

            <div>
              <label
                htmlFor={phoneId}
                className="text-xs font-semibold text-[var(--on-surface-variant)] block mb-1.5"
              >
                Phone Number
              </label>
              <div id={phoneId}>
                <PhoneInput
                  value={phone}
                  onChange={setPhone}
                  defaultCountryCode={defaultCountryCode}
                />
              </div>
            </div>
          </div>

          <div>
            <label
              htmlFor={nicknameId}
              className="text-xs font-semibold text-[var(--on-surface-variant)] block mb-1.5"
            >
              Nickname / Label <span className="text-[var(--outline)] font-normal">(optional)</span>
            </label>
            <input
              id={nicknameId}
              type="text"
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
              placeholder="e.g. Roommate, College Friend"
              className="w-full px-4 py-2.5 rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)] min-h-[44px]"
            />
          </div>

          <div className="pt-4 border-t border-[var(--outline-variant)]/20 flex gap-3">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 min-h-[44px] py-2.5 px-4 rounded-xl border border-[var(--outline-variant)]/40 text-xs font-semibold text-[var(--on-surface)] hover:bg-[var(--surface-container)] cursor-pointer transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading}
              className="flex-1 min-h-[44px] py-2.5 px-4 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-95 disabled:opacity-50 cursor-pointer transition-opacity"
            >
              {loading ? 'Saving...' : 'Save Contact'}
            </button>
          </div>
        </form>
      ) : (
        <div className="space-y-4">
          {inviteLoading ? (
            <div className="py-12 flex flex-col items-center gap-3 text-[var(--on-surface-variant)]">
              <div className="w-8 h-8 border-2 border-[var(--primary)]/30 border-t-[var(--primary)] rounded-full animate-spin" />
              <span className="text-xs">Loading your personal invite QR...</span>
            </div>
          ) : inviteUnavailableMsg ? (
            <div className="p-5 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30 text-center space-y-2.5">
              <div className="w-11 h-11 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center mx-auto">
                <span className="material-symbols-outlined text-[22px]">info</span>
              </div>
              <p className="text-sm font-bold text-[var(--on-surface)]">Invite Links Not Ready Yet</p>
              <p className="text-xs text-[var(--on-surface-variant)] leading-relaxed max-w-sm mx-auto">
                {inviteUnavailableMsg}
              </p>
              <button
                type="button"
                onClick={() => setActiveTab('add')}
                className="mt-2 min-h-[44px] px-4 py-2 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold cursor-pointer"
              >
                Use Add Contact Instead
              </button>
            </div>
          ) : (
            <>
              <div className="p-5 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/25 flex flex-col items-center text-center gap-3">
                {qrDataUrl ? (
                  <div className="p-3 bg-white rounded-2xl shadow-sm border border-slate-200">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={qrDataUrl}
                      alt="Personal DebtSync invite QR code"
                      className="w-48 h-48 block"
                    />
                  </div>
                ) : (
                  <div className="w-48 h-48 rounded-2xl bg-[var(--surface-container)] flex items-center justify-center text-[var(--on-surface-variant)]">
                    <span className="material-symbols-outlined text-5xl">qr_code_2</span>
                  </div>
                )}

                <div className="max-w-xs space-y-1">
                  <p className="text-sm font-bold text-[var(--on-surface)]">
                    Scan to connect privately
                  </p>
                  <p className="text-xs text-[var(--on-surface-variant)] leading-relaxed">
                    Friends who open this link can connect with you on DebtSync without searching public directories.
                  </p>
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="text-xs font-semibold text-[var(--on-surface-variant)] block">
                  Your Personal Invite Link
                </span>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={inviteUrl}
                    aria-label="Personal invite link"
                    className="flex-1 min-w-0 px-3.5 py-2.5 rounded-xl border border-[var(--outline-variant)]/35 bg-[var(--surface)] text-[var(--on-surface)] font-mono text-base md:text-xs outline-none min-h-[44px]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => void handleCopyInvite()}
                  className="min-h-[44px] px-4 py-2.5 rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface-container-low)] hover:bg-[var(--surface-container)] text-[var(--on-surface)] text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                >
                  <span className="material-symbols-outlined text-[17px]">
                    {copied ? 'check' : 'content_copy'}
                  </span>
                  <span>{copied ? 'Copied!' : 'Copy Link'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleShareInvite()}
                  className="min-h-[44px] px-4 py-2.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-95 flex items-center justify-center gap-1.5 cursor-pointer transition-opacity"
                >
                  <span className="material-symbols-outlined text-[17px]">share</span>
                  <span>Share Invite</span>
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
