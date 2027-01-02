/**
 * UPI Payment Link & QR Code Generation Utilities
 *
 * Generates UPI deeplinks (upi://pay?...) and QR code data URLs
 * for seamless mobile payments between DebtSync users.
 */

/**
 * Validate a UPI VPA (Virtual Payment Address) format.
 * Valid formats: user@bank, user.name@bank, user-name@bank
 */
export function isValidUPIId(upiId: string): boolean {
  if (!upiId || typeof upiId !== 'string') return false;
  const vpaRegex = /^[a-zA-Z0-9._-]+@[a-zA-Z][a-zA-Z0-9]*$/;
  return vpaRegex.test(upiId.trim());
}

/**
 * Generate a compliant, standard NPCI P2P UPI deeplink URL.
 *
 * @param upiId - Payee's UPI VPA (e.g. "satya@upi")
 * @param payeeName - Payee's display name
 * @param amount - Payment amount (optional, formatted to 2 decimals)
 * @param currency - Currency code (default: INR)
 * @param transactionNote - Payment note/reference (clean alphanumeric and spaces)
 * @returns Standard NPCI UPI deeplink string
 */
export function generateUPILink(
  upiId: string,
  payeeName: string,
  amount?: number,
  currency: string = 'INR',
  transactionNote?: string
): string {
  if (!upiId) return '';
  if ((currency || 'INR').trim().toLowerCase() !== 'inr') return '';

  const cleanVpa = upiId.trim();
  // Clean payee name: preserve letters/numbers/spaces across scripts, remove URI-breaking delimiters, max 50 chars
  const asciiName = (payeeName || 'Counterparty')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .substring(0, 50);
  const cleanName = asciiName || 'Counterparty';

  const parts: string[] = [];
  parts.push(`pa=${encodeURIComponent(cleanVpa)}`);
  if (cleanName) {
    parts.push(`pn=${encodeURIComponent(cleanName)}`);
  }

  if (amount && amount > 0) {
    parts.push(`am=${amount.toFixed(2)}`);
  }

  parts.push('cu=INR');

  if (transactionNote) {
    const cleanNote = transactionNote
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .substring(0, 50);

    if (cleanNote) {
      parts.push(`tn=${encodeURIComponent(cleanNote)}`);
    }
  }

  return `upi://pay?${parts.join('&')}`;
}

/**
 * Generate a QR code as a data URL (PNG) for the given UPI link.
 */
export async function generateUPIQRCodeDataURL(upiLink: string, size: number = 240): Promise<string> {
  try {
    const { default: QRCode } = await import('qrcode');
    return await QRCode.toDataURL(upiLink, {
      width: size,
      margin: 1.5,
      color: {
        dark: '#000000',
        light: '#FFFFFF',
      },
      errorCorrectionLevel: 'M',
    });
  } catch (err) {
    console.error('Failed to generate QR code:', err);
    return '';
  }
}

export interface DetectedUPIApp {
  appId: 'gpay' | 'phonepe' | 'paytm' | 'bhim' | 'cred' | 'navi' | 'amazonpay' | 'jupiter' | 'slice' | 'revolut' | 'bank' | 'other';
  name: string;        // e.g. "Google Pay"
  shortName: string;   // e.g. "GPay"
  bank?: string;       // e.g. "HDFC Bank"
  icon: string;        // Material icon name
  badgeClass: string;  // Tailwind classes for pill styling
  isKnownApp: boolean;
}

/**
 * Automatically detects the UPI application and issuing bank from a UPI VPA handle.
 * e.g. user@okhdfcbank -> Google Pay (HDFC Bank)
 *      9876543210@ybl  -> PhonePe (Yes Bank)
 *      john@paytm      -> Paytm UPI
 */
