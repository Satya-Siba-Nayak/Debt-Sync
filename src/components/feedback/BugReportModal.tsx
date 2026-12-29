'use client';

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { Modal } from '../ui/Modal';
import { useToast } from '../ui/ToastProvider';
import { createClient } from '@/lib/supabase/client';
import { getCurrentUserFast } from '@/lib/utils/auth-session';
import { getDeviceContext, DeviceContext } from '@/lib/utils/device-info';

export type ReportCategory = 'bug' | 'ui' | 'idea';

interface AttachedMedia {
  file: File;
  id: string;
  previewUrl: string;
  name: string;
  size: number;
  isVideo: boolean;
  isImage: boolean;
}

interface BugReportModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialError?: string | null;
  initialCategory?: ReportCategory;
}

const MAX_TOTAL_BYTES = 25 * 1024 * 1024; // 25MB attachment limit
const MAX_FILE_COUNT = 5;

export function BugReportModal({
  isOpen,
  onClose,
  initialError = null,
  initialCategory = 'bug',
}: BugReportModalProps) {
  if (!isOpen) return null;

  return (
    <BugReportModalContent
      key={`${initialCategory}:${initialError ?? ''}`}
      onClose={onClose}
      initialError={initialError}
      initialCategory={initialCategory}
    />
  );
}

