// Shared module-level ref counter so stacked modals, sheets, and confirms
// never prematurely unlock page scrolling.
let activeLockCount = 0;
let savedBodyOverflow = '';
let savedDashboardOverflow = '';

export function acquireScrollLock(): void {
  if (typeof document === 'undefined') return;
  if (activeLockCount === 0) {
    savedBodyOverflow = document.body.style.overflow;
    const container = document.getElementById('dashboard-scroll-container');
    savedDashboardOverflow = container ? container.style.overflow : '';
    document.body.style.overflow = 'hidden';
    if (container) {
      container.style.overflow = 'hidden';
    }
  }
  activeLockCount += 1;
}

export function releaseScrollLock(): void {
  if (typeof document === 'undefined') return;
  if (activeLockCount === 0) return;
  activeLockCount = Math.max(0, activeLockCount - 1);
  if (activeLockCount === 0) {
    document.body.style.overflow = savedBodyOverflow;
    const container = document.getElementById('dashboard-scroll-container');
    if (container) {
      container.style.overflow = savedDashboardOverflow;
    }
  }
}
