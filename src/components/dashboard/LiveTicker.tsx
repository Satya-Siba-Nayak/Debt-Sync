'use client';

import React, { useEffect, useMemo, useRef } from 'react';
import { CURRENCY_SYMBOLS, formatCurrency } from '@/lib/utils/currency';

interface LiveTickerProps {
  totalInterestAccrued: number;
  dailyRate?: number;
  currency?: string;
  lendingInterestTotal?: number;
  borrowingInterestTotal?: number;
}

export const LiveTicker = React.memo(function LiveTicker({
  totalInterestAccrued,
  dailyRate = 0,
  currency = 'inr',
  lendingInterestTotal,
  borrowingInterestTotal,
}: LiveTickerProps) {
  const code = (currency || 'inr').toLowerCase();
  const currencySymbol = CURRENCY_SYMBOLS[code] || `${code.toUpperCase()} `;
  const numberLocale = code === 'inr' ? 'en-IN' : code === 'jpy' ? 'ja-JP' : code === 'krw' ? 'ko-KR' : 'en-US';
  const numberFormatter = useMemo(() => new Intl.NumberFormat(numberLocale), [numberLocale]);

  // Financial rule: Sub-cent fractional interest (< 0.01) is strictly 0 in base ledger calculation
  const sanitizedBase = totalInterestAccrued < 0.01 ? 0 : totalInterestAccrued;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const wholeRef = useRef<HTMLSpanElement | null>(null);
  const fracRef = useRef<HTMLSpanElement | null>(null);
  const prevWholeRef = useRef<number | null>(null);
  const isInViewRef = useRef<boolean>(true);
  const animFrameRef = useRef<number | null>(null);
  const initialBaseRef = useRef<number>(sanitizedBase);
  const startTimeRef = useRef<number>(0);

  useEffect(() => {
    const base = totalInterestAccrued < 0.01 ? 0 : totalInterestAccrued;
    initialBaseRef.current = base;
    startTimeRef.current = Date.now();

    const whole = Math.floor(base);
    const frac = (base - whole).toFixed(4).substring(2);

    if (wholeRef.current && prevWholeRef.current !== whole) {
      prevWholeRef.current = whole;
      wholeRef.current.textContent = numberFormatter.format(whole);
    }
    if (fracRef.current) {
      fracRef.current.textContent = frac;
    }
  }, [totalInterestAccrued, numberFormatter]);

  // Continuous micro-accrual ticker that pauses cleanly when off-screen or tab is hidden
  useEffect(() => {
    if (dailyRate <= 0) {
      if (animFrameRef.current) {
        cancelAnimationFrame(animFrameRef.current);
        animFrameRef.current = null;
      }
      return;
    }

    const ratePerMs = dailyRate / 86400000;
    let lastRenderMs = 0;
    let isActive = true;

    const renderFrame = () => {
      const now = Date.now();
      const elapsedMs = now - startTimeRef.current;
      const currentVal = initialBaseRef.current + ratePerMs * elapsedMs;
      const whole = Math.floor(currentVal);
      const frac = (currentVal - whole).toFixed(4).substring(2);

      if (wholeRef.current && prevWholeRef.current !== whole) {
        prevWholeRef.current = whole;
        wholeRef.current.textContent = numberFormatter.format(whole);
      }
      if (fracRef.current) {
        fracRef.current.textContent = frac;
      }
    };

    const stopLoop = () => {
      if (animFrameRef.current) {
        cancelAnimationFrame(animFrameRef.current);
        animFrameRef.current = null;
      }
    };

    const tick = () => {
      if (
        !isActive ||
        !isInViewRef.current ||
        (typeof document !== 'undefined' && document.hidden)
      ) {
        animFrameRef.current = null;
        return;
      }
      const now = Date.now();
      if (now - lastRenderMs >= 50) {
        lastRenderMs = now;
        renderFrame();
      }
      animFrameRef.current = requestAnimationFrame(tick);
    };

    const startOrStop = () => {
      const canRun =
        isActive &&
        isInViewRef.current &&
        (typeof document === 'undefined' || !document.hidden);
      if (canRun) {
        renderFrame();
        if (!animFrameRef.current) {
          animFrameRef.current = requestAnimationFrame(tick);
        }
      } else {
        stopLoop();
      }
    };

    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== 'undefined' && containerRef.current) {
      observer = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (!entry) return;
          isInViewRef.current = entry.isIntersecting;
          startOrStop();
        },
        { threshold: 0 }
      );
      observer.observe(containerRef.current);
    }

    document.addEventListener('visibilitychange', startOrStop);
    startOrStop();

    return () => {
      isActive = false;
      document.removeEventListener('visibilitychange', startOrStop);
      observer?.disconnect();
      stopLoop();
    };
  }, [dailyRate, numberFormatter]);

  const initialWhole = numberFormatter.format(Math.floor(sanitizedBase));
  const initialFrac = (sanitizedBase - Math.floor(sanitizedBase)).toFixed(4).substring(2);
  const monthlyRate = dailyRate * 30.4375;

  return (
    <div
      ref={containerRef}
      className="hero-accent-card rounded-2xl p-6 md:p-7 flex flex-col justify-between items-center relative overflow-hidden shadow-lg h-full min-h-[300px] lg:min-h-[360px]"
    >
      {/* Subtle radial dot texture */}
      <div
        className="absolute inset-0 opacity-10 pointer-events-none"
        style={{
          backgroundImage: 'radial-gradient(circle at center, #9bf0fa 1px, transparent 1px)',
          backgroundSize: '20px 20px',
        }}
      />

      {/* Header */}
      <div className="flex items-center justify-between w-full z-10 gap-2 min-w-0">
        <div className="flex items-center gap-1.5 text-teal-100 min-w-0">
          <span className="material-symbols-outlined text-[18px] shrink-0">timelapse</span>
          <span className="text-xs uppercase tracking-wider font-semibold truncate">
            Interest Engine
          </span>
        </div>

        {dailyRate > 0 ? (
          <span className="text-[10px] px-2.5 py-0.5 rounded-full bg-emerald-400/20 text-emerald-200 border border-emerald-300/30 font-bold uppercase tracking-wider flex items-center gap-1.5 shrink-0">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-300 animate-ping" />
            Live
          </span>
        ) : (
          <span className="text-[10px] px-2.5 py-0.5 rounded-full bg-white/15 text-teal-50 font-semibold shrink-0">
            Static
          </span>
        )}
      </div>

      {/* Main Counter Graphic */}
      <div className="my-8 z-10 flex flex-col items-center text-center">
        <span className="text-xs font-medium text-teal-100/85 mb-2">
          Total Interest Accrued (Earned)
        </span>

        <div className="font-mono tabular-nums text-4xl sm:text-5xl font-bold flex items-baseline tracking-tight text-white">
          <span className="mr-1 text-teal-100/90 text-3xl">{currencySymbol}</span>
          <span ref={wholeRef}>{initialWhole}</span>
          <span className="text-2xl text-teal-100/80">.</span>
          <span ref={fracRef} className="text-2xl text-teal-100/85 font-semibold w-[56px] text-left">
            {initialFrac}
          </span>
        </div>

        {/* Breakdown if both lent & borrowed exist */}
        {(lendingInterestTotal !== undefined || borrowingInterestTotal !== undefined) && (
          <div className="flex items-center justify-center flex-wrap gap-x-4 gap-y-1 mt-3 text-xs text-teal-100/90">
            {lendingInterestTotal !== undefined && (
              <span>
                Earned:{' '}
                <strong className="font-mono tabular-nums text-emerald-200">
                  +{formatCurrency(lendingInterestTotal, code, { showDecimals: true })}
                </strong>
              </span>
            )}
            {borrowingInterestTotal !== undefined && borrowingInterestTotal > 0 && (
              <span>
                Incurred:{' '}
                <strong className="font-mono tabular-nums text-rose-200">
                  -{formatCurrency(borrowingInterestTotal, code, { showDecimals: true })}
                </strong>
              </span>
            )}
          </div>
        )}
      </div>

      {/* Footer / Speed Ticker */}
      <div className="z-10 w-full flex flex-col items-center gap-2.5">
        {dailyRate > 0 ? (
          <div className="w-full bg-black/20 px-4 py-3 rounded-xl border border-white/15 flex flex-col gap-1">
            <div className="flex items-center justify-between w-full text-xs">
              <span className="text-teal-100/85">Accrual rate</span>
              <span className="font-mono tabular-nums font-bold text-emerald-200">
                +{formatCurrency(dailyRate, code, { showDecimals: true })} / day
              </span>
            </div>
            <div className="flex items-center justify-between w-full text-xs text-teal-100/80">
              <span>Monthly run-rate</span>
              <span className="font-mono tabular-nums font-medium">
                +{formatCurrency(monthlyRate, code)}
              </span>
            </div>
          </div>
        ) : (
          <div className="bg-black/20 px-4 py-2.5 rounded-xl border border-white/15 text-center w-full">
            <p className="text-xs text-teal-50/90">
              All active loans are currently interest-free or settled.
            </p>
          </div>
        )}

        <div className="flex items-center gap-1.5 text-[11px] text-teal-100/75">
          <span className="material-symbols-outlined text-[14px]">calculate</span>
          <span>Verified against peer agreement terms</span>
        </div>
      </div>
    </div>
  );
});