export function detectUPIApp(upiId?: string | null): DetectedUPIApp {
  if (!upiId || typeof upiId !== 'string' || !upiId.includes('@')) {
    return {
      appId: 'other',
      name: 'UPI',
      shortName: 'UPI',
      icon: 'qr_code_2',
      badgeClass: 'bg-[var(--primary)]/10 text-[var(--primary)] border-[var(--primary)]/20',
      isKnownApp: false,
    };
  }

  const parts = upiId.trim().toLowerCase().split('@');
  if (parts.length < 2) {
    return {
      appId: 'other',
      name: 'UPI',
      shortName: 'UPI',
      icon: 'qr_code_2',
      badgeClass: 'bg-[var(--primary)]/10 text-[var(--primary)] border-[var(--primary)]/20',
      isKnownApp: false,
    };
  }

  const handle = parts[1];

  // 1. Google Pay (GPay) exact known handles
  const gpayBanks: Record<string, string> = {
    okhdfcbank: 'HDFC Bank',
    okaxis: 'Axis Bank',
    oksbi: 'State Bank of India',
    okicici: 'ICICI Bank',
  };
  if (gpayBanks[handle]) {
    return {
      appId: 'gpay',
      name: 'Google Pay',
      shortName: 'GPay',
      bank: gpayBanks[handle],
      icon: 'smartphone',
      badgeClass: 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/25',
      isKnownApp: true,
    };
  }

  // 2. PhonePe handles: @ybl (Yes Bank), @ibl (ICICI Bank), @axl (Axis Bank)
  if (['ybl', 'ibl', 'axl'].includes(handle)) {
    const bankName = handle === 'ybl' ? 'Yes Bank' : handle === 'ibl' ? 'ICICI Bank' : 'Axis Bank';
    return {
      appId: 'phonepe',
      name: 'PhonePe',
      shortName: 'PhonePe',
      bank: bankName,
      icon: 'smartphone',
      badgeClass: 'bg-purple-500/10 text-purple-600 dark:text-purple-400 border-purple-500/25',
      isKnownApp: true,
    };
  }

  // 3. Paytm exact known handles
  const paytmBanks: Record<string, string> = {
    paytm: 'Paytm Payments Bank',
    ptaxis: 'Axis Bank',
    pthdfc: 'HDFC Bank',
    ptsbi: 'SBI',
    ptyes: 'Yes Bank',
  };
  if (paytmBanks[handle]) {
    return {
      appId: 'paytm',
      name: 'Paytm UPI',
      shortName: 'Paytm',
      bank: paytmBanks[handle],
      icon: 'account_balance_wallet',
      badgeClass: 'bg-cyan-500/10 text-cyan-600 dark:text-cyan-400 border-cyan-500/25',
      isKnownApp: true,
    };
  }

  // 4. CRED handles: @cred, @abfspbl
  if (['cred', 'abfspbl'].includes(handle)) {
    return {
      appId: 'cred',
      name: 'CRED UPI',
      shortName: 'CRED',
      icon: 'credit_card',
      badgeClass: 'bg-neutral-500/10 text-neutral-800 dark:text-neutral-200 border-neutral-500/25',
      isKnownApp: true,
    };
  }

  // 5. BHIM / NPCI Official: @upi
  if (handle === 'upi') {
    return {
      appId: 'bhim',
      name: 'BHIM UPI',
      shortName: 'BHIM',
      icon: 'qr_code_2',
      badgeClass: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/25',
      isKnownApp: true,
    };
  }

  // 6. Navi: @navi, @navipay
  if (handle.includes('navi')) {
    return {
      appId: 'navi',
      name: 'Navi UPI',
      shortName: 'Navi',
      icon: 'savings',
      badgeClass: 'bg-blue-600/10 text-blue-700 dark:text-blue-300 border-blue-600/25',
      isKnownApp: true,
    };
  }

  // 7. Amazon Pay: @apl, @rapl, @amazonpay
  if (['apl', 'rapl', 'amazonpay'].includes(handle)) {
    return {
      appId: 'amazonpay',
      name: 'Amazon Pay',
      shortName: 'Amazon',
      icon: 'shopping_bag',
      badgeClass: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/25',
      isKnownApp: true,
    };
  }

  // 8. Jupiter: @jupiteraxis
  if (handle.includes('jupiter')) {
    return {
      appId: 'jupiter',
      name: 'Jupiter UPI',
      shortName: 'Jupiter',
      bank: 'Axis Bank',
      icon: 'savings',
      badgeClass: 'bg-orange-500/10 text-orange-600 dark:text-orange-400 border-orange-500/25',
      isKnownApp: true,
    };
  }

  // 9. Slice handles: @slice, @sliceaxis, @slc, @slicepay
  if (['slice', 'sliceaxis', 'slc', 'slicepay'].includes(handle) || handle.includes('slice')) {
    const bankName = handle.includes('axis') ? 'Axis Bank' : 'Slice';
    return {
      appId: 'slice',
      name: 'Slice UPI',
      shortName: 'Slice',
      bank: bankName,
      icon: 'credit_card',
      badgeClass: 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border-indigo-500/25',
      isKnownApp: true,
    };
  }

  // 10. Revolut India handles: @revolut, @rev, @revolutybl, @revolutaxis
  if (['revolut', 'rev', 'revolutybl', 'revolutaxis'].includes(handle) || handle.includes('revolut')) {
    let bankName = 'Revolut';
    if (handle.includes('ybl')) bankName = 'Yes Bank';
    else if (handle.includes('axis')) bankName = 'Axis Bank';

    return {
      appId: 'revolut',
      name: 'Revolut India',
      shortName: 'Revolut',
      bank: bankName,
      icon: 'credit_card',
      badgeClass: 'bg-violet-500/10 text-violet-600 dark:text-violet-400 border-violet-500/25',
      isKnownApp: true,
    };
  }

  // 11. Direct Bank handles:
  const directBanks: Record<string, string> = {
    sbi: 'SBI',
    hdfcbank: 'HDFC Bank',
    icici: 'ICICI Bank',
    axisbank: 'Axis Bank',
    kotak: 'Kotak Mahindra',
    pnb: 'PNB',
    barodampay: 'Bank of Baroda',
    bob: 'Bank of Baroda',
    cnrb: 'Canara Bank',
    indus: 'IndusInd Bank',
    federal: 'Federal Bank',
    idfcbank: 'IDFC FIRST Bank',
    postbank: 'India Post Payments Bank',
    ippb: 'India Post Payments Bank',
    airtel: 'Airtel Payments Bank',
    jio: 'Jio Payments Bank',
  };

  if (directBanks[handle]) {
    return {
      appId: 'bank',
      name: `${directBanks[handle]} UPI`,
      shortName: directBanks[handle],
      bank: directBanks[handle],
      icon: 'account_balance',
      badgeClass: 'bg-teal-500/10 text-teal-600 dark:text-teal-400 border-teal-500/25',
      isKnownApp: true,
    };
  }

  return {
    appId: 'other',
    name: 'UPI',
    shortName: 'UPI',
    icon: 'qr_code_2',
    badgeClass: 'bg-[var(--primary)]/10 text-[var(--primary)] border-[var(--primary)]/20',
    isKnownApp: false,
  };
}

