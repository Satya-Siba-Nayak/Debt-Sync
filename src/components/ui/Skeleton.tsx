'use client';

import React from 'react';

interface SkeletonProps {
  className?: string;
}

export function Skeleton({ className = '' }: SkeletonProps) {
  return <div className={`skeleton-shimmer rounded-xl ${className}`} />;
}

export function SkeletonBalanceCards() {
  return (
    <section aria-hidden="true">
      {/* Compact Mobile Hero Skeleton (< md) matching BalanceCards.tsx */}
      <div className="md:hidden rounded-2xl p-4 bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/25 shadow-sm space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Skeleton className="h-3.5 w-24" />
            <Skeleton className="h-4 w-20 rounded-full" />
          </div>
          <Skeleton className="h-9 w-9 rounded-xl" />
        </div>
        <Skeleton className="h-9 w-40" />
        <div className="grid grid-cols-2 gap-2 pt-0.5">
          <div className="rounded-xl p-2.5 bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/15 space-y-1.5">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-5 w-20" />
          </div>
          <div className="rounded-xl p-2.5 bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/15 space-y-1.5">
            <Skeleton className="h-3 w-14" />
            <Skeleton className="h-5 w-20" />
          </div>
        </div>
        <div className="pt-2 border-t border-[var(--outline-variant)]/15 flex items-center justify-between">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-3 w-16" />
        </div>
      </div>

      {/* Desktop 4-column Skeleton Grid */}
      <div className="hidden md:grid md:grid-cols-4 gap-5">
        {/* Hero Net Position Card (spans 2 columns on desktop to match BalanceCards) */}
        <div className="md:col-span-2 rounded-2xl p-6 bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/20 shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <Skeleton className="h-4 w-36" />
            <Skeleton className="h-6 w-24 rounded-full" />
          </div>
          <Skeleton className="h-10 w-48" />
          <Skeleton className="h-2 w-full rounded-full" />
          <div className="flex justify-between pt-2">
            <Skeleton className="h-3 w-28" />
            <Skeleton className="h-3 w-28" />
          </div>
        </div>

        {/* Lent & Owed Cards (1 column each on desktop) */}
        {[1, 2].map((i) => (
          <div
            key={i}
            className="md:col-span-1 rounded-2xl p-6 bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/20 shadow-sm space-y-4"
          >
            <div className="flex items-center justify-between">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-8 w-8 rounded-xl" />
            </div>
            <Skeleton className="h-9 w-32" />
            <Skeleton className="h-5 w-28 rounded-md" />
            <Skeleton className="h-3 w-24" />
          </div>
        ))}
      </div>
    </section>
  );
}

export function SkeletonTableRows({ rows = 5 }: { rows?: number }) {
  return (
    <div className="space-y-3 py-2" aria-hidden="true">
      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          className="flex items-center justify-between p-3.5 rounded-xl border border-[var(--outline-variant)]/15 bg-[var(--surface-container-low)]/40 gap-4"
        >
          <div className="flex items-center gap-3">
            <Skeleton className="w-9 h-9 rounded-full shrink-0" />
            <div className="space-y-1.5">
              <Skeleton className="h-4 w-32" />
              <Skeleton className="h-3 w-20" />
            </div>
          </div>
          <div className="flex items-center gap-3">
            <Skeleton className="h-5 w-20 rounded-full" />
            <Skeleton className="h-5 w-16" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function SkeletonDirectoryGrid({ cards = 6 }: { cards?: number }) {
  return (
    <section className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6" aria-hidden="true">
      {Array.from({ length: cards }).map((_, i) => (
        <div
          key={i}
          className="rounded-2xl p-6 bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/20 shadow-sm space-y-4"
        >
          <div className="flex items-start justify-between">
            <div className="flex items-center gap-3">
              <Skeleton className="w-12 h-12 rounded-full shrink-0" />
              <div className="space-y-1.5">
                <Skeleton className="h-4 w-28" />
                <Skeleton className="h-3 w-36" />
              </div>
            </div>
            <Skeleton className="h-5 w-14 rounded-full" />
          </div>
          <div className="pt-3 border-t border-[var(--outline-variant)]/10 flex justify-between items-center">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-6 w-20" />
          </div>
        </div>
      ))}
    </section>
  );
}
