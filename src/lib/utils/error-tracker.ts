/**
 * Lightweight client-side error buffer for attaching recent JavaScript exceptions to bug reports.
 * Keeps up to 5 recent client errors within the last 10 minutes, scrubbing emails and tokens.
 */

interface TrackedError {
  message: string;
  source?: string;
  lineno?: number;
  colno?: number;
  timestamp: string;
  recordedAtMs: number;
}

const errorBuffer: TrackedError[] = [];
const MAX_ERRORS = 5;
const BUFFER_TTL_MS = 10 * 60 * 1000;

let initialized = false;

function scrubSensitiveData(text: string): string {
  return text
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[email]')
    .replace(/\b(gsh_[a-zA-Z0-9_-]{8,})/gi, '[share-token]')
    .replace(/\b(eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]*)/g, '[jwt]')
    .replace(/(access_token|refresh_token|token|apikey|authorization)=([^&\s]+)/gi, '$1=[redacted]');
}

function safeStringify(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return value.message;
  try {
    const seen = new WeakSet<object>();
    return JSON.stringify(value, (_key, val) => {
      if (typeof val === 'object' && val !== null) {
        if (seen.has(val)) return '[Circular]';
        seen.add(val);
      }
      return val;
    });
  } catch {
    return String(value);
  }
}

function pruneExpired() {
  const cutoff = Date.now() - BUFFER_TTL_MS;
  while (errorBuffer.length > 0 && errorBuffer[0].recordedAtMs < cutoff) {
    errorBuffer.shift();
  }
}

export function initErrorTracker() {
  if (typeof window === 'undefined' || initialized) return;
  initialized = true;

  window.addEventListener('error', (event) => {
    try {
      const raw = event.message || String(event.error?.message || event.error || 'Unknown window error');
      const filename = event.filename ? event.filename.split('/').pop() : undefined;
      addError({
        message: scrubSensitiveData(raw).slice(0, 300),
        source: filename,
        lineno: event.lineno,
        colno: event.colno,
        timestamp: new Date().toLocaleTimeString(),
        recordedAtMs: Date.now(),
      });
    } catch {}
  });

  window.addEventListener('unhandledrejection', (event) => {
    try {
      const raw = safeStringify(event.reason) || 'Unhandled Promise Rejection';
      addError({
        message: `Promise rejection: ${scrubSensitiveData(raw).slice(0, 300)}`,
        timestamp: new Date().toLocaleTimeString(),
        recordedAtMs: Date.now(),
      });
    } catch {}
  });
}

function addError(err: TrackedError) {
  pruneExpired();
  errorBuffer.push(err);
  if (errorBuffer.length > MAX_ERRORS) {
    errorBuffer.shift();
  }
}

export function getRecentErrors(): string[] {
  if (typeof window === 'undefined') return [];
  pruneExpired();
  return errorBuffer.map((e) => {
    const loc = e.source ? ` (${e.source}:${e.lineno || 0})` : '';
    return `[${e.timestamp}] ${e.message}${loc}`;
  });
}

export function clearRecentErrors() {
  errorBuffer.length = 0;
}