/**
 * Checks if a payment method code falls under the UPI network.
 * Note: Google Pay, PhonePe, and Paytm are all client apps running on UPI.
 */
export function isUPIMethod(method?: string | null): boolean {
  if (!method) return false;
  const m = method.toLowerCase();
  return [
    'upi',
    'gpay',
    'google_pay',
    'phonepe',
    'paytm',
    'bhim',
    'cred',
    'slice',
    'revolut',
    'amazonpay',
    'navi',
    'jupiter',
  ].includes(m);
}

/**
 * Primary payment modes presented to users.
 * Clean, standard, non-redundant categories.
 */
export const PRIMARY_PAYMENT_METHODS = ['upi', 'bank_transfer', 'cash', 'other'] as const;

/**
 * Common UPI TPAP apps that can be optionally designated under the UPI channel.
 */
export const UPI_SUB_APPS = [
  { id: 'gpay', name: 'Google Pay', shortName: 'GPay' },
  { id: 'phonepe', name: 'PhonePe', shortName: 'PhonePe' },
  { id: 'paytm', name: 'Paytm', shortName: 'Paytm' },
  { id: 'bhim', name: 'BHIM', shortName: 'BHIM' },
  { id: 'cred', name: 'CRED', shortName: 'CRED' },
  { id: 'slice', name: 'Slice', shortName: 'Slice' },
  { id: 'revolut', name: 'Revolut India', shortName: 'Revolut' },
  { id: 'other', name: 'Other UPI', shortName: 'Other' },
] as const;

