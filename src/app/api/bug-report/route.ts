import { NextRequest, NextResponse } from 'next/server';
import { resolveDiscordWebhookFromProcess } from '@/lib/server/discord-webhook';

interface DeviceData {
  os?: string;
  browser?: string;
  isMobile?: boolean;
  isTablet?: boolean;
  screenResolution?: string;
  viewportSize?: string;
  pixelRatio?: string;
  orientation?: string;
  touchSupport?: boolean;
  language?: string;
  timezone?: string;
  localTime?: string;
  network?: string;
  isPWA?: boolean;
  theme?: string;
  memory?: string;
  cores?: string;
  userAgent?: string;
  recentErrors?: string[];
}

interface BugReportData {
  category: 'bug' | 'ui' | 'idea';
  description: string;
  errorMessage?: string | null;
  route?: string;
  device?: DeviceData;
  userName?: string;
  userEmail?: string;
  userId?: string;
}

const rateLimitMap = new Map<string, number[]>();
const RATE_LIMIT_WINDOW = 60 * 60 * 1000;
const MAX_REPORTS_PER_WINDOW = 5;
const MAX_FILES = 5;
const MAX_TOTAL_BYTES = 25 * 1024 * 1024;

const ALLOWED_EXACT_ORIGINS = new Set([
  'https://debt-sync.satya-nayak.dev',
  'https://debtsync.satya-nayak.dev',
  'https://satya-nayak.dev',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
]);

const ALLOWED_MIME_PREFIXES = ['image/', 'video/'];
const ALLOWED_EXACT_MIMES = new Set(['application/pdf']);

