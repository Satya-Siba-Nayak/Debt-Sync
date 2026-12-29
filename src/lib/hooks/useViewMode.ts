'use client';

import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { getCachedUserProfile } from '@/lib/utils/auth-session';

export type ViewMode = 'admin' | 'user';

export const VIEW_MODE_STORAGE_KEY = 'debtsync_view_mode';
export const VIEW_MODE_EVENT = 'debtsync:view_mode_changed';

function readStoredMode(): ViewMode | null {
  if (typeof window === 'undefined') return null;
  try {
    const v = localStorage.getItem(VIEW_MODE_STORAGE_KEY);
    return v === 'admin' || v === 'user' ? v : null;
  } catch {
    return null;
  }
}

function readCachedIsAdmin(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(getCachedUserProfile()?.is_admin);
}

let eventIsAdminOverride: boolean | null = null;
let eventViewModeOverride: ViewMode | null = null;
const listeners = new Set<() => void>();
let isSubscribedToWindow = false;

function notifyListeners() {
  listeners.forEach((listener) => listener());
}

function handleModeChange(e: Event) {
  const mode = (e as CustomEvent<{ mode?: unknown }>).detail?.mode;
  if ((mode === 'admin' || mode === 'user') && eventViewModeOverride !== mode) {
    eventViewModeOverride = mode;
    notifyListeners();
  }
}

function handleUserUpdated(e: Event) {
  const flag = (e as CustomEvent<{ isAdmin?: unknown }>).detail?.isAdmin;
  if (flag !== undefined) {
    const nextAdmin = Boolean(flag);
    eventIsAdminOverride = nextAdmin;
    eventViewModeOverride = nextAdmin ? (readStoredMode() ?? 'admin') : 'user';
    notifyListeners();
  }
}

function handleClearCaches() {
  eventIsAdminOverride = false;
  eventViewModeOverride = null;
  notifyListeners();
}

function handleStorage(e: StorageEvent) {
  if (e.key === VIEW_MODE_STORAGE_KEY || e.key === null) {
    eventViewModeOverride =
      e.newValue === 'admin' || e.newValue === 'user' ? e.newValue : null;
    notifyListeners();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (typeof window !== 'undefined' && !isSubscribedToWindow) {
    isSubscribedToWindow = true;
    window.addEventListener(VIEW_MODE_EVENT, handleModeChange);
    window.addEventListener('debtsync:user_updated', handleUserUpdated);
    window.addEventListener('debtsync:clear_memory_caches', handleClearCaches);
    window.addEventListener('storage', handleStorage);
  }
  return () => {
    listeners.delete(listener);
    if (typeof window !== 'undefined' && listeners.size === 0 && isSubscribedToWindow) {
      isSubscribedToWindow = false;
      window.removeEventListener(VIEW_MODE_EVENT, handleModeChange);
      window.removeEventListener('debtsync:user_updated', handleUserUpdated);
      window.removeEventListener('debtsync:clear_memory_caches', handleClearCaches);
      window.removeEventListener('storage', handleStorage);
    }
  };
}

function getIsAdminSnapshot(isAdminProp: boolean | undefined): boolean {
  if (eventIsAdminOverride === true) return true;
  if (eventIsAdminOverride === false) {
    return isAdminProp === true && readCachedIsAdmin();
  }
  if (isAdminProp !== undefined) return Boolean(isAdminProp);
  return readCachedIsAdmin();
}

function getServerIsAdminSnapshot(): boolean {
  return false;
}

function getViewModeSnapshot(): ViewMode {
  if (eventViewModeOverride !== null) return eventViewModeOverride;
  return readStoredMode() ?? 'admin';
}

function getServerViewModeSnapshot(): ViewMode {
  return 'user';
}

/**
 * Shared admin/user view-mode state for layout chrome (Sidebar, TopBar, BottomNav).
 * Uses useSyncExternalStore with neutral SSR snapshots ('user' / false) to eliminate
 * React hydration mismatches and avoid synchronous setState in useEffect.
 */
export function useViewMode(isAdminProp: boolean | undefined) {
  const isAdmin = useSyncExternalStore(
    subscribe,
    () => getIsAdminSnapshot(isAdminProp),
    getServerIsAdminSnapshot
  );

  const storedViewMode = useSyncExternalStore(
    subscribe,
    getViewModeSnapshot,
    getServerViewModeSnapshot
  );

  // Clean up persisted mode when the authoritative prop explicitly revokes admin status
  useEffect(() => {
    if (isAdminProp === false && typeof window !== 'undefined') {
      try {
        localStorage.removeItem(VIEW_MODE_STORAGE_KEY);
      } catch {}
    }
  }, [isAdminProp]);

  const effectiveMode: ViewMode = isAdmin ? storedViewMode : 'user';

  const setViewMode = useCallback(
    (mode: ViewMode) => {
      if (!isAdmin) return;
      try {
        localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
      } catch {}
      eventViewModeOverride = mode;
      notifyListeners();
      window.dispatchEvent(new CustomEvent(VIEW_MODE_EVENT, { detail: { mode } }));
    },
    [isAdmin]
  );

  const toggleViewMode = useCallback(() => {
    setViewMode(effectiveMode === 'admin' ? 'user' : 'admin');
  }, [setViewMode, effectiveMode]);

  return {
    isAdmin,
    viewMode: effectiveMode,
    inAdminMode: isAdmin && effectiveMode === 'admin',
    setViewMode,
    toggleViewMode,
  };
}
