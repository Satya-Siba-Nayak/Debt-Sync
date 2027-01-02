/**
 * DebtSync Zero-Dependency CDP E2E Verification & Anonymized Screenshot Capture
 *
 * - Uses Node v24 native global WebSocket + Chrome DevTools Protocol (zero npm deps).
 * - Serves the already-built `out/` directory on 127.0.0.1 ephemeral port.
 * - Reads NEXT_PUBLIC_SUPABASE_URL from `.env.local` solely in memory to build the
 *   `sb-<ref>-auth-token` cookie name and interception scope (never logs secrets/values).
 * - Intercepts ALL requests to *.supabase.co / *.supabase.in and /api/* so ZERO network
 *   traffic ever touches the real Supabase backend.
 * - Populates 100% fake persona data + inline SVG data-URI receipt images.
 * - Captures all 10 retina (deviceScaleFactor: 2) PNGs in `public/screenshots/`.
 * - Runs full Desktop (1440x900) & Mobile (390x844) runtime/console/overflow/image/DOM checks.
 *
 * Usage:
 *   node scripts/capture-and-verify.mjs
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(REPO_ROOT, 'out');
const SCREENSHOT_DIR = path.join(REPO_ROOT, 'public', 'screenshots');
const ENV_LOCAL_PATH = path.join(REPO_ROOT, '.env.local');

// ---------------------------------------------------------------------------
// 1. Read Supabase project ref safely (NEVER log values or keys)
// ---------------------------------------------------------------------------
function readSupabaseRefFromEnv() {
  let rawUrl = '';
  try {
    if (fs.existsSync(ENV_LOCAL_PATH)) {
      const content = fs.readFileSync(ENV_LOCAL_PATH, 'utf8');
      for (const line of content.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eqIdx = trimmed.indexOf('=');
        if (eqIdx === -1) continue;
        const key = trimmed.slice(0, eqIdx).trim();
        if (key === 'NEXT_PUBLIC_SUPABASE_URL') {
          rawUrl = trimmed
            .slice(eqIdx + 1)
            .trim()
            .replace(/^["']|["']$/g, '');
          break;
        }
      }
    }
  } catch {
    // Ignore read errors; fallback below
  }

  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      const ref = parsed.hostname.split('.')[0];
      if (ref) return { host: parsed.hostname, ref };
    } catch {
      // Ignore parse errors
    }
  }
  return { host: 'placeholder.supabase.co', ref: 'placeholder' };
}

const SUPABASE_INFO = readSupabaseRefFromEnv();

// ---------------------------------------------------------------------------
// 2. Locate Chromium / Chrome binary
// ---------------------------------------------------------------------------
const CHROME_CANDIDATES = [
  'C:\\Users\\ssnay\\AppData\\Local\\ms-playwright\\chromium-1234\\chrome-win64\\chrome.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];

function findChromeExecutable() {
  for (const candidate of CHROME_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error('Could not find Chromium/Chrome executable in expected paths.');
}

// ---------------------------------------------------------------------------
// 3. Inline SVG receipt data-URIs (crisp, realistic, naturalWidth > 0)
// ---------------------------------------------------------------------------
function svgToDataUri(svg) {
  return `data:image/svg+xml;base64,${Buffer.from(svg.trim(), 'utf8').toString('base64')}`;
}

function makeReceiptSvg({ store, subtitle, refNo, dateLabel, items, subtotal, taxLabel, tax, total, method }) {
  const rowsYStart = 210;
  const rowStep = 40;
  const rowsSvg = items
    .map((item, idx) => {
      const y = rowsYStart + idx * rowStep;
      return `
        <text x="48" y="${y}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="18" fill="#1f2937" font-weight="600">${escapeXml(item.name)}</text>
        <text x="48" y="${y + 18}" font-family="ui-monospace, monospace" font-size="12" fill="#6b7280">${escapeXml(item.detail)}</text>
        <text x="512" y="${y + 6}" text-anchor="end" font-family="ui-monospace, monospace" font-size="18" fill="#111827" font-weight="700">${escapeXml(item.amount)}</text>
      `;
    })
    .join('\n');

  const summaryY = rowsYStart + items.length * rowStep + 26;
  const totalHeight = Math.max(660, summaryY + 195);
  const stampY = summaryY + 115;

  return svgToDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" width="560" height="${totalHeight}" viewBox="0 0 560 ${totalHeight}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#f8fafc"/>
      <stop offset="100%" stop-color="#eef2f6"/>
    </linearGradient>
    <filter id="shadow" x="-5%" y="-3%" width="110%" height="108%">
      <feDropShadow dx="0" dy="10" stdDeviation="14" flood-color="#0f172a" flood-opacity="0.16"/>
    </filter>
  </defs>
  <rect width="560" height="${totalHeight}" fill="url(#bg)"/>
  <rect x="24" y="24" width="512" height="${totalHeight - 48}" rx="18" fill="#ffffff" filter="url(#shadow)" stroke="#e2e8f0" stroke-width="1.5"/>
  <rect x="24" y="24" width="512" height="10" rx="5" fill="#0d9488"/>

  <text x="280" y="82" text-anchor="middle" font-family="ui-sans-serif, system-ui, sans-serif" font-size="26" font-weight="800" fill="#0f172a" letter-spacing="-0.5">${escapeXml(store)}</text>
  <text x="280" y="108" text-anchor="middle" font-family="ui-sans-serif, system-ui, sans-serif" font-size="14" font-weight="500" fill="#475569">${escapeXml(subtitle)}</text>

  <line x1="48" y1="132" x2="512" y2="132" stroke="#cbd5e1" stroke-width="1.5" stroke-dasharray="6 6"/>

  <text x="48" y="160" font-family="ui-monospace, monospace" font-size="13" fill="#64748b">RECEIPT: ${escapeXml(refNo)}</text>
  <text x="512" y="160" text-anchor="end" font-family="ui-monospace, monospace" font-size="13" fill="#64748b">${escapeXml(dateLabel)}</text>
  <line x1="48" y1="178" x2="512" y2="178" stroke="#e2e8f0" stroke-width="1"/>

  ${rowsSvg}

  <line x1="48" y1="${summaryY - 12}" x2="512" y2="${summaryY - 12}" stroke="#cbd5e1" stroke-width="1.5" stroke-dasharray="6 6"/>
  <text x="48" y="${summaryY + 18}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="15" fill="#475569">Subtotal</text>
  <text x="512" y="${summaryY + 18}" text-anchor="end" font-family="ui-monospace, monospace" font-size="15" fill="#334155">${escapeXml(subtotal)}</text>
  <text x="48" y="${summaryY + 44}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="15" fill="#475569">${escapeXml(taxLabel)}</text>
  <text x="512" y="${summaryY + 44}" text-anchor="end" font-family="ui-monospace, monospace" font-size="15" fill="#334155">${escapeXml(tax)}</text>

  <rect x="48" y="${summaryY + 60}" width="464" height="44" rx="10" fill="#f0fdfa" stroke="#99f6e4" stroke-width="1.5"/>
  <text x="64" y="${summaryY + 89}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="18" font-weight="800" fill="#0f766e">TOTAL PAID</text>
  <text x="496" y="${summaryY + 89}" text-anchor="end" font-family="ui-monospace, monospace" font-size="22" font-weight="800" fill="#0f766e">${escapeXml(total)}</text>

  <text x="48" y="${stampY + 18}" font-family="ui-monospace, monospace" font-size="12" fill="#64748b">METHOD: ${escapeXml(method)}</text>
  <text x="48" y="${stampY + 38}" font-family="ui-monospace, monospace" font-size="12" fill="#94a3b8">DEMO ANONYMIZED RECEIPT</text>

  <g transform="translate(390, ${stampY - 2}) rotate(-10)">
    <rect x="0" y="0" width="112" height="42" rx="8" fill="none" stroke="#059669" stroke-width="3"/>
    <text x="56" y="27" text-anchor="middle" font-family="ui-sans-serif, system-ui, sans-serif" font-size="18" font-weight="900" fill="#059669" letter-spacing="2">PAID</text>
  </g>
</svg>
`);
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const RECEIPT_VILLA_INVOICE = makeReceiptSvg({
  store: 'Azure Palms Beach Villa',
  subtitle: 'North Goa • GSTIN: 30DEMO0000A1Z5',
  refNo: 'INV-AP-4821',
  dateLabel: '14 Dec 2026',
  items: [
    { name: 'Sea-View 4BHK Villa', detail: 'Advance deposit • 4 nights stay', amount: '₹20,000' },
    { name: 'Early Check-in & Pool Care', detail: 'Group offsite bundle', amount: '₹2,400' },
  ],
  subtotal: '₹22,400',
  taxLabel: 'GST & Tourism Levy (7.14%)',
  tax: '₹1,600',
  total: '₹24,000',
  method: 'UPI • REF 634819204412',
});

const RECEIPT_VILLA_SLIP = makeReceiptSvg({
  store: 'StayPay Booking Slip',
  subtitle: 'Instant Deposit Confirmation',
  refNo: 'SP-884120',
  dateLabel: '14 Dec 2026',
  items: [
    { name: 'Azure Palms Reservation', detail: 'Guest: Aarav Mehta (4 pax)', amount: '₹24,000' },
    { name: 'Cancellation Protection', detail: 'Included complimentary', amount: '₹0' },
  ],
  subtotal: '₹24,000',
  taxLabel: 'Convenience Fee',
  tax: '₹0',
  total: '₹24,000',
  method: 'UPI AUTOPAY • DEMO',
});

const RECEIPT_CAFE_BILL = makeReceiptSvg({
  store: 'Driftwood Beach Cafe',
  subtitle: 'Anjuna Cliffside • Table 12 (4 guests)',
  refNo: 'DFW-1094',
  dateLabel: '28 Dec 2026',
  items: [
    { name: 'Coastal Thali & Grill Platters', detail: 'Qty 4 × ₹800', amount: '₹3,200' },
    { name: 'Wood-Fired Flatbreads', detail: 'Qty 2 × ₹420', amount: '₹840' },
    { name: 'Fresh Lime & Mocktails', detail: 'Qty 4 × ₹133', amount: '₹532' },
  ],
  subtotal: '₹4,572',
  taxLabel: 'CGST + SGST (5%)',
  tax: '₹228',
  total: '₹4,800',
  method: 'UPI • PRIYA.DEMO@OKICICI',
});

const RECEIPT_CAB_SLIP = makeReceiptSvg({
  store: 'Goa Coastal Cabs & Scooters',
  subtitle: 'Mopa Airport Transfer + 2 Rentals',
  refNo: 'GCC-7723',
  dateLabel: '30 Dec 2026',
  items: [
    { name: 'Innova Airport Pickup', detail: 'Mopa → Anjuna (fixed fare)', amount: '₹1,800' },
    { name: '2× Scooter Rentals', detail: '2 days × ₹450 each', amount: '₹1,800' },
  ],
  subtotal: '₹3,600',
  taxLabel: 'Fuel & Tolls',
  tax: '₹0',
  total: '₹3,600',
  method: 'UPI • ROHAN.DEMO@OKHDFCBANK',
});

// ---------------------------------------------------------------------------
// 4. 100% Fake Anonymized Mock Database
// ---------------------------------------------------------------------------
const NOW_MS = Date.now();
const daysAgoIso = (days) => new Date(NOW_MS - days * 86400000).toISOString();
const daysAgoDate = (days) => new Date(NOW_MS - days * 86400000).toISOString().split('T')[0];
const daysFromNowDate = (days) => new Date(NOW_MS + days * 86400000).toISOString().split('T')[0];

const IDS = {
  aarav: '11111111-1111-4111-8111-111111111101',
  priya: '11111111-1111-4111-8111-111111111102',
  rohan: '11111111-1111-4111-8111-111111111103',
  neha: '11111111-1111-4111-8111-111111111104',
  kabir: '11111111-1111-4111-8111-111111111105',
  groupGoa: '22222222-2222-4222-8222-222222222201',
  groupFlat: '22222222-2222-4222-8222-222222222202',
  debtDetail: '33333333-3333-4333-8333-333333333301',
  debtShare: '33333333-3333-4333-8333-333333333302',
  debtKabir: '33333333-3333-4333-8333-333333333303',
  debtBorrowed: '33333333-3333-4333-8333-333333333304',
  debtIncoming: '33333333-3333-4333-8333-333333333305',
  debtSettled1: '33333333-3333-4333-8333-333333333306',
  debtSettled2: '33333333-3333-4333-8333-333333333307',
};

const GLOBAL_SHARE_TOKEN = 'gsh_demo0000preview';

const PROFILES = [
  {
    id: IDS.aarav,
    full_name: 'Aarav Mehta',
    email: 'aarav.demo@example.com',
    phone: '+91 90000 10001',
    upi_id: 'aarav.demo@okaxis',
    preferred_repayment_method: 'upi',
    bank_name: null,
    bank_account_number: null,
    bank_ifsc: null,
    bank_account_holder_name: null,
    avatar_url: null,
    is_shadow: false,
    is_admin: false,
    is_super_admin: false,
    is_isolated: false,
    isolation_reason: null,
    is_verified: true,
    needs_reverification: false,
    is_purged: false,
    purged_at: null,
    created_by: null,
    discoverability: 'exact_match',
    invite_token: 'inv_aarav_demo',
    claimed_at: daysAgoIso(240),
    secondary_emails: [],
    recent_custom_avatars: [],
    notify_email: true,
    created_at: daysAgoIso(240),
  },
  {
    id: IDS.priya,
    full_name: 'Priya Sharma',
    email: 'priya.demo@example.com',
    phone: '+91 90000 10002',
    upi_id: 'priya.demo@okicici',
    avatar_url: null,
    is_shadow: false,
    is_admin: false,
    is_isolated: false,
    is_verified: true,
    is_purged: false,
    created_by: null,
    claimed_at: daysAgoIso(210),
    secondary_emails: [],
    created_at: daysAgoIso(210),
  },
  {
    id: IDS.rohan,
    full_name: 'Rohan Verma',
    email: 'rohan.demo@example.com',
    phone: '+91 90000 10003',
    upi_id: 'rohan.demo@okhdfcbank',
    avatar_url: null,
    is_shadow: false,
    is_admin: false,
    is_isolated: false,
    is_verified: true,
    is_purged: false,
    created_by: null,
    claimed_at: daysAgoIso(195),
    secondary_emails: [],
    created_at: daysAgoIso(195),
  },
  {
    id: IDS.neha,
    full_name: 'Neha Kapoor',
    email: 'neha.demo@example.com',
    phone: '+91 90000 10004',
    upi_id: 'neha.demo@oksbi',
    avatar_url: null,
    is_shadow: false,
    is_admin: false,
    is_isolated: false,
    is_verified: true,
    is_purged: false,
    created_by: null,
    claimed_at: daysAgoIso(170),
    secondary_emails: [],
    created_at: daysAgoIso(170),
  },
  {
    id: IDS.kabir,
    full_name: 'Kabir Joshi',
    email: 'kabir.demo@example.com',
    phone: '+91 90000 10005',
    upi_id: 'kabir.demo@ybl',
    avatar_url: null,
    is_shadow: false,
    is_admin: false,
    is_isolated: false,
    is_verified: true,
    is_purged: false,
    created_by: null,
    claimed_at: daysAgoIso(150),
    secondary_emails: [],
    created_at: daysAgoIso(150),
  },
];

const PROFILE_MAP = new Map(PROFILES.map((p) => [p.id, p]));

const USER_SETTINGS = [
  {
    user_id: IDS.aarav,
    default_currency: 'inr',
    theme_preference: 'dark',
    default_country_code: '+91',
    default_interest_type: 'none',
    default_interest_rate: 0,
    default_compound_freq: 'monthly',
    preferred_repayment_method: 'upi',
    created_at: daysAgoIso(240),
    updated_at: daysAgoIso(5),
  },
];

const CONTACTS = [
  {
    id: '44444444-4444-4444-8444-444444444401',
    owner_id: IDS.aarav,
    contact_id: IDS.priya,
    nickname: null,
    created_at: daysAgoIso(180),
  },
  {
    id: '44444444-4444-4444-8444-444444444402',
    owner_id: IDS.aarav,
    contact_id: IDS.rohan,
    nickname: null,
    created_at: daysAgoIso(160),
  },
  {
    id: '44444444-4444-4444-8444-444444444403',
    owner_id: IDS.aarav,
    contact_id: IDS.neha,
    nickname: null,
    created_at: daysAgoIso(120),
  },
  {
    id: '44444444-4444-4444-8444-444444444404',
    owner_id: IDS.aarav,
    contact_id: IDS.kabir,
    nickname: null,
    created_at: daysAgoIso(90),
  },
];

const PRIVATE_SHARE_NOTE = 'Private lender memo — laptop upgrade bridge loan (do not expose publicly)';
const SHARE_METADATA_JSON = {
  globalEnabled: true,
  globalToken: GLOBAL_SHARE_TOKEN,
  enabledBy: IDS.aarav,
  enabledByName: 'Aarav Mehta',
  enabledAt: daysAgoIso(3),
  dismissedAlertBy: [],
  snapshot: {
    counterpartyNotes: null,
    dueDate: daysFromNowDate(21),
    settledAt: null,
    payments: [
      {
        id: '55555555-5555-4555-8555-555555555521',
        amount: 5000,
        currency: 'inr',
        created_at: daysAgoIso(18),
        is_verified: true,
        verified_at: daysAgoIso(18),
        payment_method: 'upi',
        transaction_ref: null,
        note: null,
      },
      {
        id: '55555555-5555-4555-8555-555555555522',
        amount: 3000,
        currency: 'inr',
        created_at: daysAgoIso(6),
        is_verified: true,
        verified_at: daysAgoIso(6),
        payment_method: 'bank_transfer',
        transaction_ref: null,
        note: null,
      },
    ],
    auditLog: [
      {
        id: '66666666-6666-4666-8666-666666666621',
        action: 'debt_created',
        created_at: daysAgoIso(45),
        details: { principal: 18000, currency: 'inr' },
      },
      {
        id: '66666666-6666-4666-8666-666666666622',
        action: 'debt_accepted',
        created_at: daysAgoIso(44),
        details: { status: 'active' },
      },
      {
        id: '66666666-6666-4666-8666-666666666623',
        action: 'payment_verified',
        created_at: daysAgoIso(18),
        details: { amount: 5000, currency: 'inr' },
      },
      {
        id: '66666666-6666-4666-8666-666666666624',
        action: 'payment_verified',
        created_at: daysAgoIso(6),
        details: { amount: 3000, currency: 'inr' },
      },
    ],
    updatedAt: daysAgoIso(1),
  },
};

const DEBTS = [
  // Featured Debt Detail Modal (pending, owner = Aarav, borrower = Rohan, incoming Edit Suggestion + notes + deposit payment)
  {
    id: IDS.debtDetail,
    created_by: IDS.aarav,
    lender_id: IDS.aarav,
    borrower_id: IDS.rohan,
    principal: 24000,
    currency: 'inr',
    interest_type: 'simple',
    interest_rate: 8.5,
    compound_freq: null,
    status: 'pending',
    notes: 'Home studio equipment advance — includes monitor stand & audio interface',
    counterparty_notes: 'Thanks Aarav! Adjusted below to deduct the ₹1,500 airport cab share from last week.',
    hidden_by: [],
    accepted_at: null,
    created_at: daysAgoIso(2),
    updated_at: daysAgoIso(1),
    settled_at: null,
    due_date: daysFromNowDate(45),
    reminder_count: 0,
    last_reminder_at: null,
    split_group_id: null,
    split_details: null,
  },
  // Global Public Share Link debt (active, Aarav -> Priya, masked emails, hidden private notes, verified payments)
  {
    id: IDS.debtShare,
    created_by: IDS.aarav,
    lender_id: IDS.aarav,
    borrower_id: IDS.priya,
    principal: 18000,
    currency: 'inr',
    interest_type: 'simple',
    interest_rate: 7.5,
    compound_freq: null,
    status: 'active',
    notes: `${PRIVATE_SHARE_NOTE} [SHARE:${JSON.stringify(SHARE_METADATA_JSON)}]`,
    counterparty_notes: 'Private borrower note — confirm EMI on 5th',
    hidden_by: [],
    accepted_at: daysAgoIso(44),
    created_at: daysAgoIso(45),
    updated_at: daysAgoIso(1),
    settled_at: null,
    due_date: daysFromNowDate(21),
    reminder_count: 1,
    last_reminder_at: daysAgoIso(5),
    split_group_id: null,
    split_details: null,
  },
  // Active loan to Kabir with pending unverified repayment (shows in NotificationCenter Verify!)
  {
    id: IDS.debtKabir,
    created_by: IDS.aarav,
    lender_id: IDS.aarav,
    borrower_id: IDS.kabir,
    principal: 15000,
    currency: 'inr',
    interest_type: 'simple',
    interest_rate: 6,
    compound_freq: null,
    status: 'active',
    notes: 'Two-wheeler insurance renewal & servicing',
    counterparty_notes: 'Sent ₹2,500 via UPI today',
    hidden_by: [],
    accepted_at: daysAgoIso(62),
    created_at: daysAgoIso(64),
    updated_at: daysAgoIso(1),
    settled_at: null,
    due_date: daysFromNowDate(12),
    reminder_count: 0,
    last_reminder_at: null,
    split_group_id: null,
    split_details: null,
  },
  // Active loan Aarav borrowed from Neha
  {
    id: IDS.debtBorrowed,
    created_by: IDS.neha,
    lender_id: IDS.neha,
    borrower_id: IDS.aarav,
    principal: 8500,
    currency: 'inr',
    interest_type: 'none',
    interest_rate: 0,
    compound_freq: null,
    status: 'active',
    notes: 'Flight booking reimbursement (Bengaluru → Delhi)',
    counterparty_notes: null,
    hidden_by: [],
    accepted_at: daysAgoIso(29),
    created_at: daysAgoIso(30),
    updated_at: daysAgoIso(20),
    settled_at: null,
    due_date: daysFromNowDate(8),
    reminder_count: 0,
    last_reminder_at: null,
    split_group_id: null,
    split_details: null,
  },
  // Incoming pending debt where Aarav is RECEIVER (created_by Priya) -> tests Suggest Edit & /accept!
  {
    id: IDS.debtIncoming,
    created_by: IDS.priya,
    lender_id: IDS.priya,
    borrower_id: IDS.aarav,
    principal: 6500,
    currency: 'inr',
    interest_type: 'none',
    interest_rate: 0,
    compound_freq: null,
    status: 'pending',
    notes: 'Concert tickets advance (2 VIP passes)',
    counterparty_notes: null,
    hidden_by: [],
    accepted_at: null,
    created_at: daysAgoIso(1),
    updated_at: daysAgoIso(1),
    settled_at: null,
    due_date: daysFromNowDate(14),
    reminder_count: 0,
    last_reminder_at: null,
    split_group_id: null,
    split_details: null,
  },
  // Settled historical loans (for rich Cashflow charts, Analytics & Trust Score)
  {
    id: IDS.debtSettled1,
    created_by: IDS.aarav,
    lender_id: IDS.aarav,
    borrower_id: IDS.neha,
    principal: 12000,
    currency: 'inr',
    interest_type: 'simple',
    interest_rate: 8,
    compound_freq: null,
    status: 'settled',
    notes: 'Camera lens rental deposit — returned on time',
    counterparty_notes: 'Settled cleanly via UPI',
    hidden_by: [],
    accepted_at: daysAgoIso(138),
    created_at: daysAgoIso(140),
    updated_at: daysAgoIso(92),
    settled_at: daysAgoIso(92),
    due_date: daysAgoDate(90),
    reminder_count: 0,
    last_reminder_at: null,
    split_group_id: null,
    split_details: null,
  },
  {
    id: IDS.debtSettled2,
    created_by: IDS.aarav,
    lender_id: IDS.aarav,
    borrower_id: IDS.priya,
    principal: 9000,
    currency: 'inr',
    interest_type: 'none',
    interest_rate: 0,
    compound_freq: null,
    status: 'settled',
    notes: 'Annual cloud storage & domain split',
    counterparty_notes: null,
    hidden_by: [],
    accepted_at: daysAgoIso(84),
    created_at: daysAgoIso(85),
    updated_at: daysAgoIso(40),
    settled_at: daysAgoIso(40),
    due_date: daysAgoDate(35),
    reminder_count: 0,
    last_reminder_at: null,
    split_group_id: null,
    split_details: null,
  },
];

const PAYMENTS = [
  // Verified initial deposit on featured debt detail modal
  {
    id: '55555555-5555-4555-8555-555555555501',
    debt_id: IDS.debtDetail,
    paid_by: IDS.rohan,
    amount: 4000,
    currency: 'inr',
    note: 'Booking token received',
    payment_method: 'upi',
    transaction_ref: 'UPI-634901224810',
    is_verified: true,
    verified_at: daysAgoIso(2),
    verified_by: IDS.aarav,
    created_at: daysAgoIso(2),
  },
  // Verified repayments on shared debt
  {
    id: '55555555-5555-4555-8555-555555555521',
    debt_id: IDS.debtShare,
    paid_by: IDS.priya,
    amount: 5000,
    currency: 'inr',
    note: 'First installment',
    payment_method: 'upi',
    transaction_ref: 'UPI-781203449102',
    is_verified: true,
    verified_at: daysAgoIso(18),
    verified_by: IDS.aarav,
    created_at: daysAgoIso(18),
  },
  {
    id: '55555555-5555-4555-8555-555555555522',
    debt_id: IDS.debtShare,
    paid_by: IDS.priya,
    amount: 3000,
    currency: 'inr',
    note: 'Second installment',
    payment_method: 'bank_transfer',
    transaction_ref: 'IMPS-9921048832',
    is_verified: true,
    verified_at: daysAgoIso(6),
    verified_by: IDS.aarav,
    created_at: daysAgoIso(6),
  },
  // Verified + Pending repayment on Kabir's loan
  {
    id: '55555555-5555-4555-8555-555555555531',
    debt_id: IDS.debtKabir,
    paid_by: IDS.kabir,
    amount: 3500,
    currency: 'inr',
    note: 'Part payment',
    payment_method: 'gpay',
    transaction_ref: 'GPAY-4410283746',
    is_verified: true,
    verified_at: daysAgoIso(32),
    verified_by: IDS.aarav,
    created_at: daysAgoIso(32),
  },
  {
    id: '55555555-5555-4555-8555-555555555532',
    debt_id: IDS.debtKabir,
    paid_by: IDS.kabir,
    amount: 2500,
    currency: 'inr',
    note: 'Monthly UPI transfer — please confirm',
    payment_method: 'upi',
    transaction_ref: 'UPI-552918374011',
    is_verified: false,
    verified_at: null,
    verified_by: null,
    created_at: daysAgoIso(1),
  },
  // Settled payments
  {
    id: '55555555-5555-4555-8555-555555555541',
    debt_id: IDS.debtSettled1,
    paid_by: IDS.neha,
    amount: 12126,
    currency: 'inr',
    note: 'Full settlement with interest',
    payment_method: 'upi',
    transaction_ref: 'UPI-301199284712',
    is_verified: true,
    verified_at: daysAgoIso(92),
    verified_by: IDS.aarav,
    created_at: daysAgoIso(92),
  },
  {
    id: '55555555-5555-4555-8555-555555555542',
    debt_id: IDS.debtSettled2,
    paid_by: IDS.priya,
    amount: 9000,
    currency: 'inr',
    note: 'Annual split settled',
    payment_method: 'phonepe',
    transaction_ref: 'PPE-8827119044',
    is_verified: true,
    verified_at: daysAgoIso(40),
    verified_by: IDS.aarav,
    created_at: daysAgoIso(40),
  },
  {
    id: '55555555-5555-4555-8555-555555555543',
    debt_id: IDS.debtBorrowed,
    paid_by: IDS.aarav,
    amount: 2500,
    currency: 'inr',
    note: 'Initial return transfer',
    payment_method: 'upi',
    transaction_ref: 'UPI-771230091844',
    is_verified: true,
    verified_at: daysAgoIso(14),
    verified_by: IDS.neha,
    created_at: daysAgoIso(14),
  },
];

const DEBT_EDIT_SUGGESTIONS = [
  {
    id: '77777777-7777-4777-8777-777777777701',
    debt_id: IDS.debtDetail,
    suggested_by: IDS.rohan,
    proposed_principal: 22500,
    proposed_currency: 'inr',
    proposed_interest_type: 'simple',
    proposed_interest_rate: 6,
    proposed_compound_freq: null,
    proposed_due_date: daysFromNowDate(60),
    proposed_notes: 'Home studio equipment advance (net of ₹1,500 airport cab split)',
    reason: 'Adjusted after splitting the airport cab fare & keeping APR at 6% for 60 days',
    status: 'pending',
    responded_by: null,
    responded_at: null,
    created_at: daysAgoIso(1),
  },
];

const ACTIVITY_LOG = [
  {
    id: '66666666-6666-4666-8666-666666666601',
    user_id: IDS.aarav,
    debt_id: IDS.debtDetail,
    action: 'debt_created',
    details: { principal: 24000, currency: 'inr', interest_type: 'simple', interest_rate: 8.5 },
    created_at: daysAgoIso(2),
  },
  {
    id: '66666666-6666-4666-8666-666666666602',
    user_id: IDS.aarav,
    debt_id: IDS.debtDetail,
    action: 'payment_verified',
    details: { amount: 4000, currency: 'inr', method: 'upi' },
    created_at: daysAgoIso(2),
  },
  {
    id: '66666666-6666-4666-8666-666666666603',
    user_id: IDS.rohan,
    debt_id: IDS.debtDetail,
    action: 'debt_edit_suggested',
    details: { proposed_principal: 22500, proposed_interest_rate: 6 },
    created_at: daysAgoIso(1),
  },
];

const GROUPS = [
  {
    id: IDS.groupGoa,
    name: 'Goa Offsite 2027',
    description: '4-day beach villa retreat, shared meals, scooters & airport cabs',
    category: 'trip',
    currency: 'inr',
    invite_code: 'goa-demo-2027',
    created_by: IDS.aarav,
    is_archived: false,
    created_at: daysAgoIso(21),
    updated_at: daysAgoIso(0),
  },
  {
    id: IDS.groupFlat,
    name: 'Flat 4B Utilities',
    description: 'Monthly fiber broadband, electricity & housekeeping splits',
    category: 'household',
    currency: 'inr',
    invite_code: 'flat4b-demo',
    created_by: IDS.aarav,
    is_archived: false,
    created_at: daysAgoIso(95),
    updated_at: daysAgoIso(2),
  },
];

const GROUP_MEMBERS = [
  // Goa Offsite 2027 — 4 members
  {
    id: '88888888-8888-4888-8888-888888888801',
    group_id: IDS.groupGoa,
    user_id: IDS.aarav,
    role: 'admin',
    joined_at: daysAgoIso(21),
  },
  {
    id: '88888888-8888-4888-8888-888888888802',
    group_id: IDS.groupGoa,
    user_id: IDS.priya,
    role: 'member',
    joined_at: daysAgoIso(20),
  },
  {
    id: '88888888-8888-4888-8888-888888888803',
    group_id: IDS.groupGoa,
    user_id: IDS.rohan,
    role: 'member',
    joined_at: daysAgoIso(20),
  },
  {
    id: '88888888-8888-4888-8888-888888888804',
    group_id: IDS.groupGoa,
    user_id: IDS.neha,
    role: 'member',
    joined_at: daysAgoIso(19),
  },
  // Flat 4B Utilities — 3 members
  {
    id: '88888888-8888-4888-8888-888888888811',
    group_id: IDS.groupFlat,
    user_id: IDS.aarav,
    role: 'admin',
    joined_at: daysAgoIso(95),
  },
  {
    id: '88888888-8888-4888-8888-888888888812',
    group_id: IDS.groupFlat,
    user_id: IDS.priya,
    role: 'member',
    joined_at: daysAgoIso(94),
  },
  {
    id: '88888888-8888-4888-8888-888888888813',
    group_id: IDS.groupFlat,
    user_id: IDS.kabir,
    role: 'member',
    joined_at: daysAgoIso(94),
  },
];

const GROUP_EXPENSES = [
  // Pending expense FIRST (1/2 approvals needed (>50%)) — Rohan paid, Priya approved, Aarav sees Approve/Reject!
  {
    id: '99999999-9999-4999-8999-999999999903',
    group_id: IDS.groupGoa,
    paid_by: IDS.rohan,
    title: 'Airport Cab & Scooters',
    amount: 3600,
    currency: 'inr',
    category: 'travel',
    split_mode: 'equal_all',
    split_shares: {
      [IDS.aarav]: 900,
      [IDS.priya]: 900,
      [IDS.rohan]: 900,
      [IDS.neha]: 900,
    },
    expense_date: daysAgoDate(1),
    notes: null,
    receipt_urls: [RECEIPT_CAB_SLIP],
    status: 'pending',
    required_approvals: 2,
    approved_at: null,
    rejected_at: null,
    created_at: daysAgoIso(1),
    updated_at: daysAgoIso(1),
  },
  // Approved expense with 2 receipt thumbnails
  {
    id: '99999999-9999-4999-8999-999999999901',
    group_id: IDS.groupGoa,
    paid_by: IDS.aarav,
    title: 'Beachfront Villa Deposit',
    amount: 24000,
    currency: 'inr',
    category: 'lodging',
    split_mode: 'equal_all',
    split_shares: {
      [IDS.aarav]: 6000,
      [IDS.priya]: 6000,
      [IDS.rohan]: 6000,
      [IDS.neha]: 6000,
    },
    expense_date: daysAgoDate(4),
    notes: 'Azure Palms 4BHK villa booking advance (4 nights)',
    receipt_urls: [RECEIPT_VILLA_INVOICE, RECEIPT_VILLA_SLIP],
    status: 'approved',
    required_approvals: 2,
    approved_at: daysAgoIso(3),
    rejected_at: null,
    created_at: daysAgoIso(4),
    updated_at: daysAgoIso(3),
  },
  // Approved expense with 1 receipt thumbnail
  {
    id: '99999999-9999-4999-8999-999999999902',
    group_id: IDS.groupGoa,
    paid_by: IDS.priya,
    title: 'Beach Cafe Dinner',
    amount: 4800,
    currency: 'inr',
    category: 'food',
    split_mode: 'equal_all',
    split_shares: {
      [IDS.aarav]: 1200,
      [IDS.priya]: 1200,
      [IDS.rohan]: 1200,
      [IDS.neha]: 1200,
    },
    expense_date: daysAgoDate(2),
    notes: 'Driftwood Cliffside welcome dinner — 4 guests incl. GST',
    receipt_urls: [RECEIPT_CAFE_BILL],
    status: 'approved',
    required_approvals: 2,
    approved_at: daysAgoIso(2),
    rejected_at: null,
    created_at: daysAgoIso(2),
    updated_at: daysAgoIso(2),
  },
  // Flat 4B Utilities expense
  {
    id: '99999999-9999-4999-8999-999999999911',
    group_id: IDS.groupFlat,
    paid_by: IDS.aarav,
    title: 'Fiber Broadband & Electricity',
    amount: 3900,
    currency: 'inr',
    category: 'utilities',
    split_mode: 'equal_all',
    split_shares: {
      [IDS.aarav]: 1300,
      [IDS.priya]: 1300,
      [IDS.kabir]: 1300,
    },
    expense_date: daysAgoDate(5),
    notes: 'Monthly recurring household utilities',
    receipt_urls: [],
    status: 'approved',
    required_approvals: 2,
    approved_at: daysAgoIso(4),
    rejected_at: null,
    created_at: daysAgoIso(5),
    updated_at: daysAgoIso(4),
  },
];

const GROUP_EXPENSE_VOTES = [
  // Pending Airport Cab & Scooters — 1/2 approvals (Priya approved!)
  {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01',
    expense_id: '99999999-9999-4999-8999-999999999903',
    group_id: IDS.groupGoa,
    voter_id: IDS.priya,
    vote: 'approve',
    comment: 'Matches the cab booking SMS!',
    created_at: daysAgoIso(1),
    updated_at: daysAgoIso(1),
  },
  // Approved Villa Deposit — 2/2
  {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02',
    expense_id: '99999999-9999-4999-8999-999999999901',
    group_id: IDS.groupGoa,
    voter_id: IDS.priya,
    vote: 'approve',
    comment: 'Invoice matches booking.',
    created_at: daysAgoIso(3),
    updated_at: daysAgoIso(3),
  },
  {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa03',
    expense_id: '99999999-9999-4999-8999-999999999901',
    group_id: IDS.groupGoa,
    voter_id: IDS.rohan,
    vote: 'approve',
    comment: null,
    created_at: daysAgoIso(3),
    updated_at: daysAgoIso(3),
  },
  // Approved Beach Cafe Dinner — 2/2
  {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa04',
    expense_id: '99999999-9999-4999-8999-999999999902',
    group_id: IDS.groupGoa,
    voter_id: IDS.aarav,
    vote: 'approve',
    comment: null,
    created_at: daysAgoIso(2),
    updated_at: daysAgoIso(2),
  },
  {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa05',
    expense_id: '99999999-9999-4999-8999-999999999902',
    group_id: IDS.groupGoa,
    voter_id: IDS.neha,
    vote: 'approve',
    comment: null,
    created_at: daysAgoIso(2),
    updated_at: daysAgoIso(2),
  },
];

const GROUP_SETTLEMENTS = [
  {
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01',
    group_id: IDS.groupGoa,
    from_user_id: IDS.priya,
    to_user_id: IDS.aarav,
    amount: 1000,
    currency: 'inr',
    reference_id: 'UPI-634990182210',
    receipt_url: null,
    notes: 'Partial settlement towards villa share',
    is_verified: true,
    verified_by: IDS.aarav,
    verified_at: daysAgoIso(1),
    created_at: daysAgoIso(1),
  },
];

const TRUST_SCORES = {
  [IDS.aarav]: {
    score: 794,
    rating: 'Very Good',
    ratingColor: 'text-emerald-600 dark:text-emerald-400',
    isCalibrated: true,
    overdueActiveCount: 0,
    pillars: {
      paymentHistory: 96,
      debtClearance: 88,
      networkBreadth: 82,
      disputeCleanliness: 100,
    },
    factors: [
      {
        name: 'Starting Baseline',
        impact: 'neutral',
        points: 650,
        description: 'Neutral benchmark for verified DebtSync participants',
        icon: 'shield',
      },
      {
        name: 'On-Time Repayment Record',
        impact: 'positive',
        points: 68,
        description: 'Consistent verified repayments across active & settled loans',
        icon: 'verified',
      },
      {
        name: 'Clearance Velocity',
        impact: 'positive',
        points: 42,
        description: 'Strong ratio of completed obligations with zero defaults',
        icon: 'trending_up',
      },
      {
        name: 'Cross-Peer Diversity',
        impact: 'positive',
        points: 24,
        description: 'Active mutual agreements across 4 verified peers',
        icon: 'groups',
      },
      {
        name: 'Zero Disputes',
        impact: 'positive',
        points: 10,
        description: 'Clean agreement & verification history',
        icon: 'check_circle',
      },
    ],
    tips: ['Confirm pending repayments promptly to maintain Very Good standing.'],
  },
  [IDS.priya]: {
    score: 812,
    rating: 'Exceptional',
    ratingColor: 'text-emerald-600 dark:text-emerald-400',
    isCalibrated: true,
    overdueActiveCount: 0,
    pillars: { paymentHistory: 98, debtClearance: 94, networkBreadth: 86, disputeCleanliness: 100 },
    factors: [],
    tips: [],
  },
  [IDS.rohan]: {
    score: 742,
    rating: 'Good',
    ratingColor: 'text-teal-600 dark:text-teal-400',
    isCalibrated: true,
    overdueActiveCount: 0,
    pillars: { paymentHistory: 89, debtClearance: 76, networkBreadth: 74, disputeCleanliness: 100 },
    factors: [],
    tips: [],
  },
  [IDS.neha]: {
    score: 778,
    rating: 'Very Good',
    ratingColor: 'text-emerald-600 dark:text-emerald-400',
    isCalibrated: true,
    overdueActiveCount: 0,
    pillars: { paymentHistory: 94, debtClearance: 85, networkBreadth: 79, disputeCleanliness: 100 },
    factors: [],
    tips: [],
  },
  [IDS.kabir]: {
    score: 716,
    rating: 'Good',
    ratingColor: 'text-teal-600 dark:text-teal-400',
    isCalibrated: true,
    overdueActiveCount: 0,
    pillars: { paymentHistory: 84, debtClearance: 71, networkBreadth: 68, disputeCleanliness: 98 },
    factors: [],
    tips: [],
  },
};

function makeFakeJwt() {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + 60 * 60 * 24;
  const payload = Buffer.from(
    JSON.stringify({
      aud: 'authenticated',
      exp,
      sub: IDS.aarav,
      email: 'aarav.demo@example.com',
      role: 'authenticated',
      aal: 'aal1',
      session_id: 'demo-session-0001',
    })
  ).toString('base64url');
  const sig = Buffer.from('demo-signature-placeholder').toString('base64url');
  return `${header}.${payload}.${sig}`;
}

const FAKE_USER = {
  id: IDS.aarav,
  aud: 'authenticated',
  role: 'authenticated',
  email: 'aarav.demo@example.com',
  email_confirmed_at: daysAgoIso(240),
  phone: '+919000010001',
  user_metadata: {
    full_name: 'Aarav Mehta',
    avatar_url: null,
  },
  app_metadata: {
    provider: 'email',
    providers: ['email'],
  },
  created_at: daysAgoIso(240),
  updated_at: daysAgoIso(1),
};

const FAKE_SESSION = {
  access_token: makeFakeJwt(),
  token_type: 'bearer',
  expires_in: 86400,
  expires_at: Math.floor(Date.now() / 1000) + 86400,
  refresh_token: 'demo-refresh-token',
  user: FAKE_USER,
};

// ---------------------------------------------------------------------------
// 5. PostgREST Query Evaluator for Mock Tables
// ---------------------------------------------------------------------------
function getTableRows(table) {
  switch (table) {
    case 'profiles':
      return PROFILES.map((p) => ({ ...p }));
    case 'user_settings':
      return USER_SETTINGS.map((s) => ({ ...s }));
    case 'contacts':
      return CONTACTS.map((c) => ({ ...c }));
    case 'contact_requests':
      return [];
    case 'debts':
      return DEBTS.map((d) => ({ ...d }));
    case 'payments':
      return PAYMENTS.map((p) => ({ ...p }));
    case 'debt_edit_suggestions':
      return DEBT_EDIT_SUGGESTIONS.map((s) => ({ ...s }));
    case 'activity_log':
      return ACTIVITY_LOG.map((a) => ({ ...a }));
    case 'groups':
      return GROUPS.map((g) => ({ ...g }));
    case 'group_members':
      return GROUP_MEMBERS.map((m) => ({ ...m }));
    case 'group_expenses':
      return GROUP_EXPENSES.map((e) => ({ ...e }));
    case 'group_expense_votes':
      return GROUP_EXPENSE_VOTES.map((v) => ({ ...v }));
    case 'group_settlements':
      return GROUP_SETTLEMENTS.map((s) => ({ ...s }));
    case 'push_subscriptions':
    case 'reminders':
    case 'bug_reports':
      return [];
    default:
      return [];
  }
}

function hydrateJoins(table, row, selectClause) {
  const out = { ...row };
  const s = selectClause || '';
  if (table === 'debts') {
    if (s.includes('lender:')) out.lender = PROFILE_MAP.get(row.lender_id) || null;
    if (s.includes('borrower:')) out.borrower = PROFILE_MAP.get(row.borrower_id) || null;
  } else if (table === 'payments') {
    if (s.includes('payer:')) out.payer = PROFILE_MAP.get(row.paid_by) || null;
  } else if (table === 'contacts') {
    if (s.includes('profile:')) out.profile = PROFILE_MAP.get(row.contact_id) || null;
  } else if (table === 'contact_requests') {
    if (s.includes('sender:')) out.sender = PROFILE_MAP.get(row.sender_id) || null;
  } else if (table === 'debt_edit_suggestions') {
    if (s.includes('suggester:')) out.suggester = PROFILE_MAP.get(row.suggested_by) || null;
  }
  return out;
}

function matchesCondition(row, col, expr) {
  const val = row[col];
  if (expr.startsWith('eq.')) {
    const target = expr.slice(3);
    if (target === 'true') return val === true;
    if (target === 'false') return val === false;
    return String(val ?? '') === target;
  }
  if (expr.startsWith('neq.')) {
    const target = expr.slice(4);
    return String(val ?? '') !== target;
  }
  if (expr.startsWith('in.(') && expr.endsWith(')')) {
    const list = expr
      .slice(4, -1)
      .split(',')
      .map((x) => x.trim().replace(/^"|"$/g, ''));
    return list.includes(String(val ?? ''));
  }
  if (expr === 'is.null') return val === null || val === undefined;
  if (expr === 'is.true') return val === true;
  if (expr === 'is.false') return val === false;
  if (expr.startsWith('like.')) {
    const escaped = expr.slice(5).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*');
    return new RegExp(escaped).test(String(val ?? ''));
  }
  if (expr.startsWith('ilike.')) {
    const escaped = expr.slice(6).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*');
    return new RegExp(escaped, 'i').test(String(val ?? ''));
  }
  if (expr.startsWith('gt.')) return val > expr.slice(3);
  if (expr.startsWith('gte.')) return val >= expr.slice(4);
  if (expr.startsWith('lt.')) return val < expr.slice(3);
  if (expr.startsWith('lte.')) return val <= expr.slice(4);
  return true;
}

function applyPostgrestQuery(table, urlObj) {
  let rows = getTableRows(table);
  const selectClause = urlObj.searchParams.get('select') || '*';
  const orderParams = urlObj.searchParams.getAll('order');
  const limitParam = urlObj.searchParams.get('limit');

  const reserved = new Set(['select', 'order', 'limit', 'offset', 'on_conflict', 'columns']);

  for (const [key, value] of urlObj.searchParams.entries()) {
    if (reserved.has(key)) continue;
    if (key === 'or') {
      const inner = value.startsWith('(') && value.endsWith(')') ? value.slice(1, -1) : value;
      const parts = inner.split(',');
      rows = rows.filter((row) =>
        parts.some((part) => {
          const dotIdx = part.indexOf('.');
          if (dotIdx === -1) return true;
          const col = part.slice(0, dotIdx);
          const expr = part.slice(dotIdx + 1);
          return matchesCondition(row, col, expr);
        })
      );
      continue;
    }
    rows = rows.filter((row) => matchesCondition(row, key, value));
  }

  if (orderParams.length > 0) {
    const specs = [];
    for (const op of orderParams) {
      for (const token of op.split(',')) {
        const [col, dir] = token.split('.');
        specs.push({ col, desc: dir === 'desc' });
      }
    }
    rows.sort((a, b) => {
      for (const sp of specs) {
        const av = a[sp.col] ?? '';
        const bv = b[sp.col] ?? '';
        if (av < bv) return sp.desc ? 1 : -1;
        if (av > bv) return sp.desc ? -1 : 1;
      }
      return 0;
    });
  }

  if (limitParam) {
    const lim = parseInt(limitParam, 10);
    if (Number.isFinite(lim) && lim >= 0) rows = rows.slice(0, lim);
  }

  return rows.map((row) => hydrateJoins(table, row, selectClause));
}

function handleRpcRequest(rpcName, bodyObj, isAuthed) {
  if (rpcName === 'get_debt_for_acceptance') {
    const debtId = bodyObj?.p_debt_id;
    const shareToken = bodyObj?.p_share_token || null;
    const debt = DEBTS.find((d) => d.id === debtId);
    if (!debt) return [];
    const lender = PROFILE_MAP.get(debt.lender_id);
    const borrower = PROFILE_MAP.get(debt.borrower_id);
    if (shareToken && debt.id === IDS.debtShare && shareToken === GLOBAL_SHARE_TOKEN) {
      return [
        {
          ...debt,
          lender_name: lender?.full_name || null,
          lender_email: lender?.email || null,
          lender_avatar: lender?.avatar_url || null,
          borrower_name: borrower?.full_name || null,
          borrower_email: borrower?.email || null,
          borrower_avatar: borrower?.avatar_url || null,
        },
      ];
    }
    // For /accept preview or authenticated participant
    if (debt.status === 'pending' || isAuthed) {
      return [
        {
          ...debt,
          lender_name: lender?.full_name || null,
          lender_email: lender?.email || null,
          lender_avatar: lender?.avatar_url || null,
          borrower_name: borrower?.full_name || null,
          borrower_email: borrower?.email || null,
          borrower_avatar: borrower?.avatar_url || null,
        },
      ];
    }
    return [];
  }

  if (rpcName === 'calculate_user_trust_score') {
    const uid = bodyObj?.p_user_id;
    return TRUST_SCORES[uid] || TRUST_SCORES[IDS.aarav];
  }

  if (rpcName === 'get_batch_trust_scores') {
    const ids = Array.isArray(bodyObj?.p_user_ids) ? bodyObj.p_user_ids : [];
    const result = {};
    for (const id of ids) {
      result[id] = TRUST_SCORES[id] || {
        score: -1,
        rating: 'No Score',
        ratingColor: 'text-[var(--outline)]',
        isCalibrated: false,
        overdueActiveCount: 0,
        pillars: { paymentHistory: 0, debtClearance: 0, networkBreadth: 0, disputeCleanliness: 0 },
        factors: [],
        tips: [],
      };
    }
    return result;
  }

  if (rpcName === 'search_my_contacts') {
    const q = String(bodyObj?.p_query || bodyObj?.search_term || '').toLowerCase();
    return PROFILES.filter(
      (p) =>
        p.id !== IDS.aarav &&
        (!q || p.full_name.toLowerCase().includes(q) || p.email.toLowerCase().includes(q))
    );
  }

  if (
    rpcName === 'claim_user_profile' ||
    rpcName === 'suggest_debt_edit' ||
    rpcName === 'respond_to_debt_edit_suggestion' ||
    rpcName === 'respond_to_debt_agreement'
  ) {
    return { success: true };
  }

  return { success: true };
}

function buildSupabaseMockResponse(requestUrl, method, headers, postData, isAuthed) {
  const corsHeaders = [
    { name: 'access-control-allow-origin', value: headers.Origin || headers.origin || '*' },
    { name: 'access-control-allow-credentials', value: 'true' },
    { name: 'access-control-allow-methods', value: 'GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD' },
    {
      name: 'access-control-allow-headers',
      value:
        'authorization, apikey, content-type, prefer, accept, accept-profile, content-profile, x-client-info, range, x-supabase-api-version',
    },
    { name: 'access-control-expose-headers', value: 'content-range' },
  ];

  if (method === 'OPTIONS') {
    return { responseCode: 204, headers: corsHeaders, body: '' };
  }

  const urlObj = new URL(requestUrl);
  const p = urlObj.pathname;

  // Auth endpoints
  if (p.startsWith('/auth/v1/')) {
    if (p.endsWith('/user')) {
      if (!isAuthed) {
        return {
          responseCode: 401,
          headers: [...corsHeaders, { name: 'content-type', value: 'application/json' }],
          body: JSON.stringify({ message: 'Auth session missing!' }),
        };
      }
      return {
        responseCode: 200,
        headers: [...corsHeaders, { name: 'content-type', value: 'application/json' }],
        body: JSON.stringify(FAKE_USER),
      };
    }
    if (p.endsWith('/token')) {
      if (!isAuthed) {
        return {
          responseCode: 400,
          headers: [...corsHeaders, { name: 'content-type', value: 'application/json' }],
          body: JSON.stringify({ error: 'invalid_grant' }),
        };
      }
      return {
        responseCode: 200,
        headers: [...corsHeaders, { name: 'content-type', value: 'application/json' }],
        body: JSON.stringify(FAKE_SESSION),
      };
    }
    if (p.endsWith('/logout')) {
      return { responseCode: 204, headers: corsHeaders, body: '' };
    }
    return {
      responseCode: 200,
      headers: [...corsHeaders, { name: 'content-type', value: 'application/json' }],
      body: '{}',
    };
  }

  // Storage / Functions endpoints
  if (p.startsWith('/storage/v1/') || p.startsWith('/functions/v1/')) {
    return {
      responseCode: 200,
      headers: [...corsHeaders, { name: 'content-type', value: 'application/json' }],
      body: JSON.stringify({ success: true }),
    };
  }

  // PostgREST RPC
  if (p.startsWith('/rest/v1/rpc/')) {
    const rpcName = p.slice('/rest/v1/rpc/'.length);
    let bodyObj = {};
    if (postData) {
      try {
        bodyObj = JSON.parse(postData);
      } catch {
        bodyObj = {};
      }
    }
    const payload = handleRpcRequest(rpcName, bodyObj, isAuthed);
    return {
      responseCode: 200,
      headers: [...corsHeaders, { name: 'content-type', value: 'application/json' }],
      body: JSON.stringify(payload),
    };
  }

  // PostgREST Tables
  if (p.startsWith('/rest/v1/')) {
    const table = p.slice('/rest/v1/'.length);
    if (method === 'PATCH' || method === 'POST' || method === 'PUT' || method === 'DELETE') {
      let bodyObj = {};
      if (postData) {
        try {
          bodyObj = JSON.parse(postData);
        } catch {
          bodyObj = {};
        }
      }
      return {
        responseCode: method === 'DELETE' ? 204 : 200,
        headers: [...corsHeaders, { name: 'content-type', value: 'application/json' }],
        body: method === 'DELETE' ? '' : JSON.stringify(bodyObj),
      };
    }

    const rows = applyPostgrestQuery(table, urlObj);
    const accept = String(headers.Accept || headers.accept || '').toLowerCase();
    const wantsSingleObject = accept.includes('application/vnd.pgrst.object+json');
    const contentRange =
      rows.length === 0 ? '*/0' : `0-${rows.length - 1}/${rows.length}`;

    if (wantsSingleObject) {
      const obj = rows[0] || null;
      return {
        responseCode: 200,
        headers: [
          ...corsHeaders,
          { name: 'content-type', value: 'application/json' },
          { name: 'content-range', value: contentRange },
        ],
        body: JSON.stringify(obj),
      };
    }

    return {
      responseCode: 200,
      headers: [
        ...corsHeaders,
        { name: 'content-type', value: 'application/json' },
        { name: 'content-range', value: contentRange },
      ],
      body: JSON.stringify(rows),
    };
  }

  // Local /api/* interception
  if (p.startsWith('/api/')) {
    return {
      responseCode: 200,
      headers: [...corsHeaders, { name: 'content-type', value: 'application/json' }],
      body: JSON.stringify({ ok: true }),
    };
  }

  return {
    responseCode: 200,
    headers: [...corsHeaders, { name: 'content-type', value: 'application/json' }],
    body: '{}',
  };
}