/**
 * Standard payment method definitions.
 */
export const PAYMENT_METHOD_LABELS: Record<string, { label: string; icon: string; placeholder: string; description: string }> = {
  upi: {
    label: 'UPI',
    icon: 'qr_code_2',
    placeholder: '12-digit UPI Transaction Ref (UTR)',
    description: 'Instant transfer via Google Pay, PhonePe, Paytm, BHIM, CRED, Slice, Revolut, or Bank UPI',
  },
  bank_transfer: {
    label: 'Bank Transfer',
    icon: 'account_balance',
    placeholder: 'NEFT / IMPS / RTGS Reference Number',
    description: 'Direct account-to-account net banking transfer',
  },
  cash: {
    label: 'Cash',
    icon: 'payments',
    placeholder: '',
    description: 'Physical in-person cash exchange',
  },
  other: {
    label: 'Other',
    icon: 'swap_horiz',
    placeholder: 'Transaction Reference / Receipt ID',
    description: 'Cheque, card payment, or external settlement',
  },
  // Sub-app aliases for backward compatibility with previous logs
  gpay: {
    label: 'Google Pay (UPI)',
    icon: 'smartphone',
    placeholder: 'GPay 12-digit UTR ID',
    description: 'UPI transfer via Google Pay',
  },
  phonepe: {
    label: 'PhonePe (UPI)',
    icon: 'smartphone',
    placeholder: 'PhonePe 12-digit UTR ID',
    description: 'UPI transfer via PhonePe',
  },
  paytm: {
    label: 'Paytm (UPI)',
    icon: 'account_balance_wallet',
    placeholder: 'Paytm Order/Transaction ID',
    description: 'UPI transfer via Paytm',
  },
  slice: {
    label: 'Slice (UPI)',
    icon: 'credit_card',
    placeholder: 'Slice UTR / Txn Reference',
    description: 'UPI transfer via Slice',
  },
  revolut: {
    label: 'Revolut (UPI)',
    icon: 'credit_card',
    placeholder: 'Revolut Reference ID',
    description: 'UPI transfer via Revolut India',
  },
};

/**
 * Formats a payment method with its channel and detected/designated UPI app.
 */
