'use client';

import React, { useEffect, useId, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  maxWidth?: string;
}

// Module-level ref-count so nested modals don't prematurely unlock scrolling
let activeModalLockCount = 0;
let savedBodyOverflow = '';
let savedDashboardOverflow = '';

function lockModalScroll() {
  if (typeof document === 'undefined') return;
  if (activeModalLockCount === 0) {
    savedBodyOverflow = document.body.style.overflow;
    const container = document.getElementById('dashboard-scroll-container');
    savedDashboardOverflow = container ? container.style.overflow : '';
    document.body.style.overflow = 'hidden';
    if (container) container.style.overflow = 'hidden';
  }
  activeModalLockCount += 1;
}

function unlockModalScroll() {
  if (typeof document === 'undefined') return;
  activeModalLockCount = Math.max(0, activeModalLockCount - 1);
  if (activeModalLockCount === 0) {
    document.body.style.overflow = savedBodyOverflow;
    const container = document.getElementById('dashboard-scroll-container');
    if (container) container.style.overflow = savedDashboardOverflow;
  }
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

const emptySubscribe = () => () => {};

export function Modal({
  isOpen,
  onClose,
  title,
  subtitle,
  children,
  maxWidth = 'max-w-xl',
}: ModalProps) {
  const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const prevIsOpenRef = useRef(false);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  // ONLY reset scroll position on the initial opening transition
  useEffect(() => {
    if (isOpen && !prevIsOpenRef.current) {
      if (contentRef.current) {
        contentRef.current.scrollTop = 0;
      }
    }
    prevIsOpenRef.current = isOpen;
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !mounted) return;

    previousFocusRef.current = document.activeElement as HTMLElement | null;
    lockModalScroll();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCloseRef.current();
        return;
      }

      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
        ).filter((el) => el.offsetParent !== null);

        if (focusables.length === 0) {
          e.preventDefault();
          return;
        }

        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;

        if (e.shiftKey) {
          if (!active || !dialogRef.current.contains(active) || active === first) {
            e.preventDefault();
            last.focus();
          }
        } else if (!active || !dialogRef.current.contains(active) || active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      unlockModalScroll();
      try {
        if (previousFocusRef.current && document.body.contains(previousFocusRef.current)) {
          previousFocusRef.current.focus();
        }
      } catch {}
    };
  }, [isOpen, mounted]);

  if (!isOpen || !mounted) return null;

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-hidden pointer-events-auto">
      {/* Backdrop overlay */}
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-sm transition-opacity animate-in fade-in duration-200"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Modal Dialog Sheet */}
      <div
        ref={dialogRef}
        className={`relative z-10 w-full ${maxWidth} bg-[var(--surface-container-lowest)] rounded-t-3xl sm:rounded-2xl border-t sm:border border-[var(--outline-variant)]/40 shadow-2xl flex flex-col max-h-[92dvh] sm:max-h-[88vh] overflow-hidden modal-animate-in sm:my-auto transition-all`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        {/* Fixed Header: Pull Handle (mobile) + Title + Subtitle + Close Button */}
        <div className="shrink-0 p-4 sm:p-6 pb-3 border-b border-[var(--outline-variant)]/20 bg-[var(--surface-container-lowest)]">
          {/* Mobile Pull Handle Pill */}
          <div className="w-12 h-1.5 rounded-full bg-[var(--outline-variant)]/50 mx-auto mb-3 sm:hidden" />

          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 pr-2">
              <h2
                id={titleId}
                className="text-base sm:text-xl font-heading font-bold text-[var(--on-surface)] leading-snug truncate"
              >
                {title}
              </h2>
              {subtitle && (
                <p className="text-xs sm:text-sm text-[var(--on-surface-variant)] mt-0.5 line-clamp-2">
                  {subtitle}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="w-11 h-11 shrink-0 rounded-xl bg-[var(--surface-container)] hover:bg-[var(--surface-container-high)] text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] flex items-center justify-center transition-all cursor-pointer active:scale-90"
              aria-label="Close dialog"
            >
              <span className="material-symbols-outlined text-[20px]">close</span>
            </button>
          </div>
        </div>

        {/* Scrollable Content Body */}
        <div
          ref={contentRef}
          className="flex-1 overflow-y-auto overscroll-contain modal-scroll-container p-4 sm:p-6 pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))] sm:pb-6 touch-pan-y"
        >
          {children}
        </div>
      </div>
    </div>,
    document.body
  );
}
