import { resolveDiscordWebhookUrl } from '../_shared/discord-webhook';

interface Env {
  DISCORD_CONTACT_WEBHOOK_URL?: string;
  DISCORD_CONTACT_WEBHOOK_URI?: string;
  DISCORD_BUG_WEBHOOK_URL?: string;
  DISCORD_BUG_WEBHOOK_URI?: string;
  DISCORD_WEBHOOK_URL?: string;
  DISCORD_WEBHOOK_URI?: string;
  RESEND_API_KEY?: string;
  RESEND_KEY?: string;
  EMAIL_FROM?: string;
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

export const onRequestPost = async (context: { request: Request; env: Env }) => {
  try {
    const origin = context.request.headers.get('origin') || '';
    const referer = context.request.headers.get('referer') || '';
    if (origin && !isAllowedOriginHeader(origin)) {
      return new Response(
        JSON.stringify({ success: false, error: 'Forbidden origin.' }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (!origin && referer && !isAllowedOriginHeader(referer)) {
      return new Response(
        JSON.stringify({ success: false, error: 'Forbidden referer.' }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );
    }

    const body: Record<string, unknown> = await context.request.json().catch(() => ({}));
    const fullName = typeof body.fullName === 'string' ? body.fullName : undefined;
    const email = typeof body.email === 'string' ? body.email : undefined;
    const phone = typeof body.phone === 'string' ? body.phone : undefined;
    const category = typeof body.category === 'string' ? body.category : undefined;
    const message = typeof body.message === 'string' ? body.message : undefined;
    const optInCommunications = body.optInCommunications === true;

    if (!email?.trim() || !email.includes('@') || email.length > 254 || !message?.trim()) {
      return new Response(
        JSON.stringify({ success: false, error: 'Please provide a valid email address and your message.' }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (phone?.trim() && !optInCommunications) {
      return new Response(
        JSON.stringify({
          success: false,
          error: 'Please confirm reply consent when providing a phone number, or leave the phone field blank.',
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      );
    }

    const deviceId = (context.request.headers.get('x-device-id') || '').slice(0, 128);
    const ip =
      context.request.headers.get('cf-connecting-ip') ||
      context.request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      'anon';
    const cleanEmail = email.toLowerCase().trim();

    const cookieHeader = context.request.headers.get('cookie') || '';
    const cookieMatch = cookieHeader.match(/(?:^|;\s*)ds_contact_q=(\d+):(\d+)/);
    const now = Date.now();
    let cookieCount = 0;
    let cookieWindowStart = now;
    if (cookieMatch) {
      const parsedCount = Number(cookieMatch[1]);
      const parsedStart = Number(cookieMatch[2]);
      if (Number.isFinite(parsedCount) && Number.isFinite(parsedStart) && now - parsedStart < RATE_LIMIT_WINDOW) {
        cookieCount = parsedCount;
        cookieWindowStart = parsedStart;
      }
    }

    const webhookUrl = resolveDiscordWebhookUrl(context.env as Record<string, string | undefined>, 'contact');
    const resendKey = context.env.RESEND_API_KEY || context.env.RESEND_KEY;
    if (!webhookUrl && !resendKey) {
      return new Response(
        JSON.stringify({
          success: false,
          error: 'Support channel is temporarily unavailable. Please email support@satya-nayak.dev directly.',
        }),
        { status: 503, headers: { 'Content-Type': 'application/json' } }
      );
    }

    const rateKeys = [
      ip !== 'anon' ? `ip:${ip}` : '',
      deviceId ? `dev:${deviceId}` : '',
      `email:${cleanEmail}`,
    ];

    if (cookieCount >= MAX_INQUIRIES_PER_WINDOW || isMultiKeyRateLimited(rateKeys)) {
      return new Response(
        JSON.stringify({
          success: false,
          error: 'Daily limit reached: Maximum 2 inquiries per 24 hours from this device. For urgent assistance, please contact support@satya-nayak.dev directly.',
        }),
        { status: 429, headers: { 'Content-Type': 'application/json' } }
      );
    }

    const categoryLabels: Record<string, string> = {
      support: '🛠️ Technical & Account Support',
      deletion: '🗑️ Account & Data Deletion Request',
      rcs_sms: '🔔 Notifications & Messaging Inquiry',
      general: '💬 General Feedback & Partnerships',
    };
    const categoryLabel = categoryLabels[category || ''] || sanitizeDiscordText(String(category || 'General Inquiry'), 80);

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
      color: 0x00a896,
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
          console.warn('[Cloudflare Contact Route] Discord webhook failed:', discordRes.status);
        }
      } catch (dErr) {
        console.warn('[Cloudflare Contact Route] Discord fetch error:', dErr);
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
            from: context.env.EMAIL_FROM || 'DebtSync Support <support@satya-nayak.dev>',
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
      } catch (rErr) {
        console.warn('[Cloudflare Contact Route] Resend dispatch warning:', rErr);
      }
    }

    if (!delivered) {
      return new Response(
        JSON.stringify({
          success: false,
          error: 'Support channel is temporarily unavailable. Please email support@satya-nayak.dev directly.',
        }),
        { status: 502, headers: { 'Content-Type': 'application/json' } }
      );
    }

    const nextCookieVal = `${cookieCount + 1}:${cookieWindowStart}`;
    return new Response(
      JSON.stringify({ success: true, message: 'Inquiry successfully delivered.' }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Set-Cookie': `ds_contact_q=${nextCookieVal}; Max-Age=86400; Path=/; HttpOnly; SameSite=Lax; Secure`,
        },
      }
    );
  } catch (err) {
    console.error('[Cloudflare Contact Route] Submission error:', err);
    return new Response(
      JSON.stringify({ success: false, error: 'An error occurred while submitting inquiry.' }),
      { status: 500, headers: { 'Content-Type': 'application/json' } }
    );
  }
};
