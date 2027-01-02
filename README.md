# DebtSync 💸

> **Smart Peer-to-Peer Ledger, Collaborative Consensus Groups, Real-Time Interest Accrual Engine & Mutual Debt Consensus Platform.**

[![Live App](https://img.shields.io/badge/Live_App-debt--sync.satya--nayak.dev-00818d?style=for-the-badge&logo=cloudflare&logoColor=white)](https://debt-sync.satya-nayak.dev/)
[![Sample Public Receipt](https://img.shields.io/badge/Live_Demo-Public_Share_Receipt-2563eb?style=for-the-badge&logo=shield&logoColor=white)](https://debt-sync.satya-nayak.dev/share?id=81d9115e-d237-49eb-8be5-16bb3a9ea408&token=gsh_hitjra5bqn7dy2tsdf)
[![Next.js 16](https://img.shields.io/badge/Next.js-16.3_(Turbopack)-000000?style=for-the-badge&logo=next.js)](https://nextjs.org/)
[![Supabase](https://img.shields.io/badge/Supabase-PostgreSQL_%2B_RLS-3ECF8E?style=for-the-badge&logo=supabase&logoColor=white)](https://supabase.com/)

- **Production Website & PWA**: [https://debt-sync.satya-nayak.dev/](https://debt-sync.satya-nayak.dev/)
- **Live Sample Public Receipt**: [Inspect Read-Only Public Share Receipt](https://debt-sync.satya-nayak.dev/share?id=81d9115e-d237-49eb-8be5-16bb3a9ea408&token=gsh_hitjra5bqn7dy2tsdf)
- **LLM Discovery**: [`/llms.txt`](https://debt-sync.satya-nayak.dev/llms.txt) | [`/llms-full.txt`](https://debt-sync.satya-nayak.dev/llms-full.txt)
- **Full Technical & Architecture Reference**: [`DOCS.md`](./DOCS.md)
- **UI & Responsiveness Invariants**: [`AGENTS.md`](./AGENTS.md)
- **Support & Inquiries**: [support@satya-nayak.dev](mailto:support@satya-nayak.dev) | [Contact Portal](https://debt-sync.satya-nayak.dev/contact)

---

## ✨ Key Features

### 👥 Collaborative Groups & Projects (>50% Majority Consensus)
- **Majority Approval Formula**: Solo (`1` member) auto-approves, pairs (`2`) need `1` teammate, and groups of `3+` require `min(n - 1, max(2, floor((n - 1) / 2) + 1))` teammate approvals (at least `2` and strictly `>50%` of non-spenders: `2` for 3–4, `3` for 5–6, `4` for 7). Unreachable proposals auto-reject.
- **Compressed Receipt Photo Proofs**: Upload up to `4` compressed receipt photos per expense (`5 MB` max, `JPEG`/`PNG`/`WebP`/`HEIC`) stored in the member-scoped RLS-protected `group-receipts` Supabase Storage bucket with a full-screen lightbox viewer.
- **Who Pays Whom Equalizer**: Integer-cent balance math counts only approved expenses and verified settlements to produce the fewest direct transfers, with optional INR UPI QR and cash/bank verification.
- **Invites & Live Sync**: Share QR codes or invite links (`/groups?join=<code>`), add private contacts directly, and stay updated via Supabase Realtime.

### ✏️ Counterparty Edit Suggestions
- **Fix Mistakes Without Declining**: Receivers propose edits to pending loans or split bills (amount, currency, due date, interest rate, or notes) with a live side-by-side diff preview (`SuggestDebtEditModal`).
- **One-Tap Owner Review**: Owners get notified immediately and accept or reject directly inside `NotificationCenter`, `/dash`, `/transactions`, or `DebtDetailModal` before final acceptance.

### 🤝 Mutual Peer-to-Peer Consensus & Privacy-First Contacts
- **Bilateral Verification**: Every debt agreement or repayment requires counterparty acceptance/verification before entering active ledger balances.
- **Privacy-First Contacts**: Supports `exact_match` and `invite_only` discovery modes, private per-owner placeholder contacts, revocable invite tokens, and PostgreSQL RLS policies preventing directory enumeration.
- **Shadow / Ghost Auto-Merge**: Record transactions with unregistered friends via email or phone; when they register, historical ledgers merge into their verified account automatically.
- **Equal & Custom Split Bills**: Split group expenses across multiple peers with automatic per-member ledger generation and reciprocal net offsetting.

### 📈 Real-Time Interest Accrual Engine & 9 Currencies
- **Flexible Interest Modes**: `0%` Interest-Free, **Simple Interest** (`A = P(1 + r·t)`), and **Compound Interest** (`A = P(1 + r/n)^(n·t)`) across **Daily**, **Weekly**, **Monthly**, or **Yearly** compounding schedules.
- **Live Sub-Second Accrual Ticker**: Continuous interest growth indicator alongside micro-accrual velocity.
- **Smart Avalanche Bulk Settlement**: Allocate lump-sum repayments across multiple active loans with a peer, prioritizing highest-APR obligations first.
- **Multi-Currency Support (9 Currencies)**: `INR (₹)`, `USD ($)`, `EUR (€)`, `GBP (£)`, `JPY (¥)`, `CAD (C$)`, `AUD (A$)`, `SGD (S$)`, and `AED` with live exchange rate caching and strict per-currency balance separation.

### 🛡️ Server-Calibrated Network Trust Score (`300–850`)
- **Cross-Device & Cross-User Parity**: Powered by PostgreSQL `SECURITY DEFINER` RPCs (`calculate_user_trust_score` & `get_batch_trust_scores`) using UTC dates from a `650` baseline (unrated until first confirmed agreement) without exposing private debt amounts.
- **4-Pillar Weighted Algorithm**:
  1. **Repayment Punctuality (`38%`)**: On-time settlements, verified repayments, good-standing bonus, and graduated UTC overdue penalties.
  2. **Principal Clearance & Capital Velocity (`27%`)**: Verified principal repaid vs. borrowed volume + settled lending liquidity.
  3. **Verified Peer Network Breadth (`15%`)**: Unique confirmed counterparties and verified identity badge (`is_verified`).
  4. **Dispute-Free Consensus (`20%`)**: Active dispute deductions, payment dispute tracking, and outbound spam protection.

### 🔗 Dual Cryptographic Sharing System & Privacy Blur
1. **Participants-Only Link (`/share?id=<uuid>&mode=participants`)**: Restricted strictly to verified agreement participants (`lender`, `borrower`, or split group members).
2. **Global Public Share Receipt (`/share?id=<uuid>&token=gsh_<token>`)**: Read-only proof for outside parties with automatic email masking (`s***k@domain.com`), hidden private notes, disabled mutation controls, and instant revocation.
3. **Balance Privacy Blur**: One-tap toggle hides balances and figures across dashboards and lists when viewing in public.

### 🔔 Native Mobile PWA, Weekly-Capped Reminders & Full Data Control
- **Installable PWA**: Standalone mobile & desktop experience with swipe-to-dismiss bottom sheets, haptic feedback, safe-area insets, refined slate-teal Dark & Light palettes (`Hanken Grotesk` + `JetBrains Mono` with full `₹` glyph parity), and offline shell (`public/sw.js`).
- **Weekly-Capped Alerts**: Email (`2/week`) and OS Web Push (`3/week`) reminders plus due-date notices sent `1 day` prior via Cloudflare Cron Worker.
- **Data Ownership**: CSV export anytime and instant self-service account deletion inside **Settings → Account** once open balances are zero (`support@satya-nayak.dev` fallback).

---

## 🖼️ Platform Preview

| Desktop Command Center | Consensus Groups & Projects |
| :---: | :---: |
| ![Dashboard Desktop](./public/screenshots/dashboard-desktop.png) | ![Groups Desktop](./public/screenshots/groups-desktop.png) |

| Private Contacts Directory | Mobile Public Share Receipt |
| :---: | :---: |
| ![Directory Desktop](./public/screenshots/directory-desktop.png) | ![Public Share Receipt Mobile](./public/screenshots/share-public-mobile.png) |

---

## 🛠️ Tech Stack

- **Framework**: [Next.js 16.3](https://nextjs.org/) (App Router, Turbopack, static export, React 19)
- **Database, Auth, Storage & Realtime**: [Supabase](https://supabase.com/) (PostgreSQL, Row-Level Security, Storage `group-receipts`, Edge Functions `notify`, Magic Links & OAuth)
- **Styling & Design System**: [Tailwind CSS v4](https://tailwindcss.com/) (direct variable `@font-face` for `Hanken Grotesk` & `JetBrains Mono` with `latin-ext`, layered Material Symbols)
- **Data Visualization**: [Chart.js](https://www.chartjs.org/) (`react-chartjs-2`) & QR Code generation (`qrcode`)
- **Testing**: Zero-dependency `node:test` unit suite (`47/47` tests) + headless Chromium CDP E2E runner (`scripts/capture-and-verify.mjs`)
- **Deployment**: Cloudflare Pages (static bundle + Pages Functions + scheduled cron worker)

---

## 🏁 Getting Started

### 1. Clone & Install
```bash
git clone https://github.com/Satya-Siba-Nayak/Debt-Sync.git
cd Debt-Sync
npm install
```

### 2. Configure Environment Variables
Copy `.env.example` to `.env.local` and configure your keys:
```env
# Supabase Configuration
NEXT_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=your-anon-key-here
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key-here

# Canonical App URL
NEXT_PUBLIC_APP_URL=https://debt-sync.satya-nayak.dev

# Optional: VAPID Public Key for Web Push Notifications
NEXT_PUBLIC_VAPID_PUBLIC_KEY=your-vapid-public-key

# Server-Only Discord Webhook (Used by /api/bug-report and /api/contact — NEVER prefix with NEXT_PUBLIC_)
DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/...

# Optional: Resend / Brevo Keys for Transactional Email Delivery
RESEND_API_KEY=re_...
EMAIL_FROM=DebtSync <notifications@debt-sync.satya-nayak.dev>
```

### 3. Apply Supabase Migrations
Run the SQL migrations in `supabase/migrations/` (`001_initial_schema.sql` through `033_groups_consensus_and_edit_suggestions.sql`) in your **Supabase Dashboard → SQL Editor** (or via `supabase db push`).

### 4. Run Development Server & Verify Build
```bash
# Start local development server at http://localhost:3000
npm run dev

# Run unit tests (47/47 on node:test)
npm test

# Lint and verify production static build (0 TypeScript or Next.js errors)
npm run lint
npm run build
```

---

## 📚 Documentation & Project Structure

```text
Debt-Sync/
├── DOCS.md                  # Comprehensive architecture, algorithm & API reference
├── AGENTS.md                # UI/UX responsiveness, admin isolation & build rules
├── functions/               # Cloudflare Pages Functions (/share OG, /api/contact, /api/bug-report)
├── public/
│   ├── _headers             # Security headers & Content-Type/Cache-Control rules
│   ├── llms.txt             # Concise LLM discovery index (llmstxt.org)
│   ├── llms-full.txt        # Full self-contained AI/agent product specification
│   ├── manifest.json        # PWA manifest & shortcuts (incl. /groups)
│   ├── robots.txt           # Crawler rules (allows /llms*.txt & /share OG)
│   ├── sitemap.xml          # Sitemap with all 5 public routes & 10 screenshots
│   ├── screenshots/         # 10 anonymized retina screenshots (Desktop & Mobile)
│   └── sw.js                # Web Push & PWA Service Worker
├── scripts/
│   ├── capture-and-verify.mjs # Zero-dependency CDP E2E runner & screenshot capture
│   └── ts-loader.mjs        # TypeScript hook for node:test unit suite
├── supabase/
│   ├── functions/notify/    # Edge Function for notifications & reminders
│   └── migrations/          # PostgreSQL schema, RLS policies & RPC migrations (001–033)
├── tests/                   # 47 unit tests (interest, financial utils, group consensus)
├── workers/                 # Cloudflare Cron Worker for scheduled due-date reminders
└── src/
    ├── app/
    │   ├── (auth)/          # /login, /signup, /accept, /share, /auth/callback
    │   ├── (dashboard)/     # /dash, /groups, /groups/detail, /transactions, /directory, /analytics, /settings, /admin
    │   ├── api/             # /api/bug-report, /api/contact, /api/notifications, /api/reminders
    │   ├── contact/         # Public Contact & Support Inquiry page
    │   ├── privacy/         # DPDP-compliant Privacy Policy page
    │   ├── terms/           # Terms of Service page
    │   └── page.tsx         # Public Landing Page (supports ?home=true session browsing)
    ├── components/          # Layout, Groups, Debts, Modals, Admin Observatory & Public UI
    └── lib/                 # Supabase clients, Interest/Group engines, Trust Score & Stores
```

---

## 📄 License & Contact

Released under the **MIT License**.  
For support, privacy/data deletion requests, or security disclosures, contact **[support@satya-nayak.dev](mailto:support@satya-nayak.dev)** or visit **[https://debt-sync.satya-nayak.dev/contact](https://debt-sync.satya-nayak.dev/contact)**.
