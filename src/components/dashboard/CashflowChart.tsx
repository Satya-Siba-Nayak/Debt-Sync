'use client';

import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  Chart,
  LineController,
  BarController,
  LineElement,
  BarElement,
  PointElement,
  CategoryScale,
  LinearScale,
  Tooltip,
  Legend,
  Filler,
  type ChartConfiguration,
  type ChartDataset,
  type ChartOptions,
  type ChartType,
} from 'chart.js';
import { Debt, Payment } from '@/lib/types/database';
import { formatCurrency } from '@/lib/utils/currency';
import { generateCashflowData, generatePortfolioGrowthData } from '@/lib/utils/chart-data';
import { calculatePortfolioAccrualRates } from '@/lib/utils/interest';

Chart.register(
  LineController,
  BarController,
  LineElement,
  BarElement,
  PointElement,
  CategoryScale,
  LinearScale,
  Tooltip,
  Legend,
  Filler
);

interface CashflowChartProps {
  debts?: Debt[];
  payments?: Payment[];
  currentUserId?: string | null;
  currency?: string;
}

export const CashflowChart = React.memo(function CashflowChart({
  debts = [],
  payments = [],
  currentUserId = '',
  currency = 'inr',
}: CashflowChartProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const chartInstanceRef = useRef<Chart | null>(null);
  const chartTypeRef = useRef<'line' | 'bar' | null>(null);

  const [viewMode, setViewMode] = useState<'growth' | 'cashflow'>('growth');
  const [projDays, setProjDays] = useState<30 | 90 | 365>(30);
  const [cashflowPeriod, setCashflowPeriod] = useState<'1M' | '3M' | '1Y'>('3M');
  const [themeKey, setThemeKey] = useState(0);

  useEffect(() => {
    const handleThemeChange = () => setThemeKey((k) => k + 1);
    window.addEventListener('debtsync:theme_change', handleThemeChange);
    return () => window.removeEventListener('debtsync:theme_change', handleThemeChange);
  }, []);

  const activeDebts = useMemo(
    () => debts.filter((d) => d.status !== 'declined'),
    [debts]
  );

  const accrualRates = useMemo(
    () => calculatePortfolioAccrualRates(activeDebts, payments, currentUserId || undefined),
    [activeDebts, payments, currentUserId]
  );

  const hasLiveAccrual =
    accrualRates.dailyInterestGrowth > 0 || accrualRates.borrowingDailyInterestGrowth > 0;

  // Compute ONLY the active viewMode dataset
  const growthData = useMemo(
    () =>
      viewMode === 'growth'
        ? generatePortfolioGrowthData(activeDebts, payments, currentUserId || '', projDays)
        : null,
    [viewMode, activeDebts, payments, currentUserId, projDays]
  );

  const cashflowData = useMemo(
    () =>
      viewMode === 'cashflow'
        ? generateCashflowData(activeDebts, payments, currentUserId || '', cashflowPeriod)
        : null,
    [viewMode, activeDebts, payments, currentUserId, cashflowPeriod]
  );

  const chartAriaLabel = useMemo(() => {
    if (viewMode === 'growth') {
      return `Portfolio growth and ${projDays}-day projection line chart comparing amounts owed to you and amounts you owe in ${currency.toUpperCase()}`;
    }
    return `Cashflow movement bar chart showing money in and money out over ${cashflowPeriod} in ${currency.toUpperCase()}`;
  }, [viewMode, projDays, cashflowPeriod, currency]);

  useEffect(() => {
    return () => {
      if (chartInstanceRef.current) {
        chartInstanceRef.current.destroy();
        chartInstanceRef.current = null;
        chartTypeRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!canvasRef.current) return;
    const ctx = canvasRef.current.getContext('2d');
    if (!ctx) return;

    const isDark = document.documentElement.classList.contains('dark');
    const gridColor = isDark ? 'rgba(255, 255, 255, 0.07)' : 'rgba(15, 23, 42, 0.06)';
    const textColor = isDark ? '#94a3b8' : '#475569';
    const tooltipBg = isDark ? '#171f29' : '#ffffff';
    const tooltipText = isDark ? '#f1f5f9' : '#0f172a';
    const tooltipBorder = isDark ? '#2c384a' : '#cbd5e1';

    const nextType: 'line' | 'bar' = viewMode === 'growth' ? 'line' : 'bar';
    let labels: string[] = [];
    let datasets: ChartDataset<ChartType, (number | null)[]>[] = [];
    let options: ChartOptions<'line' | 'bar'>;

    if (viewMode === 'growth' && growthData) {
      const gradLent = ctx.createLinearGradient(0, 0, 0, 300);
      gradLent.addColorStop(0, isDark ? 'rgba(52, 211, 153, 0.30)' : 'rgba(5, 150, 105, 0.22)');
      gradLent.addColorStop(1, 'rgba(52, 211, 153, 0.0)');

      const gradOwed = ctx.createLinearGradient(0, 0, 0, 300);
      gradOwed.addColorStop(0, isDark ? 'rgba(248, 113, 113, 0.28)' : 'rgba(220, 38, 38, 0.18)');
      gradOwed.addColorStop(1, 'rgba(248, 113, 113, 0.0)');

      labels = growthData.labels;
      datasets = [
        {
          label: 'Owed to You (Historical)',
          data: growthData.historicalOwedToYou,
          borderColor: isDark ? '#34d399' : '#059669',
          backgroundColor: gradLent,
          fill: true,
          borderWidth: 2.5,
          tension: 0.3,
          pointRadius: 0,
          pointHoverRadius: 5,
          pointHoverBackgroundColor: isDark ? '#34d399' : '#059669',
          spanGaps: false,
        },
        {
          label: 'Owed to You (Projected)',
          data: growthData.projectedOwedToYou,
          borderColor: isDark ? '#34d399' : '#059669',
          borderDash: [6, 4],
          borderWidth: 2,
          fill: false,
          tension: 0.3,
          pointRadius: 0,
          pointHoverRadius: 5,
          spanGaps: false,
        },
        {
          label: 'You Owe (Historical)',
          data: growthData.historicalYouOwe,
          borderColor: isDark ? '#f87171' : '#dc2626',
          backgroundColor: gradOwed,
          fill: true,
          borderWidth: 2.5,
          tension: 0.3,
          pointRadius: 0,
          pointHoverRadius: 5,
          pointHoverBackgroundColor: isDark ? '#f87171' : '#dc2626',
          spanGaps: false,
        },
        {
          label: 'You Owe (Projected)',
          data: growthData.projectedYouOwe,
          borderColor: isDark ? '#f87171' : '#dc2626',
          borderDash: [6, 4],
          borderWidth: 2,
          fill: false,
          tension: 0.3,
          pointRadius: 0,
          pointHoverRadius: 5,
          spanGaps: false,
        },
      ] as ChartDataset<ChartType, (number | null)[]>[];
      options = {
        responsive: true,
        maintainAspectRatio: false,
        interaction: {
          mode: 'index',
          intersect: false,
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: tooltipBg,
            titleColor: tooltipText,
            bodyColor: tooltipText,
            borderColor: tooltipBorder,
            borderWidth: 1,
            padding: 10,
            boxPadding: 4,
            bodyFont: { family: 'JetBrains Mono, monospace', size: 12 },
            titleFont: { family: 'Plus Jakarta Sans, system-ui, sans-serif', weight: 'bold', size: 13 },
            callbacks: {
              label: (context) => {
                const val = context.parsed.y;
                if (val === null || val === undefined) return '';
                const dsLabel = context.dataset.label || '';
                const cleanLabel = dsLabel.replace(' (Historical)', '').replace(' (Projected)', '');
                const isProj = dsLabel.includes('(Projected)');
                return `${cleanLabel}: ${formatCurrency(val, currency, { showDecimals: true })}${isProj ? ' (Proj)' : ''}`;
              },
            },
          },
        },
        scales: {
          x: {
            grid: { color: gridColor },
            ticks: {
              color: textColor,
              font: { family: 'JetBrains Mono, monospace', size: 10 },
              maxRotation: 0,
              autoSkip: true,
              maxTicksLimit: 7,
              autoSkipPadding: 16,
            },
          },
          y: {
            grid: { color: gridColor },
            ticks: {
              color: textColor,
              font: { family: 'JetBrains Mono, monospace', size: 11 },
              callback: (v) => formatCurrency(Number(v), currency),
            },
          },
        },
      };
    } else if (cashflowData) {
      labels = cashflowData.map((d) => d.label);
      datasets = [
        {
          label: 'Money In (Repayments)',
          data: cashflowData.map((d) => d.moneyIn),
          backgroundColor: isDark ? 'rgba(52, 211, 153, 0.85)' : 'rgba(5, 150, 105, 0.85)',
          borderRadius: 6,
          borderSkipped: false,
        },
        {
          label: 'Money Out (Loans)',
          data: cashflowData.map((d) => d.moneyOut),
          backgroundColor: isDark ? 'rgba(45, 212, 191, 0.75)' : 'rgba(15, 118, 110, 0.8)',
          borderRadius: 6,
          borderSkipped: false,
        },
      ] as ChartDataset<ChartType, (number | null)[]>[];
      options = {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: tooltipBg,
            titleColor: tooltipText,
            bodyColor: tooltipText,
            borderColor: tooltipBorder,
            borderWidth: 1,
            padding: 10,
            boxPadding: 4,
            bodyFont: { family: 'JetBrains Mono, monospace', size: 12 },
            titleFont: { family: 'Plus Jakarta Sans, system-ui, sans-serif', weight: 'bold', size: 13 },
            callbacks: {
              label: (context) => {
                const val = context.parsed.y;
                return `${context.dataset.label}: ${formatCurrency(Number(val), currency)}`;
              },
            },
          },
        },
        scales: {
          x: {
            grid: { color: gridColor },
            ticks: {
              color: textColor,
              font: { family: 'JetBrains Mono, monospace', size: 10 },
              maxRotation: 0,
              autoSkip: true,
              maxTicksLimit: 7,
              autoSkipPadding: 16,
            },
          },
          y: {
            grid: { color: gridColor },
            ticks: {
              color: textColor,
              font: { family: 'JetBrains Mono, monospace', size: 11 },
              callback: (v) => formatCurrency(Number(v), currency),
            },
          },
        },
      };
    } else {
      return;
    }

    if (chartInstanceRef.current && chartTypeRef.current === nextType) {
      const existing = chartInstanceRef.current;
      existing.data.labels = labels;
      existing.data.datasets = datasets;
      existing.options = options;
      existing.update('none');
      return;
    }

    if (chartInstanceRef.current) {
      chartInstanceRef.current.destroy();
      chartInstanceRef.current = null;
      chartTypeRef.current = null;
    }

    chartInstanceRef.current = new Chart(ctx, {
      type: nextType,
      data: { labels, datasets },
      options,
    } as ChartConfiguration);
    chartTypeRef.current = nextType;
  }, [viewMode, growthData, cashflowData, currency, themeKey]);

  return (
    <div className="bg-[var(--surface-container-lowest)] rounded-2xl p-4 sm:p-6 md:p-7 border border-[var(--outline-variant)]/30 flex flex-col min-h-[340px] sm:min-h-[380px] shadow-sm">
      {/* Header with Title, Mode Switcher & Timeframe Buttons */}
      <div className="w-full flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4 min-w-0">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="font-heading text-lg md:text-xl font-bold text-[var(--on-surface)]">
              {viewMode === 'growth' ? 'Portfolio Growth & Projection' : 'Cashflow Movement'}
            </h3>
            {viewMode === 'growth' && (growthData?.hasActiveInterest || hasLiveAccrual) && (
              <span className="text-[10px] px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 font-bold uppercase tracking-wider flex items-center gap-1 shrink-0">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                Live Interest
              </span>
            )}
          </div>
          <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
            {viewMode === 'growth'
              ? 'Historical balances with continuous compounding projection'
              : 'Money In (repayments collected) vs Money Out (loans disbursed)'}
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap shrink-0 self-start sm:self-auto">
          {/* Mode Selector */}
          <div className="flex bg-[var(--surface-container)] p-0.5 rounded-xl border border-[var(--outline-variant)]/20 shrink-0">
            <button
              type="button"
              onClick={() => setViewMode('growth')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer min-h-[34px] sm:min-h-[30px] ${
                viewMode === 'growth'
                  ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-xs'
                  : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
              }`}
            >
              Growth
            </button>
            <button
              type="button"
              onClick={() => setViewMode('cashflow')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer min-h-[34px] sm:min-h-[30px] ${
                viewMode === 'cashflow'
                  ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-xs'
                  : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
              }`}
            >
              Cashflow
            </button>
          </div>

          {/* Timeframe Selector */}
          {viewMode === 'growth' ? (
            <div className="flex bg-[var(--surface-container)] p-0.5 rounded-xl border border-[var(--outline-variant)]/20 shrink-0">
              {([30, 90, 365] as const).map((days) => (
                <button
                  key={days}
                  type="button"
                  onClick={() => setProjDays(days)}
                  className={`px-2.5 py-1.5 text-xs font-mono tabular-nums font-bold rounded-lg transition-all cursor-pointer min-h-[34px] sm:min-h-[30px] ${
                    projDays === days
                      ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-xs'
                      : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
                  }`}
                >
                  {days === 365 ? '1Y' : `${days}D`}
                </button>
              ))}
            </div>
          ) : (
            <div className="flex bg-[var(--surface-container)] p-0.5 rounded-xl border border-[var(--outline-variant)]/20 shrink-0">
              {(['1M', '3M', '1Y'] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setCashflowPeriod(p)}
                  className={`px-2.5 py-1.5 text-xs font-mono tabular-nums font-bold rounded-lg transition-all cursor-pointer min-h-[34px] sm:min-h-[30px] ${
                    cashflowPeriod === p
                      ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-xs'
                      : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Chart Canvas Area */}
      <div className="flex-1 relative w-full min-h-[220px] sm:min-h-[250px]">
        <canvas ref={canvasRef} role="img" aria-label={chartAriaLabel} />
      </div>

      {/* Legend Footer */}
      <div className="flex flex-wrap items-center justify-between text-xs text-[var(--on-surface-variant)] mt-3 pt-2.5 border-t border-[var(--outline-variant)]/15 gap-2">
        {viewMode === 'growth' ? (
          <>
            <div className="flex items-center gap-4">
              <div className="flex items-center gap-1.5">
                <span className="w-3 h-1 bg-[var(--secondary)] rounded-full" />
                <span>Owed to You</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="w-3 h-1 bg-[var(--error)] rounded-full" />
                <span>You Owe</span>
              </div>
            </div>
            <div className="flex items-center gap-2 text-[11px] text-[var(--on-surface-variant)]">
              <span className="inline-block w-4 border-b-2 border-dashed border-[var(--outline)]" />
              <span>Dashed = projected compounding</span>
            </div>
          </>
        ) : (
          <div className="flex items-center gap-4 flex-wrap">
            <div className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 bg-[var(--secondary)] rounded-xs" />
              <span>Money In (Repayments received)</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 bg-[var(--primary)] rounded-xs" />
              <span>Money Out (Loans given)</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
});