// ---------------------------------------------------------------------------
// 6. Lightweight Static File Server for `out/`
// ---------------------------------------------------------------------------
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      let pathname = decodeURIComponent(urlObj.pathname);

      // Safety check against directory traversal
      if (pathname.includes('..')) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      if (pathname.startsWith('/api/')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      const candidates = [];
      if (pathname === '/') {
        candidates.push(path.join(OUT_DIR, 'index.html'));
      } else {
        const clean = pathname.replace(/\/+$/, '');
        const rel = clean.replace(/^\/+/, '');
        candidates.push(path.join(OUT_DIR, rel));
        candidates.push(path.join(OUT_DIR, `${rel}.html`));
        candidates.push(path.join(OUT_DIR, rel, 'index.html'));
      }

      let foundPath = null;
      for (const c of candidates) {
        if (fs.existsSync(c) && fs.statSync(c).isFile()) {
          foundPath = c;
          break;
        }
      }

      if (!foundPath) {
        const notFound = path.join(OUT_DIR, '404.html');
        if (fs.existsSync(notFound)) {
          res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
          fs.createReadStream(notFound).pipe(res);
          return;
        }
        res.writeHead(404);
        res.end('Not found');
        return;
      }

      const ext = path.extname(foundPath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      fs.createReadStream(foundPath).pipe(res);
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

// ---------------------------------------------------------------------------
// 7. Minimal Native-WebSocket CDP Client
// ---------------------------------------------------------------------------
class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect() {
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', (err) => reject(err), { once: true });
      ws.addEventListener('message', (event) => {
        const msg = JSON.parse(String(event.data));
        if (msg.id) {
          const entry = this.pending.get(msg.id);
          if (entry) {
            this.pending.delete(msg.id);
            if (msg.error) {
              entry.reject(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
            } else {
              entry.resolve(msg.result || {});
            }
          }
          return;
        }
        if (msg.method) {
          const key = `${msg.sessionId || ''}:${msg.method}`;
          const cbs = this.listeners.get(key) || [];
          for (const cb of cbs) cb(msg.params || {});
          const globalCbs = this.listeners.get(`*:${msg.method}`) || [];
          for (const cb of globalCbs) cb(msg.params || {}, msg.sessionId);
        }
      });
    });
  }

  send(method, params = {}, sessionId = undefined) {
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
    });
  }

  on(method, cb, sessionId = '*') {
    const key = `${sessionId}:${method}`;
    if (!this.listeners.has(key)) this.listeners.set(key, []);
    this.listeners.get(key).push(cb);
    return () => {
      const arr = this.listeners.get(key) || [];
      this.listeners.set(
        key,
        arr.filter((x) => x !== cb)
      );
    };
  }

  waitForEvent(method, sessionId = '', timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error(`Timed out waiting for CDP event ${method}`));
      }, timeoutMs);
      const off = this.on(
        method,
        (params) => {
          clearTimeout(timer);
          off();
          resolve(params);
        },
        sessionId
      );
    });
  }

  close() {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore
      }
    }
  }
}

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function waitForChromeDebugUrl(port, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const info = await fetchJson(`http://127.0.0.1:${port}/json/version`);
      if (info.webSocketDebuggerUrl) return info.webSocketDebuggerUrl;
    } catch {
      await delay(150);
    }
  }
  throw new Error('Chrome debugging endpoint did not become ready in time.');
}

