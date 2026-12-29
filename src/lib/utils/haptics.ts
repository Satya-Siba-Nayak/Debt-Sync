export type HapticKind = 'light' | 'medium' | 'success' | 'error';

const HAPTIC_PATTERNS: Record<HapticKind, number | number[]> = {
  light: 8,
  medium: 14,
  success: [10, 40, 12],
  error: [20, 40, 20],
};

/**
 * Triggers a gentle tactile vibration on supported mobile devices while
 * respecting the user's reduced-motion preference.
 */
export function triggerHaptic(kind: HapticKind = 'light'): void {
  if (typeof window === 'undefined') return;
  try {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(HAPTIC_PATTERNS[kind]);
    }
  } catch {
    // Ignore unsupported or blocked vibration calls (e.g. iOS Safari or autoplay rules)
  }
}
