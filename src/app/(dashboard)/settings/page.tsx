'use client';

import React, { useState, useEffect, useMemo, useRef, useId, useSyncExternalStore } from 'react';
import dynamic from 'next/dynamic';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { formatCurrency, SUPPORTED_CURRENCIES } from '@/lib/utils/currency';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import { PhoneInput } from '@/components/ui/PhoneInput';
import { Modal } from '@/components/ui/Modal';
import { calculateDebtBalance, round2 } from '@/lib/utils/interest';
import { exportUserDataToCSV } from '@/lib/utils/export-csv';
import { COUNTRY_CODES, type CountryCode } from '@/lib/constants/country-codes';
import { checkIdentifierConflict } from '@/lib/utils/profile-lookup';
import { isSameEmail } from '@/lib/utils/email-normalize';
import { Avatar, AVATAR_PRESETS } from '@/components/ui/Avatar';
import { getRandomSecondaryEmailPlaceholder } from '@/lib/utils/random-placeholders';
import { getStoredTheme } from '@/lib/utils/theme';

const AvatarCropModal = dynamic(
  () => import('@/components/profile/AvatarCropModal').then((m) => m.AvatarCropModal),
  { ssr: false }
);
import {
  isPresetAvatar,
  removeCustomAvatar,
  getLocalRecentAvatars,
  setLocalRecentAvatars,
} from '@/lib/utils/avatar-storage';
import { getCurrentUserFast } from '@/lib/utils/auth-session';
import { claimUserProfile } from '@/lib/utils/claim-profile';
import { triggerPWAInstallPrompt } from '@/components/ui/PWAInstallPrompt';
import {
  isValidUPIId,
  detectUPIApp,
  isValidIFSC,
  isValidBankAccount,
  normalizeIFSC,
} from '@/lib/utils/upi-link';
import {
  isPushSupported,
  subscribeToPush,
  unsubscribeFromPush,
  isPushSubscribed,
} from '@/lib/utils/push-notifications';
import {
  requestNotificationPermission,
  getNotificationPermission,
  sendWebNotification,
  type NotificationPermissionStatus,
} from '@/lib/utils/web-notifications';
import { useViewMode } from '@/lib/hooks/useViewMode';
import { useToast, useConfirm } from '@/components/ui/ToastProvider';
import { triggerHaptic } from '@/lib/utils/haptics';
import type { Debt, Payment } from '@/lib/types/database';

type SettingsTab = 'profile' | 'payments' | 'privacy' | 'notifications' | 'preferences' | 'account';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

interface InitialSettingsSnapshot {
  fullName: string;
  phone: string;
  secondaryEmails: string[];
  upiId: string;
  preferredRepaymentMethod: 'upi' | 'bank_transfer';
  bankName: string;
  bankAccountNumber: string;
  bankIfsc: string;
  bankAccountHolderName: string;
  avatarUrl: string | null;
  currency: string;
  defaultCountryCode: string;
  defaultInterestType: 'none' | 'simple' | 'compound';
  defaultInterestRate: number;
  defaultCompoundFreq: 'daily' | 'weekly' | 'monthly' | 'yearly';
  notifyEmail: boolean;
  discoverability: 'exact_match' | 'invite_only';
}

interface ProfileRow {
  full_name?: string | null;
  phone?: string | null;
  secondary_emails?: string[] | null;
  avatar_url?: string | null;
  recent_custom_avatars?: string[] | null;
  upi_id?: string | null;
  is_admin?: boolean | null;
  preferred_repayment_method?: 'upi' | 'bank_transfer' | null;
  bank_name?: string | null;
  bank_account_number?: string | null;
  bank_ifsc?: string | null;
  bank_account_holder_name?: string | null;
  notify_email?: boolean | null;
  discoverability?: 'exact_match' | 'invite_only' | null;
  invite_token?: string | null;
}

interface UserSettingsRow {
  default_currency?: string | null;
  default_country_code?: string | null;
  theme_preference?: string | null;
  default_interest_type?: 'none' | 'simple' | 'compound' | null;
  default_interest_rate?: number | null;
  default_compound_freq?: 'daily' | 'weekly' | 'monthly' | 'yearly' | null;
}

const SETTINGS_TABS: Array<{ id: SettingsTab; label: string; icon: string }> = [
  { id: 'profile', label: 'Profile', icon: 'person' },
  { id: 'payments', label: 'Payments', icon: 'account_balance_wallet' },
  { id: 'privacy', label: 'Privacy', icon: 'shield_lock' },
  { id: 'notifications', label: 'Notifications', icon: 'notifications' },
  { id: 'preferences', label: 'Preferences', icon: 'tune' },
  { id: 'account', label: 'Account', icon: 'manage_accounts' },
];

function isMissingColumnError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  return (
    err.code === '42703' ||
    err.code === '42883' ||
    err.code === 'PGRST202' ||
    Boolean(err.message && (err.message.includes('does not exist') || err.message.includes('Could not find')))
  );
}

const emptySubscribe = () => () => {};
const VALID_SETTINGS_TABS: SettingsTab[] = [
  'profile',
  'payments',
  'privacy',
  'notifications',
  'preferences',
  'account',
];

function getInitialSettingsTabFromUrl(): SettingsTab {
  if (typeof window === 'undefined') return 'profile';
  const params = new URLSearchParams(window.location.search);
  const tabParam = params.get('tab') as SettingsTab | null;
  if (tabParam && VALID_SETTINGS_TABS.includes(tabParam)) return tabParam;
  if (params.get('recovery') === '1') return 'account';
  return 'profile';
}

function getInitialRecoveryFromUrl(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('recovery') === '1';
}

function getStandaloneSnapshot(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    Boolean((window.navigator as Navigator & { standalone?: boolean }).standalone)
  );
}