function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// ---------------------------------------------------------------------------
// 8. Browser Page Helper & Injection
// ---------------------------------------------------------------------------
function buildInitScript({ theme, isAuthed, clearCaches = true }) {
  const cachedProfileJson = JSON.stringify({
    id: IDS.aarav,
    full_name: 'Aarav Mehta',
    email: 'aarav.demo@example.com',
    avatar_url: null,
    recent_custom_avatars: [],
    is_admin: false,
  });

  return `
    (function() {
      try {
        // Neutralize Supabase Realtime WebSockets so zero real traffic or errors escape
        const OrigWS = window.WebSocket;
        if (OrigWS) {
          window.WebSocket = function(url, protocols) {
            const urlStr = String(url || '');
            if (urlStr.includes('supabase.co') || urlStr.includes('supabase.in')) {
              const et = new EventTarget();
              et.url = urlStr;
              et.readyState = 1;
              et.CONNECTING = 0;
              et.OPEN = 1;
              et.CLOSING = 2;
              et.CLOSED = 3;
              et.bufferedAmount = 0;
              et.extensions = '';
              et.protocol = '';
              et.binaryType = 'blob';
              et.onopen = null;
              et.onmessage = null;
              et.onerror = null;
              et.onclose = null;
              et.send = function(raw) {
                try {
                  const parsed = JSON.parse(raw);
                  if (parsed && parsed.event === 'phx_join' || parsed && parsed.event === 'heartbeat') {
                    setTimeout(() => {
                      const reply = JSON.stringify({
                        topic: parsed.topic,
                        event: 'phx_reply',
                        payload: { status: 'ok', response: {} },
                        ref: parsed.ref,
                      });
                      const ev = new MessageEvent('message', { data: reply });
                      if (typeof et.onmessage === 'function') et.onmessage(ev);
                      et.dispatchEvent(ev);
                    }, 10);
                  }
                } catch {}
              };
              et.close = function() {
                et.readyState = 3;
                const ev = new CloseEvent('close', { code: 1000, wasClean: true });
                if (typeof et.onclose === 'function') et.onclose(ev);
                et.dispatchEvent(ev);
              };
              setTimeout(() => {
                const ev = new Event('open');
                if (typeof et.onopen === 'function') et.onopen(ev);
                et.dispatchEvent(ev);
              }, 10);
              return et;
            }
            return protocols !== undefined ? new OrigWS(url, protocols) : new OrigWS(url);
          };
          window.WebSocket.prototype = OrigWS.prototype;
          window.WebSocket.CONNECTING = 0;
          window.WebSocket.OPEN = 1;
          window.WebSocket.CLOSING = 2;
          window.WebSocket.CLOSED = 3;
        }
      } catch {}

      try {
        ${clearCaches ? `
        localStorage.removeItem('debtsync_ledger_cache_v2');
        localStorage.removeItem('debtsync_server_trust_cache_v1');
        localStorage.removeItem('debtsync_server_trust_scores_v2');
        localStorage.removeItem('debtsync_trust_cache_v1');
        sessionStorage.clear();
        ` : ''}

        // Theme keys read by src/app/layout.tsx & ThemeInitializer
        localStorage.setItem('debtsync_theme_v2', ${JSON.stringify(theme)});
        localStorage.setItem('debtsync_theme', ${JSON.stringify(theme)});
        localStorage.setItem('theme', ${JSON.stringify(theme)});
        document.cookie = 'debtsync_theme_v2=' + ${JSON.stringify(theme)} + '; path=/; SameSite=Lax';
        document.cookie = 'debtsync_theme=' + ${JSON.stringify(theme)} + '; path=/; SameSite=Lax';

        // Crisp readable numbers (no privacy blur) & no cluttered flow guide banner
        localStorage.setItem('debtsync_privacy_blur', 'false');
        localStorage.setItem('debtsync_flow_guide_dismissed', 'true');
        localStorage.setItem('debtsync_view_mode', 'user');

        if (${isAuthed ? 'true' : 'false'}) {
          localStorage.setItem('debtsync_cached_profile', ${JSON.stringify(cachedProfileJson)});
        } else {
          localStorage.removeItem('debtsync_cached_profile');
        }

        // Mock Notification.permission as 'granted' in headless demo so notification sheet stays clean
        try {
          if ('Notification' in window) {
            Object.defineProperty(Notification, 'permission', { get: () => 'granted', configurable: true });
          }
        } catch {}

        // Apply root dark/light class immediately (guard null before <html> exists)
        const root = document.documentElement;
        if (root) {
          if (${JSON.stringify(theme)} === 'dark') {
            root.classList.add('dark');
            root.setAttribute('data-theme', 'dark');
            root.style.colorScheme = 'dark';
          } else {
            root.classList.remove('dark');
            root.setAttribute('data-theme', 'light');
            root.style.colorScheme = 'light';
          }
        }
      } catch {}
    })();
  `;
}

