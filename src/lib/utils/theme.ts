export type Theme = 'light' | 'dark' | 'system';

const COOKIE_NAME = 'debtsync_theme_v2';
const STORAGE_KEY = 'debtsync_theme_v2';
const LEGACY_COOKIE = 'debtsync_theme';
const LEGACY_STORAGE = 'debtsync_theme';

function getCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  try {
    const match = document.cookie.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
    return match ? decodeURIComponent(match[1]) : null;
  } catch {
    return null;
  }
}

function setCookie(name: string, value: string, days: number = 365): void {
  if (typeof document === 'undefined') return;
  try {
    const expires = new Date(Date.now() + days * 864e5).toUTCString();
    document.cookie = `${name}=${encodeURIComponent(value)}; expires=${expires}; max-age=${days * 86400}; path=/; SameSite=Lax`;
  } catch {}
}

export function getStoredTheme(): Theme {
  if (typeof window === 'undefined') return 'system';

  // 1. Check debtsync_theme_v2 in localStorage first
  try {
    const theme = localStorage.getItem(STORAGE_KEY) as Theme;
    if (theme === 'light' || theme === 'dark' || theme === 'system') {
      return theme;
    }
  } catch {}

  // 2. Fall back to persistent cookie v2
  try {
    const cookieTheme = getCookie(COOKIE_NAME) as Theme;
    if (cookieTheme === 'light' || cookieTheme === 'dark' || cookieTheme === 'system') {
      return cookieTheme;
    }
  } catch {}

  // 3. Migrate from legacy debtsync_theme if set
  try {
    const legacy = localStorage.getItem(LEGACY_STORAGE) || getCookie(LEGACY_COOKIE);
    if (legacy === 'dark' || legacy === 'light' || legacy === 'system') {
      localStorage.setItem(STORAGE_KEY, legacy);
      setCookie(COOKIE_NAME, legacy);
      return legacy as Theme;
    }
  } catch {}

  // Default is 'system' (device default)
  return 'system';
}

export function applyTheme(theme: Theme) {
  if (typeof window === 'undefined') return;

  // Disconnect temporary hydration observer if active
  const themeWindow = window as Window & {
    __debtsync_theme_observer?: { disconnect: () => void } | null;
  };
  if (themeWindow.__debtsync_theme_observer) {
    try {
      themeWindow.__debtsync_theme_observer.disconnect();
      themeWindow.__debtsync_theme_observer = null;
    } catch {}
  }

  const root = document.documentElement;

  // 1. Persist to localStorage safely
  try {
    localStorage.setItem(STORAGE_KEY, theme);
    localStorage.setItem(LEGACY_STORAGE, theme);
    localStorage.removeItem('theme');
  } catch {}

  // 2. Persist to cookie (for SSR / head script on reload)
  try {
    setCookie(COOKIE_NAME, theme, 365);
    setCookie(LEGACY_COOKIE, theme, 365);
  } catch {}

  // 3. Determine if dark mode should be applied
  let isDark = false;
  if (theme === 'dark') {
    isDark = true;
  } else if (theme === 'system') {
    try {
      isDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    } catch {
      isDark = false;
    }
  } else {
    // 'light'
    isDark = false;
  }

  if (isDark) {
    root.classList.add('dark');
    root.setAttribute('data-theme', 'dark');
    root.style.colorScheme = 'dark';
  } else {
    root.classList.remove('dark');
    root.setAttribute('data-theme', 'light');
    root.style.colorScheme = 'light';
  }

  // 4. Update mobile browser chrome theme-color dynamically
  try {
    const themeColor = isDark ? '#161b22' : '#ffffff';
    const metaTags = document.querySelectorAll('meta[name="theme-color"]');
    if (metaTags.length > 0) {
      metaTags.forEach((tag) => tag.setAttribute('content', themeColor));
    } else {
      const themeMeta = document.createElement('meta');
      themeMeta.setAttribute('name', 'theme-color');
      themeMeta.setAttribute('content', themeColor);
      document.head.appendChild(themeMeta);
    }
  } catch {}

  // 5. Broadcast to all ThemeToggle instances and charts across the UI
  try {
    window.dispatchEvent(
      new CustomEvent('debtsync:theme_change', {
        detail: { theme, isDark },
      })
    );
  } catch {}
}