export default function SettingsPage() {
  const supabase = useMemo(() => createClient(), []);
  const router = useRouter();
  const { toast } = useToast();
  const confirmDialog = useConfirm();
  const idPrefix = useId();

  const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);
  const initialUrlTab = useSyncExternalStore<SettingsTab>(
    emptySubscribe,
    getInitialSettingsTabFromUrl,
    () => 'profile'
  );
  const initialUrlRecovery = useSyncExternalStore(
    emptySubscribe,
    getInitialRecoveryFromUrl,
    () => false
  );
  const initialStandalone = useSyncExternalStore(
    emptySubscribe,
    getStandaloneSnapshot,
    () => false
  );

  const [tabOverride, setTabOverride] = useState<SettingsTab | null>(null);
  const activeTab = tabOverride ?? initialUrlTab;
  const setActiveTab = setTabOverride;
  const [recoveryCleared, setRecoveryCleared] = useState(false);
  const isRecoveryMode = initialUrlRecovery && !recoveryCleared;
  const setIsRecoveryMode = (next: boolean) => {
    if (!next) setRecoveryCleared(true);
  };

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [userId, setUserId] = useState<string | null>(null);
  const [pendingNav, setPendingNav] = useState<{ href: string; label: string } | null>(null);

  // Memoized once so typing never flickers the placeholder
  const [secondaryEmailPlaceholder] = useState(() => getRandomSecondaryEmailPlaceholder());

  // Profile
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [recentCustomAvatars, setRecentCustomAvatars] = useState<string[]>([]);
  const [secondaryEmails, setSecondaryEmails] = useState<string[]>([]);
  const [newSecondaryEmail, setNewSecondaryEmail] = useState('');
  const [showAllPresets, setShowAllPresets] = useState(false);
  const [cropImageSrc, setCropImageSrc] = useState<string | null>(null);
  const [isCropModalOpen, setIsCropModalOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Payments
  const [upiId, setUpiId] = useState('');
  const [preferredRepaymentMethod, setPreferredRepaymentMethod] = useState<'upi' | 'bank_transfer'>('upi');
  const [bankName, setBankName] = useState('');
  const [bankAccountNumber, setBankAccountNumber] = useState('');
  const [bankIfsc, setBankIfsc] = useState('');
  const [bankAccountHolderName, setBankAccountHolderName] = useState('');
  const [showAccountNumber, setShowAccountNumber] = useState(false);

  // Privacy & Friend Invite Link
  const [discoverability, setDiscoverability] = useState<'exact_match' | 'invite_only'>('exact_match');
  const [inviteToken, setInviteToken] = useState<string | null>(null);
  const [inviteQrState, setInviteQrState] = useState<{ forUrl: string; dataUrl: string } | null>(null);
  const [regeneratingInvite, setRegeneratingInvite] = useState(false);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [privacyColumnAvailable, setPrivacyColumnAvailable] = useState(true);

  // Notifications
  const [notifyEmail, setNotifyEmail] = useState(true);
  const [pushStatus, setPushStatus] = useState<NotificationPermissionStatus>('default');
  const [pushActive, setPushActive] = useState(false);
  const [pushWorking, setPushWorking] = useState(false);

  // Preferences
  const [currency, setCurrency] = useState('inr');
  const [defaultCountryCode, setDefaultCountryCode] = useState('+91');
  const [defaultInterestType, setDefaultInterestType] = useState<'none' | 'simple' | 'compound'>('none');
  const [defaultInterestRateStr, setDefaultInterestRateStr] = useState<string>('0');
  const [defaultInterestRate, setDefaultInterestRate] = useState<number>(0);
  const [defaultCompoundFreq, setDefaultCompoundFreq] = useState<'daily' | 'weekly' | 'monthly' | 'yearly'>('monthly');

  // Account & Admin
  const [newPassword, setNewPassword] = useState('');
  const [isAdmin, setIsAdmin] = useState(false);
  const [installedStandalone, setInstalledStandalone] = useState(false);
  const isStandalone = initialStandalone || installedStandalone;
  const setIsStandalone = setInstalledStandalone;
  const [deferredInstallPrompt, setDeferredInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [showAdvancedApp, setShowAdvancedApp] = useState(false);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [deleteConfirmationText, setDeleteConfirmationText] = useState('');
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [debtObligations, setDebtObligations] = useState({
    activeCount: 0,
    pendingCount: 0,
    totalBalance: 0,
    canDelete: false,
  });

  const { viewMode, setViewMode } = useViewMode(isAdmin);

  const [initialSettings, setInitialSettings] = useState<InitialSettingsSnapshot | null>(null);
  const historySentinelActiveRef = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredInstallPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', handleInstallPrompt);
    return () => window.removeEventListener('beforeinstallprompt', handleInstallPrompt);
  }, []);

  const handleSelectTab = (tab: SettingsTab) => {
    triggerHaptic('light');
    setActiveTab(tab);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      if (tab === 'profile') {
        url.searchParams.delete('tab');
      } else {
        url.searchParams.set('tab', tab);
      }
      window.history.replaceState(window.history.state, '', url.toString());
    }
  };

  // Invite URL & QR code generation
  const inviteUrl = useMemo(() => {
    if (!inviteToken) return '';
    const origin =
      typeof window !== 'undefined' ? window.location.origin : 'https://debt-sync.satya-nayak.dev';
    return `${origin}/directory?invite=${inviteToken}`;
  }, [inviteToken]);

  const inviteQrUrl =
    inviteUrl && inviteQrState?.forUrl === inviteUrl ? inviteQrState.dataUrl : '';

  useEffect(() => {
    if (!inviteUrl || activeTab !== 'privacy') return;
    let cancelled = false;
    void (async () => {
      try {
        const { default: QRCode } = await import('qrcode');
        const url = await QRCode.toDataURL(inviteUrl, {
          width: 220,
          margin: 1.5,
          color: { dark: '#000000', light: '#FFFFFF' },
          errorCorrectionLevel: 'M',
        });
        if (!cancelled) setInviteQrState({ forUrl: inviteUrl, dataUrl: url });
      } catch {
        if (!cancelled) setInviteQrState({ forUrl: inviteUrl, dataUrl: '' });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [inviteUrl, activeTab]);

  const isDirty = useMemo(() => {
    if (!initialSettings || loading) return false;
    return (
      fullName !== initialSettings.fullName ||
      phone !== initialSettings.phone ||
      JSON.stringify(secondaryEmails) !== JSON.stringify(initialSettings.secondaryEmails) ||
      upiId !== initialSettings.upiId ||
      preferredRepaymentMethod !== initialSettings.preferredRepaymentMethod ||
      bankName !== initialSettings.bankName ||
      bankAccountNumber !== initialSettings.bankAccountNumber ||
      bankIfsc !== initialSettings.bankIfsc ||
      bankAccountHolderName !== initialSettings.bankAccountHolderName ||
      avatarUrl !== initialSettings.avatarUrl ||
      currency !== initialSettings.currency ||
      defaultCountryCode !== initialSettings.defaultCountryCode ||
      defaultInterestType !== initialSettings.defaultInterestType ||
      defaultInterestRate !== initialSettings.defaultInterestRate ||
      defaultCompoundFreq !== initialSettings.defaultCompoundFreq ||
      notifyEmail !== initialSettings.notifyEmail ||
      discoverability !== initialSettings.discoverability ||
      newPassword.trim().length > 0
    );
  }, [
    initialSettings,
    loading,
    fullName,
    phone,
    secondaryEmails,
    upiId,
    preferredRepaymentMethod,
    bankName,
    bankAccountNumber,
    bankIfsc,
    bankAccountHolderName,
    avatarUrl,
    currency,
    defaultCountryCode,
    defaultInterestType,
    defaultInterestRate,
    defaultCompoundFreq,
    notifyEmail,
    discoverability,
    newPassword,
  ]);

  // Load settings
  useEffect(() => {
    let cancelled = false;
    async function loadSettings() {
      setLoading(true);
      try {
        const user = await getCurrentUserFast(supabase);
        if (!user || cancelled) return;
        setUserId(user.id);
        setEmail(user.email || '');

        const [profileRes, settingsRes, debtsRes] = await Promise.all([
          supabase
            .from('profiles')
            .select(
              'full_name, phone, secondary_emails, avatar_url, recent_custom_avatars, upi_id, is_admin, preferred_repayment_method, bank_name, bank_account_number, bank_ifsc, bank_account_holder_name, notify_email, discoverability, invite_token'
            )
            .eq('id', user.id)
            .maybeSingle(),
          supabase
            .from('user_settings')
            .select(
              'default_currency, default_country_code, theme_preference, default_interest_type, default_interest_rate, default_compound_freq'
            )
            .eq('user_id', user.id)
            .maybeSingle(),
          supabase
            .from('debts')
            .select('*')
            .or(`lender_id.eq.${user.id},borrower_id.eq.${user.id}`),
        ]);

        let profile: ProfileRow | null = null;
        if (!profileRes.error && profileRes.data) {
          profile = profileRes.data as ProfileRow;
          setPrivacyColumnAvailable(true);
        } else {
          if (isMissingColumnError(profileRes.error)) {
            setPrivacyColumnAvailable(false);
          }
          const { data: fallbackProfile } = await supabase
            .from('profiles')
            .select(
              'full_name, phone, secondary_emails, avatar_url, recent_custom_avatars, upi_id, is_admin, preferred_repayment_method, bank_name, bank_account_number, bank_ifsc, bank_account_holder_name, notify_email'
            )
            .eq('id', user.id)
            .maybeSingle();

          if (fallbackProfile) {
            profile = fallbackProfile as ProfileRow;
          } else {
            const { data: minProfile } = await supabase
              .from('profiles')
              .select('full_name, phone, secondary_emails, avatar_url, upi_id, is_admin')
              .eq('id', user.id)
              .maybeSingle();
            profile = (minProfile as ProfileRow | null) || null;
          }
        }

        if (cancelled) return;

        const loadedSecondary = Array.isArray(profile?.secondary_emails)
          ? profile.secondary_emails
          : [];
        const loadedDiscoverability: 'exact_match' | 'invite_only' =
          profile?.discoverability === 'invite_only' ? 'invite_only' : 'exact_match';

        if (profile) {
          setFullName(profile.full_name || '');
          setPhone(profile.phone || '');
          setUpiId(profile.upi_id || '');
          setPreferredRepaymentMethod(profile.preferred_repayment_method || 'upi');
          setBankName(profile.bank_name || '');
          setBankAccountNumber(profile.bank_account_number || '');
          setBankIfsc(profile.bank_ifsc || '');
          setBankAccountHolderName(profile.bank_account_holder_name || profile.full_name || '');
          setIsAdmin(Boolean(profile.is_admin));
          setSecondaryEmails(loadedSecondary);
          setAvatarUrl(profile.avatar_url || null);
          setNotifyEmail(profile.notify_email !== false);
          setDiscoverability(loadedDiscoverability);
          setInviteToken(profile.invite_token || null);

          if (!isPushSupported()) {
            setPushStatus('unsupported');
            setPushActive(false);
          } else {
            setPushStatus(getNotificationPermission());
            isPushSubscribed()
              .then((active) => {
                if (!cancelled) setPushActive(active);
              })
              .catch(() => {});
          }

          const rawRecent = Array.isArray(profile.recent_custom_avatars)
            ? profile.recent_custom_avatars.filter((u) => u && !isPresetAvatar(u))
            : getLocalRecentAvatars(user.id);
          let initialRecent = rawRecent;
          if (
            profile.avatar_url &&
            !isPresetAvatar(profile.avatar_url) &&
            !initialRecent.includes(profile.avatar_url)
          ) {
            initialRecent = [profile.avatar_url, ...initialRecent].slice(0, 2);
          }
          setRecentCustomAvatars(initialRecent.slice(0, 2));
          setLocalRecentAvatars(user.id, initialRecent.slice(0, 2));
        }

        const localCode =
          typeof window !== 'undefined' ? localStorage.getItem('debtsync_default_country_code') : null;
        const userSettings = (!settingsRes.error ? settingsRes.data : null) as UserSettingsRow | null;

        if (userSettings?.default_currency) setCurrency(userSettings.default_currency);
        if (userSettings?.default_country_code) setDefaultCountryCode(userSettings.default_country_code);
        else if (localCode) setDefaultCountryCode(localCode);

        const localInterestType =
          typeof window !== 'undefined'
            ? (localStorage.getItem('debtsync_default_interest_type') as
                | 'none'
                | 'simple'
                | 'compound'
                | null)
            : null;
        const localInterestRate =
          typeof window !== 'undefined' ? localStorage.getItem('debtsync_default_interest_rate') : null;
        const localCompoundFreq =
          typeof window !== 'undefined'
            ? (localStorage.getItem('debtsync_default_compound_freq') as
                | 'daily'
                | 'weekly'
                | 'monthly'
                | 'yearly'
                | null)
            : null;

        const resolvedType = userSettings?.default_interest_type || localInterestType || 'none';
        const resolvedRateRaw =
          userSettings?.default_interest_rate !== undefined &&
          userSettings?.default_interest_rate !== null
            ? Number(userSettings.default_interest_rate)
            : localInterestRate
            ? parseFloat(localInterestRate)
            : 0;
        const resolvedRate = isNaN(resolvedRateRaw) ? 0 : Math.min(500, Math.max(0, resolvedRateRaw));
        const resolvedFreq = userSettings?.default_compound_freq || localCompoundFreq || 'monthly';

        setDefaultInterestType(resolvedType);
        setDefaultInterestRate(resolvedRate);
        setDefaultInterestRateStr(String(resolvedRate));
        setDefaultCompoundFreq(resolvedFreq);

        // Evaluate deletion eligibility
        const userDebts = (debtsRes.data || []) as Debt[];
        const debtIds = userDebts.map((d) => d.id);
        let userPayments: Payment[] = [];
        if (debtIds.length > 0) {
          const { data: pData } = await supabase.from('payments').select('*').in('debt_id', debtIds);
          userPayments = (pData || []) as Payment[];
        }

        let activeDebtCount = 0;
        let pendingDebtCount = 0;
        let totalOutstanding = 0;
        for (const d of userDebts) {
          if (d.status === 'pending') {
            pendingDebtCount++;
          } else if (d.status === 'active' || d.status === 'disputed') {
            const pList = userPayments.filter((p) => p.debt_id === d.id);
            const calc = calculateDebtBalance(d, pList);
            if (calc.currentBalance > 0.01) {
              activeDebtCount++;
              totalOutstanding += calc.currentBalance;
            }
          }
        }

        setDebtObligations({
          activeCount: activeDebtCount,
          pendingCount: pendingDebtCount,
          totalBalance: round2(totalOutstanding),
          canDelete: activeDebtCount === 0 && pendingDebtCount === 0 && totalOutstanding <= 0.01,
        });

        setInitialSettings({
          fullName: profile?.full_name || '',
          phone: profile?.phone || '',
          secondaryEmails: loadedSecondary,
          upiId: profile?.upi_id || '',
          preferredRepaymentMethod: profile?.preferred_repayment_method || 'upi',
          bankName: profile?.bank_name || '',
          bankAccountNumber: profile?.bank_account_number || '',
          bankIfsc: profile?.bank_ifsc || '',
          bankAccountHolderName: profile?.bank_account_holder_name || profile?.full_name || '',
          avatarUrl: profile?.avatar_url || null,
          currency: userSettings?.default_currency || 'inr',
          defaultCountryCode: userSettings?.default_country_code || localCode || '+91',
          defaultInterestType: resolvedType,
          defaultInterestRate: resolvedRate,
          defaultCompoundFreq: resolvedFreq,
          notifyEmail: profile?.notify_email !== false,
          discoverability: loadedDiscoverability,
        });

        // Restore draft if present
        if (typeof window !== 'undefined') {
          const draftStr = sessionStorage.getItem(`debtsync_settings_draft_${user.id}`);
          if (draftStr) {
            try {
              const draft = JSON.parse(draftStr) as Partial<InitialSettingsSnapshot> & {
                newPassword?: string;
              };
              if (draft.fullName !== undefined) setFullName(draft.fullName);
              if (draft.phone !== undefined) setPhone(draft.phone);
              if (Array.isArray(draft.secondaryEmails)) setSecondaryEmails(draft.secondaryEmails);
              if (draft.upiId !== undefined) setUpiId(draft.upiId);
              if (draft.preferredRepaymentMethod !== undefined) {
                setPreferredRepaymentMethod(draft.preferredRepaymentMethod);
              }
              if (draft.bankName !== undefined) setBankName(draft.bankName);
              if (draft.bankAccountNumber !== undefined) setBankAccountNumber(draft.bankAccountNumber);
              if (draft.bankIfsc !== undefined) setBankIfsc(draft.bankIfsc);
              if (draft.bankAccountHolderName !== undefined) {
                setBankAccountHolderName(draft.bankAccountHolderName);
              }
              if (draft.avatarUrl !== undefined) setAvatarUrl(draft.avatarUrl);
              if (draft.currency !== undefined) setCurrency(draft.currency);
              if (draft.defaultCountryCode !== undefined) setDefaultCountryCode(draft.defaultCountryCode);
              if (draft.defaultInterestType !== undefined) setDefaultInterestType(draft.defaultInterestType);
              if (draft.defaultInterestRate !== undefined) {
                setDefaultInterestRate(draft.defaultInterestRate);
                setDefaultInterestRateStr(String(draft.defaultInterestRate));
              }
              if (draft.defaultCompoundFreq !== undefined) setDefaultCompoundFreq(draft.defaultCompoundFreq);
              if (draft.notifyEmail !== undefined) setNotifyEmail(draft.notifyEmail);
              if (draft.discoverability !== undefined) setDiscoverability(draft.discoverability);
              if (draft.newPassword !== undefined) setNewPassword(draft.newPassword);
            } catch {}
          }
        }
      } catch (err) {
        console.error('Error loading settings:', err);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    loadSettings();
    return () => {
      cancelled = true;
    };
  }, [supabase]);

  // Persist draft in sessionStorage when dirty
  useEffect(() => {
    if (typeof window === 'undefined' || !userId || loading || !initialSettings) return;
    const draftKey = `debtsync_settings_draft_${userId}`;
    if (isDirty) {
      sessionStorage.setItem(
        draftKey,
        JSON.stringify({
          fullName,
          phone,
          secondaryEmails,
          upiId,
          preferredRepaymentMethod,
          bankName,
          bankAccountNumber,
          bankIfsc,
          bankAccountHolderName,
          avatarUrl,
          currency,
          defaultCountryCode,
          defaultInterestType,
          defaultInterestRate,
          defaultCompoundFreq,
          notifyEmail,
          discoverability,
          newPassword,
        })
      );
    } else {
      sessionStorage.removeItem(draftKey);
    }
  }, [
    isDirty,
    userId,
    loading,
    initialSettings,
    fullName,
    phone,
    secondaryEmails,
    upiId,
    preferredRepaymentMethod,
    bankName,
    bankAccountNumber,
    bankIfsc,
    bankAccountHolderName,
    avatarUrl,
    currency,
    defaultCountryCode,
    defaultInterestType,
    defaultInterestRate,
    defaultCompoundFreq,
    notifyEmail,
    discoverability,
    newPassword,
  ]);

  const activePendingNav = isDirty ? pendingNav : null;

  // Intercept internal link clicks when unsaved changes exist
  useEffect(() => {
    if (!isDirty) return;

    const handleCaptureClick = (e: MouseEvent) => {
      const anchor = (e.target as HTMLElement)?.closest('a');
      if (!anchor) return;
      const href = anchor.getAttribute('href');
      if (!href) return;
      if (href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:')) return;
      if (href === '/settings' || href.startsWith('/settings?')) return;

      e.preventDefault();
      e.stopPropagation();
      let label = 'another page';
      if (href === '/' || href === '/dash') label = 'Home';
      else if (href.includes('analytics')) label = 'Analytics';
      else if (href.includes('transactions')) label = 'Transactions';
      else if (href.includes('directory')) label = 'People';
      else if (href.includes('admin')) label = 'Admin Hub';
      setPendingNav({ href, label });
    };

    window.addEventListener('click', handleCaptureClick, true);
    return () => window.removeEventListener('click', handleCaptureClick, true);
  }, [isDirty]);

  // Browser reload/close safety prompt
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isDirty]);

  // Clean popstate guard without leaking history entries on unmount
  useEffect(() => {
    if (!isDirty) {
      if (historySentinelActiveRef.current) {
        historySentinelActiveRef.current = false;
      }
      return;
    }

    const handlePopState = () => {
      if (!historySentinelActiveRef.current) return;
      historySentinelActiveRef.current = false;
      setPendingNav({ href: 'BACK', label: 'Previous Page' });
    };

    if (!historySentinelActiveRef.current) {
      window.history.pushState({ debtsyncSettingsGuard: true }, '', window.location.href);
      historySentinelActiveRef.current = true;
    }
    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, [isDirty]);

  const handleResetChanges = () => {
    if (userId) sessionStorage.removeItem(`debtsync_settings_draft_${userId}`);
    if (!initialSettings) return;
    setFullName(initialSettings.fullName);
    setPhone(initialSettings.phone);
    setSecondaryEmails(initialSettings.secondaryEmails);
    setUpiId(initialSettings.upiId);
    setPreferredRepaymentMethod(initialSettings.preferredRepaymentMethod);
    setBankName(initialSettings.bankName);
    setBankAccountNumber(initialSettings.bankAccountNumber);
    setBankIfsc(initialSettings.bankIfsc);
    setBankAccountHolderName(initialSettings.bankAccountHolderName);
    setAvatarUrl(initialSettings.avatarUrl);
    setCurrency(initialSettings.currency);
    setDefaultCountryCode(initialSettings.defaultCountryCode);
    setDefaultInterestType(initialSettings.defaultInterestType);
    setDefaultInterestRate(initialSettings.defaultInterestRate);
    setDefaultInterestRateStr(String(initialSettings.defaultInterestRate));
    setDefaultCompoundFreq(initialSettings.defaultCompoundFreq);
    setNotifyEmail(initialSettings.notifyEmail);
    setDiscoverability(initialSettings.discoverability);
    setNewPassword('');
    setError('');
    setPendingNav(null);
  };

  const handleDiscardAndLeave = () => {
    if (userId) sessionStorage.removeItem(`debtsync_settings_draft_${userId}`);
    const dest = pendingNav?.href;
    handleResetChanges();
    historySentinelActiveRef.current = false;
    if (dest) {
      if (dest === 'BACK') window.history.back();
      else router.push(dest);
    }
  };

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/') && !file.name.match(/\.(jpe?g|png|webp|gif|bmp|heic|svg)$/i)) {
      setError('Please select a valid image file (PNG, JPG, WebP, etc.)');
      return;
    }
    setError('');
    const reader = new FileReader();
    reader.onload = (event) => {
      const result = event.target?.result;
      if (typeof result === 'string') {
        setCropImageSrc(result);
        setIsCropModalOpen(true);
      }
    };
    reader.onerror = () => setError('Failed to load selected image file.');
    reader.readAsDataURL(file);
    if (e.target) e.target.value = '';
  };

  const handleSave = async (e?: React.FormEvent): Promise<boolean> => {
    if (e) e.preventDefault();
    setSaving(true);
    setError('');

    try {
      const user = await getCurrentUserFast(supabase);
      if (!user) throw new Error('You are not signed in.');

      const cleanPhone = phone.trim();
      const phoneDigits = cleanPhone.replace(/[^\d]/g, '');
      if (!cleanPhone || phoneDigits.length < 7) {
        handleSelectTab('profile');
        throw new Error('Please enter a valid primary phone number.');
      }

      const phoneConflict = await checkIdentifierConflict(undefined, cleanPhone, user.id);
      if (phoneConflict.hasConflict && !phoneConflict.isGhost) {
        handleSelectTab('profile');
        throw new Error(phoneConflict.message || 'This phone number is already registered to another account.');
      }

      if (upiId.trim() && !isValidUPIId(upiId.trim())) {
        handleSelectTab('payments');
        throw new Error('Please enter a valid UPI ID (e.g. name@okhdfcbank, mobile@ybl).');
      }

      const cleanIfsc = normalizeIFSC(bankIfsc.trim());
      if (cleanIfsc && !isValidIFSC(cleanIfsc)) {
        handleSelectTab('payments');
        throw new Error('Please enter a valid 11-character IFSC code (e.g. HDFC0001234).');
      }

      const cleanBankAcc = bankAccountNumber.trim().replace(/[\s-]/g, '');
      if (cleanBankAcc && !isValidBankAccount(cleanBankAcc)) {
        handleSelectTab('payments');
        throw new Error('Please enter a valid bank account number (9 to 18 digits).');
      }

      if (preferredRepaymentMethod === 'bank_transfer' && !cleanBankAcc) {
        handleSelectTab('payments');
        throw new Error('Please enter your bank account number when Bank Transfer is preferred.');
      }

      if (phoneConflict.hasConflict && phoneConflict.isGhost && phoneConflict.conflictProfileId) {
        await claimUserProfile(
          { ...user, phone: cleanPhone, user_metadata: { ...user.user_metadata, phone: cleanPhone } },
          {
            ghostIdToMerge: phoneConflict.conflictProfileId,
            resolutionMode: 'secondary_keep',
            ghostEmail: phoneConflict.conflictEmail,
          }
        );
      }

      const profilePayload: Record<string, unknown> = {
        full_name: fullName.trim(),
        phone: cleanPhone || null,
        upi_id: upiId.trim() || null,
        preferred_repayment_method: preferredRepaymentMethod,
        bank_name: bankName.trim() || null,
        bank_account_number: cleanBankAcc || null,
        bank_ifsc: cleanIfsc || null,
        bank_account_holder_name: bankAccountHolderName.trim() || fullName.trim() || null,
        secondary_emails: secondaryEmails,
        avatar_url: avatarUrl,
        recent_custom_avatars: recentCustomAvatars,
        notify_email: notifyEmail,
        discoverability,
      };

      let { error: profileError } = await supabase
        .from('profiles')
        .update(profilePayload)
        .eq('id', user.id);

      if (profileError && isMissingColumnError(profileError)) {
        // Retry cleanly if migration 032 hasn't added `discoverability` yet
        delete profilePayload.discoverability;
        const retryPrivacy = await supabase.from('profiles').update(profilePayload).eq('id', user.id);
        profileError = retryPrivacy.error;
        if (!profileError) {
          setPrivacyColumnAvailable(false);
        }
      }

      if (profileError) {
        delete profilePayload.preferred_repayment_method;
        delete profilePayload.bank_name;
        delete profilePayload.bank_account_number;
        delete profilePayload.bank_ifsc;
        delete profilePayload.bank_account_holder_name;
        delete profilePayload.recent_custom_avatars;
        delete profilePayload.upi_id;
        delete profilePayload.notify_email;
        const retryRes = await supabase.from('profiles').update(profilePayload).eq('id', user.id);
        profileError = retryRes.error;
      }

      if (profileError) throw profileError;

      if (typeof window !== 'undefined') {
        localStorage.setItem('debtsync_preferred_repayment_method', preferredRepaymentMethod);
        localStorage.setItem('debtsync_default_country_code', defaultCountryCode);
        localStorage.setItem('debtsync_default_interest_type', defaultInterestType);
        localStorage.setItem('debtsync_default_interest_rate', String(defaultInterestRate));
        localStorage.setItem('debtsync_default_compound_freq', defaultCompoundFreq);
        window.dispatchEvent(
          new CustomEvent('debtsync:user_updated', {
            detail: { avatarUrl, fullName: fullName.trim(), recentCustomAvatars },
          })
        );
        window.dispatchEvent(new CustomEvent('debtsync:settings_changed'));
      }

      await claimUserProfile(
        { ...user, phone: cleanPhone, user_metadata: { ...user.user_metadata, phone: cleanPhone } },
        { resolutionMode: 'secondary_keep' }
      );

      const clampedDefaultRate =
        defaultInterestType === 'none' ? 0 : round2(Math.min(500, Math.max(0, defaultInterestRate)));

      const settingsPayload: Record<string, unknown> = {
        user_id: user.id,
        default_currency: currency,
        default_country_code: defaultCountryCode,
        theme_preference: getStoredTheme(),
        default_interest_type: defaultInterestType,
        default_interest_rate: clampedDefaultRate,
        default_compound_freq: defaultCompoundFreq,
        preferred_repayment_method: preferredRepaymentMethod,
        updated_at: new Date().toISOString(),
      };

      const { error: settingsError } = await supabase.from('user_settings').upsert(settingsPayload);
      if (settingsError) {
        delete settingsPayload.preferred_repayment_method;
        delete settingsPayload.default_interest_type;
        delete settingsPayload.default_interest_rate;
        delete settingsPayload.default_compound_freq;
        delete settingsPayload.default_country_code;
        await supabase.from('user_settings').upsert(settingsPayload);
      }

      if (newPassword.trim()) {
        if (newPassword.trim().length < 6) {
          handleSelectTab('account');
          throw new Error('Password must be at least 6 characters long.');
        }
        const { error: pwdError } = await supabase.auth.updateUser({
          password: newPassword.trim(),
        });
        if (pwdError) throw pwdError;
        setNewPassword('');
        setIsRecoveryMode(false);
      }

      setInitialSettings({
        fullName,
        phone: cleanPhone,
        secondaryEmails: [...secondaryEmails],
        upiId,
        preferredRepaymentMethod,
        bankName,
        bankAccountNumber: cleanBankAcc,
        bankIfsc: cleanIfsc,
        bankAccountHolderName: bankAccountHolderName.trim() || fullName.trim(),
        avatarUrl,
        currency,
        defaultCountryCode,
        defaultInterestType,
        defaultInterestRate: clampedDefaultRate,
        defaultCompoundFreq,
        notifyEmail,
        discoverability,
      });

      if (userId) sessionStorage.removeItem(`debtsync_settings_draft_${userId}`);
      historySentinelActiveRef.current = false;
      toast.success('Settings saved!');
      return true;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to save settings.';
      setError(msg);
      toast.error(msg);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleSaveAndLeave = async () => {
    const dest = pendingNav?.href;
    const ok = await handleSave();
    if (ok && dest) {
      setPendingNav(null);
      if (dest === 'BACK') window.history.back();
      else router.push(dest);
    }
  };

  const handleCopyInviteLink = async () => {
    if (!inviteUrl) return;
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopiedInvite(true);
      toast.success('Invite link copied!');
      setTimeout(() => setCopiedInvite(false), 2500);
    } catch {
      toast.error('Could not copy invite link.');
    }
  };

  const handleShareInviteLink = async () => {
    if (!inviteUrl) return;
    if (typeof navigator !== 'undefined' && navigator.share) {
      try {
        await navigator.share({
          title: 'Connect with me on DebtSync',
          text: `Add me as a friend on DebtSync to track shared expenses together:\n${inviteUrl}`,
          url: inviteUrl,
        });
        return;
      } catch {}
    }
    await handleCopyInviteLink();
  };

  const handleRegenerateInviteToken = async () => {
    const ok = await confirmDialog({
      title: 'Reset Invite Link',
      message:
        'Generating a new invite link will immediately deactivate your previous invite link and QR code. Continue?',
      confirmLabel: 'Generate New Link',
      variant: 'danger',
    });
    if (!ok) return;

    setRegeneratingInvite(true);
    try {
      const { data, error: rpcErr } = await supabase.rpc('regenerate_invite_token');
      if (rpcErr) {
        if (isMissingColumnError(rpcErr)) {
          toast.info('Invite link rotation will be available once the privacy upgrade completes.');
          return;
        }
        throw rpcErr;
      }
      if (data && data.invite_token) {
        setInviteToken(String(data.invite_token));
        toast.success('New invite link generated!');
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to regenerate invite link.');
    } finally {
      setRegeneratingInvite(false);
    }
  };

  const handleTogglePush = async () => {
    if (!isPushSupported()) return;
    setPushWorking(true);
    setError('');
    try {
      if (pushActive) {
        await unsubscribeFromPush();
        setPushActive(false);
        toast.info('Push notifications disabled on this device.');
      } else {
        // FIX: requestNotificationPermission returns a string ('granted'|'denied'|'default'|'unsupported')
        const perm = await requestNotificationPermission();
        setPushStatus(perm);
        if (perm !== 'granted') {
          const msg =
            perm === 'denied'
              ? 'Notification permission is blocked. Enable notifications in your browser settings.'
              : 'Notification permission was not granted.';
          setError(msg);
          toast.warning(msg);
          return;
        }
        const res = await subscribeToPush();
        if (res.ok) {
          setPushActive(true);
          sendWebNotification('DebtSync Notifications Active', {
            body: 'You will receive alerts for new requests and repayments.',
          });
          toast.success('Push notifications enabled!');
        } else {
          const msg = `Could not enable push notifications: ${res.reason}`;
          setError(msg);
          toast.error(msg);
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Error updating push notifications.';
      setError(msg);
      toast.error(msg);
    } finally {
      setPushWorking(false);
    }
  };

  const handleToggleViewMode = (mode: 'admin' | 'user') => {
    setViewMode(mode);
    toast.info(`Switched to ${mode === 'admin' ? 'Admin' : 'User'} view.`);
  };

  const handleExportCSV = async () => {
    if (!userId) return;
    setExportingCsv(true);
    setError('');
    try {
      const res = await exportUserDataToCSV(supabase, userId);
      if (!res.success) {
        const msg = res.error || 'Failed to export CSV.';
        setError(msg);
        toast.error(msg);
      } else {
        toast.success('Spreadsheet exported!');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Export error.';
      setError(msg);
      toast.error(msg);
    } finally {
      setExportingCsv(false);
    }
  };

  const handleDeleteAccount = async () => {
    if (deleteConfirmationText.trim() !== 'DELETE MY ACCOUNT') {
      setError('Please type "DELETE MY ACCOUNT" exactly to confirm.');
      return;
    }

    setDeletingAccount(true);
    setError('');

    try {
      let rpcSucceeded = false;
      const { data: rpcRes, error: rpcErr } = await supabase.rpc('delete_user_account');
      if (!rpcErr && rpcRes && rpcRes.success) {
        rpcSucceeded = true;
      } else if (rpcRes && rpcRes.error) {
        throw new Error(String(rpcRes.error));
      }

      if (!rpcSucceeded && userId) {
        await supabase.from('user_settings').delete().eq('user_id', userId);
        await supabase.from('contacts').delete().or(`owner_id.eq.${userId},contact_id.eq.${userId}`);
        await supabase.from('profiles').delete().eq('id', userId);
      }

      await unsubscribeFromPush().catch(() => {});
      await supabase.auth.signOut();
      if (typeof window !== 'undefined') {
        localStorage.clear();
        sessionStorage.clear();
        document.cookie = 'debtsync_theme=; path=/; max-age=0';
        document.cookie = 'sb-access-token=; path=/; max-age=0';
        document.cookie = 'sb-refresh-token=; path=/; max-age=0';
      }

      window.location.href = '/login?deleted=true';
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to delete account.';
      setError(msg);
      toast.error(msg);
      setDeletingAccount(false);
    }
  };

  const detectedUpi = upiId.trim().includes('@') ? detectUPIApp(upiId.trim()) : null;

  return (
    <div className="page-enter max-w-3xl mx-auto space-y-5 font-sans">
      {/* Mobile-only H1 (Desktop displays Settings in TopBar) */}
      <div className="md:hidden">
        <h1 className="text-2xl font-bold text-[var(--on-surface)]">Settings</h1>
        <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
          Profile, payments, privacy, and preferences
        </p>
      </div>

      {/* Sticky 6-Tab Pill Bar (pinned cleanly below TopBar on mobile & desktop) */}
      <div className="sticky top-[calc(3.5rem+env(safe-area-inset-top,0px))] md:top-[64px] z-20 -mx-1 px-1 py-2 bg-[var(--background)]/90 backdrop-blur-md">
        <div
          role="tablist"
          aria-label="Settings sections"
          className="flex items-center gap-1.5 overflow-x-auto no-scrollbar p-1 rounded-2xl bg-[var(--surface-container)] border border-[var(--outline-variant)]/30"
        >
          {SETTINGS_TABS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => handleSelectTab(tab.id)}
                className={`min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap flex items-center gap-1.5 transition-all cursor-pointer shrink-0 active:scale-[0.98] native-tap ${
                  active
                    ? 'bg-[var(--primary)] text-[var(--on-primary)] shadow-sm'
                    : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] hover:bg-[var(--surface-container-high)]'
                }`}
              >
                <span className="material-symbols-outlined text-[17px]">{tab.icon}</span>
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {error && (
        <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-[var(--error)] text-xs flex items-start gap-2">
          <span className="material-symbols-outlined text-[16px] shrink-0 mt-0.5">error</span>
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={handleSave} className="space-y-6">
        {/* TAB 1: PROFILE */}
        {activeTab === 'profile' && (
          <section className="bg-[var(--surface-container-lowest)] rounded-2xl p-5 md:p-7 border border-[var(--outline-variant)]/30 shadow-sm space-y-6">
            <div>
              <h2 className="text-base font-bold text-[var(--on-surface)]">Profile</h2>
              <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                How your friends see you across shared bills and repayments
              </p>
            </div>

            {/* Avatar Section */}
            <div className="flex flex-col sm:flex-row sm:items-center gap-4 p-4 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/20">
              <div className="relative group self-start sm:self-center shrink-0">
                <Avatar src={avatarUrl} name={fullName || email} size="xl" />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="absolute inset-0 bg-black/40 rounded-3xl opacity-0 group-hover:opacity-100 flex items-center justify-center text-white transition-opacity cursor-pointer"
                  aria-label="Upload profile photo"
                >
                  <span className="material-symbols-outlined text-2xl">photo_camera</span>
                </button>
              </div>

              <div className="flex-1 min-w-0 space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="file"
                    ref={fileInputRef}
                    onChange={handleImageUpload}
                    accept="image/*"
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-semibold hover:opacity-90 flex items-center gap-1.5 cursor-pointer shadow-xs"
                  >
                    <span className="material-symbols-outlined text-[16px]">upload</span>
                    <span>Upload Photo</span>
                  </button>

                  {avatarUrl && !isPresetAvatar(avatarUrl) && (
                    <button
                      type="button"
                      onClick={() => {
                        setCropImageSrc(avatarUrl);
                        setIsCropModalOpen(true);
                      }}
                      className="min-h-[40px] px-3.5 py-2 rounded-xl border border-[var(--primary)]/40 bg-[var(--primary)]/10 text-[var(--primary)] text-xs font-semibold hover:bg-[var(--primary)]/20 flex items-center gap-1.5 cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-[16px]">crop</span>
                      <span>Crop</span>
                    </button>
                  )}

                  {avatarUrl && (
                    <button
                      type="button"
                      onClick={() => setAvatarUrl(null)}
                      className="min-h-[40px] px-3 py-2 rounded-xl border border-[var(--outline-variant)]/40 hover:bg-red-500/10 hover:text-[var(--error)] text-[var(--on-surface-variant)] text-xs font-semibold cursor-pointer"
                    >
                      Remove
                    </button>
                  )}
                </div>

                {/* Recent Custom Avatars — always visible w-7 h-7 delete button on mobile */}
                {recentCustomAvatars.length > 0 && (
                  <div>
                    <span className="text-[11px] text-[var(--on-surface-variant)] block mb-1.5">
                      Recent uploads ({recentCustomAvatars.length}/2)
                    </span>
                    <div className="flex items-center gap-3">
                      {recentCustomAvatars.map((url, idx) => (
                        <div key={url} className="relative group/custom shrink-0">
                          <button
                            type="button"
                            onClick={() => setAvatarUrl(url)}
                            className={`relative w-11 h-11 rounded-xl overflow-hidden border-2 transition-transform cursor-pointer ${
                              avatarUrl === url
                                ? 'border-[var(--primary)] ring-2 ring-[var(--primary)]/30'
                                : 'border-transparent opacity-85 hover:opacity-100'
                            }`}
                            aria-label={`Apply custom photo ${idx + 1}`}
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={url} alt={`Custom ${idx + 1}`} className="w-full h-full object-cover" />
                          </button>
                          <button
                            type="button"
                            onClick={async (e) => {
                              e.stopPropagation();
                              if (userId) {
                                const updated = await removeCustomAvatar(
                                  supabase,
                                  userId,
                                  url,
                                  recentCustomAvatars
                                );
                                setRecentCustomAvatars(updated);
                                if (avatarUrl === url) setAvatarUrl(updated[0] || null);
                              }
                            }}
                            aria-label={`Delete custom photo ${idx + 1}`}
                            className="absolute -top-2 -right-2 w-7 h-7 rounded-full bg-red-600 text-white flex items-center justify-center shadow-md cursor-pointer opacity-100 md:opacity-0 md:group-hover/custom:opacity-100 transition-opacity"
                          >
                            <span className="material-symbols-outlined text-[16px]">close</span>
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Preset Avatars */}
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-[11px] text-[var(--on-surface-variant)]">Or pick an avatar</span>
                    <button
                      type="button"
                      onClick={() => setShowAllPresets(!showAllPresets)}
                      className="text-xs font-medium text-[var(--primary)] hover:underline flex items-center gap-0.5 cursor-pointer"
                    >
                      <span>{showAllPresets ? 'Show less' : `+${AVATAR_PRESETS.length - 6} more`}</span>
                      <span className="material-symbols-outlined text-[16px]">
                        {showAllPresets ? 'keyboard_arrow_up' : 'keyboard_arrow_down'}
                      </span>
                    </button>
                  </div>
                  <div className={showAllPresets ? 'grid grid-cols-6 sm:grid-cols-8 gap-2' : 'flex items-center gap-2 flex-wrap'}>
                    {(showAllPresets ? AVATAR_PRESETS : AVATAR_PRESETS.slice(0, 6)).map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => setAvatarUrl(preset.url)}
                        aria-label={`Select ${preset.label} avatar`}
                        className={`relative w-9 h-9 rounded-xl overflow-hidden border-2 transition-transform cursor-pointer ${
                          avatarUrl === preset.url
                            ? 'border-[var(--primary)] ring-2 ring-[var(--primary)]/30 scale-105'
                            : 'border-transparent opacity-80 hover:opacity-100'
                        }`}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={preset.url}
                          alt={preset.label}
                          width={40}
                          height={40}
                          loading="lazy"
                          decoding="async"
                          className="w-full h-full object-cover"
                        />
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            <div className="space-y-4">
              <div>
                <label
                  htmlFor={`${idPrefix}-full-name`}
                  className="text-xs font-semibold text-[var(--on-surface-variant)] block mb-1.5"
                >
                  Full Name
                </label>
                <input
                  id={`${idPrefix}-full-name`}
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full px-4 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)]"
                />
              </div>

              <div>
                <label
                  htmlFor={`${idPrefix}-primary-email`}
                  className="text-xs font-semibold text-[var(--on-surface-variant)] block mb-1.5"
                >
                  Primary Email
                </label>
                <input
                  id={`${idPrefix}-primary-email`}
                  type="email"
                  disabled
                  value={email}
                  className="w-full px-4 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/20 bg-[var(--surface-container-low)] text-[var(--on-surface-variant)] text-base md:text-sm cursor-not-allowed"
                />
              </div>

              <div>
                <label
                  htmlFor={`${idPrefix}-phone`}
                  className="text-xs font-semibold text-[var(--on-surface-variant)] block mb-1.5"
                >
                  Phone Number <span className="text-[var(--primary)] font-normal">(required)</span>
                </label>
                <PhoneInput
                  id={`${idPrefix}-phone`}
                  value={phone}
                  onChange={setPhone}
                  defaultCountryCode={defaultCountryCode}
                  required
                />
              </div>

              <div>
                <label
                  htmlFor={`${idPrefix}-secondary-email`}
                  className="text-xs font-semibold text-[var(--on-surface-variant)] block mb-1"
                >
                  Alternate Emails <span className="font-normal text-[var(--outline)]">(work, college, etc.)</span>
                </label>
                <p className="text-xs text-[var(--on-surface-variant)] mb-2">
                  Requests sent to any of these emails link automatically to your account.
                </p>

                {secondaryEmails.length > 0 && (
                  <div className="flex flex-wrap gap-2 mb-2.5">
                    {secondaryEmails.map((sec) => (
                      <span
                        key={sec}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--surface-container)] text-[var(--primary)] text-xs font-semibold border border-[var(--outline-variant)]/30"
                      >
                        <span>{sec}</span>
                        <button
                          type="button"
                          onClick={() => setSecondaryEmails(secondaryEmails.filter((e) => e !== sec))}
                          aria-label={`Remove ${sec}`}
                          className="w-5 h-5 flex items-center justify-center rounded text-[var(--on-surface-variant)] hover:text-[var(--error)] cursor-pointer"
                        >
                          <span className="material-symbols-outlined text-[14px]">close</span>
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                <div className="flex gap-2">
                  <input
                    id={`${idPrefix}-secondary-email`}
                    type="email"
                    value={newSecondaryEmail}
                    onChange={(e) => setNewSecondaryEmail(e.target.value)}
                    placeholder={`e.g. ${secondaryEmailPlaceholder}`}
                    className="flex-1 px-4 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)]"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      const clean = newSecondaryEmail.trim().toLowerCase();
                      if (!clean) return;
                      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
                        setError('Please enter a valid email address.');
                        return;
                      }
                      if (isSameEmail(clean, email)) {
                        setError('This email is already your primary email.');
                        return;
                      }
                      if (secondaryEmails.some((sec) => isSameEmail(sec, clean))) {
                        setError('This email is already added.');
                        return;
                      }
                      const emailConflict = await checkIdentifierConflict(
                        clean,
                        undefined,
                        userId || undefined
                      );
                      if (emailConflict.hasConflict) {
                        setError(emailConflict.message || 'This email is already linked to another account.');
                        return;
                      }
                      setError('');
                      setSecondaryEmails([...secondaryEmails, clean]);
                      setNewSecondaryEmail('');
                    }}
                    className="min-h-[44px] px-4 py-2 bg-[var(--surface-container)] hover:bg-[var(--surface-container-high)] text-[var(--primary)] text-xs font-bold rounded-xl border border-[var(--outline-variant)]/30 cursor-pointer shrink-0"
                  >
                    + Add
                  </button>
                </div>
              </div>
            </div>

            <div className="pt-3 border-t border-[var(--outline-variant)]/20 flex justify-end">
              <button
                type="submit"
                disabled={saving || loading}
                className="min-h-[44px] px-6 py-2.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-95 shadow-sm cursor-pointer disabled:opacity-50"
              >
                {saving ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </section>
        )}

        {/* TAB 2: PAYMENTS */}
        {activeTab === 'payments' && (
          <section className="bg-[var(--surface-container-lowest)] rounded-2xl p-5 md:p-7 border border-[var(--outline-variant)]/30 shadow-sm space-y-5">
            <div>
              <h2 className="text-base font-bold text-[var(--on-surface)]">Payment Methods</h2>
              <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                Choose how friends repay you when settling up
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setPreferredRepaymentMethod('upi')}
                className={`p-4 rounded-2xl border text-left transition-all cursor-pointer space-y-1.5 ${
                  preferredRepaymentMethod === 'upi'
                    ? 'bg-[var(--primary)]/10 border-[var(--primary)] ring-1 ring-[var(--primary)]/30'
                    : 'bg-[var(--surface)] border-[var(--outline-variant)]/30'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-bold text-[var(--on-surface)] flex items-center gap-2">
                    <span className="material-symbols-outlined text-[20px] text-[var(--primary)]">qr_code_2</span>
                    UPI &amp; QR Code
                  </span>
                  {preferredRepaymentMethod === 'upi' && (
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-[var(--primary)] text-[var(--on-primary)]">
                      Preferred
                    </span>
                  )}
                </div>
                <p className="text-xs text-[var(--on-surface-variant)]">
                  Best for instant INR repayments via GPay, PhonePe, Paytm, or BHIM.
                </p>
              </button>

              <button
                type="button"
                onClick={() => setPreferredRepaymentMethod('bank_transfer')}
                className={`p-4 rounded-2xl border text-left transition-all cursor-pointer space-y-1.5 ${
                  preferredRepaymentMethod === 'bank_transfer'
                    ? 'bg-[var(--primary)]/10 border-[var(--primary)] ring-1 ring-[var(--primary)]/30'
                    : 'bg-[var(--surface)] border-[var(--outline-variant)]/30'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-bold text-[var(--on-surface)] flex items-center gap-2">
                    <span className="material-symbols-outlined text-[20px] text-[var(--primary)]">account_balance</span>
                    Bank Transfer
                  </span>
                  {preferredRepaymentMethod === 'bank_transfer' && (
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-[var(--primary)] text-[var(--on-primary)]">
                      Preferred
                    </span>
                  )}
                </div>
                <p className="text-xs text-[var(--on-surface-variant)]">
                  Show your bank account details and IFSC code instead of a QR code.
                </p>
              </button>
            </div>

            <div className="p-4 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/25 space-y-2.5">
              <label
                htmlFor={`${idPrefix}-upi-id`}
                className="text-xs font-semibold text-[var(--on-surface)] flex items-center gap-1.5"
              >
                <span className="material-symbols-outlined text-[16px] text-[var(--primary)]">qr_code_2</span>
                <span>UPI ID (VPA)</span>
              </label>
              <input
                id={`${idPrefix}-upi-id`}
                type="text"
                value={upiId}
                onChange={(e) => setUpiId(e.target.value)}
                placeholder="e.g. yourname@okhdfcbank"
                className="w-full px-4 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm font-mono outline-none focus:border-[var(--primary)]"
              />
              {detectedUpi?.isKnownApp && (
                <div className="flex items-center justify-between text-xs pt-1">
                  <span className="text-[var(--on-surface-variant)]">
                    Detected: <strong className="text-[var(--on-surface)]">{detectedUpi.name}</strong>
                    {detectedUpi.bank ? ` (${detectedUpi.bank})` : ''}
                  </span>
                  <span className={`px-2 py-0.5 rounded text-[10px] font-semibold border ${detectedUpi.badgeClass}`}>
                    {detectedUpi.shortName}
                  </span>
                </div>
              )}
            </div>

            <div className="p-4 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/25 space-y-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--on-surface)]">
                <span className="material-symbols-outlined text-[16px] text-[var(--primary)]">account_balance</span>
                <span>Bank Account Details</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor={`${idPrefix}-bank-holder`}
                    className="text-xs font-medium text-[var(--on-surface-variant)] block mb-1"
                  >
                    Account Holder Name
                  </label>
                  <input
                    id={`${idPrefix}-bank-holder`}
                    type="text"
                    value={bankAccountHolderName}
                    onChange={(e) => setBankAccountHolderName(e.target.value)}
                    placeholder={fullName || 'Name on account'}
                    className="w-full px-3.5 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)]"
                  />
                </div>

                <div>
                  <label
                    htmlFor={`${idPrefix}-bank-name`}
                    className="text-xs font-medium text-[var(--on-surface-variant)] block mb-1"
                  >
                    Bank Name
                  </label>
                  <input
                    id={`${idPrefix}-bank-name`}
                    type="text"
                    value={bankName}
                    onChange={(e) => setBankName(e.target.value)}
                    placeholder="e.g. HDFC Bank, SBI"
                    className="w-full px-3.5 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)]"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label
                      htmlFor={`${idPrefix}-bank-acc`}
                      className="text-xs font-medium text-[var(--on-surface-variant)]"
                    >
                      Account Number
                    </label>
                    {bankAccountNumber && (
                      <button
                        type="button"
                        onClick={() => setShowAccountNumber(!showAccountNumber)}
                        className="text-xs font-medium text-[var(--primary)] hover:underline cursor-pointer"
                      >
                        {showAccountNumber ? 'Hide' : 'Show'}
                      </button>
                    )}
                  </div>
                  <input
                    id={`${idPrefix}-bank-acc`}
                    type={showAccountNumber ? 'text' : 'password'}
                    value={bankAccountNumber}
                    onChange={(e) => setBankAccountNumber(e.target.value.replace(/[^\d]/g, ''))}
                    placeholder="9–18 digits"
                    className="w-full px-3.5 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] font-mono tabular-nums text-base md:text-sm outline-none focus:border-[var(--primary)]"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label
                      htmlFor={`${idPrefix}-bank-ifsc`}
                      className="text-xs font-medium text-[var(--on-surface-variant)]"
                    >
                      IFSC Code
                    </label>
                    {bankIfsc && (
                      <span
                        className={`text-[11px] font-semibold ${
                          isValidIFSC(bankIfsc)
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-amber-700 dark:text-amber-400'
                        }`}
                      >
                        {isValidIFSC(bankIfsc) ? 'Valid' : '11 chars'}
                      </span>
                    )}
                  </div>
                  <input
                    id={`${idPrefix}-bank-ifsc`}
                    type="text"
                    value={bankIfsc}
                    onChange={(e) => setBankIfsc(normalizeIFSC(e.target.value))}
                    placeholder="e.g. HDFC0001234"
                    maxLength={11}
                    className="w-full px-3.5 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] font-mono uppercase text-base md:text-sm outline-none focus:border-[var(--primary)]"
                  />
                </div>
              </div>
            </div>

            <div className="pt-3 border-t border-[var(--outline-variant)]/20 flex justify-end">
              <button
                type="submit"
                disabled={saving || loading}
                className="min-h-[44px] px-6 py-2.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-95 shadow-sm cursor-pointer disabled:opacity-50"
              >
                {saving ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </section>
        )}

        {/* TAB 3: PRIVACY (NEW!) */}
        {activeTab === 'privacy' && (
          <section className="space-y-5">
            <div className="bg-[var(--surface-container-lowest)] rounded-2xl p-5 md:p-7 border border-[var(--outline-variant)]/30 shadow-sm space-y-5">
              <div>
                <h2 className="text-base font-bold text-[var(--on-surface)]">Discoverability</h2>
                <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                  Control how new friends can find and connect with you on DebtSync
                </p>
              </div>

              {!privacyColumnAvailable && (
                <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-800 dark:text-amber-300">
                  Discoverability controls will activate once the latest database privacy update is applied.
                </div>
              )}

              <fieldset className="space-y-3">
                <legend className="sr-only">Account discoverability preference</legend>

                <label
                  className={`flex items-start gap-3 p-4 rounded-2xl border cursor-pointer transition-all ${
                    discoverability === 'exact_match'
                      ? 'border-[var(--primary)] bg-[var(--primary)]/8 ring-1 ring-[var(--primary)]/30'
                      : 'border-[var(--outline-variant)]/30 bg-[var(--surface)]'
                  }`}
                >
                  <input
                    type="radio"
                    name="discoverability"
                    value="exact_match"
                    checked={discoverability === 'exact_match'}
                    onChange={() => setDiscoverability('exact_match')}
                    className="mt-1 accent-[var(--primary)]"
                  />
                  <div className="space-y-0.5">
                    <span className="text-sm font-semibold text-[var(--on-surface)] block">
                      Exact Email or Phone Match
                    </span>
                    <span className="text-xs text-[var(--on-surface-variant)] block">
                      Friends who already have your exact email address or phone number can send you a connection request. You never appear in public search lists.
                    </span>
                  </div>
                </label>

                <label
                  className={`flex items-start gap-3 p-4 rounded-2xl border cursor-pointer transition-all ${
                    discoverability === 'invite_only'
                      ? 'border-[var(--primary)] bg-[var(--primary)]/8 ring-1 ring-[var(--primary)]/30'
                      : 'border-[var(--outline-variant)]/30 bg-[var(--surface)]'
                  }`}
                >
                  <input
                    type="radio"
                    name="discoverability"
                    value="invite_only"
                    checked={discoverability === 'invite_only'}
                    onChange={() => setDiscoverability('invite_only')}
                    className="mt-1 accent-[var(--primary)]"
                  />
                  <div className="space-y-0.5">
                    <span className="text-sm font-semibold text-[var(--on-surface)] block">
                      Invite Link Only (Maximum Privacy)
                    </span>
                    <span className="text-xs text-[var(--on-surface-variant)] block">
                      Only people you share your personal invite link or QR code with can send you a friend request.
                    </span>
                  </div>
                </label>
              </fieldset>

              <div className="pt-3 border-t border-[var(--outline-variant)]/20 flex justify-end">
                <button
                  type="submit"
                  disabled={saving || loading}
                  className="min-h-[44px] px-6 py-2.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-95 shadow-sm cursor-pointer disabled:opacity-50"
                >
                  {saving ? 'Saving...' : 'Save Privacy Setting'}
                </button>
              </div>
            </div>

            {/* Personal Friend Invite Link & QR Code */}
            <div className="bg-[var(--surface-container-lowest)] rounded-2xl p-5 md:p-7 border border-[var(--outline-variant)]/30 shadow-sm space-y-4">
              <div>
                <h2 className="text-base font-bold text-[var(--on-surface)] flex items-center gap-2">
                  <span className="material-symbols-outlined text-[20px] text-[var(--primary)]">
                    qr_code_2
                  </span>
                  <span>Personal Friend Invite Link</span>
                </h2>
                <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                  Share this private link or QR code so friends can connect with you immediately
                </p>
              </div>

              {inviteUrl ? (
                <div className="flex flex-col sm:flex-row items-center gap-5">
                  <div className="p-3 rounded-2xl bg-white border border-neutral-200 shadow-sm shrink-0">
                    {inviteQrUrl ? (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img src={inviteQrUrl} alt="Personal friend invite QR code" className="w-36 h-36 block" />
                    ) : (
                      <div className="w-36 h-36 flex items-center justify-center text-xs text-neutral-500">
                        Generating...
                      </div>
                    )}
                  </div>

                  <div className="flex-1 min-w-0 w-full space-y-3">
                    <input
                      type="text"
                      readOnly
                      aria-label="Personal friend invite URL"
                      value={inviteUrl}
                      onClick={(e) => (e.target as HTMLInputElement).select()}
                      className="w-full px-3.5 py-2.5 min-h-[44px] rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30 text-[var(--on-surface)] font-mono text-base md:text-xs truncate"
                    />

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={handleCopyInviteLink}
                        className="flex-1 min-h-[44px] px-4 py-2 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-semibold hover:opacity-95 flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <span className="material-symbols-outlined text-[16px]">
                          {copiedInvite ? 'check' : 'content_copy'}
                        </span>
                        <span>{copiedInvite ? 'Copied!' : 'Copy Link'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={handleShareInviteLink}
                        className="flex-1 min-h-[44px] px-4 py-2 rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-xs font-semibold hover:bg-[var(--surface-container)] flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <span className="material-symbols-outlined text-[16px]">share</span>
                        <span>Share</span>
                      </button>

                      <button
                        type="button"
                        onClick={handleRegenerateInviteToken}
                        disabled={regeneratingInvite}
                        className="min-h-[44px] px-3.5 py-2 rounded-xl border border-red-500/35 bg-red-500/5 text-red-600 dark:text-red-400 text-xs font-semibold hover:bg-red-500/15 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <span className="material-symbols-outlined text-[16px]">
                          {regeneratingInvite ? 'sync' : 'refresh'}
                        </span>
                        <span>{regeneratingInvite ? 'Resetting...' : 'Regenerate'}</span>
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="p-4 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/25 space-y-3">
                  <p className="text-xs text-[var(--on-surface-variant)]">
                    Your personal invite link will be ready once your account privacy token is initialized.
                  </p>
                  <button
                    type="button"
                    onClick={handleRegenerateInviteToken}
                    disabled={regeneratingInvite}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    {regeneratingInvite ? 'Generating...' : 'Generate Invite Link'}
                  </button>
                </div>
              )}
            </div>
          </section>
        )}

        {/* TAB 4: NOTIFICATIONS */}
        {activeTab === 'notifications' && (
          <section className="bg-[var(--surface-container-lowest)] rounded-2xl p-5 md:p-7 border border-[var(--outline-variant)]/30 shadow-sm space-y-5">
            <div>
              <h2 className="text-base font-bold text-[var(--on-surface)]">Notifications</h2>
              <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                Choose how you want to hear about new requests, reminders, and repayments
              </p>
            </div>

            <div className="p-4 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/25 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="material-symbols-outlined text-[18px] text-[var(--primary)]">mail</span>
                  <span className="text-sm font-semibold text-[var(--on-surface)]">Email Receipts</span>
                </div>
                <p className="text-xs text-[var(--on-surface-variant)] mt-1">
                  Receive email updates when someone records a loan, reports a repayment, or settles a balance.
                </p>
              </div>

              <label className="relative inline-flex items-center cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  role="switch"
                  aria-checked={notifyEmail}
                  aria-label="Enable email receipts"
                  checked={notifyEmail}
                  onChange={(e) => setNotifyEmail(e.target.checked)}
                  className="sr-only peer"
                />
                <div className="w-11 h-6 bg-[var(--outline-variant)] rounded-full peer peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--primary)] peer-focus-visible:ring-offset-2 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-[var(--primary)]" />
              </label>
            </div>

            <div className="p-4 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/25 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="material-symbols-outlined text-[18px] text-[var(--primary)]">
                    notifications_active
                  </span>
                  <span className="text-sm font-semibold text-[var(--on-surface)]">
                    Device Push Notifications
                  </span>
                </div>

                {pushStatus === 'unsupported' ? (
                  <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-neutral-500/15 text-[var(--on-surface-variant)]">
                    Not Supported
                  </span>
                ) : pushActive ? (
                  <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-400">
                    Active
                  </span>
                ) : pushStatus === 'denied' ? (
                  <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-red-500/15 text-red-700 dark:text-red-400">
                    Blocked
                  </span>
                ) : (
                  <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-400">
                    Off
                  </span>
                )}
              </div>

              <p className="text-xs text-[var(--on-surface-variant)]">
                Get instant lockscreen and desktop alerts even when DebtSync isn&apos;t open.
              </p>

              {pushStatus !== 'unsupported' && (
                <button
                  type="button"
                  onClick={handleTogglePush}
                  disabled={pushWorking}
                  className={`min-h-[44px] px-4 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                    pushActive
                      ? 'border border-[var(--outline-variant)]/50 text-[var(--on-surface)] hover:bg-[var(--surface-container-high)]'
                      : 'bg-[var(--primary)] text-[var(--on-primary)] hover:opacity-95 shadow-xs'
                  }`}
                >
                  <span className="material-symbols-outlined text-[16px]">
                    {pushActive ? 'notifications_off' : 'notifications_active'}
                  </span>
                  <span>
                    {pushWorking
                      ? 'Updating...'
                      : pushActive
                      ? 'Disable on This Device'
                      : 'Enable on This Device'}
                  </span>
                </button>
              )}
            </div>

            <div className="pt-3 border-t border-[var(--outline-variant)]/20 flex justify-end">
              <button
                type="submit"
                disabled={saving || loading}
                className="min-h-[44px] px-6 py-2.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-95 shadow-sm cursor-pointer disabled:opacity-50"
              >
                {saving ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </section>
        )}

        {/* TAB 5: PREFERENCES */}
        {activeTab === 'preferences' && (
          <section className="bg-[var(--surface-container-lowest)] rounded-2xl p-5 md:p-7 border border-[var(--outline-variant)]/30 shadow-sm space-y-6">
            <div>
              <h2 className="text-base font-bold text-[var(--on-surface)]">Preferences</h2>
              <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                Appearance, regional defaults, and starting interest terms
              </p>
            </div>

            <div className="flex items-center justify-between gap-4 p-4 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/25">
              <div>
                <span className="text-sm font-semibold text-[var(--on-surface)] block">Theme</span>
                <span className="text-xs text-[var(--on-surface-variant)]">
                  Light, dark, or match your device
                </span>
              </div>
              <ThemeToggle />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor={`${idPrefix}-currency`}
                  className="text-xs font-semibold text-[var(--on-surface-variant)] block mb-1.5"
                >
                  Default Currency
                </label>
                <select
                  id={`${idPrefix}-currency`}
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value)}
                  className="w-full px-4 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)]"
                >
                  {SUPPORTED_CURRENCIES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.code.toUpperCase()} ({c.symbol}) — {c.name}
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-[var(--on-surface-variant)] mt-1">
                  Other currencies automatically convert to your default for summaries.
                </p>
              </div>

              <div>
                <label
                  htmlFor={`${idPrefix}-country-code`}
                  className="text-xs font-semibold text-[var(--on-surface-variant)] block mb-1.5"
                >
                  Default Country Code
                </label>
                <select
                  id={`${idPrefix}-country-code`}
                  value={defaultCountryCode}
                  onChange={(e) => setDefaultCountryCode(e.target.value)}
                  className="w-full px-4 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)]"
                >
                  {COUNTRY_CODES.map((c: CountryCode) => (
                    <option key={`${c.code}-${c.dialCode}`} value={c.dialCode}>
                      {c.flag} {c.name} ({c.dialCode})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Default Interest Terms */}
            <div className="pt-4 border-t border-[var(--outline-variant)]/20 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <span className="text-sm font-semibold text-[var(--on-surface)] block">
                    Default Interest Terms
                  </span>
                  <span className="text-xs text-[var(--on-surface-variant)]">
                    Pre-selected when creating new loans (always adjustable per loan)
                  </span>
                </div>
                <span className="font-mono tabular-nums text-xs font-bold text-[var(--primary)] shrink-0">
                  {defaultInterestType === 'none'
                    ? '0%'
                    : `${defaultInterestRate}% ${defaultInterestType}`}
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'none', title: 'None', desc: '0% APR' },
                    { id: 'simple', title: 'Simple', desc: 'Linear APR' },
                    { id: 'compound', title: 'Compound', desc: 'Exponential' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setDefaultInterestType(opt.id);
                      if (opt.id === 'none') {
                        setDefaultInterestRate(0);
                        setDefaultInterestRateStr('0');
                      } else if (defaultInterestRate === 0) {
                        setDefaultInterestRate(5);
                        setDefaultInterestRateStr('5.00');
                      }
                    }}
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                      defaultInterestType === opt.id
                        ? 'border-[var(--primary)] bg-[var(--primary)]/10 ring-1 ring-[var(--primary)]'
                        : 'border-[var(--outline-variant)]/30 bg-[var(--surface)]'
                    }`}
                  >
                    <div className="text-xs font-bold text-[var(--on-surface)]">{opt.title}</div>
                    <div className="text-[11px] text-[var(--on-surface-variant)] mt-0.5">{opt.desc}</div>
                  </button>
                ))}
              </div>

              {defaultInterestType !== 'none' && (
                <div className="p-4 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/25 space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <label
                      htmlFor={`${idPrefix}-default-apr`}
                      className="text-xs font-medium text-[var(--on-surface-variant)]"
                    >
                      Annual Interest Rate (APR)
                    </label>
                    <div className="relative w-28">
                      <input
                        id={`${idPrefix}-default-apr`}
                        type="number"
                        min="0"
                        max="500"
                        step="0.01"
                        value={defaultInterestRateStr}
                        onChange={(e) => {
                          setDefaultInterestRateStr(e.target.value);
                          const parsed = parseFloat(e.target.value);
                          setDefaultInterestRate(
                            isNaN(parsed) || parsed < 0 ? 0 : Math.min(500, round2(parsed))
                          );
                        }}
                        className="w-full px-3 py-1.5 min-h-[40px] rounded-lg border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] font-mono tabular-nums text-base md:text-sm font-bold text-right pr-7 outline-none focus:border-[var(--primary)]"
                      />
                      <span className="absolute right-2.5 top-1/2 -translate-y-1/2 font-mono text-xs font-bold text-[var(--primary)]">
                        %
                      </span>
                    </div>
                  </div>

                  <input
                    type="range"
                    aria-label="Default APR slider"
                    min="0"
                    max="100"
                    step="0.25"
                    value={Math.min(100, Math.max(0, defaultInterestRate))}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setDefaultInterestRate(val);
                      setDefaultInterestRateStr(val.toFixed(2));
                    }}
                    className="w-full accent-[var(--primary)] cursor-pointer"
                  />

                  {defaultInterestType === 'compound' && (
                    <div>
                      <label
                        htmlFor={`${idPrefix}-default-freq`}
                        className="text-xs font-medium text-[var(--on-surface-variant)] block mb-1"
                      >
                        Compounding Frequency
                      </label>
                      <select
                        id={`${idPrefix}-default-freq`}
                        value={defaultCompoundFreq}
                        onChange={(e) =>
                          setDefaultCompoundFreq(
                            e.target.value as 'daily' | 'weekly' | 'monthly' | 'yearly'
                          )
                        }
                        className="w-full px-3 py-2 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none"
                      >
                        <option value="daily">Daily</option>
                        <option value="weekly">Weekly</option>
                        <option value="monthly">Monthly</option>
                        <option value="yearly">Yearly</option>
                      </select>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="pt-3 border-t border-[var(--outline-variant)]/20 flex justify-end">
              <button
                type="submit"
                disabled={saving || loading}
                className="min-h-[44px] px-6 py-2.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-95 shadow-sm cursor-pointer disabled:opacity-50"
              >
                {saving ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </section>
        )}

        {/* TAB 6: ACCOUNT */}
        {activeTab === 'account' && (
          <section className="space-y-5">
            {isRecoveryMode && (
              <div className="p-4 rounded-2xl bg-[var(--primary)]/10 border border-[var(--primary)]/35 flex items-start gap-3">
                <span className="material-symbols-outlined text-[22px] text-[var(--primary)] shrink-0">
                  lock_reset
                </span>
                <div>
                  <p className="text-sm font-bold text-[var(--on-surface)]">Set a New Password</p>
                  <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                    You signed in via a password reset link. Enter a new password below and save changes.
                  </p>
                </div>
              </div>
            )}

            {/* Security & Password */}
            <div className="bg-[var(--surface-container-lowest)] rounded-2xl p-5 md:p-7 border border-[var(--outline-variant)]/30 shadow-sm space-y-4">
              <div>
                <h2 className="text-base font-bold text-[var(--on-surface)]">Security &amp; Password</h2>
                <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                  Set or change your password for quick sign-in
                </p>
              </div>
              <div>
                <label
                  htmlFor={`${idPrefix}-new-password`}
                  className="text-xs font-semibold text-[var(--on-surface-variant)] block mb-1.5"
                >
                  New Password
                </label>
                <input
                  id={`${idPrefix}-new-password`}
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Leave blank to keep current password"
                  className="w-full px-4 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)]"
                />
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={saving || loading}
                  className="min-h-[44px] px-6 py-2.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-95 cursor-pointer disabled:opacity-50"
                >
                  {saving ? 'Saving...' : 'Update Password'}
                </button>
              </div>
            </div>

            {/* Admin View Mode Switcher */}
            {isAdmin && (
              <div className="bg-[var(--surface-container-lowest)] rounded-2xl p-5 md:p-7 border border-[var(--outline-variant)]/30 shadow-sm space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-base font-bold text-[var(--on-surface)] flex items-center gap-2">
                    <span className="material-symbols-outlined text-[20px] text-[var(--primary)]">
                      admin_panel_settings
                    </span>
                    <span>Admin Controls</span>
                  </h2>
                  <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-400">
                    Admin
                  </span>
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/25">
                  <span className="text-xs font-medium text-[var(--on-surface)]">Display View Mode</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleToggleViewMode('user')}
                      className={`min-h-[40px] px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer ${
                        viewMode === 'user'
                          ? 'bg-[var(--primary)] text-[var(--on-primary)]'
                          : 'bg-[var(--surface-container-high)] text-[var(--on-surface-variant)]'
                      }`}
                    >
                      User View
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggleViewMode('admin')}
                      className={`min-h-[40px] px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer ${
                        viewMode === 'admin'
                          ? 'bg-[var(--primary)] text-[var(--on-primary)]'
                          : 'bg-[var(--surface-container-high)] text-[var(--on-surface-variant)]'
                      }`}
                    >
                      Admin View
                    </button>
                  </div>
                </div>

                <Link
                  href="/admin"
                  className="inline-flex min-h-[44px] items-center gap-2 px-4 py-2 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-semibold hover:opacity-95"
                >
                  <span className="material-symbols-outlined text-[16px]">dashboard</span>
                  <span>Open Admin Observatory</span>
                </Link>
              </div>
            )}

            {/* Collapsible App / PWA */}
            <div className="bg-[var(--surface-container-lowest)] rounded-2xl p-5 border border-[var(--outline-variant)]/30 shadow-sm">
              <button
                type="button"
                onClick={() => setShowAdvancedApp(!showAdvancedApp)}
                aria-expanded={showAdvancedApp}
                className="w-full min-h-[44px] flex items-center justify-between text-left cursor-pointer"
              >
                <span className="text-sm font-semibold text-[var(--on-surface)] flex items-center gap-2">
                  <span className="material-symbols-outlined text-[18px] text-[var(--primary)]">
                    install_mobile
                  </span>
                  <span>App Installation</span>
                </span>
                <span className="material-symbols-outlined text-[18px] text-[var(--outline)]">
                  {showAdvancedApp ? 'keyboard_arrow_up' : 'keyboard_arrow_down'}
                </span>
              </button>

              {showAdvancedApp && (
                <div className="mt-3 pt-3 border-t border-[var(--outline-variant)]/20 space-y-3">
                  <p className="text-xs text-[var(--on-surface-variant)]">
                    {isStandalone
                      ? 'DebtSync is installed on this device.'
                      : 'Install DebtSync to your home screen for quick launch.'}
                  </p>
                  {isStandalone ? (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-emerald-500/10 text-emerald-700 dark:text-emerald-400">
                      <span className="material-symbols-outlined text-[16px]">check_circle</span>
                      Installed
                    </span>
                  ) : deferredInstallPrompt ? (
                    <button
                      type="button"
                      onClick={async () => {
                        await deferredInstallPrompt.prompt();
                        const choice = await deferredInstallPrompt.userChoice;
                        if (choice.outcome === 'accepted') setIsStandalone(true);
                        setDeferredInstallPrompt(null);
                      }}
                      className="min-h-[44px] px-4 py-2 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-[16px]">download</span>
                      <span>Install App</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        triggerPWAInstallPrompt();
                        toast.info('Install banner re-enabled.');
                      }}
                      className="min-h-[44px] px-4 py-2 rounded-xl border border-[var(--primary)]/40 bg-[var(--primary)]/10 text-[var(--primary)] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-[16px]">restart_alt</span>
                      <span>Show Install Banner</span>
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Export CSV & Feedback */}
            <div className="bg-[var(--surface-container-lowest)] rounded-2xl p-5 md:p-7 border border-[var(--outline-variant)]/30 shadow-sm space-y-4">
              <div>
                <h2 className="text-base font-bold text-[var(--on-surface)]">Data Export &amp; Support</h2>
                <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                  Download a spreadsheet copy of your loans, repayments, and contacts
                </p>
              </div>
              <div className="flex flex-wrap gap-2.5">
                <button
                  type="button"
                  onClick={handleExportCSV}
                  disabled={exportingCsv || !userId}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-[var(--surface-container)] hover:bg-[var(--surface-container-high)] text-[var(--on-surface)] border border-[var(--outline-variant)]/40 text-xs font-semibold inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  <span className="material-symbols-outlined text-[18px]">file_download</span>
                  <span>{exportingCsv ? 'Exporting...' : 'Export Ledger (CSV)'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => window.dispatchEvent(new CustomEvent('debtsync:open_bug_report'))}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-[var(--surface-container)] hover:bg-[var(--surface-container-high)] text-[var(--on-surface)] border border-[var(--outline-variant)]/40 text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[18px]">feedback</span>
                  <span>Report Issue / Feedback</span>
                </button>
              </div>
            </div>

            {/* Public Links */}
            <div className="bg-[var(--surface-container-low)] rounded-2xl p-4 border border-[var(--outline-variant)]/20 flex flex-wrap items-center gap-2">
              {[
                { href: '/?home=true', label: 'About' },
                { href: '/privacy', label: 'Privacy Policy' },
                { href: '/terms', label: 'Terms of Service' },
                { href: '/contact', label: 'Contact' },
              ].map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[var(--surface-container)] hover:bg-[var(--surface-container-high)] text-[var(--on-surface)] border border-[var(--outline-variant)]/25 text-xs font-medium inline-flex items-center"
                >
                  {item.label}
                </Link>
              ))}
            </div>

            {/* Danger Zone */}
            <div className="bg-[var(--surface-container-lowest)] rounded-2xl p-5 md:p-7 border border-[var(--error)]/30 shadow-sm space-y-4">
              <div className="flex items-center gap-2 text-[var(--error)]">
                <span className="material-symbols-outlined text-[20px]">warning</span>
                <h2 className="text-base font-bold">Delete Account</h2>
              </div>

              <p className="text-xs text-[var(--on-surface-variant)] leading-relaxed">
                You can permanently delete your account once all active and pending balances are settled to zero.
              </p>

              {!debtObligations.canDelete ? (
                <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-300 space-y-1.5 text-xs">
                  <div className="font-bold flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-[16px]">lock</span>
                    <span>Settle open balances first</span>
                  </div>
                  <ul className="list-disc list-inside space-y-0.5">
                    {debtObligations.activeCount > 0 && (
                      <li>
                        {debtObligations.activeCount} active loan(s) (
                        <span className="font-mono tabular-nums font-semibold">
                          {formatCurrency(debtObligations.totalBalance, currency, { showDecimals: true })}
                        </span>
                        )
                      </li>
                    )}
                    {debtObligations.pendingCount > 0 && (
                      <li>{debtObligations.pendingCount} pending request(s)</li>
                    )}
                  </ul>
                </div>
              ) : (
                <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-400 text-xs flex items-center gap-2">
                  <span className="material-symbols-outlined text-[18px]">check_circle</span>
                  <span>All balances are settled. Your account can be deleted.</span>
                </div>
              )}

              <button
                type="button"
                disabled={!debtObligations.canDelete || loading}
                onClick={() => {
                  setDeleteConfirmationText('');
                  setIsDeleteModalOpen(true);
                }}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[var(--error)]/10 text-[var(--error)] hover:bg-[var(--error)] hover:text-white border border-[var(--error)]/40 text-xs font-bold transition-all disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer inline-flex items-center gap-2"
              >
                <span className="material-symbols-outlined text-[18px]">delete_forever</span>
                <span>Delete Account</span>
              </button>
            </div>
          </section>
        )}
      </form>

      {/* Delete Account Modal */}
      <Modal
        isOpen={isDeleteModalOpen}
        onClose={() => {
          if (!deletingAccount) setIsDeleteModalOpen(false);
        }}
        title="Delete Account"
        subtitle="This permanently removes your profile and data"
        maxWidth="max-w-md"
      >
        <div className="space-y-4 font-sans">
          <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-[var(--error)] text-xs leading-relaxed">
            This action cannot be undone. All profile details, contacts, and settings will be permanently erased.
          </div>

          <button
            type="button"
            onClick={handleExportCSV}
            disabled={exportingCsv}
            className="w-full min-h-[44px] py-2 px-3 rounded-xl bg-[var(--surface-container)] hover:bg-[var(--surface-container-high)] text-xs font-semibold text-[var(--primary)] border border-[var(--primary)]/30 flex items-center justify-center gap-2 cursor-pointer"
          >
            <span className="material-symbols-outlined text-[16px]">download</span>
            <span>{exportingCsv ? 'Exporting...' : 'Export Ledger (CSV) First'}</span>
          </button>

          <div className="space-y-1.5">
            <label
              htmlFor={`${idPrefix}-delete-confirm`}
              className="text-xs text-[var(--on-surface-variant)] block"
            >
              Type <strong className="text-[var(--error)] select-all">DELETE MY ACCOUNT</strong> to confirm
            </label>
            <input
              id={`${idPrefix}-delete-confirm`}
              type="text"
              value={deleteConfirmationText}
              onChange={(e) => setDeleteConfirmationText(e.target.value)}
              placeholder="DELETE MY ACCOUNT"
              disabled={deletingAccount}
              className="w-full px-3.5 py-2.5 min-h-[44px] rounded-xl border border-[var(--error)]/40 bg-[var(--surface)] text-[var(--on-surface)] font-mono text-base md:text-sm outline-none focus:border-[var(--error)]"
            />
          </div>

          <div className="pt-3 border-t border-[var(--outline-variant)]/20 flex gap-3">
            <button
              type="button"
              disabled={deletingAccount}
              onClick={() => setIsDeleteModalOpen(false)}
              className="flex-1 min-h-[44px] py-2.5 px-4 rounded-xl border border-[var(--outline-variant)]/40 text-xs font-semibold text-[var(--on-surface)] cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={deleteConfirmationText.trim() !== 'DELETE MY ACCOUNT' || deletingAccount}
              onClick={handleDeleteAccount}
              className="flex-1 min-h-[44px] py-2.5 px-4 rounded-xl bg-[var(--error)] text-white text-xs font-bold hover:opacity-90 disabled:opacity-40 cursor-pointer"
            >
              {deletingAccount ? 'Deleting...' : 'Delete Permanently'}
            </button>
          </div>
        </div>
      </Modal>

      {userId && isCropModalOpen && (
        <AvatarCropModal
          isOpen={isCropModalOpen}
          onClose={() => {
            setIsCropModalOpen(false);
            setCropImageSrc(null);
          }}
          imageSrc={cropImageSrc}
          userId={userId}
          currentRecent={recentCustomAvatars}
          onAvatarSaved={(newUrl, updatedRecent) => {
            setAvatarUrl(newUrl);
            if (updatedRecent) setRecentCustomAvatars(updatedRecent);
            toast.success('Profile photo updated!');
          }}
        />
      )}

      {/* Portaled Unsaved Changes Bar */}
      {mounted &&
        typeof document !== 'undefined' &&
        (isDirty || activePendingNav) &&
        createPortal(
          <>
            {activePendingNav && (
              <div
                className="fixed inset-0 bg-black/50 z-[90] backdrop-blur-xs"
                onClick={() => setPendingNav(null)}
              />
            )}

            <div
              className={`fixed bottom-[calc(5.25rem+env(safe-area-inset-bottom,0px))] md:bottom-6 left-3 sm:left-4 md:left-[16.5rem] z-[100] w-[calc(100%-1.5rem)] sm:w-auto max-w-xl p-3.5 md:p-4 rounded-2xl bg-[var(--surface-container-high)]/95 backdrop-blur-md border shadow-2xl flex flex-col gap-3 font-sans ${
                activePendingNav ? 'border-amber-500/60 ring-2 ring-amber-500/30' : 'border-[var(--primary)]/30'
              }`}
            >
              {activePendingNav ? (
                <>
                  <div className="flex items-start gap-2.5">
                    <span className="material-symbols-outlined text-[20px] text-amber-500 shrink-0 mt-0.5">
                      warning
                    </span>
                    <div>
                      <p className="font-bold text-xs text-[var(--on-surface)]">
                        Unsaved changes before leaving to {activePendingNav.label}
                      </p>
                      <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                        Save your changes or discard them before navigating away.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[var(--outline-variant)]/20">
                    <button
                      type="button"
                      onClick={() => setPendingNav(null)}
                      className="min-h-[40px] px-3 py-1.5 rounded-xl border border-[var(--outline-variant)]/40 text-xs font-semibold text-[var(--on-surface)] cursor-pointer"
                    >
                      Keep Editing
                    </button>
                    <button
                      type="button"
                      onClick={handleDiscardAndLeave}
                      className="min-h-[40px] px-3 py-1.5 rounded-xl border border-red-500/30 text-red-600 dark:text-red-400 text-xs font-semibold cursor-pointer"
                    >
                      Discard
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveAndLeave}
                      disabled={saving}
                      className="min-h-[40px] px-3.5 py-1.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold cursor-pointer disabled:opacity-50"
                    >
                      {saving ? 'Saving...' : 'Save & Leave'}
                    </button>
                  </div>
                </>
              ) : (
                <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-xs text-[var(--on-surface)] font-medium">
                    <span className="material-symbols-outlined text-[18px] text-amber-500">warning</span>
                    <span>You have unsaved changes.</span>
                  </div>
                  <div className="flex items-center gap-2 self-end sm:self-auto shrink-0">
                    <button
                      type="button"
                      onClick={handleResetChanges}
                      disabled={saving}
                      className="min-h-[40px] px-3.5 py-1.5 rounded-xl border border-[var(--outline-variant)]/40 text-xs font-semibold text-[var(--on-surface-variant)] cursor-pointer disabled:opacity-50"
                    >
                      Reset
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSave()}
                      disabled={saving}
                      className="min-h-[40px] px-4 py-1.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold cursor-pointer disabled:opacity-50"
                    >
                      {saving ? 'Saving...' : 'Save Changes'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </>,
          document.body
        )}
    </div>
  );
}
