'use client';

import React, { useState } from 'react';

interface CopyReceiptButtonProps {
  url: string;
}

export function CopyReceiptButton({ url }: CopyReceiptButtonProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(url).catch(() => {});
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      className="px-5 py-3.5 rounded-xl border border-[var(--outline-variant)]/40 hover:bg-[var(--surface-container-high)] font-mono text-xs font-semibold text-[var(--on-surface)] flex items-center justify-center gap-1.5 min-h-[48px] cursor-pointer transition-colors"
    >
      <span className="material-symbols-outlined text-[16px]">
        {copied ? 'check' : 'content_copy'}
      </span>
      <span>{copied ? 'Copied Receipt Link' : 'Copy Receipt Link'}</span>
    </button>
  );
}