async function createPageSession(cdp, baseUrl, { width, height, deviceScaleFactor, theme, isAuthed }) {
  const { browserContextId } = await cdp.send('Target.createBrowserContext');
  const { targetId } = await cdp.send('Target.createTarget', {
    url: 'about:blank',
    browserContextId,
  });
  const { sessionId } = await cdp.send('Target.attachToTarget', {
    targetId,
    flatten: true,
  });

  const logs = { consoleErrors: [], exceptions: [], interceptedCount: 0, blockedExternal: [] };

  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Network.enable', {}, sessionId);
  await cdp.send(
    'Emulation.setDeviceMetricsOverride',
    {
      width,
      height,
      deviceScaleFactor,
      mobile: width < 768,
    },
    sessionId
  );
  await cdp.send(
    'Emulation.setEmulatedMedia',
    {
      features: [{ name: 'prefers-color-scheme', value: theme }],
    },
    sessionId
  );

  // Set Supabase SSR base64url cookie if authenticated
  if (isAuthed) {
    const encodedSession = `base64-${Buffer.from(JSON.stringify(FAKE_SESSION), 'utf8').toString('base64url')}`;
    const cookieName = `sb-${SUPABASE_INFO.ref}-auth-token`;
    await cdp.send(
      'Network.setCookie',
      {
        name: cookieName,
        value: encodedSession,
        url: baseUrl,
        path: '/',
        sameSite: 'Lax',
      },
      sessionId
    );
  }

  // Intercept ALL Supabase & local /api/* requests
  await cdp.send(
    'Fetch.enable',
    {
      patterns: [
        { urlPattern: '*://*.supabase.co/*', requestStage: 'Request' },
        { urlPattern: '*://*.supabase.in/*', requestStage: 'Request' },
        { urlPattern: `${baseUrl}/api/*`, requestStage: 'Request' },
      ],
    },
    sessionId
  );

  const offPaused = cdp.on(
    'Fetch.requestPaused',
    async (params) => {
      const { requestId, request } = params;
      logs.interceptedCount++;
      try {
        const mockRes = buildSupabaseMockResponse(
          request.url,
          request.method,
          request.headers || {},
          request.postData || '',
          isAuthed
        );
        await cdp.send(
          'Fetch.fulfillRequest',
          {
            requestId,
            responseCode: mockRes.responseCode,
            responseHeaders: mockRes.headers,
            body: mockRes.body ? Buffer.from(mockRes.body, 'utf8').toString('base64') : undefined,
          },
          sessionId
        );
      } catch (err) {
        if (!String(err?.message || '').includes('Invalid InterceptionId')) {
          console.warn('[MOCK ERROR]', request.url, err?.message || err);
        }
      }
    },
    sessionId
  );

  const offConsole = cdp.on(
    'Runtime.consoleAPICalled',
    (params) => {
      if (params.type === 'error') {
        const text = (params.args || [])
          .map((a) => (a.value !== undefined ? String(a.value) : a.description || a.type))
          .join(' ');
        logs.consoleErrors.push(text);
      }
    },
    sessionId
  );

  const offException = cdp.on(
    'Runtime.exceptionThrown',
    (params) => {
      const det = params.exceptionDetails || {};
      const desc = det.exception?.description || det.text || 'Unknown exception';
      logs.exceptions.push(desc);
    },
    sessionId
  );

  const scriptObj = await cdp.send(
    'Page.addScriptToEvaluateOnNewDocument',
    { source: buildInitScript({ theme, isAuthed, clearCaches: true }) },
    sessionId
  );

  async function evalJs(expression) {
    const res = await cdp.send(
      'Runtime.evaluate',
      {
        expression,
        returnByValue: true,
        awaitPromise: true,
      },
      sessionId
    );
    if (res.exceptionDetails) {
      throw new Error(
        `evalJs error: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`
      );
    }
    return res.result?.value;
  }

  async function navigateAndSettle(url, settleMs = 900) {
    logs.consoleErrors.length = 0;
    logs.exceptions.length = 0;
    const loadPromise = cdp.waitForEvent('Page.loadEventFired', sessionId, 15000).catch(() => {});
    await cdp.send('Page.navigate', { url }, sessionId);
    await loadPromise;

    // Wait for fonts (including Material Symbols Outlined ligatures), skeletons gone, and images complete
    await evalJs(`
      (async () => {
        // Ensure theme matches requested capture theme before paint
        const wantTheme = ${JSON.stringify(theme)};
        try {
          localStorage.setItem('debtsync_theme_v2', wantTheme);
          localStorage.setItem('debtsync_theme', wantTheme);
          document.cookie = 'debtsync_theme_v2=' + wantTheme + '; path=/; SameSite=Lax';
          document.cookie = 'debtsync_theme=' + wantTheme + '; path=/; SameSite=Lax';
          window.dispatchEvent(new Event('debtsync:theme_change'));
        } catch {}

        const waitFonts = (async () => {
          if (!document.fonts) return;
          try {
            await Promise.all([
              document.fonts.ready,
              document.fonts.load('24px "Material Symbols Outlined"'),
            ]);
          } catch {}
        })();
        await Promise.race([waitFonts, new Promise(r => setTimeout(r, 12000))]);

        // Wait up to 4.5s for initial data load skeletons to clear
        const start = Date.now();
        while (Date.now() - start < 4500) {
          const pulses = document.querySelectorAll('.animate-pulse');
          if (pulses.length === 0) break;
          await new Promise(r => setTimeout(r, 150));
        }

        // Wait for visible images to finish decoding
        const imgs = Array.from(document.querySelectorAll('img'));
        await Promise.all(imgs.map(img => {
          if (img.complete) return Promise.resolve();
          return new Promise(r => {
            const t = setTimeout(r, 2500);
            img.addEventListener('load', () => { clearTimeout(t); r(); }, { once: true });
            img.addEventListener('error', () => { clearTimeout(t); r(); }, { once: true });
          });
        }));
      })()
    `);
    await delay(settleMs);
  }

  async function capturePng(filePath) {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
    const buf = Buffer.from(data, 'base64');
    fs.writeFileSync(filePath, buf);
    return buf.length;
  }

  async function dispose() {
    offPaused();
    offConsole();
    offException();
    try {
      await cdp.send(
        'Page.removeScriptToEvaluateOnNewDocument',
        { identifier: scriptObj.identifier },
        sessionId
      );
    } catch {}
    try {
      await cdp.send('Target.closeTarget', { targetId });
    } catch {}
    try {
      await cdp.send('Target.disposeBrowserContext', { browserContextId });
    } catch {}
  }

  return { sessionId, logs, evalJs, navigateAndSettle, capturePng, dispose };
}

