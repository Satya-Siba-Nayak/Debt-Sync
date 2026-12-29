import { NextRequest, NextResponse } from 'next/server';
import { resolveDiscordWebhookFromProcess } from '@/lib/server/discord-webhook';

interface ContactInquiryData {
  fullName?: string;
  email: string;
  phone?: string;
  category: 'support' | 'deletion' | 'rcs_sms' | 'general';
  message: string;
  optInCommunications: boolean;
}

const rateLimitMap = new Map<string, number[]>();
const RATE_LIMIT_WINDOW = 24 * 60 * 60 * 1000;
const MAX_INQUIRIES_PER_WINDOW = 2;

const ALLOWED_EXACT_ORIGINS = new Set([
  'https://debt-sync.satya-nayak.dev',
  'https://debtsync.satya-nayak.dev',
  'https://satya-nayak.dev',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
]);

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

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeDiscordText(input: string, maxLen = 1800): string {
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
    if (timestamps.length >= MAX_INQUIRIES_PER_WINDOW) {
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

    const body: ContactInquiryData = await request.json();
    const { fullName, email, phone, category, message, optInCommunications } = body;

    if (!email?.trim() || !email.includes('@') || email.length > 254 || !message?.trim()) {
      return NextResponse.json(
        { success: false, error: 'Please provide a valid email address and your message.' },
        { status: 400 }
      );
    }

    if (phone?.trim() && !optInCommunications) {
      return NextResponse.json(
        {
          success: false,
          error: 'Please confirm reply consent when providing a phone number, or leave the phone field blank.',
        },
        { status: 400 }
      );
    }

    const webhookUrl = resolveDiscordWebhookFromProcess('contact');
    const resendKey = process.env.RESEND_API_KEY;
    if (!webhookUrl && !resendKey) {
      console.error('[Contact Route] Neither Discord webhook nor Resend API key is configured.');
      return NextResponse.json(
        {
          success: false,
          error: 'Support channel is temporarily unavailable. Please email support@satya-nayak.dev directly.',
        },
        { status: 503 }
      );
    }

    const deviceId = (request.headers.get('x-device-id') || '').slice(0, 128);
    const ip =
      request.headers.get('cf-connecting-ip') ||
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      request.headers.get('x-real-ip') ||
      'anon';
    const cleanEmail = email.toLowerCase().trim();

    const rateKeys = [
      ip !== 'anon' ? `ip:${ip}` : '',
      deviceId ? `dev:${deviceId}` : '',
      `email:${cleanEmail}`,
    ];

    if (isMultiKeyRateLimited(rateKeys)) {
      return NextResponse.json(
        {
          success: false,
          error: 'Daily limit reached: Maximum 2 inquiries per 24 hours from this device. For urgent assistance, please contact support@satya-nayak.dev directly.',
        },
        { status: 429 }
      );
    }

    const categoryLabels: Record<string, string> = {
      support: '🛠️ Technical & Account Support',
      deletion: '🗑️ Account & Data Deletion Request',
      rcs_sms: '🔔 Notifications & Messaging Inquiry',
      general: '💬 General Feedback & Partnerships',
    };
    const categoryLabel = categoryLabels[category] || sanitizeDiscordText(String(category || 'General Inquiry'), 80);

    const safeName = sanitizeDiscordText(fullName?.trim() || 'Website Visitor', 120);
    const safeEmail = sanitizeDiscordText(cleanEmail, 160);
    const safePhoneRaw = phone?.trim() || '';
    const safePhone = safePhoneRaw ? `\`${sanitizeDiscordText(safePhoneRaw, 40)}\`` : '_Not Provided (Email Only)_';
    const safeMessage = sanitizeDiscordText(message.trim(), 1800);

    const fields = [
      {
        name: '👤 Inquirer',
        value: `**${safeName}**\n📧 \`${safeEmail}\``,
        inline: true,
      },
      {
        name: '📱 Phone',
        value: safePhone,
        inline: true,
      },
      {
        name: '🏷️ Category',
        value: categoryLabel,
        inline: false,
      },
      {
        name: '💬 Inquiry Message',
        value: safeMessage,
        inline: false,
      },
      {
        name: '📜 Communication Consent',
        value: optInCommunications
          ? '✅ Consented to replies via SMS, RCS, WhatsApp & Email.'
          : 'ℹ️ Email-only inquiry (phone reply opt-in not selected).',
        inline: false,
      },
    ];

    const embed = {
      title: `📬 Public Contact Inquiry: ${categoryLabel}`,
      color: 0x00A896,
      fields,
      footer: {
        text: `DebtSync Contact • 2/day device limit • ${new Date().toISOString()}`,
      },
      timestamp: new Date().toISOString(),
    };

    let delivered = false;

    if (webhookUrl) {
      try {
        const discordRes = await fetch(webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            embeds: [embed],
            allowed_mentions: { parse: [] },
          }),
        });
        if (discordRes.ok || discordRes.status === 204) {
          delivered = true;
        } else {
          console.warn('[Contact Route] Discord webhook failed:', discordRes.status);
        }
      } catch (discordErr) {
        console.warn('[Contact Route] Discord webhook dispatch warning:', discordErr);
      }
    }

    if (resendKey) {
      try {
        const resendRes = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${resendKey}`,
          },
          body: JSON.stringify({
            from: process.env.EMAIL_FROM || 'DebtSync Support <support@satya-nayak.dev>',
            to: ['support@satya-nayak.dev', 'contact@satya-nayak.dev'],
            subject: `[DebtSync Inquiry] ${categoryLabel} from ${safeName}`,
            html: `
              <div style="font-family: sans-serif; max-width: 600px; padding: 20px; color: #1e293b;">
                <h2 style="color: #00818d;">New Website Inquiry Received</h2>
                <p><strong>Name:</strong> ${escapeHtml(safeName)}</p>
                <p><strong>Email:</strong> ${escapeHtml(safeEmail)}</p>
                <p><strong>Phone:</strong> ${escapeHtml(safePhoneRaw || 'Not Provided')}</p>
                <p><strong>Category:</strong> ${escapeHtml(categoryLabel)}</p>
                <div style="background-color: #f8fafc; padding: 15px; border-radius: 8px; border: 1px solid #e2e8f0; margin-top: 15px;">
                  <p style="margin: 0; white-space: pre-wrap;">${escapeHtml(message.trim())}</p>
                </div>
              </div>
            `,
          }),
        });
        if (resendRes.ok) {
          delivered = true;
        }
      } catch (resendErr) {
        console.warn('[Contact Route] Resend dispatch warning:', resendErr);
      }
    }

    if (!delivered) {
      return NextResponse.json(
        {
          success: false,
          error: 'Support channel is temporarily unavailable. Please email support@satya-nayak.dev directly.',
        },
        { status: 502 }
      );
    }

    return NextResponse.json({
      success: true,
      message: 'Inquiry successfully delivered.',
    });
  } catch (err) {
    console.error('[Contact Route] Submission error:', err);
    return NextResponse.json(
      { success: false, error: 'An error occurred while submitting inquiry.' },
      { status: 500 }
    );
  }
}