function BugReportModalContent({
  onClose,
  initialError = null,
  initialCategory = 'bug',
}: Omit<BugReportModalProps, 'isOpen'>) {
  const { toast } = useToast();
  const [category, setCategory] = useState<ReportCategory>(initialCategory);
  const [description, setDescription] = useState('');
  const [errorMessage] = useState<string | null>(initialError || null);
  const [currentRoute] = useState(() =>
    typeof window !== 'undefined' ? window.location.pathname + window.location.search : ''
  );
  const [device] = useState<DeviceContext | null>(() =>
    typeof window !== 'undefined' ? getDeviceContext() : null
  );
  const [attachments, setAttachments] = useState<AttachedMedia[]>([]);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState('');
  const [userProfile, setUserProfile] = useState<{ id?: string; email?: string; name?: string } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const supabase = useMemo(() => createClient(), []);

  const totalAttachmentBytes = useMemo(() => {
    return attachments.reduce((sum, a) => sum + a.size, 0);
  }, [attachments]);

  const formatFileSize = (bytes: number): string => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  };

  useEffect(() => {
    let active = true;

    async function loadUser() {
      try {
        const u = await getCurrentUserFast(supabase);
        if (active && u) {
          setUserProfile({
            id: u.id,
            email: u.email,
            name: u.user_metadata?.full_name || u.email?.split('@')[0],
          });
        }
      } catch {}
    }
    loadUser();

    return () => {
      active = false;
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    };
  }, [supabase]);

  useEffect(() => {
    return () => {
      attachments.forEach((a) => {
        if (a.previewUrl.startsWith('blob:')) {
          URL.revokeObjectURL(a.previewUrl);
        }
      });
    };
  }, [attachments]);

  const handleAddFiles = useCallback(
    (files: FileList | File[]) => {
      setError('');
      const fileArray = Array.from(files);

      if (attachments.length + fileArray.length > MAX_FILE_COUNT) {
        setError(`You can attach a maximum of ${MAX_FILE_COUNT} files per report.`);
        return;
      }

      const newAttachments: AttachedMedia[] = [];
      let accumulatedBytes = totalAttachmentBytes;

      for (const file of fileArray) {
        const isImage = file.type.startsWith('image/');
        const isVideo = file.type.startsWith('video/');

        if (!isImage && !isVideo) {
          setError(`"${file.name}" is not a supported image or video file.`);
          continue;
        }

        if (accumulatedBytes + file.size > MAX_TOTAL_BYTES) {
          setError('Total attachments exceed the 25MB attachment limit. Please attach smaller files.');
          break;
        }

        accumulatedBytes += file.size;
        const previewUrl = URL.createObjectURL(file);
        newAttachments.push({
          file,
          id: crypto.randomUUID(),
          previewUrl,
          name: file.name,
          size: file.size,
          isImage,
          isVideo,
        });
      }

      if (newAttachments.length > 0) {
        setAttachments((prev) => [...prev, ...newAttachments]);
      }
    },
    [attachments.length, totalAttachmentBytes]
  );

  const handleRemoveAttachment = (id: string) => {
    setAttachments((prev) => {
      const match = prev.find((a) => a.id === id);
      if (match?.previewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(match.previewUrl);
      }
      return prev.filter((a) => a.id !== id);
    });
  };

  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;

      const pastedFiles: File[] = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (blob) {
            const ext = item.type.split('/')[1] || 'png';
            const filename = `screenshot-${new Date().toISOString().replace(/[:.]/g, '-')}.${ext}`;
            const file = new File([blob], filename, { type: blob.type });
            pastedFiles.push(file);
          }
        }
      }

      if (pastedFiles.length > 0) {
        e.preventDefault();
        handleAddFiles(pastedFiles);
      }
    };

    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [handleAddFiles]);

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingOver(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingOver(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingOver(false);
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      handleAddFiles(e.dataTransfer.files);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!description.trim()) {
      setError('Please add a note describing what happened or your idea.');
      return;
    }

    if (totalAttachmentBytes > MAX_TOTAL_BYTES) {
      setError('Total file size exceeds the 25MB attachment limit. Please remove some attachments.');
      return;
    }

    setLoading(true);
    setError('');

    const payloadData = {
      category,
      description: description.trim(),
      errorMessage: errorMessage?.trim() || null,
      route: currentRoute,
      device: device || undefined,
      userName: userProfile?.name,
      userEmail: userProfile?.email,
      userId: userProfile?.id,
    };

    try {
      const formData = new FormData();
      formData.append('payload_json', JSON.stringify(payloadData));

      attachments.forEach((att, idx) => {
        formData.append(`files[${idx}]`, att.file, att.name);
      });

      const res = await fetch('/api/bug-report', {
        method: 'POST',
        body: formData,
      });

      if (!res.ok) {
        let errMessage =
          'Could not submit report. Please check your connection or email support@satya-nayak.dev.';
        try {
          const data = await res.json();
          if (data?.error) errMessage = data.error;
        } catch {}
        throw new Error(errMessage);
      }

      setSuccess(true);
      toast.success('Feedback received! Thank you for helping improve DebtSync.');
      closeTimerRef.current = setTimeout(() => {
        onClose();
      }, 1800);
    } catch (err: unknown) {
      console.error('Error submitting bug report:', err);
      setError(err instanceof Error ? err.message : 'Could not send feedback. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      title="Report an Issue or Feedback"
      subtitle="Share bugs, UI glitches, or ideas — optional screenshots welcome"
      maxWidth="max-w-xl"
    >
      {success ? (
        <div className="py-8 px-4 text-center space-y-3">
          <div className="w-12 h-12 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 mx-auto flex items-center justify-center">
            <span className="material-symbols-outlined text-[28px]">check_circle</span>
          </div>
          <h3 className="font-heading text-lg font-bold text-[var(--on-surface)]">
            Report Submitted
          </h3>
          <p className="text-sm text-[var(--on-surface-variant)] max-w-sm mx-auto">
            Your feedback and attachments were delivered directly to the DebtSync team. Thank you!
          </p>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-600 dark:text-red-400 text-xs flex items-center gap-2">
              <span className="material-symbols-outlined text-[16px] shrink-0">error</span>
              <span>{error}</span>
            </div>
          )}

          {/* 1. Category Chips */}
          <div className="space-y-1.5">
            <label className="text-xs uppercase tracking-wider text-[var(--on-surface-variant)] font-semibold block">
              Category
            </label>
            <div className="grid grid-cols-3 gap-2">
              {[
                { id: 'bug' as ReportCategory, label: 'Bug / Error', icon: 'pest_control' },
                { id: 'ui' as ReportCategory, label: 'UI Glitch', icon: 'palette' },
                { id: 'idea' as ReportCategory, label: 'Feature Idea', icon: 'lightbulb' },
              ].map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setCategory(c.id)}
                  className={`min-h-[42px] px-2.5 rounded-xl border text-xs font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                    category === c.id
                      ? 'border-[var(--primary)] bg-[var(--primary)]/10 text-[var(--primary)] shadow-xs'
                      : 'border-[var(--outline-variant)]/35 bg-[var(--surface-container)] hover:border-[var(--outline-variant)]/60 text-[var(--on-surface-variant)]'
                  }`}
                >
                  <span className="material-symbols-outlined text-[16px]">{c.icon}</span>
                  <span className="truncate">{c.label}</span>
                </button>
              ))}
            </div>
          </div>

          {/* 2. Captured Error Banner */}
          {errorMessage && (
            <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/25 text-[var(--error)] text-xs flex items-start gap-2">
              <span className="material-symbols-outlined text-[16px] shrink-0 mt-0.5">warning</span>
              <div className="min-w-0 flex-1">
                <span className="font-bold block text-[10px] uppercase text-red-600 dark:text-red-400">
                  Captured Error
                </span>
                <span className="line-clamp-2 font-mono">{errorMessage}</span>
              </div>
            </div>
          )}

          {/* 3. Description Textarea */}
          <div className="space-y-1.5">
            <label
              htmlFor="bug-report-description"
              className="text-xs uppercase tracking-wider text-[var(--on-surface-variant)] font-semibold block"
            >
              What happened? <span className="text-[var(--error)]">*</span>
            </label>
            <textarea
              id="bug-report-description"
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={
                category === 'bug'
                  ? 'Describe what happened or steps to reproduce...'
                  : category === 'ui'
                  ? 'Describe what looked out of place on your screen...'
                  : 'Describe the feature or improvement you would like to see...'
              }
              className="w-full px-3.5 py-2.5 rounded-xl border border-[var(--outline-variant)]/45 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--primary)]/20 transition-all resize-none"
            />
          </div>

          {/* 4. Media & Video Attachments */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs uppercase tracking-wider text-[var(--on-surface-variant)] font-semibold flex items-center gap-1.5">
                <span className="material-symbols-outlined text-[15px]">attach_file</span>
                <span>Screenshots &amp; Clips</span>
              </label>
              <span className="font-mono tabular-nums text-[11px] text-[var(--on-surface-variant)]">
                {attachments.length}/{MAX_FILE_COUNT} &bull; {formatFileSize(totalAttachmentBytes)} / 25MB
              </span>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/*,video/mp4,video/webm,video/quicktime"
              className="hidden"
              onChange={(e) => {
                if (e.target.files) handleAddFiles(e.target.files);
                e.target.value = '';
              }}
            />

            <div
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              className={`p-3.5 rounded-xl border-2 border-dashed transition-all cursor-pointer flex flex-col items-center justify-center gap-1 text-center ${
                isDraggingOver
                  ? 'border-[var(--primary)] bg-[var(--primary)]/10 scale-[1.01]'
                  : 'border-[var(--outline-variant)]/45 hover:border-[var(--primary)]/60 bg-[var(--surface-container)]/40'
              }`}
            >
              <div className="flex items-center gap-2 text-[var(--on-surface-variant)]">
                <span className="material-symbols-outlined text-[20px] text-[var(--primary)]">
                  add_photo_alternate
                </span>
                <span className="text-xs font-semibold text-[var(--on-surface)]">
                  Click to browse, drag &amp; drop, or paste a screenshot
                </span>
              </div>
              <p className="text-[11px] text-[var(--on-surface-variant)]">
                PNG, JPG, WebP, GIF, MP4, or WebM (25MB attachment limit)
              </p>
            </div>

            {attachments.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                {attachments.map((att) => (
                  <div
                    key={att.id}
                    className="relative rounded-xl border border-[var(--outline-variant)]/30 bg-[var(--surface-container-lowest)] p-2 flex items-center gap-2.5 overflow-hidden shadow-xs pr-10"
                  >
                    <div className="w-11 h-11 rounded-lg overflow-hidden bg-black/10 shrink-0 flex items-center justify-center">
                      {att.isImage ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={att.previewUrl} alt={att.name} className="w-full h-full object-cover" />
                      ) : (
                        <div className="w-full h-full bg-slate-900 text-white flex flex-col items-center justify-center">
                          <span className="material-symbols-outlined text-[18px]">videocam</span>
                          <span className="text-[8px] font-bold uppercase">Video</span>
                        </div>
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-[var(--on-surface)] truncate" title={att.name}>
                        {att.name}
                      </p>
                      <p className="font-mono tabular-nums text-[11px] text-[var(--on-surface-variant)]">
                        {formatFileSize(att.size)}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRemoveAttachment(att.id);
                      }}
                      aria-label={`Remove ${att.name}`}
                      className="absolute top-1.5 right-1.5 w-8 h-8 rounded-full bg-black/65 hover:bg-red-600 text-white flex items-center justify-center transition-colors cursor-pointer"
                      title="Remove file"
                    >
                      <span className="material-symbols-outlined text-[16px]">close</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 5. Auto-Captured Environment Context */}
          <div className="rounded-xl bg-[var(--surface-container)]/60 border border-[var(--outline-variant)]/20 overflow-hidden text-xs text-[var(--on-surface-variant)]">
            <button
              type="button"
              onClick={() => setShowDiagnostics(!showDiagnostics)}
              className="w-full p-3 flex items-center justify-between text-left hover:bg-[var(--surface-container-high)]/40 transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-1.5 truncate">
                <span className="material-symbols-outlined text-[16px] shrink-0">
                  {showDiagnostics ? 'expand_less' : 'expand_more'}
                </span>
                <span className="truncate">
                  Page: <span className="font-mono text-[var(--on-surface)]">{currentRoute || '/'}</span>
                </span>
              </div>
              <span className="text-xs text-[var(--primary)] font-semibold shrink-0 ml-2">
                {showDiagnostics ? 'Hide details' : 'View details'}
              </span>
            </button>

            {showDiagnostics && device && (
              <div className="p-3 pt-2 border-t border-[var(--outline-variant)]/20 bg-[var(--surface-container-lowest)]/50 space-y-2 text-[11px]">
                <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
                  <div>
                    <span className="text-[var(--outline)] block">Device &amp; OS</span>
                    <span className="font-semibold text-[var(--on-surface)]">
                      {device.os} ({device.browser})
                    </span>
                  </div>
                  <div>
                    <span className="text-[var(--outline)] block">Display</span>
                    <span className="font-mono tabular-nums font-semibold text-[var(--on-surface)]">
                      {device.screenResolution} ({device.viewportSize})
                    </span>
                  </div>
                  <div>
                    <span className="text-[var(--outline)] block">Network</span>
                    <span className="font-semibold text-[var(--on-surface)]">{device.network}</span>
                  </div>
                  <div>
                    <span className="text-[var(--outline)] block">Theme</span>
                    <span className="font-semibold text-[var(--on-surface)]">
                      {device.theme} {device.isPWA ? '• Installed App' : ''}
                    </span>
                  </div>
                </div>

                {device.recentErrors && device.recentErrors.length > 0 && (
                  <div className="pt-1.5 border-t border-[var(--outline-variant)]/20">
                    <span className="text-[var(--error)] font-bold block mb-1">Recent Client Errors</span>
                    <div className="p-2 rounded-lg bg-red-500/10 border border-red-500/20 text-[var(--error)] max-h-24 overflow-y-auto font-mono text-[10px] space-y-1">
                      {device.recentErrors.map((errStr, idx) => (
                        <div key={idx} className="truncate">{errStr}</div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 6. Footer Actions */}
          <div className="pt-3 border-t border-[var(--outline-variant)]/20 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] px-4 rounded-xl border border-[var(--outline-variant)]/40 text-xs font-semibold text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] hover:bg-[var(--surface-container)] transition-all cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading || !description.trim() || totalAttachmentBytes > MAX_TOTAL_BYTES}
              className="min-h-[44px] px-5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-95 shadow-md active:scale-[0.98] transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <span className={`material-symbols-outlined text-[16px] ${loading ? 'animate-spin' : ''}`}>
                {loading ? 'progress_activity' : 'send'}
              </span>
              <span>
                {loading
                  ? 'Sending...'
                  : attachments.length > 0
                  ? `Send Feedback (${attachments.length})`
                  : 'Send Feedback'}
              </span>
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
