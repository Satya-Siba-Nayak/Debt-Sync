'use client';

import React, { useEffect, useRef, useId, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { acquireScrollLock, releaseScrollLock } from '@/lib/utils/scroll-lock';
import { triggerHaptic } from '@/lib/utils/haptics';

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'danger' | 'primary';
}

interface ConfirmModalProps extends ConfirmOptions {
  isOpen: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

const emptySubscribe = () => () => {};

interface ConfirmSheetProps extends ConfirmOptions {
  onConfirm: () => void;
  onCancel: () => void;
  titleId: string;
  messageId: string;
}

function ConfirmSheet({
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  variant = 'primary',
  onConfirm,
  onCancel,
  titleId,
  messageId,
}: ConfirmSheetProps) {
  const confirmBtnRef = useRef<HTMLButtonElement>(null);
  const cancelBtnRef = useRef<HTMLButtonElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCancelRef = useRef(onCancel);

  const [dragY, setDragY] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const dragStartYRef = useRef<number | null>(null);
  const dragStartTimeRef = useRef<number>(0);

  useEffect(() => {
    onCancelRef.current = onCancel;
  }, [onCancel]);

  useEffect(() => {
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    acquireScrollLock();

    const focusTimer = setTimeout(() => {
      if (variant === 'danger') {
        cancelBtnRef.current?.focus();
      } else {
        confirmBtnRef.current?.focus();
      }
    }, 10);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancelRef.current();
        return;
      }
      if (e.key === 'Tab') {
        const focusable = [closeBtnRef.current, cancelBtnRef.current, confirmBtnRef.current].filter(
          (el): el is HTMLButtonElement => Boolean(el)
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);

    return () => {
      clearTimeout(focusTimer);
      window.removeEventListener('keydown', handleKeyDown);
      releaseScrollLock();
      try {
        if (previousFocusRef.current && document.body.contains(previousFocusRef.current)) {
          previousFocusRef.current.focus();
        }
      } catch {}
    };
  }, [variant]);

  const handleHeaderTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (typeof window !== 'undefined' && window.innerWidth >= 640) return;
    if ((e.target as HTMLElement)?.closest('button')) return;
    if (e.touches.length !== 1) return;
    dragStartYRef.current = e.touches[0].clientY;
    dragStartTimeRef.current = performance.now();
    setIsDragging(true);
  };

  const handleHeaderTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (dragStartYRef.current === null || e.touches.length !== 1) return;
    const deltaY = e.touches[0].clientY - dragStartYRef.current;
    setDragY(deltaY > 0 ? deltaY : 0);
  };

  const handleHeaderTouchEnd = () => {
    if (dragStartYRef.current === null) return;
    const elapsed = Math.max(1, performance.now() - dragStartTimeRef.current);
    const velocity = dragY / elapsed;
    const shouldDismiss = dragY > 90 || (velocity > 0.5 && dragY > 40);

    dragStartYRef.current = null;
    setIsDragging(false);

    if (shouldDismiss) {
      triggerHaptic('light');
      setDragY(0);
      onCancelRef.current();
    } else {
      setDragY(0);
    }
  };

  const isDanger = variant === 'danger';

  return (
    <div className="fixed inset-0 z-[120] flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-hidden pointer-events-auto">
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-sm animate-in fade-in duration-150 touch-none"
        onClick={onCancel}
        aria-hidden="true"
      />

      <div className="relative z-10 w-full max-w-md modal-animate-in">
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={messageId}
          style={{
            transform: dragY > 0 ? `translateY(${dragY}px)` : undefined,
            transition: isDragging ? 'none' : 'transform 220ms cubic-bezier(0.32, 0.72, 0, 1)',
          }}
          className="w-full bg-[var(--surface-container-lowest)] rounded-t-3xl sm:rounded-2xl border-t sm:border border-[var(--outline-variant)]/40 shadow-2xl flex flex-col max-h-[92dvh] overflow-hidden"
        >
          <div
            onTouchStart={handleHeaderTouchStart}
            onTouchMove={handleHeaderTouchMove}
            onTouchEnd={handleHeaderTouchEnd}
            onTouchCancel={handleHeaderTouchEnd}
            className="shrink-0 px-5 pt-4 pb-3 border-b border-[var(--outline-variant)]/20 touch-none sm:touch-auto native-tap"
          >
            <div className="w-12 h-1.5 rounded-full bg-[var(--outline-variant)]/50 mx-auto mb-3 sm:hidden" />
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                    isDanger
                      ? 'bg-red-500/15 text-red-600 dark:text-red-400 border border-red-500/25'
                      : 'bg-[var(--primary)]/15 text-[var(--primary)] border border-[var(--primary)]/25'
                  }`}
                >
                  <span className="material-symbols-outlined text-[22px]">
                    {isDanger ? 'warning' : 'help'}
                  </span>
                </div>
                <h2
                  id={titleId}
                  className="font-heading text-base sm:text-lg font-bold text-[var(--on-surface)] leading-snug"
                >
                  {title}
                </h2>
              </div>

              <button
                ref={closeBtnRef}
                type="button"
                onClick={onCancel}
                aria-label="Close confirmation dialog"
                className="w-11 h-11 shrink-0 rounded-xl bg-[var(--surface-container)] hover:bg-[var(--surface-container-high)] text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] flex items-center justify-center transition-colors cursor-pointer active:scale-95 native-tap"
              >
                <span className="material-symbols-outlined text-[20px]">close</span>
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto overscroll-contain px-5 py-4">
            <p
              id={messageId}
              className="text-sm text-[var(--on-surface-variant)] leading-relaxed whitespace-pre-line"
            >
              {message}
            </p>
          </div>

          <div className="shrink-0 px-5 py-4 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] sm:pb-4 border-t border-[var(--outline-variant)]/20 bg-[var(--surface-container-low)]/50 flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5">
            <button
              ref={cancelBtnRef}
              type="button"
              onClick={onCancel}
              className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 rounded-xl border border-[var(--outline-variant)]/50 bg-[var(--surface-container-lowest)] hover:bg-[var(--surface-container)] text-[var(--on-surface)] text-sm font-semibold transition-colors cursor-pointer active:scale-[0.98] native-tap"
            >
              {cancelLabel}
            </button>
            <button
              ref={confirmBtnRef}
              type="button"
              onClick={onConfirm}
              className={`w-full sm:w-auto min-h-[44px] px-5 py-2.5 rounded-xl text-sm font-bold shadow-sm transition-all cursor-pointer active:scale-[0.98] native-tap ${
                isDanger
                  ? 'bg-red-600 hover:bg-red-700 text-white'
                  : 'bg-[var(--primary)] hover:opacity-90 text-[var(--on-primary)]'
              }`}
            >
              {confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function ConfirmModal({
  isOpen,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  variant = 'primary',
  onConfirm,
  onCancel,
}: ConfirmModalProps) {
  const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);
  const titleId = useId();
  const messageId = useId();

  if (!isOpen || !mounted) return null;

  return createPortal(
    <ConfirmSheet
      title={title}
      message={message}
      confirmLabel={confirmLabel}
      cancelLabel={cancelLabel}
      variant={variant}
      onConfirm={onConfirm}
      onCancel={onCancel}
      titleId={titleId}
      messageId={messageId}
    />,
    document.body
  );
}
