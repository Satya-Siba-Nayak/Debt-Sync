'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import { Avatar } from '@/components/ui/Avatar';
import { useToast } from '@/components/ui/ToastProvider';
import { createClient } from '@/lib/supabase/client';
import { CURRENCY_SYMBOLS, formatCurrency } from '@/lib/utils/currency';
import {
  generateUPILink,
  isValidUPIId,
  launchUPIApp,
  UPI_POPULAR_APPS,
} from '@/lib/utils/upi-link';
import {
  deleteGroupReceiptImage,
  uploadGroupReceiptImage,
} from '@/lib/utils/group-receipt-storage';
import { isMissingMigrationError } from '@/lib/utils/debt-edit-suggestions';
import { triggerHaptic } from '@/lib/utils/haptics';
import type { Group, GroupMember } from '@/lib/types/database';

interface RecordGroupSettlementModalProps {
  isOpen: boolean;
  onClose: () => void;
  group: Group;
  fromUserId: string;
  toMember: GroupMember;
  suggestedAmount: number;
  onRecorded?: () => void;
}

export function RecordGroupSettlementModal({
  isOpen,
  onClose,
  group,
  fromUserId,
  toMember,
  suggestedAmount,
  onRecorded,
}: RecordGroupSettlementModalProps) {
  const supabase = useMemo(() => createClient(), []);
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const savedRef = useRef(false);
  const receiptUrlRef = useRef<string | null>(null);
  const previewUrlRef = useRef<string | null>(null);

  const [amountInput, setAmountInput] = useState('');
  const [referenceId, setReferenceId] = useState('');
  const [notes, setNotes] = useState('');
  const [receiptPreview, setReceiptPreview] = useState<string | null>(null);
  const [receiptUrl, setReceiptUrl] = useState<string | null>(null);
  const [uploadingReceipt, setUploadingReceipt] = useState(false);

  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const currencyCode = (group.currency || 'inr').toLowerCase();
  const currencySymbol = CURRENCY_SYMBOLS[currencyCode] || `${currencyCode.toUpperCase()} `;
  const recipientName =
    toMember.profile?.full_name || toMember.profile?.email || 'Teammate';
  const recipientUpi =
    currencyCode === 'inr' && toMember.profile?.upi_id?.trim()
      ? toMember.profile.upi_id.trim()
      : null;

  useEffect(() => {
    receiptUrlRef.current = receiptUrl;
  }, [receiptUrl]);

  useEffect(() => {
    previewUrlRef.current = receiptPreview;
  }, [receiptPreview]);

  useEffect(() => {
    if (!isOpen) return;
    savedRef.current = false;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setAmountInput(suggestedAmount > 0 ? suggestedAmount.toFixed(2) : '');
      setReferenceId('');
      setNotes('');
      setReceiptPreview(null);
      setReceiptUrl(null);
      setUploadingReceipt(false);
      setErrorMsg(null);
    });
    return () => {
      active = false;
    };
  }, [isOpen, suggestedAmount, toMember.user_id]);

  useEffect(() => {
    return () => {
      if (previewUrlRef.current?.startsWith('blob:')) {
        URL.revokeObjectURL(previewUrlRef.current);
      }
    };
  }, []);

  const parsedAmount = useMemo(() => {
    const cleaned = amountInput.replace(/,/g, '').trim();
    const num = Number(cleaned);
    return Number.isFinite(num) && num > 0 ? Number(num.toFixed(2)) : 0;
  }, [amountInput]);

  const upiLink = useMemo(() => {
    if (!recipientUpi || !isValidUPIId(recipientUpi)) return '';
    return generateUPILink(
      recipientUpi,
      recipientName,
      parsedAmount > 0 ? parsedAmount : undefined,
      'inr',
      `${group.name} settle`
    );
  }, [recipientUpi, recipientName, parsedAmount, group.name]);

  useEffect(() => {
    if (!isOpen || !upiLink) {
      let active = true;
      queueMicrotask(() => {
        if (active) setQrDataUrl('');
      });
      return () => {
        active = false;
      };
    }

    let cancelled = false;
    import('qrcode')
      .then(({ default: QRCode }) =>
        QRCode.toDataURL(upiLink, {
          width: 220,
          margin: 1.5,
          color: { dark: '#000000', light: '#FFFFFF' },
          errorCorrectionLevel: 'M',
        })
      )
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, upiLink]);

  const cleanupUnsaved = () => {
    if (previewUrlRef.current?.startsWith('blob:')) {
      URL.revokeObjectURL(previewUrlRef.current);
    }
    if (!savedRef.current && receiptUrlRef.current) {
      void deleteGroupReceiptImage(receiptUrlRef.current);
    }
  };

  const handleClose = () => {
    if (submitting) return;
    cleanupUnsaved();
    setReceiptPreview(null);
    setReceiptUrl(null);
    onClose();
  };

  const handleCopyUpi = async () => {
    if (!recipientUpi) return;
    try {
      await navigator.clipboard.writeText(recipientUpi);
      triggerHaptic('success');
      toast.success('UPI ID copied to clipboard.');
    } catch {
      toast.error('Could not copy UPI ID.');
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (receiptUrlRef.current) {
      void deleteGroupReceiptImage(receiptUrlRef.current);
      setReceiptUrl(null);
    }
    if (previewUrlRef.current?.startsWith('blob:')) {
      URL.revokeObjectURL(previewUrlRef.current);
    }

    const preview = URL.createObjectURL(file);
    setReceiptPreview(preview);
    setUploadingReceipt(true);

    try {
      const publicUrl = await uploadGroupReceiptImage(
        group.id,
        fromUserId,
        file
      );
      setReceiptUrl(publicUrl);
      toast.success('Payment proof attached.');
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Failed to upload payment proof.';
      toast.error(msg);
      URL.revokeObjectURL(preview);
      setReceiptPreview(null);
    } finally {
      setUploadingReceipt(false);
    }
  };

  const handleRemoveReceipt = () => {
    triggerHaptic('light');
    if (previewUrlRef.current?.startsWith('blob:')) {
      URL.revokeObjectURL(previewUrlRef.current);
    }
    if (receiptUrlRef.current) {
      void deleteGroupReceiptImage(receiptUrlRef.current);
    }
    setReceiptPreview(null);
    setReceiptUrl(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (parsedAmount <= 0) {
      setErrorMsg('Enter a valid settlement amount greater than zero.');
      return;
    }
    if (uploadingReceipt) {
      setErrorMsg('Please wait for the payment proof photo to finish uploading.');
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    triggerHaptic('medium');

    try {
      const { data, error } = await supabase.rpc('record_group_settlement', {
        p_group_id: group.id,
        p_to_user_id: toMember.user_id,
        p_amount: parsedAmount,
        p_currency: currencyCode,
        p_reference_id: referenceId.trim() || null,
        p_receipt_url: receiptUrl || null,
        p_notes: notes.trim() || null,
      });

      if (error) {
        if (isMissingMigrationError(error)) {
          throw new Error('Groups feature is warming up — database update is pending.');
        }
        throw new Error(error.message || 'Could not record settlement.');
      }

      const payload = data as { success?: boolean; error?: string } | null;
      if (!payload?.success) {
        throw new Error(payload?.error || 'Could not record settlement.');
      }

      savedRef.current = true;
      if (previewUrlRef.current?.startsWith('blob:')) {
        URL.revokeObjectURL(previewUrlRef.current);
      }

      toast.success(
        `Settlement of ${formatCurrency(parsedAmount, currencyCode, { showDecimals: true })} recorded! Awaiting verification.`
      );
      onClose();
      onRecorded?.();
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Failed to record settlement.';
      setErrorMsg(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const quickApps = UPI_POPULAR_APPS.filter((a) =>
    ['gpay', 'phonepe', 'paytm', 'bhim', 'other'].includes(a.id)
  );

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="Record Group Settlement"
      subtitle={`Paying ${recipientName} inside ${group.name}`}
      maxWidth="max-w-lg"
    >
      <form onSubmit={handleSubmit} className="space-y-5">
        {errorMsg && (
          <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-xs font-medium text-red-700 dark:text-red-300 flex items-start gap-2">
            <span className="material-symbols-outlined text-[18px] shrink-0">
              error
            </span>
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Recipient Summary */}
        <div className="p-3.5 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30 flex items-center gap-3">
          <Avatar
            src={toMember.profile?.avatar_url}
            name={recipientName}
            size="md"
          />
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--on-surface-variant)]">
              Transfer To
            </p>
            <p className="font-heading text-sm font-bold text-[var(--on-surface)] truncate">
              {recipientName}
            </p>
            {recipientUpi && (
              <div className="flex items-center gap-1.5 mt-0.5">
                <span className="font-mono text-xs text-[var(--primary)] truncate">
                  {recipientUpi}
                </span>
                <button
                  type="button"
                  onClick={handleCopyUpi}
                  className="text-[10px] font-bold text-[var(--on-surface-variant)] hover:text-[var(--primary)] cursor-pointer shrink-0"
                  aria-label="Copy recipient UPI ID"
                >
                  Copy
                </button>
              </div>
            )}
          </div>
          {suggestedAmount > 0 && (
            <div className="text-right shrink-0">
              <span className="text-[10px] uppercase tracking-wider font-semibold text-[var(--on-surface-variant)] block">
                Suggested
              </span>
              <span className="font-mono text-xs font-bold text-[var(--on-surface)]">
                {formatCurrency(suggestedAmount, currencyCode, {
                  showDecimals: true,
                })}
              </span>
            </div>
          )}
        </div>

        {/* Hero Transfer Amount */}
        <div className="p-4 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/35 space-y-1.5">
          <label
            htmlFor="group-settlement-amount"
            className="block text-[11px] font-bold uppercase tracking-wider text-[var(--on-surface-variant)]"
          >
            Transfer Amount ({currencyCode.toUpperCase()})
          </label>
          <div className="flex items-center gap-2">
            <span className="font-mono text-2xl sm:text-3xl font-bold text-[var(--primary)] shrink-0">
              {currencySymbol}
            </span>
            <input
              id="group-settlement-amount"
              type="number"
              inputMode="decimal"
              step="0.01"
              min="0.01"
              required
              value={amountInput}
              onChange={(e) => setAmountInput(e.target.value)}
              placeholder="0.00"
              className="amount-hero-input w-full bg-transparent font-mono text-3xl sm:text-4xl font-bold text-[var(--on-surface)] placeholder:text-[var(--outline)]/50 focus:outline-none"
            />
          </div>
        </div>

        {/* INR UPI QR & Quick Launch (cleanly omitted for non-INR or missing UPI) */}
        {upiLink && (
          <div className="p-4 rounded-2xl border border-[var(--primary)]/25 bg-[var(--primary)]/5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-[19px] text-[var(--primary)]">
                  qr_code_2
                </span>
                <span className="font-heading text-xs font-bold text-[var(--on-surface)]">
                  Pay Instantly via UPI
                </span>
              </div>
              <span className="text-[10px] font-bold uppercase tracking-wide px-2 py-0.5 rounded-full bg-[var(--primary)]/15 text-[var(--primary)]">
                INR Only
              </span>
            </div>

            {qrDataUrl && (
              <div className="flex flex-col items-center gap-2 py-1">
                <div className="p-2.5 rounded-2xl bg-white shadow-sm border border-[var(--outline-variant)]/30">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={qrDataUrl}
                    alt={`UPI QR code to pay ${recipientName}`}
                    className="w-40 h-40 object-contain"
                  />
                </div>
                <span className="text-[11px] text-[var(--on-surface-variant)]">
                  Scan with any UPI app, then enter the UTR below
                </span>
              </div>
            )}

            <div className="flex flex-wrap justify-center gap-1.5">
              {quickApps.map((app) => (
                <button
                  key={app.id}
                  type="button"
                  onClick={() => {
                    triggerHaptic('light');
                    launchUPIApp(app.id, upiLink);
                  }}
                  className={`min-h-[38px] px-3 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-transform active:scale-95 ${app.badgeClass}`}
                >
                  <span className="material-symbols-outlined text-[15px]">
                    {app.icon}
                  </span>
                  <span>{app.shortName}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Reference / UTR */}
        <div className="space-y-1.5">
          <label
            htmlFor="group-settlement-ref"
            className="block text-xs font-semibold text-[var(--on-surface)]"
          >
            Reference / UTR ID{' '}
            <span className="text-[var(--on-surface-variant)] font-normal">
              (optional)
            </span>
          </label>
          <input
            id="group-settlement-ref"
            type="text"
            maxLength={120}
            value={referenceId}
            onChange={(e) => setReferenceId(e.target.value)}
            placeholder="e.g., 12-digit UTR or bank reference"
            className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/40 font-mono text-base md:text-sm text-[var(--on-surface)] placeholder:font-sans placeholder:text-[var(--outline)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)]/35 focus:border-[var(--primary)]"
          />
        </div>

        {/* Receipt / Proof Photo */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--on-surface)]">
              Payment Proof Screenshot{' '}
              <span className="text-[var(--on-surface-variant)] font-normal">
                (optional)
              </span>
            </span>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[36px] px-3 py-1.5 rounded-xl bg-[var(--surface-container-high)] hover:bg-[var(--primary)]/15 text-[var(--on-surface)] text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <span className="material-symbols-outlined text-[16px]">
                upload
              </span>
              <span>{receiptPreview ? 'Replace' : 'Upload Proof'}</span>
            </button>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            onChange={handleFileChange}
            className="hidden"
          />

          {receiptPreview && (
            <div className="relative w-32 h-32 rounded-xl overflow-hidden border border-[var(--outline-variant)]/40 bg-[var(--surface-container-low)]">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={receiptPreview}
                alt="Settlement proof preview"
                className="w-full h-full object-cover"
              />
              {uploadingReceipt && (
                <div className="absolute inset-0 bg-black/55 flex flex-col items-center justify-center text-white gap-1">
                  <span className="material-symbols-outlined text-[20px] animate-spin">
                    progress_activity
                  </span>
                  <span className="text-[10px] font-semibold">Uploading</span>
                </div>
              )}
              {receiptUrl && !uploadingReceipt && (
                <span className="absolute bottom-1.5 left-1.5 w-5 h-5 rounded-full bg-emerald-600 text-white flex items-center justify-center shadow">
                  <span className="material-symbols-outlined text-[13px]">
                    check
                  </span>
                </span>
              )}
              <button
                type="button"
                onClick={handleRemoveReceipt}
                aria-label="Remove payment proof"
                className="absolute top-1 right-1 w-8 h-8 rounded-full bg-black/70 hover:bg-black/90 text-white flex items-center justify-center cursor-pointer"
              >
                <span className="material-symbols-outlined text-[16px]">
                  close
                </span>
              </button>
            </div>
          )}
        </div>

        {/* Notes */}
        <div className="space-y-1.5">
          <label
            htmlFor="group-settlement-notes"
            className="block text-xs font-semibold text-[var(--on-surface)]"
          >
            Notes{' '}
            <span className="text-[var(--on-surface-variant)] font-normal">
              (optional)
            </span>
          </label>
          <textarea
            id="group-settlement-notes"
            rows={2}
            maxLength={400}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Paid via GPay / Bank transfer..."
            className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/40 text-base md:text-sm text-[var(--on-surface)] placeholder:text-[var(--outline)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)]/35 focus:border-[var(--primary)] resize-none"
          />
        </div>

        <p className="text-[11px] text-[var(--on-surface-variant)] leading-relaxed">
          Balances update once <span className="font-semibold text-[var(--on-surface)]">{recipientName}</span> confirms receipt of this transfer.
        </p>

        {/* Actions */}
        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5 pt-2 border-t border-[var(--outline-variant)]/20">
          <button
            type="button"
            onClick={handleClose}
            disabled={submitting}
            className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 rounded-xl border border-[var(--outline-variant)]/50 bg-[var(--surface-container-lowest)] hover:bg-[var(--surface-container)] text-sm font-semibold text-[var(--on-surface)] transition-colors cursor-pointer disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting || uploadingReceipt || parsedAmount <= 0}
            className="w-full sm:w-auto min-h-[44px] px-6 py-2.5 rounded-xl bg-[var(--primary)] hover:opacity-90 text-[var(--on-primary)] text-sm font-bold flex items-center justify-center gap-2 shadow-sm transition-all cursor-pointer disabled:opacity-50 active:scale-[0.98] native-tap"
          >
            {submitting ? (
              <>
                <span className="material-symbols-outlined text-[18px] animate-spin">
                  progress_activity
                </span>
                <span>Recording...</span>
              </>
            ) : (
              <>
                <span className="material-symbols-outlined text-[18px]">
                  check_circle
                </span>
                <span>Record Settlement</span>
              </>
            )}
          </button>
        </div>
      </form>
    </Modal>
  );
}
