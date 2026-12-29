'use client';

import React, { useState, useEffect, useSyncExternalStore } from 'react';
import { BrandIcon } from './BrandLogo';
import { Modal } from './Modal';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const PWA_DISMISS_COUNT_KEY = 'debtsync_pwa_dismiss_count';
const PWA_DISMISS_UNTIL_KEY = 'debtsync_pwa_dismiss_until';
const PWA_SESSION_DISMISSED_KEY = 'debtsync_pwa_prompt_dismissed';
const PWA_VISIBILITY_EVENT = 'debtsync:pwa_visibility_change';

const emptySubscribe = () => () => {};

function subscribeStandalone(callback: () => void) {
  if (typeof window === 'undefined') return () => {};
  const mq = window.matchMedia('(display-mode: standalone)');
  mq.addEventListener('change', callback);
  return () => mq.removeEventListener('change', callback);
}

function getStandaloneSnapshot(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

function getIsIOSSnapshot(): boolean {
  if (typeof window === 'undefined') return false;
  return /iphone|ipad|ipod/.test(window.navigator.userAgent.toLowerCase());
}

function subscribeDismissed(callback: () => void) {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(PWA_VISIBILITY_EVENT, callback);
  window.addEventListener('storage', callback);
  return () => {
    window.removeEventListener(PWA_VISIBILITY_EVENT, callback);
    window.removeEventListener('storage', callback);
  };
}

function getDismissedSnapshot(): boolean {
  if (typeof window === 'undefined') return true;
  const dismissUntil = Number(localStorage.getItem(PWA_DISMISS_UNTIL_KEY) || 0);
  if (dismissUntil > Date.now()) {
    return true;
  }
  const sessionDismissed = sessionStorage.getItem(PWA_SESSION_DISMISSED_KEY);
  const permanentDismissed = localStorage.getItem('debtsync_pwa_dismissed');
  return Boolean(sessionDismissed || permanentDismissed);
}

export function triggerPWAInstallPrompt() {
  if (typeof window !== 'undefined') {
    localStorage.removeItem(PWA_DISMISS_UNTIL_KEY);
    localStorage.removeItem('debtsync_pwa_dismissed');
    sessionStorage.removeItem(PWA_SESSION_DISMISSED_KEY);
    localStorage.setItem(PWA_DISMISS_COUNT_KEY, '0');
    window.dispatchEvent(new CustomEvent('debtsync:show_pwa_prompt'));
    window.dispatchEvent(new CustomEvent(PWA_VISIBILITY_EVENT));
  }
}

export function PWAInstallPrompt() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [installedNow, setInstalledNow] = useState(false);
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  const isStandaloneMode = useSyncExternalStore(
    subscribeStandalone,
    getStandaloneSnapshot,
    () => false
  );
  const isIOS = useSyncExternalStore(emptySubscribe, getIsIOSSnapshot, () => false);
  const isDismissed = useSyncExternalStore(subscribeDismissed, getDismissedSnapshot, () => true);
  const isReady = useSyncExternalStore(emptySubscribe, () => true, () => false);

  const isStandalone = isStandaloneMode || installedNow;

  useEffect(() => {
    if (typeof window === 'undefined') return;

    // Clean up expired snooze counters outside render
    const dismissUntil = Number(localStorage.getItem(PWA_DISMISS_UNTIL_KEY) || 0);
    if (dismissUntil > 0 && dismissUntil <= Date.now()) {
      localStorage.removeItem(PWA_DISMISS_UNTIL_KEY);
      localStorage.setItem(PWA_DISMISS_COUNT_KEY, '0');
    }

    // Always attach listeners even if currently snoozed so manual triggerPWAInstallPrompt() works
    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleForceShow = () => {
      sessionStorage.removeItem(PWA_SESSION_DISMISSED_KEY);
      localStorage.removeItem('debtsync_pwa_dismissed');
      localStorage.removeItem(PWA_DISMISS_UNTIL_KEY);
      localStorage.setItem(PWA_DISMISS_COUNT_KEY, '0');
      window.dispatchEvent(new CustomEvent(PWA_VISIBILITY_EVENT));
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('debtsync:show_pwa_prompt', handleForceShow);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('debtsync:show_pwa_prompt', handleForceShow);
    };
  }, []);

  if (!isReady || isStandalone) return null;

  const canShowBanner = !isDismissed && Boolean(deferredPrompt || isIOS);

  const handleInstallClick = async () => {
    if (deferredPrompt) {
      await deferredPrompt.prompt();
      const choiceResult = await deferredPrompt.userChoice;
      if (choiceResult.outcome === 'accepted') {
        setInstalledNow(true);
        if (typeof window !== 'undefined') {
          localStorage.removeItem(PWA_DISMISS_COUNT_KEY);
          localStorage.removeItem(PWA_DISMISS_UNTIL_KEY);
          localStorage.removeItem('debtsync_pwa_dismissed');
          sessionStorage.removeItem(PWA_SESSION_DISMISSED_KEY);
        }
      }
      setDeferredPrompt(null);
    } else if (isIOS) {
      setShowIOSGuide(true);
    }
  };

  const handleDismiss = () => {
    if (typeof window !== 'undefined') {
      sessionStorage.setItem(PWA_SESSION_DISMISSED_KEY, 'true');

      // Only snooze for 30 days on the 3rd dismissal (so prompt returns across sessions until 3rd dismissal)
      const currentCount = Number(localStorage.getItem(PWA_DISMISS_COUNT_KEY) || 0) + 1;
      localStorage.setItem(PWA_DISMISS_COUNT_KEY, String(currentCount));

      if (currentCount >= 3) {
        const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
        localStorage.setItem(PWA_DISMISS_UNTIL_KEY, String(Date.now() + thirtyDaysMs));
      }
      window.dispatchEvent(new CustomEvent(PWA_VISIBILITY_EVENT));
    }
  };

  if (!canShowBanner && !showIOSGuide) return null;

  return (
    <>
      {canShowBanner && (
        <div className="fixed bottom-[calc(5.25rem+env(safe-area-inset-bottom,0px))] md:bottom-6 right-4 left-4 md:left-auto md:w-96 z-50 animate-in fade-in slide-in-from-bottom-4 duration-300">
          <div className="bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/40 p-3.5 rounded-2xl shadow-xl backdrop-blur-lg flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <BrandIcon size={40} />
              <div className="min-w-0">
                <p className="font-heading font-bold text-sm text-[var(--on-surface)] truncate">
                  Install DebtSync
                </p>
                <p className="text-xs text-[var(--on-surface-variant)] truncate">
                  Add to home screen for 1-tap access
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleInstallClick}
                className="px-3.5 min-h-[40px] rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-90 transition-opacity shadow-xs cursor-pointer active:scale-95"
              >
                Install
              </button>
              <button
                type="button"
                onClick={handleDismiss}
                className="w-10 h-10 rounded-xl text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] hover:bg-[var(--surface-container-high)] flex items-center justify-center transition-colors cursor-pointer"
                title="Dismiss"
                aria-label="Dismiss install prompt"
              >
                <span className="material-symbols-outlined text-[18px]">close</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* iOS Safari Guide Modal */}
      <Modal
        isOpen={showIOSGuide}
        onClose={() => setShowIOSGuide(false)}
        title="Install on iPhone / iPad"
        subtitle="Add DebtSync to your home screen for quick app access"
        maxWidth="max-w-sm"
      >
        <div className="space-y-4">
          <div className="space-y-3 text-sm text-[var(--on-surface-variant)]">
            <div className="flex items-center gap-3">
              <span className="w-7 h-7 rounded-full bg-[var(--surface-container-high)] flex items-center justify-center font-bold text-xs text-[var(--on-surface)] shrink-0">
                1
              </span>
              <span>
                Tap the <strong className="text-[var(--on-surface)]">Share</strong> button at the bottom of Safari.
              </span>
            </div>
            <div className="flex items-center gap-3">
              <span className="w-7 h-7 rounded-full bg-[var(--surface-container-high)] flex items-center justify-center font-bold text-xs text-[var(--on-surface)] shrink-0">
                2
              </span>
              <span>
                Scroll down and select <strong className="text-[var(--on-surface)]">&quot;Add to Home Screen&quot;</strong>.
              </span>
            </div>
            <div className="flex items-center gap-3">
              <span className="w-7 h-7 rounded-full bg-[var(--surface-container-high)] flex items-center justify-center font-bold text-xs text-[var(--on-surface)] shrink-0">
                3
              </span>
              <span>
                Tap <strong className="text-[var(--on-surface)]">Add</strong> in the top right corner.
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setShowIOSGuide(false)}
            className="w-full min-h-[44px] py-2.5 bg-[var(--primary)] text-[var(--on-primary)] rounded-xl text-sm font-bold hover:opacity-90 transition-opacity cursor-pointer"
          >
            Got it
          </button>
        </div>
      </Modal>
    </>
  );
}
