'use client';

import React, { useState } from 'react';
import { COUNTRY_CODES, parsePhoneNumber, CountryCode } from '@/lib/constants/country-codes';

interface PhoneInputProps {
  value: string;
  onChange: (value: string) => void;
  defaultCountryCode?: string;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  className?: string;
  id?: string;
  autoComplete?: string;
  ariaDescribedBy?: string;
}

export function PhoneInput({
  value,
  onChange,
  defaultCountryCode = '+91',
  placeholder,
  disabled = false,
  required = false,
  className = '',
  id,
  autoComplete = 'tel-national',
  ariaDescribedBy,
}: PhoneInputProps) {
  const parsed = parsePhoneNumber(value, defaultCountryCode);
  const [pendingDialCode, setPendingDialCode] = useState<{
    forDefault: string;
    code: string;
  } | null>(null);
  const [draftNational, setDraftNational] = useState<{
    baseValue: string;
    text: string;
  } | null>(null);

  const selectedDialCode = value.trim()
    ? parsed.dialCode
    : pendingDialCode && pendingDialCode.forDefault === defaultCountryCode
      ? pendingDialCode.code
      : parsed.dialCode;

  const nationalNumber =
    draftNational && draftNational.baseValue === value
      ? draftNational.text
      : parsed.nationalNumber;

  const currentCountry =
    COUNTRY_CODES.find((c) => c.dialCode === selectedDialCode) || {
      name: 'International',
      code: 'INT',
      dialCode: selectedDialCode,
      flag: '🌐',
    };

  const handleCountryChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const newCode = e.target.value;

    if (nationalNumber.trim().replace(/[^\d]/g, '')) {
      setPendingDialCode(null);
      const nextValue = `${newCode} ${nationalNumber.trim()}`;
      setDraftNational({ baseValue: nextValue, text: nationalNumber });
      onChange(nextValue);
    } else {
      setPendingDialCode({ forDefault: defaultCountryCode, code: newCode });
    }
  };

  const handleNumberChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const inputVal = e.target.value;

    // Auto-detect if user pastes an international number starting with '+'
    if (inputVal.trim().startsWith('+')) {
      const p = parsePhoneNumber(inputVal.trim(), selectedDialCode);

      if (p.nationalNumber.trim().replace(/[^\d]/g, '')) {
        const nextValue = `${p.dialCode} ${p.nationalNumber.trim()}`;
        setPendingDialCode(null);
        setDraftNational({ baseValue: nextValue, text: p.nationalNumber });
        onChange(nextValue);
      } else {
        setPendingDialCode({ forDefault: defaultCountryCode, code: p.dialCode });
        setDraftNational({ baseValue: '', text: '' });
        onChange('');
      }
      return;
    }

    // Keep numbers, spaces, and hyphens
    const sanitized = inputVal.replace(/[^\d\s-]/g, '');
    const rawDigits = sanitized.replace(/[^\d]/g, '');
    if (rawDigits) {
      const nextValue = `${selectedDialCode} ${sanitized.trim()}`;
      setPendingDialCode(null);
      setDraftNational({ baseValue: nextValue, text: sanitized });
      onChange(nextValue);
    } else {
      setPendingDialCode({ forDefault: defaultCountryCode, code: selectedDialCode });
      setDraftNational({ baseValue: '', text: sanitized });
      onChange('');
    }
  };

  return (
    <div
      className={`flex items-stretch rounded-xl border border-[var(--outline-variant)]/50 bg-[var(--surface)] transition-all focus-within:border-[var(--primary)] focus-within:ring-2 focus-within:ring-[var(--primary)]/15 ${
        disabled ? 'opacity-60 cursor-not-allowed' : ''
      } ${className}`}
    >
      {/* Country Code Selector Addon */}
      <div className="relative flex items-center bg-[var(--surface-container-low)] border-r border-[var(--outline-variant)]/30 rounded-l-xl px-2.5 py-2 cursor-pointer hover:bg-[var(--surface-container)] transition-colors">
        <span className="text-base select-none mr-1.5" aria-hidden="true">
          {currentCountry.flag}
        </span>
        <span className="font-mono tabular-nums text-xs font-semibold text-[var(--on-surface)] select-none">
          {selectedDialCode}
        </span>
        <span className="material-symbols-outlined text-[16px] text-[var(--outline)] ml-0.5 select-none pointer-events-none">
          arrow_drop_down
        </span>

        {/* Native Select Overlay with Full List of Countries */}
        <select
          value={selectedDialCode}
          onChange={handleCountryChange}
          disabled={disabled}
          aria-label="Country calling code"
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer text-base md:text-sm"
        >
          {!COUNTRY_CODES.some((c) => c.dialCode === selectedDialCode) && (
            <option value={selectedDialCode}>
              🌐 International ({selectedDialCode})
            </option>
          )}
          {COUNTRY_CODES.map((country: CountryCode) => (
            <option key={`${country.code}-${country.dialCode}`} value={country.dialCode}>
              {country.flag} {country.name} ({country.dialCode})
            </option>
          ))}
        </select>
      </div>

      {/* National Number Input */}
      <input
        id={id}
        type="tel"
        value={nationalNumber}
        onChange={handleNumberChange}
        disabled={disabled}
        required={required}
        autoComplete={autoComplete}
        aria-describedby={ariaDescribedBy}
        placeholder={placeholder || currentCountry.samplePlaceholder || '98765 43210'}
        className="flex-1 min-w-0 px-3.5 py-2.5 min-h-[44px] bg-transparent text-[var(--on-surface)] text-base md:text-sm font-medium outline-none placeholder:text-[var(--outline)]"
      />
    </div>
  );
}
