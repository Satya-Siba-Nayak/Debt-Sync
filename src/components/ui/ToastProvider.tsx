'use client';

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ConfirmModal, ConfirmOptions } from './ConfirmModal';
import { triggerHaptic } from '@/lib/utils/haptics';

type ToastKind = 'success' | 'error' | 'info' | 'warning';

interface ToastItem {
  id: string;
  kind: ToastKind;
  message: string;
}

interface ToastApi {
  success: (msg: string) => void;
  error: (msg: string) => void;
  info: (msg: string) => void;
  warning: (msg: string) => void;
}

interface ToastContextValue {
  toast: ToastApi;
  confirm: (opts: ConfirmOptions) => Promise<boolean>;
}

const noop = () => {};

const ToastContext = createContext<ToastContextValue>({
  toast: {
    success: noop,
    error: noop,
    info: noop,
    warning: noop,
  },
  confirm: async () => false,
});

const TOAST_STYLES: Record<
  ToastKind,
  { icon: string; container: string; iconColor: string }
> = {
  success: {
    icon: 'check_circle',
    container:
      'bg-[var(--surface-container-lowest)] border-emerald-500/40 text-[var(--on-surface)]',
    iconColor: 'text-emerald-600 dark:text-emerald-400',
  },
  error: {
    icon: 'error',
    container:
      'bg-[var(--surface-container-lowest)] border-red-500/40 text-[var(--on-surface)]',
    iconColor: 'text-red-600 dark:text-red-400',
  },
  warning: {
    icon: 'warning',
    container:
      'bg-[var(--surface-container-lowest)] border-amber-500/40 text-[var(--on-surface)]',
    iconColor: 'text-amber-600 dark:text-amber-400',
  },
  info: {
    icon: 'info',
    container:
      'bg-[var(--surface-container-lowest)] border-[var(--primary)]/40 text-[var(--on-surface)]',
    iconColor: 'text-[var(--primary)]',
  },
};

function SwipeableToast({
  item,
  onDismiss,
}: {
  item: ToastItem;
  onDismiss: (id: string) => void;
}) {
  const style = TOAST_STYLES[item.kind];
  const [dragY, setDragY] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const startYRef = useRef<number | null>(null);

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement)?.closest('button')) return;
    if (e.touches.length !== 1) return;
    startYRef.current = e.touches[0].clientY;
    setIsDragging(true);
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (startYRef.current === null || e.touches.length !== 1) return;
    const deltaY = e.touches[0].clientY - startYRef.current;
    setDragY(deltaY < 0 ? deltaY : 0);
  };

  const handleTouchEnd = () => {
    if (startYRef.current === null) return;
    const shouldDismiss = dragY < -36;
    startYRef.current = null;
    setIsDragging(false);

    if (shouldDismiss) {
      triggerHaptic('light');
      onDismiss(item.id);
    } else {
      setDragY(0);
    }
  };

  const dragOpacity = dragY < 0 ? Math.max(0.25, 1 + dragY / 100) : 1;

  return (
    <div className="pointer-events-auto animate-in fade-in max-sm:slide-in-from-top-4 sm:slide-in-from-bottom-4 duration-200">
      <div
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
        style={{
          transform: dragY < 0 ? `translateY(${dragY}px)` : undefined,
          opacity: dragOpacity,
          transition: isDragging ? 'none' : 'transform 180ms cubic-bezier(0.32, 0.72, 0, 1), opacity 180ms ease',
        }}
        className={`flex items-center gap-3 px-4 py-3 rounded-2xl border shadow-xl backdrop-blur-md touch-pan-x native-tap ${style.container}`}
      >
        <span className={`material-symbols-outlined text-[20px] shrink-0 ${style.iconColor}`}>
          {style.icon}
        </span>
        <p className="flex-1 min-w-0 text-sm font-medium leading-snug break-words">
          {item.message}
        </p>
        <button
          type="button"
          onClick={() => onDismiss(item.id)}
          aria-label="Dismiss notification"
          className="w-9 h-9 -mr-1.5 rounded-xl flex items-center justify-center text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] hover:bg-[var(--surface-container)] transition-colors shrink-0 cursor-pointer active:scale-90"
        >
          <span className="material-symbols-outlined text-[18px]">close</span>
        </button>
      </div>
    </div>
  );
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmState, setConfirmState] = useState<ConfirmOptions | null>(null);
  const confirmResolverRef = useRef<((value: boolean) => void) | null>(null);
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const dismissToast = useCallback((id: string) => {
    const existingTimer = timersRef.current.get(id);
    if (existingTimer) {
      clearTimeout(existingTimer);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (kind: ToastKind, message: string) => {
      if (kind === 'success') triggerHaptic('success');
      else if (kind === 'error') triggerHaptic('error');

      const id = `ds_toast_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      setToasts((prev) => [...prev.slice(-3), { id, kind, message }]);

      const durationMs = kind === 'error' ? 6000 : 4200;
      const timer = setTimeout(() => {
        dismissToast(id);
      }, durationMs);
      timersRef.current.set(id, timer);
    },
    [dismissToast]
  );

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
      if (confirmResolverRef.current) {
        confirmResolverRef.current(false);
        confirmResolverRef.current = null;
      }
    };
  }, []);

  const toast = useMemo<ToastApi>(
    () => ({
      success: (msg: string) => pushToast('success', msg),
      error: (msg: string) => pushToast('error', msg),
      info: (msg: string) => pushToast('info', msg),
      warning: (msg: string) => pushToast('warning', msg),
    }),
    [pushToast]
  );

  const confirm = useCallback((opts: ConfirmOptions): Promise<boolean> => {
    if (confirmResolverRef.current) {
      confirmResolverRef.current(false);
      confirmResolverRef.current = null;
    }
    return new Promise<boolean>((resolve) => {
      confirmResolverRef.current = resolve;
      setConfirmState(opts);
    });
  }, []);

  const resolveConfirm = useCallback((result: boolean) => {
    const resolver = confirmResolverRef.current;
    confirmResolverRef.current = null;
    setConfirmState(null);
    if (resolver) resolver(result);
  }, []);

  const value = useMemo(() => ({ toast, confirm }), [toast, confirm]);

  return (
    <ToastContext.Provider value={value}>
      {children}

      {/* Toast Stack: top-center below safe-area on mobile, bottom-right on desktop */}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="false"
        className="fixed z-[130] pointer-events-none top-[calc(env(safe-area-inset-top,0px)+0.75rem)] left-3 right-3 md:top-auto md:left-auto md:bottom-6 md:right-6 md:w-[380px] flex flex-col gap-2.5"
      >
        {toasts.map((item) => (
          <SwipeableToast key={item.id} item={item} onDismiss={dismissToast} />
        ))}
      </div>

      {/* Global Accessible Confirm Modal */}
      <ConfirmModal
        isOpen={Boolean(confirmState)}
        title={confirmState?.title || ''}
        message={confirmState?.message || ''}
        confirmLabel={confirmState?.confirmLabel}
        cancelLabel={confirmState?.cancelLabel}
        variant={confirmState?.variant}
        onConfirm={() => resolveConfirm(true)}
        onCancel={() => resolveConfirm(false)}
      />
    </ToastContext.Provider>
  );
}

export function useToast() {
  const { toast } = useContext(ToastContext);
  return { toast };
}

export function useConfirm() {
  const { confirm } = useContext(ToastContext);
  return confirm;
}