// ---------------------------------------------------------------------------
// 9. DOM Check Helper
// ---------------------------------------------------------------------------
async function collectPageHealth(page) {
  return page.evalJs(`
    (() => {
      const scrollWidth = document.documentElement.scrollWidth;
      const innerWidth = window.innerWidth;
      const overflowPx = Math.max(0, scrollWidth - innerWidth);
      const imgs = Array.from(document.querySelectorAll('img'));
      const brokenImages = imgs
        .filter(img => {
          // Ignore completely hidden images only if display:none with zero size? Still report non-loaded!
          return !img.complete || img.naturalWidth === 0;
        })
        .map(img => ({ alt: img.alt || '', src: (img.src || '').slice(0, 80) }));
      const bodyTextLen = (document.body?.innerText || '').trim().length;
      const hasDarkClass = document.documentElement.classList.contains('dark');
      const pathname = window.location.pathname + window.location.search;
      return {
        scrollWidth,
        innerWidth,
        overflowPx,
        imgCount: imgs.length,
        brokenImages,
        bodyTextLen,
        hasDarkClass,
        pathname,
      };
    })()
  `);
}

// ---------------------------------------------------------------------------
// 10. Main Execution Flow
// ---------------------------------------------------------------------------
async function main() {
  if (!fs.existsSync(OUT_DIR)) {
    throw new Error(`out/ directory not found at ${OUT_DIR}. Run build first.`);
  }
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

  const chromePath = findChromeExecutable();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'debtsync-cdp-'));
  const debugPort = 9222 + Math.floor(Math.random() * 600);

  const { server, baseUrl } = await startStaticServer();
  let chromeProc = null;
  let cdp = null;

  const screenshotResults = [];
  const e2eResults = [];
  const interactiveResults = [];

  try {
    chromeProc = spawn(
      chromePath,
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--disable-background-networking',
        '--disable-sync',
        '--no-first-run',
        '--disable-extensions',
        '--window-size=1440,900',
        `--remote-debugging-port=${debugPort}`,
        `--user-data-dir=${userDataDir}`,
        'about:blank',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] }
    );

    const wsUrl = await waitForChromeDebugUrl(debugPort);
    cdp = new CdpClient(wsUrl);
    await cdp.connect();

    console.log(`Connected to headless Chromium via CDP. Serving out/ at ${baseUrl}`);
    console.log(`Supabase interception active (ref length: ${SUPABASE_INFO.ref.length}).\n`);

    // =========================================================================
    // PHASE A: Capture all 10 Anonymized Retina Screenshots
    // =========================================================================
    console.log('=== PHASE A: Capturing 10 Anonymized Retina Screenshots (2x) ===');

    const onlyShots = (process.env.ONLY_SHOTS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const shouldShot = (name) => onlyShots.length === 0 || onlyShots.includes(name);

    const saveShot = async (name, page) => {
      const targetPath = path.join(SCREENSHOT_DIR, name);
      const bytes = await page.capturePng(targetPath);
      screenshotResults.push({ name, path: targetPath, bytes });
      console.log(`  [SHOT] ${name} -> ${(bytes / 1024).toFixed(1)} KB`);
    };

    // 1. dashboard-desktop.png (1440x900, dark)
    if (shouldShot('dashboard-desktop.png')) {
      const page = await createPageSession(cdp, baseUrl, {
        width: 1440,
        height: 900,
        deviceScaleFactor: 2,
        theme: 'dark',
        isAuthed: true,
      });
      await page.navigateAndSettle(`${baseUrl}/dash`, 1400);
      await page.evalJs(`(async () => { const t = Date.now(); while (Date.now() - t < 6000) { if ((document.body.innerText || '').includes('15,784')) break; await new Promise((r) => setTimeout(r, 150)); } })()`);
      await delay(500);
      await saveShot('dashboard-desktop.png', page);
      await page.dispose();
    }

    // 2. dashboard-light.png (1440x900, light)
    if (shouldShot('dashboard-light.png')) {
      const page = await createPageSession(cdp, baseUrl, {
        width: 1440,
        height: 900,
        deviceScaleFactor: 2,
        theme: 'light',
        isAuthed: true,
      });
      await page.navigateAndSettle(`${baseUrl}/dash`, 1100);
      await saveShot('dashboard-light.png', page);
      await page.dispose();
    }

    // 3. groups-desktop.png (1440x900, dark, Goa Offsite 2027)
    if (shouldShot('groups-desktop.png')) {
      const page = await createPageSession(cdp, baseUrl, {
        width: 1440,
        height: 900,
        deviceScaleFactor: 2,
        theme: 'dark',
        isAuthed: true,
      });
      await page.navigateAndSettle(`${baseUrl}/groups/detail?id=${IDS.groupGoa}`, 1100);
      await saveShot('groups-desktop.png', page);
      await page.dispose();
    }

    // 4. directory-desktop.png (1440x900, dark)
    if (shouldShot('directory-desktop.png')) {
      const page = await createPageSession(cdp, baseUrl, {
        width: 1440,
        height: 900,
        deviceScaleFactor: 2,
        theme: 'dark',
        isAuthed: true,
      });
      await page.navigateAndSettle(`${baseUrl}/directory`, 1000);
      await saveShot('directory-desktop.png', page);
      await page.dispose();
    }

    // 5. directory-desktop-light.png (1440x900, light)
    if (shouldShot('directory-desktop-light.png')) {
      const page = await createPageSession(cdp, baseUrl, {
        width: 1440,
        height: 900,
        deviceScaleFactor: 2,
        theme: 'light',
        isAuthed: true,
      });
      await page.navigateAndSettle(`${baseUrl}/directory`, 1000);
      await saveShot('directory-desktop-light.png', page);
      await page.dispose();
    }

    // 6. debt-detail-upscroll-desktop.png (1440x900, dark, Debt Detail Modal open)
    if (shouldShot('debt-detail-upscroll-desktop.png')) {
      const page = await createPageSession(cdp, baseUrl, {
        width: 1440,
        height: 900,
        deviceScaleFactor: 2,
        theme: 'dark',
        isAuthed: true,
      });
      await page.navigateAndSettle(`${baseUrl}/transactions?debt=${IDS.debtDetail}`, 1200);
      await page.evalJs(`
        (() => {
          const dlg = document.querySelector('[role="dialog"]');
          if (!dlg) return;
          const scrollable = Array.from(dlg.querySelectorAll('div')).find(el => {
            const st = window.getComputedStyle(el);
            return (st.overflowY === 'auto' || st.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 40;
          });
          if (scrollable) scrollable.scrollTop = 260;
        })()
      `);
      await delay(300);
      await saveShot('debt-detail-upscroll-desktop.png', page);
      await page.dispose();
    }

    // 7. analytics-desktop-scrollup.png (1440x900, dark)
    if (shouldShot('analytics-desktop-scrollup.png')) {
      const page = await createPageSession(cdp, baseUrl, {
        width: 1440,
        height: 900,
        deviceScaleFactor: 2,
        theme: 'dark',
        isAuthed: true,
      });
      await page.navigateAndSettle(`${baseUrl}/analytics`, 1200);
      await saveShot('analytics-desktop-scrollup.png', page);
      await page.dispose();
    }

    // 8. split-bill-mobile.png (390x844, dark, Split Bill modal open with participants & equal shares)
    if (shouldShot('split-bill-mobile.png')) {
      const page = await createPageSession(cdp, baseUrl, {
        width: 390,
        height: 844,
        deviceScaleFactor: 2,
        theme: 'dark',
        isAuthed: true,
      });
      await page.navigateAndSettle(`${baseUrl}/dash`, 1000);
      await page.evalJs(`
        window.dispatchEvent(new CustomEvent('debtsync:open_split_modal'));
      `);
      await delay(700);
      await page.evalJs(`
        (() => {
          const setVal = (el, val) => {
            if (!el) return;
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
            setter.call(el, val);
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
          };
          const amountInput = document.querySelector('input[placeholder="0.00"]');
          setVal(amountInput, '4800');
          const titleInput = document.querySelector('input[placeholder*="Dinner"]');
          setVal(titleInput, 'Weekend Dinner');
          // Click quick add chips for Priya, Rohan, Neha
          const buttons = Array.from(document.querySelectorAll('button'));
          for (const target of ['Priya', 'Rohan', 'Neha']) {
            const btn = buttons.find(b => (b.textContent || '').includes(target));
            if (btn) btn.click();
          }
        })()
      `);
      await delay(650);
      await saveShot('split-bill-mobile.png', page);
      await page.dispose();
    }

    // 9. reminders-mobile.png (390x844, dark, NotificationCenter mobile sheet open)
    if (shouldShot('reminders-mobile.png')) {
      const page = await createPageSession(cdp, baseUrl, {
        width: 390,
        height: 844,
        deviceScaleFactor: 2,
        theme: 'dark',
        isAuthed: true,
      });
      await page.navigateAndSettle(`${baseUrl}/dash`, 1600);
      const bellMeta = await page.evalJs(`
        (() => {
          // Click the visible mobile Notification bell button
          const bells = Array.from(document.querySelectorAll('button[aria-label^="Notifications"]'));
          const visibleBell = bells.find(b => b.getBoundingClientRect().width > 0) || bells[0];
          const label = visibleBell ? visibleBell.getAttribute('aria-label') : null;
          if (visibleBell) visibleBell.click();
          return { found: Boolean(visibleBell), label };
        })()
      `);
      console.log('    [reminders-mobile] bell:', JSON.stringify(bellMeta));
      await delay(900);
      await saveShot('reminders-mobile.png', page);
      await page.dispose();
    }

    // 10. share-public-mobile.png (390x844, dark, UNAUTHENTICATED visitor view)
    if (shouldShot('share-public-mobile.png')) {
      const page = await createPageSession(cdp, baseUrl, {
        width: 390,
        height: 844,
        deviceScaleFactor: 2,
        theme: 'dark',
        isAuthed: false,
      });
      await page.navigateAndSettle(
        `${baseUrl}/share?id=${IDS.debtShare}&token=${GLOBAL_SHARE_TOKEN}`,
        1200
      );
      await saveShot('share-public-mobile.png', page);
      await page.dispose();
    }

    if (onlyShots.length > 0) {
      console.log('\n[ONLY_SHOTS] Re-captured:', screenshotResults.map((s) => `${s.name} (${(s.bytes / 1024).toFixed(1)} KB)`).join(', '));
      return;
    }

    // =========================================================================
    // PHASE B: E2E Route Matrix (Desktop 1440x900 & Mobile 390x844)
    // =========================================================================
    console.log('\n=== PHASE B: Running Desktop & Mobile Route Health Matrix ===');
    const routes = [
      { path: '/', authed: false },
      { path: '/dash', authed: true },
      { path: '/groups', authed: true },
      { path: `/groups/detail?id=${IDS.groupGoa}`, authed: true },
      { path: '/directory', authed: true },
      { path: '/transactions', authed: true },
      { path: '/analytics', authed: true },
      { path: '/settings', authed: true },
      { path: `/share?id=${IDS.debtShare}&token=${GLOBAL_SHARE_TOKEN}`, authed: false },
      { path: `/accept?id=${IDS.debtIncoming}`, authed: false },
    ];

    const viewports = [
      { label: 'desktop', width: 1440, height: 900 },
      { label: 'mobile', width: 390, height: 844 },
    ];

    for (const vp of viewports) {
      for (const route of routes) {
        const page = await createPageSession(cdp, baseUrl, {
          width: vp.width,
          height: vp.height,
          deviceScaleFactor: 1,
          theme: 'dark',
          isAuthed: route.authed,
        });
        await page.navigateAndSettle(`${baseUrl}${route.path}`, 700);
        const health = await collectPageHealth(page);
        const ok =
          page.logs.exceptions.length === 0 &&
          page.logs.consoleErrors.length === 0 &&
          health.overflowPx <= 1 &&
          health.brokenImages.length === 0 &&
          health.bodyTextLen > 20;

        e2eResults.push({
          viewport: vp.label,
          route: route.path,
          authed: route.authed,
          ok,
          exceptions: [...page.logs.exceptions],
          consoleErrors: [...page.logs.consoleErrors],
          overflowPx: health.overflowPx,
          scrollWidth: health.scrollWidth,
          innerWidth: health.innerWidth,
          imgCount: health.imgCount,
          brokenImages: health.brokenImages,
          bodyTextLen: health.bodyTextLen,
          finalPath: health.pathname,
        });

        const tag = ok ? 'PASS' : 'FAIL';
        console.log(
          `  [${tag}] ${vp.label.padEnd(7)} ${route.path} | overflow=${health.overflowPx}px | imgs=${health.imgCount} (broken=${health.brokenImages.length}) | exc=${page.logs.exceptions.length} | err=${page.logs.consoleErrors.length}`
        );
        if (page.logs.exceptions.length > 0) {
          console.log(`         Exceptions: ${JSON.stringify(page.logs.exceptions)}`);
        }
        if (page.logs.consoleErrors.length > 0) {
          console.log(`         ConsoleErrors: ${JSON.stringify(page.logs.consoleErrors)}`);
        }
        if (health.brokenImages.length > 0) {
          console.log(`         BrokenImages: ${JSON.stringify(health.brokenImages)}`);
        }
        await page.dispose();
      }
    }

    // =========================================================================
    // PHASE C: Interactive DOM Assertions
    // =========================================================================
    console.log('\n=== PHASE C: Running Interactive DOM Assertions ===');

    const recordCheck = (name, ok, detail) => {
      interactiveResults.push({ name, ok, detail });
      console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${name}: ${detail}`);
    };

    // C1: /groups/detail — Settle Up tab, Members tab (4 members), receipt lightbox open & close
    {
      const page = await createPageSession(cdp, baseUrl, {
        width: 1440,
        height: 900,
        deviceScaleFactor: 1,
        theme: 'dark',
        isAuthed: true,
      });
      await page.navigateAndSettle(`${baseUrl}/groups/detail?id=${IDS.groupGoa}`, 900);

      // Click Settle Up tab
      const settleOk = await page.evalJs(`
        (() => {
          const btn = Array.from(document.querySelectorAll('button')).find(b => (b.textContent || '').includes('Settle Up'));
          if (!btn) return { clicked: false };
          btn.click();
          return { clicked: true };
        })()
      `);
      await delay(400);
      const settleInfo = await page.evalJs(`
        (() => {
          const txt = document.body.innerText || '';
          const hasTransfers = txt.includes('Priya') && txt.includes('Rohan') && txt.includes('Neha') && txt.includes('Aarav');
          const hasSettleBtn = Array.from(document.querySelectorAll('button')).some(b => /Record Settlement|Settle/i.test(b.textContent || ''));
          return { hasTransfers, hasSettleBtn, sampleLen: txt.length };
        })()
      `);
      recordCheck(
        'groups/detail Settle Up tab',
        Boolean(settleOk.clicked && settleInfo.hasTransfers),
        JSON.stringify({ ...settleOk, ...settleInfo })
      );

      // Click Members tab
      await page.evalJs(`
        (() => {
          const btn = Array.from(document.querySelectorAll('button')).find(b => (b.textContent || '').includes('Members'));
          if (btn) btn.click();
        })()
      `);
      await delay(400);
      const membersInfo = await page.evalJs(`
        (() => {
          const txt = document.body.innerText || '';
          const names = ['Aarav Mehta', 'Priya Sharma', 'Rohan Verma', 'Neha Kapoor'];
          const found = names.filter(n => txt.includes(n));
          return { foundCount: found.length, found };
        })()
      `);
      recordCheck(
        'groups/detail Members tab (4 members)',
        membersInfo.foundCount === 4,
        JSON.stringify(membersInfo)
      );

      // Back to Expenses tab, open receipt lightbox, close it
      await page.evalJs(`
        (() => {
          const btn = Array.from(document.querySelectorAll('button')).find(b => (b.textContent || '').includes('Expenses'));
          if (btn) btn.click();
        })()
      `);
      await delay(400);
      const lbOpen = await page.evalJs(`
        (() => {
          const thumb = document.querySelector('button[aria-label^="View receipt photo"]');
          if (!thumb) return { foundThumb: false };
          thumb.click();
          return { foundThumb: true };
        })()
      `);
      await delay(350);
      const lbVisible = await page.evalJs(`
        Boolean(document.querySelector('[role="dialog"][aria-label="Receipt photo preview"]'))
      `);
      await page.evalJs(`
        (() => {
          const closeBtn = document.querySelector('button[aria-label="Close photo preview"]');
          if (closeBtn) closeBtn.click();
        })()
      `);
      await delay(250);
      const lbClosed = await page.evalJs(`
        !document.querySelector('[role="dialog"][aria-label="Receipt photo preview"]')
      `);
      recordCheck(
        'groups/detail Receipt Lightbox open & close',
        Boolean(lbOpen.foundThumb && lbVisible && lbClosed),
        JSON.stringify({ ...lbOpen, lbVisible, lbClosed })
      );

      await page.dispose();
    }

    // C2: /transactions (mobile 390x844) — Export CSV NOT directly visible up front
    {
      const page = await createPageSession(cdp, baseUrl, {
        width: 390,
        height: 844,
        deviceScaleFactor: 1,
        theme: 'dark',
        isAuthed: true,
      });
      await page.navigateAndSettle(`${baseUrl}/transactions`, 800);
      const csvCheck = await page.evalJs(`
        (() => {
          const nodes = Array.from(document.querySelectorAll('button, a'));
          const visibleCsv = nodes.filter(el => {
            if (!/Export CSV/i.test(el.textContent || '')) return false;
            const rect = el.getBoundingClientRect();
            const style = window.getComputedStyle(el);
            return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
          });
          return { visibleCsvCount: visibleCsv.length, texts: visibleCsv.map(e => e.textContent.trim()) };
        })()
      `);
      recordCheck(
        'transactions mobile Export CSV hidden in overflow',
        csvCheck.visibleCsvCount === 0,
        JSON.stringify(csvCheck)
      );
      await page.dispose();
    }

    // C3: /analytics (mobile 390x844) — Export CSV NOT directly visible + Network Trust Score high on page
    {
      const page = await createPageSession(cdp, baseUrl, {
        width: 390,
        height: 844,
        deviceScaleFactor: 1,
        theme: 'dark',
        isAuthed: true,
      });
      await page.navigateAndSettle(`${baseUrl}/analytics`, 900);
      const analyticsCheck = await page.evalJs(`
        (() => {
          const nodes = Array.from(document.querySelectorAll('button, a'));
          const visibleCsv = nodes.filter(el => {
            if (!/Export CSV/i.test(el.textContent || '')) return false;
            const rect = el.getBoundingClientRect();
            const style = window.getComputedStyle(el);
            return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
          });
          const trustHeading = Array.from(document.querySelectorAll('h1,h2,h3,h4,span,div')).find(
            el => el.children.length === 0 && /Network Trust Score/i.test(el.textContent || '')
          );
          const trustRect = trustHeading ? trustHeading.getBoundingClientRect() : null;
          return {
            visibleCsvCount: visibleCsv.length,
            hasTrustCard: Boolean(trustHeading),
            trustTopPx: trustRect ? Math.round(trustRect.top) : null,
            viewportHeight: window.innerHeight,
          };
        })()
      `);
      recordCheck(
        'analytics mobile Export CSV hidden & Trust Score high on page',
        analyticsCheck.visibleCsvCount === 0 &&
          analyticsCheck.hasTrustCard &&
          analyticsCheck.trustTopPx !== null &&
          analyticsCheck.trustTopPx < 900,
        JSON.stringify(analyticsCheck)
      );
      await page.dispose();
    }

    // C4: /dash (mobile 390x844) — BottomNav center `+` button shows Create Group / Project
    {
      const page = await createPageSession(cdp, baseUrl, {
        width: 390,
        height: 844,
        deviceScaleFactor: 1,
        theme: 'dark',
        isAuthed: true,
      });
      await page.navigateAndSettle(`${baseUrl}/dash`, 800);
      const fabCheck = await page.evalJs(`
        (() => {
          const fab = document.querySelector('button[aria-label="Open quick create menu"]');
          if (!fab) return { foundFab: false };
          fab.click();
          return { foundFab: true };
        })()
      `);
      await delay(350);
      const menuInfo = await page.evalJs(`
        (() => {
          const dlg = document.querySelector('[role="dialog"][aria-label="Quick actions"]');
          const txt = dlg ? dlg.innerText : '';
          return { hasDialog: Boolean(dlg), hasCreateGroup: txt.includes('Create Group / Project') };
        })()
      `);
      recordCheck(
        'dash mobile BottomNav + shows Create Group / Project',
        Boolean(fabCheck.foundFab && menuInfo.hasDialog && menuInfo.hasCreateGroup),
        JSON.stringify({ ...fabCheck, ...menuInfo })
      );
      await page.dispose();
    }

    // C5: /transactions?debt=<incoming pending> — Suggest Edit button appears & opens SuggestDebtEditModal
    {
      const page = await createPageSession(cdp, baseUrl, {
        width: 1440,
        height: 900,
        deviceScaleFactor: 1,
        theme: 'dark',
        isAuthed: true,
      });
      await page.navigateAndSettle(`${baseUrl}/transactions?debt=${IDS.debtIncoming}`, 1000);
      const suggestBtn = await page.evalJs(`
        (() => {
          const btn = Array.from(document.querySelectorAll('button')).find(b => (b.textContent || '').includes('Suggest Edit'));
          if (!btn) return { found: false };
          btn.click();
          return { found: true };
        })()
      `);
      await delay(400);
      const modalCheck = await page.evalJs(`
        (() => {
          const txt = document.body.innerText || '';
          return { hasSuggestModalTitle: txt.includes('Suggest an Edit') };
        })()
      `);
      recordCheck(
        'transactions?debt=<receiver pending> Suggest Edit opens modal',
        Boolean(suggestBtn.found && modalCheck.hasSuggestModalTitle),
        JSON.stringify({ ...suggestBtn, ...modalCheck })
      );
      await page.dispose();
    }

    // C6: /share public visitor masking & privacy verification
    {
      const page = await createPageSession(cdp, baseUrl, {
        width: 390,
        height: 844,
        deviceScaleFactor: 1,
        theme: 'dark',
        isAuthed: false,
      });
      await page.navigateAndSettle(
        `${baseUrl}/share?id=${IDS.debtShare}&token=${GLOBAL_SHARE_TOKEN}`,
        1000
      );
      const shareCheck = await page.evalJs(`
        (() => {
          const txt = document.body.innerText || '';
          return {
            hasPriyaMasked: /p\\*\\*\\*o@example\\.com/i.test(txt),
            hasAaravMasked: /a\\*\\*\\*o@example\\.com/i.test(txt),
            leakedRawEmail: txt.includes('priya.demo@example.com') || txt.includes('aarav.demo@example.com'),
            leakedPrivateNote: txt.includes('Private lender memo') || txt.includes('Private borrower note'),
            hasPaymentHistory: txt.includes('5,000') && txt.includes('3,000'),
          };
        })()
      `);
      recordCheck(
        'share public visitor masks emails & hides private notes',
        Boolean(
          (shareCheck.hasPriyaMasked || shareCheck.hasAaravMasked) &&
            !shareCheck.leakedRawEmail &&
            !shareCheck.leakedPrivateNote &&
            shareCheck.hasPaymentHistory
        ),
        JSON.stringify(shareCheck)
      );
      await page.dispose();
    }

    // C7 & C8: Desktop icon sizes & Rupee optical proportion on /dash
    {
      const page = await createPageSession(cdp, baseUrl, {
        width: 1440,
        height: 900,
        deviceScaleFactor: 1,
        theme: 'dark',
        isAuthed: true,
      });
      await page.navigateAndSettle(`${baseUrl}/dash`, 900);

      const iconCheck = await page.evalJs(`
        (() => {
          const targets = [
            { cls: 'text-[15px]', expected: '15px' },
            { cls: 'text-[16px]', expected: '16px' },
            { cls: 'text-[18px]', expected: '18px' },
          ];
          const results = {};
          let allOk = true;
          for (const { cls, expected } of targets) {
            const el = Array.from(document.querySelectorAll('.material-symbols-outlined')).find(
              (node) => node.classList.contains(cls)
            );
            if (!el) {
              results[cls] = 'missing';
              allOk = false;
              continue;
            }
            const actual = window.getComputedStyle(el).fontSize;
            results[cls] = actual;
            if (actual !== expected || parseFloat(actual) >= 24) {
              allOk = false;
            }
          }
          return { allOk, results };
        })()
      `);
      recordCheck(
        'desktop Material Symbols icons respect text-[15/16/18px] sizes',
        Boolean(iconCheck.allOk),
        JSON.stringify(iconCheck.results)
      );

      const rupeeCheck = await page.evalJs(`
        (() => {
          const candidates = Array.from(document.querySelectorAll('div, span')).filter(
            (el) => el.childNodes.length === 1 && el.childNodes[0].nodeType === 3 &&
                    el.textContent && el.textContent.includes('₹15,784')
          );
          const heroEl = candidates.find((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          }) || candidates[0];
          if (!heroEl) return { ok: false, reason: 'hero element not found' };

          const cs = window.getComputedStyle(heroEl);
          const isHanken = /Hanken Grotesk/i.test(cs.fontFamily) && !/Consolas/i.test(cs.fontFamily);

          const textNode = heroEl.childNodes[0];
          const txt = textNode.textContent || '';
          const rIdx = txt.indexOf('₹');
          const dIdx = txt.indexOf('1');
          const rangeR = document.createRange();
          rangeR.setStart(textNode, rIdx);
          rangeR.setEnd(textNode, rIdx + 1);
          const rangeD = document.createRange();
          rangeD.setStart(textNode, dIdx);
          rangeD.setEnd(textNode, dIdx + 1);
          const rectRH = rangeR.getBoundingClientRect().height;
          const rectDH = rangeD.getBoundingClientRect().height;
          const ratioRange = rectDH > 0 ? rectRH / rectDH : 0;

          const c = document.createElement('canvas');
          const ctx = c.getContext('2d');
          ctx.font = cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
          const mR = ctx.measureText('₹');
          const mD = ctx.measureText('1');
          const inkR = (mR.actualBoundingBoxAscent || 0) + (mR.actualBoundingBoxDescent || 0);
          const inkD = (mD.actualBoundingBoxAscent || 0) + (mD.actualBoundingBoxDescent || 0);
          const ratioInk = inkD > 0 ? inkR / inkD : 0;

          const ok = isHanken && ratioRange >= 0.85 && ratioRange <= 1.15 && ratioInk >= 0.85 && ratioInk <= 1.15;
          return {
            ok,
            fontFamily: cs.fontFamily,
            fontSize: cs.fontSize,
            isHanken,
            rectRH: Number(rectRH.toFixed(2)),
            rectDH: Number(rectDH.toFixed(2)),
            ratioRange: Number(ratioRange.toFixed(3)),
            inkR: Number(inkR.toFixed(2)),
            inkD: Number(inkD.toFixed(2)),
            ratioInk: Number(ratioInk.toFixed(3)),
          };
        })()
      `);
      recordCheck(
        'dash hero ₹ uses Hanken Grotesk with proportional height (±15%)',
        Boolean(rupeeCheck.ok),
        JSON.stringify(rupeeCheck)
      );

      await page.dispose();
    }

    // =========================================================================
    // Summary
    // =========================================================================
    const failedRoutes = e2eResults.filter((r) => !r.ok);
    const failedInteractive = interactiveResults.filter((r) => !r.ok);
    const smallShots = screenshotResults.filter((s) => s.bytes < 30 * 1024);

    console.log('\n=== SUMMARY ===');
    console.log(`Screenshots captured: ${screenshotResults.length}/10 (under 30KB: ${smallShots.length})`);
    console.log(`Route checks: ${e2eResults.length - failedRoutes.length}/${e2eResults.length} passed`);
    console.log(
      `Interactive checks: ${interactiveResults.length - failedInteractive.length}/${interactiveResults.length} passed`
    );

    if (smallShots.length > 0) {
      console.log('SMALL SHOTS:', smallShots);
    }
    if (failedRoutes.length > 0) {
      console.log('FAILED ROUTES:', JSON.stringify(failedRoutes, null, 2));
    }
    if (failedInteractive.length > 0) {
      console.log('FAILED INTERACTIVE:', JSON.stringify(failedInteractive, null, 2));
    }
  } finally {
    if (cdp) cdp.close();
    if (chromeProc && !chromeProc.killed) {
      try {
        chromeProc.kill();
      } catch {}
    }
    server.close();
    // Allow Chrome file locks to release briefly before deleting temp user-data-dir
    await delay(400);
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
  }
}

main().catch((err) => {
  console.error('FATAL:', err);
  process.exitCode = 1;
});
