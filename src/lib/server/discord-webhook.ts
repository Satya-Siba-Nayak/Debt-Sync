type DiscordWebhookPurpose = 'bug' | 'contact';

function pickFirstDefined(env: Record<string, string | undefined>, keys: string[]): string | null {
  for (const key of keys) {
    const value = env[key]?.trim();
    if (value && value.startsWith('https://discord.com/api/webhooks/')) return value;
  }
  return null;
}

/** Resolve Discord webhook strictly from explicit server-only env vars (never NEXT_PUBLIC_ or env scans). */
export function resolveDiscordWebhookUrl(
  env: Record<string, string | undefined>,
  purpose: DiscordWebhookPurpose
): string | null {
  const contactKeys = ['DISCORD_CONTACT_WEBHOOK_URL', 'DISCORD_CONTACT_WEBHOOK_URI'];
  const bugKeys = ['DISCORD_BUG_WEBHOOK_URL', 'DISCORD_BUG_WEBHOOK_URI'];
  const sharedKeys = [
    'DISCORD_WEBHOOK_URL',
    'DISCORD_WEBHOOK_URI',
    'DISCORD_WEBHOOK',
    'WEBHOOK_URL',
  ];

  const order =
    purpose === 'contact'
      ? [...contactKeys, ...sharedKeys]
      : [...bugKeys, ...sharedKeys];

  return pickFirstDefined(env, order);
}

export function resolveDiscordWebhookFromProcess(purpose: DiscordWebhookPurpose): string | null {
  return resolveDiscordWebhookUrl(process.env as Record<string, string | undefined>, purpose);
}