export function formatPaymentMethodDisplay(
  method?: string | null,
  transactionRef?: string | null,
  upiId?: string | null
): {
  channel: 'upi' | 'bank_transfer' | 'cash' | 'other';
  channelLabel: string;
  appLabel?: string;
  fullLabel: string;
  icon: string;
  badgeClass: string;
} {
  const m = (method || 'other').toLowerCase();

  if (isUPIMethod(m)) {
    let appLabel: string | undefined;
    let badgeClass = 'bg-[var(--primary)]/10 text-[var(--primary)] border-[var(--primary)]/20';

    if (m === 'gpay' || m === 'google_pay') {
      appLabel = 'Google Pay';
      badgeClass = 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/25';
    } else if (m === 'phonepe') {
      appLabel = 'PhonePe';
      badgeClass = 'bg-purple-500/10 text-purple-600 dark:text-purple-400 border-purple-500/25';
    } else if (m === 'paytm') {
      appLabel = 'Paytm';
      badgeClass = 'bg-cyan-500/10 text-cyan-600 dark:text-cyan-400 border-cyan-500/25';
    } else if (m === 'cred') {
      appLabel = 'CRED';
      badgeClass = 'bg-neutral-500/10 text-neutral-800 dark:text-neutral-200 border-neutral-500/25';
    } else if (m === 'slice') {
      appLabel = 'Slice';
      badgeClass = 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border-indigo-500/25';
    } else if (m === 'revolut') {
      appLabel = 'Revolut';
      badgeClass = 'bg-violet-500/10 text-violet-600 dark:text-violet-400 border-violet-500/25';
    } else if (upiId) {
      const detected = detectUPIApp(upiId);
      if (detected.isKnownApp) {
        appLabel = detected.name;
        badgeClass = detected.badgeClass;
      }
    }

    return {
      channel: 'upi',
      channelLabel: 'UPI',
      appLabel,
      fullLabel: appLabel ? `UPI (${appLabel})` : 'UPI',
      icon: 'qr_code_2',
      badgeClass,
    };
  }

  if (m === 'bank_transfer') {
    return {
      channel: 'bank_transfer',
      channelLabel: 'Bank Transfer',
      fullLabel: 'Bank Transfer',
      icon: 'account_balance',
      badgeClass: 'bg-teal-500/10 text-teal-600 dark:text-teal-400 border-teal-500/25',
    };
  }

  if (m === 'cash') {
    return {
      channel: 'cash',
      channelLabel: 'Cash',
      fullLabel: 'Cash',
      icon: 'payments',
      badgeClass: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/25',
    };
  }

  return {
    channel: 'other',
    channelLabel: 'Other',
    fullLabel: 'Other',
    icon: 'swap_horiz',
    badgeClass: 'bg-neutral-500/10 text-neutral-600 dark:text-neutral-400 border-neutral-500/25',
  };
}

/**
 * Validate an Indian Financial System Code (IFSC).
 * Format: 4 letters (Bank code) + 0 (Reserved) + 6 alphanumeric characters (Branch code).
 * Example: HDFC0001234, SBIN0000456, ICIC0000001
 */
export function isValidIFSC(ifsc?: string | null): boolean {
  if (!ifsc || typeof ifsc !== 'string') return false;
  const regex = /^[A-Z]{4}0[A-Z0-9]{6}$/;
  return regex.test(ifsc.trim().toUpperCase());
}

/**
 * Validate an Indian Bank Account Number.
 * Standard formats range between 9 and 18 numeric digits.
 */
export function isValidBankAccount(accountNumber?: string | null): boolean {
  if (!accountNumber || typeof accountNumber !== 'string') return false;
  const digitsOnly = accountNumber.trim().replace(/[\s-]/g, '');
  return /^\d{9,18}$/.test(digitsOnly);
}

/**
 * Normalizes an IFSC string: uppercase, letters and digits only, max 11 chars.
 */
export function normalizeIFSC(val: string): string {
  return (val || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 11);
}

/**
 * Masks a bank account number for secure preview.
 * Example: "123456789012" -> "•••• •••• 9012"
 */
export function maskBankAccount(accountNumber?: string | null): string {
  if (!accountNumber) return '';
  const clean = accountNumber.trim().replace(/[\s-]/g, '');
  if (clean.length <= 4) return clean;
  const last4 = clean.slice(-4);
  return `•••• •••• ${last4}`;
}

export interface UPIAppLauncher {
  id: string;
  name: string;
  shortName: string;
  icon: string;
  badgeClass: string;
  androidPackage?: string;
  iosSchemePrefix?: string;
  fallbackScheme: string;
}

