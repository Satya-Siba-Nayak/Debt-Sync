'use client';

import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  Chart,
  LineController,
  LineElement,
  PointElement,
  CategoryScale,
  LinearScale,
  Tooltip,
  Legend,
  Filler,
} from 'chart.js';
import { Debt, Payment } from '@/lib/types/database';
import { formatCurrency } from '@/lib/utils/currency';
import { generatePersonGrowthData } from '@/lib/utils/chart-data';

Chart.register(
  LineController,
  LineElement,
  PointElement,
  CategoryScale,
  LinearScale,
  Tooltip,
  Legend,
  Filler
);

interface PersonAnalyticsChartProps {
  debts: Debt[];
  payments: Payment[];
  currentUserId: string;
  currency?: string;
  personName?: string;
}

export const PersonAnalyticsChart = React.memo(function PersonAnalyticsChart({
  debts,
  payments,
  currentUserId,
  currency = 'inr',
  personName = 'Counterparty',
}: PersonAnalyticsChartProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const chartInstanceRef = useRef<Chart | null>(null);
  const [projDays, setProjDays] = useState<30 | 90 | 365>(30);
  const [themeKey, setThemeKey] = useState(0);

  useEffect(() => {
    const handleThemeChange = () => setThemeKey((k) => k + 1);
    window.addEventListener('debtsync:theme_change', handleThemeChange);
    return () => window.removeEventListener('debtsync:theme_change', handleThemeChange);
  }, []);

  const chartData = useMemo(
    () => generatePersonGrowthData(debts, payments, currentUserId, projDays),
    [debts, payments, currentUserId, projDays]
  );

  const chartAriaLabel = useMemo(
    () =>
      `Ledger balance history, cumulative repayments, and ${projDays}-day compounding projection with ${personName} in ${currency.toUpperCase()}`,
    [projDays, personName, currency]
  );

  useEffect(() => {
    return () => {
      if (chartInstanceRef.current) {
        chartInstanceRef.current.destroy();
        chartInstanceRef.current = null;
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

    const gradBalance = ctx.createLinearGradient(0, 0, 0, 240);
    gradBalance.addColorStop(0, isDark ? 'rgba(45, 212, 191, 0.30)' : 'rgba(15, 118, 110, 0.22)');
    gradBalance.addColorStop(1, 'rgba(45, 212, 191, 0.0)');

    const datasets = [
      {
        label: 'Net Balance (Historical)',
        data: chartData.historicalBalance,
        borderColor: isDark ? '#2dd4bf' : '#0f766e',
        backgroundColor: gradBalance,
        fill: true,
        borderWidth: 2.5,
        tension: 0.3,
        pointRadius: 0,
        pointHoverRadius: 5,
        pointHoverBackgroundColor: isDark ? '#2dd4bf' : '#0f766e',
        spanGaps: false,
      },
      {
        label: 'Net Balance (Projected)',
        data: chartData.projectedBalance,
        borderColor: isDark ? '#2dd4bf' : '#0f766e',
        borderDash: [5, 4],
        borderWidth: 2,
        fill: false,
        tension: 0.3,
        pointRadius: 0,
        pointHoverRadius: 5,
        spanGaps: false,
      },
      {
        label: 'Total Repaid',
        data: chartData.cumulativeRepayments,
        borderColor: isDark ? '#34d399' : '#059669',
        borderWidth: 2,
        fill: false,
        tension: 0.2,
        pointRadius: 0,
        pointHoverRadius: 4,
        spanGaps: true,
      },
    ];

    const options = {
      responsive: true,
      maintainAspectRatio: false,
      interaction: {
        mode: 'index' as const,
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
          titleFont: { family: 'Plus Jakarta Sans, system-ui, sans-serif', weight: 'bold' as const, size: 13 },
          callbacks: {
            label: (context: { parsed: { y: number | null }; dataset: { label?: string } }) => {
              const val = context.parsed.y;
              if (val === null || val === undefined) return '';
              const dsLabel = context.dataset.label || '';
              return `${dsLabel}: ${formatCurrency(val, currency, { showDecimals: true })}`;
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
            maxTicksLimit: 6,
            autoSkipPadding: 16,
          },
        },
        y: {
          grid: { color: gridColor },
          ticks: {
            color: textColor,
            font: { family: 'JetBrains Mono, monospace', size: 11 },
            callback: (v: string | number) => formatCurrency(Number(v), currency),
          },
        },
      },
    };

    if (chartInstanceRef.current) {
      chartInstanceRef.current.data.labels = chartData.labels;
      chartInstanceRef.current.data.datasets = datasets;
      chartInstanceRef.current.options = options;
      chartInstanceRef.current.update('none');
      return;
    }

    chartInstanceRef.current = new Chart(ctx, {
      type: 'line',
      data: {
        labels: chartData.labels,
        datasets,
      },
      options,
    });
  }, [chartData, currency, themeKey]);

  return (
    <div className="bg-[var(--surface-container-lowest)] rounded-2xl p-4 sm:p-6 md:p-7 border border-[var(--outline-variant)]/30 shadow-sm flex flex-col min-h-[320px] sm:min-h-[360px]">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
        <div className="min-w-0">
          <h3 className="font-heading text-lg font-bold text-[var(--on-surface)]">
            Ledger Growth &amp; Trajectory
          </h3>
          <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
            Historical balance and projected compounding trajectory with {personName}
          </p>
        </div>

        <div className="flex bg-[var(--surface-container)] p-0.5 rounded-xl border border-[var(--outline-variant)]/20 self-start sm:self-auto shrink-0">
          {([30, 90, 365] as const).map((days) => (
            <button
              key={days}
              type="button"
              onClick={() => setProjDays(days)}
              className={`px-3 py-1.5 text-xs font-mono tabular-nums font-bold rounded-lg transition-all cursor-pointer min-h-[34px] sm:min-h-[30px] ${
                projDays === days
                  ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-xs'
                  : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
              }`}
            >
              {days === 365 ? '1Y' : `${days}D`}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 relative w-full min-h-[210px] sm:min-h-[240px]">
        <canvas ref={canvasRef} role="img" aria-label={chartAriaLabel} />
      </div>

      <div className="flex flex-wrap items-center justify-between text-xs text-[var(--on-surface-variant)] mt-3 pt-2.5 border-t border-[var(--outline-variant)]/15 gap-2">
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-1.5">
            <span className="w-3 h-1 bg-[var(--primary)] rounded-full" />
            <span>Net Balance</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-3 h-1 bg-[var(--secondary)] rounded-full" />
            <span>Repaid</span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 text-[11px]">
          <span className="inline-block w-4 border-b-2 border-dashed border-[var(--outline)]" />
          <span>Dashed = projected compounding</span>
        </div>
      </div>
    </div>
  );
});
