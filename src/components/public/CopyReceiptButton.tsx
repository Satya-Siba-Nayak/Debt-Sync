'use client';

import React, { useState } from 'react';

interface CopyReceiptButtonProps {
  url: string;
}

function fallbackCopyText(text: string): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const textArea = document.createElement('textarea');
    textArea.value = text;
    textArea.style.position = 'fixed';
    textArea.style.top = '-999999px';
    textArea.style.left = '-999999px';
    textArea.setAttribute('readonly', '');
    document.body.appendChild(textArea);
    textArea.focus();
    textArea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textArea);
    return ok;
  } catch {
    return false;
  }
}

async function copyText(text: string): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  try {
    if (navigator?.clipboard?.writeText && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  return fallbackCopyText(text);
}

export function CopyReceiptButton({ url }: CopyReceiptButtonProps) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'error'>('idle');

  const handleCopy = async () => {
    const ok = await copyText(url);
    setStatus(ok ? 'copied' : 'error');
    setTimeout(() => setStatus('idle'), 2500);
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      className={`px-5 py-3.5 rounded-xl border text-sm font-semibold flex items-center justify-center gap-2 min-h-[48px] cursor-pointer transition-colors ${
        status === 'error'
          ? 'border-red-500/45 bg-red-500/10 text-red-700 dark:text-red-400'
          : status === 'copied'
          ? 'border-emerald-500/45 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
          : 'border-[var(--outline-variant)]/45 hover:bg-[var(--surface-container-high)] text-[var(--on-surface)]'
      }`}
    >
      <span className="material-symbols-outlined text-[18px]">
        {status === 'copied' ? 'check' : status === 'error' ? 'error' : 'content_copy'}
      </span>
      <span>
        {status === 'copied'
          ? 'Copied Link'
          : status === 'error'
          ? 'Copy Failed'
          : 'Copy Receipt Link'}
      </span>
    </button>
  );
}