export const UPI_POPULAR_APPS: UPIAppLauncher[] = [
  {
    id: 'gpay',
    name: 'Google Pay',
    shortName: 'GPay',
    icon: 'smartphone',
    badgeClass: 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/25',
    androidPackage: 'com.google.android.apps.nbu.paisa.user',
    iosSchemePrefix: 'gpay://upi/pay',
    fallbackScheme: 'upi://pay',
  },
  {
    id: 'phonepe',
    name: 'PhonePe',
    shortName: 'PhonePe',
    icon: 'smartphone',
    badgeClass: 'bg-purple-500/10 text-purple-600 dark:text-purple-400 border-purple-500/25',
    androidPackage: 'com.phonepe.app',
    iosSchemePrefix: 'phonepe://pay',
    fallbackScheme: 'upi://pay',
  },
  {
    id: 'paytm',
    name: 'Paytm',
    shortName: 'Paytm',
    icon: 'account_balance_wallet',
    badgeClass: 'bg-cyan-500/10 text-cyan-600 dark:text-cyan-400 border-cyan-500/25',
    androidPackage: 'net.one97.paytm',
    iosSchemePrefix: 'paytmmp://pay',
    fallbackScheme: 'upi://pay',
  },
  {
    id: 'slice',
    name: 'Slice UPI',
    shortName: 'Slice',
    icon: 'credit_card',
    badgeClass: 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border-indigo-500/25',
    androidPackage: 'indwin.c3.shareapp',
    iosSchemePrefix: 'slice://pay',
    fallbackScheme: 'upi://pay',
  },
  {
    id: 'bhim',
    name: 'BHIM UPI',
    shortName: 'BHIM',
    icon: 'qr_code_2',
    badgeClass: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/25',
    androidPackage: 'in.org.npci.upiapp',
    iosSchemePrefix: 'upi://pay',
    fallbackScheme: 'upi://pay',
  },
  {
    id: 'cred',
    name: 'CRED UPI',
    shortName: 'CRED',
    icon: 'credit_card',
    badgeClass: 'bg-neutral-500/10 text-neutral-800 dark:text-neutral-200 border-neutral-500/25',
    androidPackage: 'com.dreamplug.androidapp',
    iosSchemePrefix: 'cred://pay',
    fallbackScheme: 'upi://pay',
  },
  {
    id: 'amazonpay',
    name: 'Amazon Pay',
    shortName: 'Amazon',
    icon: 'shopping_bag',
    badgeClass: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/25',
    androidPackage: 'in.amazon.mShop.android.shopping',
    iosSchemePrefix: 'amazon://',
    fallbackScheme: 'upi://pay',
  },
  {
    id: 'navi',
    name: 'Navi UPI',
    shortName: 'Navi',
    icon: 'savings',
    badgeClass: 'bg-blue-600/10 text-blue-700 dark:text-blue-300 border-blue-600/25',
    androidPackage: 'com.naviapp',
    iosSchemePrefix: 'navi://upi/pay',
    fallbackScheme: 'upi://pay',
  },
  {
    id: 'jupiter',
    name: 'Jupiter UPI',
    shortName: 'Jupiter',
    icon: 'savings',
    badgeClass: 'bg-orange-500/10 text-orange-600 dark:text-orange-400 border-orange-500/25',
    androidPackage: 'money.jupiter',
    iosSchemePrefix: 'jupiter://upi/pay',
    fallbackScheme: 'upi://pay',
  },
  {
    id: 'other',
    name: 'Any UPI App',
    shortName: 'Any UPI App',
    icon: 'apps',
    badgeClass: 'bg-teal-500/10 text-teal-600 dark:text-teal-400 border-teal-500/25',
    fallbackScheme: 'upi://pay',
  },
];

const ALL_UPI_LAUNCHERS: Record<string, UPIAppLauncher> = UPI_POPULAR_APPS.reduce((acc, app) => {
  acc[app.id] = app;
  return acc;
}, {} as Record<string, UPIAppLauncher>);