function isAllowedOriginHeader(headerVal: string): boolean {
  if (!headerVal) return true;
  try {
    const parsed = new URL(headerVal);
    if (ALLOWED_EXACT_ORIGINS.has(parsed.origin)) return true;
    if (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'debt-sync.pages.dev' || /^[a-z0-9-]+\.debt-sync\.pages\.dev$/.test(parsed.hostname))
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function isAllowedAttachment(file: File): boolean {
  const mime = (file.type || '').toLowerCase();
  return ALLOWED_MIME_PREFIXES.some((p) => mime.startsWith(p)) || ALLOWED_EXACT_MIMES.has(mime);
}

function sanitizeFilename(name: string): string {
  const base = (name || 'attachment').replace(/[/\\]/g, '_').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
  return base || 'attachment';
}

function sanitizeDiscordText(input: string, maxLen = 1500): string {
  const cleaned = input
    .replace(/@everyone/gi, '@\u200beveryone')
    .replace(/@here/gi, '@\u200bhere')
    .replace(/<@&\d+>/g, '@role')
    .trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}...` : cleaned;
}

function isMultiKeyRateLimited(keys: string[]): boolean {
  const now = Date.now();
  const validKeys = Array.from(new Set(keys.filter(Boolean)));

  for (const key of validKeys) {
    const timestamps = (rateLimitMap.get(key) || []).filter((t) => now - t < RATE_LIMIT_WINDOW);
    if (timestamps.length >= MAX_REPORTS_PER_WINDOW) {
      rateLimitMap.set(key, timestamps);
      return true;
    }
  }

  for (const key of validKeys) {
    const timestamps = (rateLimitMap.get(key) || []).filter((t) => now - t < RATE_LIMIT_WINDOW);
    timestamps.push(now);
    rateLimitMap.set(key, timestamps);
  }

  return false;
}

export async function POST(request: NextRequest) {
  try {
    const origin = request.headers.get('origin') || '';
    const referer = request.headers.get('referer') || '';
    if (origin && !isAllowedOriginHeader(origin)) {
      return NextResponse.json({ success: false, error: 'Forbidden origin.' }, { status: 403 });
    }
    if (!origin && referer && !isAllowedOriginHeader(referer)) {
      return NextResponse.json({ success: false, error: 'Forbidden referer.' }, { status: 403 });
    }

    const contentType = request.headers.get('content-type') || '';
    let reportData: BugReportData;
    const uploadedFiles: File[] = [];

    if (contentType.includes('multipart/form-data')) {
      const formData = await request.formData();
      const payloadRaw = formData.get('payload_json');

      if (payloadRaw && typeof payloadRaw === 'string') {
        reportData = JSON.parse(payloadRaw);
      } else {
        const rawCategory = String(formData.get('category') || 'bug');
        const category: BugReportData['category'] =
          rawCategory === 'ui' || rawCategory === 'idea' ? rawCategory : 'bug';
        const description = (formData.get('description') as string) || '';
        const errorMessage = (formData.get('errorMessage') as string) || null;
        const route = (formData.get('route') as string) || '';
        const userName = (formData.get('userName') as string) || '';
        const userEmail = (formData.get('userEmail') as string) || '';
        const userId = (formData.get('userId') as string) || '';
        let device: DeviceData | undefined;
        try {
          const deviceRaw = formData.get('device');
          if (deviceRaw && typeof deviceRaw === 'string') device = JSON.parse(deviceRaw);
        } catch {}

        reportData = { category, description, errorMessage, route, device, userName, userEmail, userId };
      }

      for (const [key, value] of formData.entries()) {
        if (value instanceof File && key.startsWith('files')) {
          uploadedFiles.push(value);
        }
      }
    } else {
      reportData = await request.json();
    }

    if (uploadedFiles.length > MAX_FILES) {
      return NextResponse.json(
        { success: false, error: `Maximum ${MAX_FILES} attachments allowed per report.` },
        { status: 400 }
      );
    }

    for (const file of uploadedFiles) {
      if (!isAllowedAttachment(file)) {
        return NextResponse.json(
          { success: false, error: 'Only image, video, and PDF attachments are allowed.' },
          { status: 400 }
        );
      }
    }

    const totalSize = uploadedFiles.reduce((acc, f) => acc + (f.size || 0), 0);
    if (totalSize > MAX_TOTAL_BYTES) {
      return NextResponse.json(
        { success: false, error: 'Total attachment size exceeds 25 MB limit.' },
        { status: 400 }
      );
    }

    const { category, description, errorMessage, route, device, userName, userEmail, userId } = reportData;

    if (!description?.trim()) {
      return NextResponse.json(
        { success: false, error: 'Please provide a brief description of what happened.' },
        { status: 400 }
      );
    }

    const webhookUrl = resolveDiscordWebhookFromProcess('bug');
    if (!webhookUrl) {
      console.error('[Bug Report] Discord webhook is not configured on the server.');
      return NextResponse.json(
        {
          success: false,
          error: 'Bug reporting is temporarily unavailable. Please email support@satya-nayak.dev with a screenshot.',
        },
        { status: 503 }
      );
    }

    const ip =
      request.headers.get('cf-connecting-ip') ||
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      request.headers.get('x-real-ip') ||
      'anon';
    const rateKeys = [
      ip !== 'anon' ? `ip:${ip}` : '',
      userId ? `uid:${userId.slice(0, 64)}` : '',
      userEmail ? `email:${userEmail.toLowerCase().trim().slice(0, 120)}` : '',
    ];

    if (isMultiKeyRateLimited(rateKeys)) {
      return NextResponse.json(
        { success: false, error: 'You have reached the hourly report limit. Please wait a moment before sending more reports.' },
        { status: 429 }
      );
    }

    let color = 0xED4245;
    let title = '🐛 Bug Report';
    if (category === 'ui') {
      color = 0xE67E22;
      title = '🎨 UI / Visual Glitch';
    } else if (category === 'idea') {
      color = 0x1ABC9C;
      title = '💡 Feature Idea & Feedback';
    }

    const safeUserName = sanitizeDiscordText(userName || '', 100);
    const safeUserEmail = sanitizeDiscordText(userEmail || '', 120);
    const safeRoute = sanitizeDiscordText(route || '', 200);

    const fields: Array<{ name: string; value: string; inline?: boolean }> = [
      {
        name: '👤 Reporter',
        value: safeUserName
          ? `**${safeUserName}**\n${safeUserEmail || 'No email'}`
          : safeUserEmail
          ? `**${safeUserEmail}**`
          : 'Anonymous User',
        inline: true,
      },
      {
        name: '📍 Page Route',
        value: safeRoute ? `\`${safeRoute}\`` : '`Unknown`',
        inline: true,
      },
    ];

    if (device) {
      const typeLabel = device.isTablet ? '📱 Tablet' : device.isMobile ? '📱 Mobile' : '💻 Desktop';
      const specs = [
        `${typeLabel} • ${device.os || 'Unknown OS'} • ${device.browser || 'Unknown Browser'}`,
        `Screen: ${device.screenResolution || 'N/A'} | Viewport: ${device.viewportSize || 'N/A'} (${device.pixelRatio || '1x'})`,
        `Network: ${device.network || 'Online'} | Theme: ${device.theme || 'Dark'}`,
        device.timezone ? `Timezone: ${device.timezone} • ${device.localTime || ''}` : '',
        [device.cores, device.memory].filter(Boolean).join(' • '),
        device.isPWA ? '⚡ Installed PWA Mode' : '',
      ]
        .filter(Boolean)
        .join('\n');

      fields.push({
        name: '🖥️ System & Environment Diagnostics',
        value: sanitizeDiscordText(specs, 1000),
        inline: false,
      });
    }

    if (errorMessage?.trim()) {
      const truncated = sanitizeDiscordText(errorMessage, 950);
      fields.push({
        name: '⚠️ In-Error Banner Message',
        value: `\`\`\`${truncated}\`\`\``,
        inline: false,
      });
    }

    if (device?.recentErrors && device.recentErrors.length > 0) {
      const errorDump = sanitizeDiscordText(device.recentErrors.join('\n'), 950);
      fields.push({
        name: '📜 Recent Runtime JavaScript Errors',
        value: `\`\`\`${errorDump}\`\`\``,
        inline: false,
      });
    }

    const sanitizedFiles = uploadedFiles.map((file, i) => ({
      file,
      safeName: `${i}_${sanitizeFilename(file.name)}`,
    }));

    if (sanitizedFiles.length > 0) {
      const fileSummary = sanitizedFiles
        .map((item, i) => `#${i + 1} **${item.safeName}** (${(item.file.size / (1024 * 1024)).toFixed(2)} MB • ${item.file.type || 'file'})`)
        .join('\n');
      fields.push({
        name: `📎 Attached Media (${sanitizedFiles.length} file${sanitizedFiles.length > 1 ? 's' : ''})`,
        value: fileSummary.slice(0, 1000),
        inline: false,
      });
    }

    const firstImage = sanitizedFiles.find((item) => item.file.type.startsWith('image/'));

    const embed: Record<string, unknown> = {
      title,
      color,
      description: `### User Note\n${sanitizeDiscordText(description, 1800)}`,
      fields,
      footer: {
        text: 'DebtSync Live Telemetry & User Feedback',
      },
      timestamp: new Date().toISOString(),
    };

    if (firstImage) {
      embed.image = { url: `attachment://${firstImage.safeName}` };
    }

    const discordPayload = {
      username: 'DebtSync Telemetry',
      avatar_url: 'https://raw.githubusercontent.com/Satya-Siba-Nayak/Debt-Sync/main/public/icon.svg',
      embeds: [embed],
      allowed_mentions: { parse: [] },
    };

    let discordRes: Response;

    if (sanitizedFiles.length > 0) {
      const discordFormData = new FormData();
      discordFormData.append('payload_json', JSON.stringify(discordPayload));

      for (let i = 0; i < sanitizedFiles.length; i++) {
        const item = sanitizedFiles[i];
        discordFormData.append(`files[${i}]`, item.file, item.safeName);
      }

      discordRes = await fetch(webhookUrl, {
        method: 'POST',
        body: discordFormData,
      });
    } else {
      discordRes = await fetch(webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(discordPayload),
      });
    }

    if (!discordRes.ok && discordRes.status !== 204) {
      console.error('Discord webhook dispatch failed:', discordRes.status);
      return NextResponse.json(
        { success: false, error: 'Failed to deliver bug report.' },
        { status: 502 }
      );
    }

    return NextResponse.json({
      success: true,
      message: 'Bug report sent successfully with attachments.',
    });
  } catch (err) {
    console.error('Bug report API error:', err);
    return NextResponse.json(
      { success: false, error: 'Internal server error while reporting bug.' },
      { status: 500 }
    );
  }
}
