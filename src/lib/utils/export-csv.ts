import { SupabaseClient } from '@supabase/supabase-js';
import { calculateDebtBalance } from './interest';
import { getCleanDebtNotes, parseSplitDetails } from './split-bills';

function escapeCSV(val: unknown): string {
  if (val === null || val === undefined) return '';
  let str = String(val);
  // Neutralize CSV formula injection in spreadsheet tools
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function formatSafeISODate(val: string | null | undefined, includeTime = false): string {
  if (!val) return '';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return '';
  const iso = d.toISOString();
  return includeTime ? iso : iso.split('T')[0];
}

/**
 * Exports complete user financial ledger and directory to an RFC-4180 compliant CSV file
 * and triggers immediate browser download.
 */
export async function exportUserDataToCSV(
  supabase: SupabaseClient,
  userId: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const { data: profile } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .single();

    const { data: settings } = await supabase
      .from('user_settings')
      .select('*')
      .eq('user_id', userId)
      .single();

    const { data: debts, error: debtsErr } = await supabase
      .from('debts')
      .select(`
        *,
        lender:profiles!debts_lender_id_fkey(id, email, full_name, phone),
        borrower:profiles!debts_borrower_id_fkey(id, email, full_name, phone)
      `)
      .or(`lender_id.eq.${userId},borrower_id.eq.${userId}`)
      .order('created_at', { ascending: false });

    if (debtsErr) throw debtsErr;

    const debtIds = (debts || []).map((d) => d.id);
    let payments: Array<{
      id: string;
      debt_id: string;
      created_at: string;
      paid_by: string | null;
      amount: number;
      currency: string;
      payment_method?: string | null;
      transaction_ref?: string | null;
      is_verified?: boolean;
      verified_at?: string | null;
      note?: string | null;
    }> = [];
    if (debtIds.length > 0) {
      const { data: paymentData } = await supabase
        .from('payments')
        .select('*')
        .in('debt_id', debtIds)
        .order('created_at', { ascending: false });
      payments = paymentData || [];
    }

    const { data: contacts } = await supabase
      .from('contacts')
      .select(`
        contact_id, nickname, created_at,
        profile:profiles!contacts_contact_id_fkey(id, email, full_name, phone)
      `)
      .eq('owner_id', userId);

    const lines: string[] = [];

    lines.push('# DEBTSYNC FINANCIAL ARCHIVE');
    lines.push(`# Export Timestamp: ${new Date().toISOString()}`);
    lines.push(
      `# Account Holder: ${escapeCSV(profile?.full_name || 'User')} (${escapeCSV(profile?.email || 'N/A')}, Phone: ${escapeCSV(profile?.phone || 'N/A')})`
    );
    lines.push(`# Default Currency: ${(settings?.default_currency || 'inr').toUpperCase()}`);
    lines.push('');

    // SECTION 1: DEBTS & LEDGERS
    lines.push('# --- SECTION 1: DEBTS & OBLIGATIONS ---');
    lines.push(
      [
        'Debt ID',
        'Origination Date',
        'Role',
        'Direction',
        'Counterparty Name',
        'Counterparty Email',
        'Counterparty Phone',
        'Principal',
        'Currency',
        'Interest Engine',
        'APR (%)',
        'Compound Freq',
        'Accrued Interest',
        'Total Paid',
        'Current Balance',
        'Status',
        'Due Date',
        'Notes',
      ]
        .map(escapeCSV)
        .join(',')
    );

    for (const d of debts || []) {
      const isLender = d.lender_id === userId;
      const counterparty = isLender ? d.borrower : d.lender;
      const debtPayments = payments.filter((p) => p.debt_id === d.id);
      const calc = calculateDebtBalance(d, debtPayments as never);

      lines.push(
        [
          d.id,
          formatSafeISODate(d.created_at),
          isLender ? 'Lender' : 'Borrower',
          isLender ? 'Lent' : 'Borrowed',
          counterparty?.full_name || 'Counterparty',
          counterparty?.email || '',
          counterparty?.phone || '',
          d.principal,
          (d.currency || 'inr').toUpperCase(),
          d.interest_type || 'none',
          d.interest_rate || '0',
          d.compound_freq || 'N/A',
          calc.totalAccruedInterest,
          calc.totalPaid,
          calc.currentBalance,
          d.status,
          formatSafeISODate(d.due_date),
          (() => {
            const split = parseSplitDetails(d);
            const cleanNote = getCleanDebtNotes(d.notes);
            if (split?.title) {
              return cleanNote ? `[Split: ${split.title}] ${cleanNote}` : `[Split: ${split.title}]`;
            }
            return cleanNote || '';
          })(),
        ]
          .map(escapeCSV)
          .join(',')
      );
    }

    lines.push('');

    // SECTION 2: PAYMENTS & TRANSACTIONS
    lines.push('# --- SECTION 2: PAYMENT & REPAYMENT LOGS ---');
    lines.push(
      [
        'Payment ID',
        'Debt ID',
        'Payment Date',
        'Paid By',
        'Amount',
        'Currency',
        'Payment Method',
        'Transaction Ref',
        'Verification Status',
        'Verified At',
        'Note',
      ]
        .map(escapeCSV)
        .join(',')
    );

    for (const p of payments) {
      const isDisputed =
        (typeof p.note === 'string' && p.note.includes('[DISPUTED]')) ||
        (p.is_verified === false && p.verified_at != null);
      const statusLabel = isDisputed
        ? 'Disputed'
        : p.is_verified === false
        ? 'Pending Verification'
        : 'Verified';

      lines.push(
        [
          p.id,
          p.debt_id,
          formatSafeISODate(p.created_at),
          p.paid_by === userId ? 'You' : 'Counterparty',
          p.amount,
          (p.currency || 'inr').toUpperCase(),
          p.payment_method || '',
          p.transaction_ref || '',
          statusLabel,
          formatSafeISODate(p.verified_at, true),
          p.note || '',
        ]
          .map(escapeCSV)
          .join(',')
      );
    }

    lines.push('');

    // SECTION 3: CONTACT DIRECTORY
    lines.push('# --- SECTION 3: CONTACT DIRECTORY ---');
    lines.push(
      ['Contact ID', 'Full Name', 'Email', 'Phone', 'Nickname', 'Added Date']
        .map(escapeCSV)
        .join(',')
    );

    for (const c of contacts || []) {
      const profRaw = (c as { profile?: { full_name?: string; email?: string; phone?: string } | Array<{ full_name?: string; email?: string; phone?: string }> }).profile;
      const prof = Array.isArray(profRaw) ? profRaw[0] : profRaw;
      lines.push(
        [
          c.contact_id,
          prof?.full_name || '',
          prof?.email || '',
          prof?.phone || '',
          c.nickname || '',
          formatSafeISODate(c.created_at),
        ]
          .map(escapeCSV)
          .join(',')
      );
    }

    const csvContent = lines.join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    const dateStr = new Date().toISOString().split('T')[0];
    link.setAttribute('download', `debtsync_financial_archive_${dateStr}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    return { success: true };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to export CSV';
    console.error('CSV Export Error:', err);
    return { success: false, error: message };
  }
}