/**
 * Resolves the exact OS-specific Deeplink / Intent URL to launch a specific UPI application.
 *
 * - On Android: Uses Chrome Intent URL syntax targeting the app's package with scheme 'upi' and host 'pay'
 *   (e.g. intent://pay?${query}#Intent;scheme=upi;package=com.phonepe.app;end).
 *   This opens the installed app directly WITHOUT Play Store redirects and matches the app's browsable intent filter.
 * - On iOS: Uses the app's registered custom URL scheme (e.g. phonepe://pay?${query}, gpay://upi/pay?${query}, or upi://pay?${query}).
 * - Generic/Desktop: Uses standard upi://pay?${query}
 */
export function getUPIAppLaunchUrl(appId: string, upiLink?: string | null): string {
  if (!upiLink) return '';

  // Extract query string from upiLink (e.g. "upi://pay?pa=...&cu=INR" -> "pa=...&cu=INR")
  const qIdx = upiLink.indexOf('?');
  const queryString = qIdx !== -1 ? upiLink.slice(qIdx + 1) : '';

  const ua = typeof navigator !== 'undefined' ? (navigator.userAgent || '').toLowerCase() : '';
  const isAndroid = /android/i.test(ua);
  const isIOS = /iphone|ipad|ipod/i.test(ua);

  const app = ALL_UPI_LAUNCHERS[appId] || UPI_POPULAR_APPS.find((a) => a.id === appId);

  if (!app) {
    return queryString ? `upi://pay?${queryString}` : 'upi://pay';
  }

  if (isAndroid) {
    if (app.androidPackage) {
      return `intent://pay?${queryString}#Intent;scheme=upi;package=${app.androidPackage};end`;
    }
    return queryString ? `upi://pay?${queryString}` : 'upi://pay';
  }

  if (isIOS) {
    if (app.iosSchemePrefix) {
      return `${app.iosSchemePrefix}?${queryString}`;
    }
    return queryString ? `upi://pay?${queryString}` : 'upi://pay';
  }

  // Desktop or universal
  return queryString ? `upi://pay?${queryString}` : 'upi://pay';
}

/**
 * Directly launches a UPI application on mobile via window.location.href
 * using the resolved native Intent / Deeplink URL.
 */
export function launchUPIApp(appId: string, upiLink?: string): boolean {
  if (typeof window === 'undefined') return false;

  const targetUrl = getUPIAppLaunchUrl(appId, upiLink || 'upi://pay');
  if (!targetUrl) return false;

  try {
    window.location.href = targetUrl;
    return true;
  } catch (err) {
    console.error('Failed to launch UPI app via location:', err);
    try {
      window.location.assign(targetUrl);
      return true;
    } catch {
      return false;
    }
  }
}

export interface SortedUPIAppsResult {
  sortedApps: (UPIAppLauncher & { isUserPreferred: boolean })[];
  userPreferredApp: (UPIAppLauncher & { isUserPreferred: boolean }) | null;
}

/**
 * Sorts UPI apps so that the app corresponding to the paying user's own profile UPI ID
 * appears at the very top (1st app), followed by the other supported apps.
 *
 * Example: If paying user has a Slice UPI ID (e.g. user@slice or user@sliceaxis),
 * Slice is placed first at index 0 and marked isUserPreferred: true.
 */
export function getSortedUPIAppsForUser(userUpiId?: string | null): SortedUPIAppsResult {
  const apps = UPI_POPULAR_APPS.map((a) => ({ ...a, isUserPreferred: false }));
  if (!userUpiId) {
    return { sortedApps: apps, userPreferredApp: null };
  }

  const detected = detectUPIApp(userUpiId);
  if (!detected.isKnownApp) {
    return { sortedApps: apps, userPreferredApp: null };
  }

  const targetIndex = apps.findIndex((a) => a.id === detected.appId);
  if (targetIndex > -1) {
    const [preferred] = apps.splice(targetIndex, 1);
    preferred.isUserPreferred = true;
    return {
      sortedApps: [preferred, ...apps],
      userPreferredApp: preferred,
    };
  }

  return { sortedApps: apps, userPreferredApp: null };
}

