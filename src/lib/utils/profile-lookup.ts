import { createClient } from '../supabase/client';
import { Profile } from '../types/database';
import { isSameEmail, isSamePhone } from './email-normalize';

const SYSTEM_PURGED_USER_ID = '00000000-0000-0000-0000-000000000001';

export interface ConflictResult {
  hasConflict: boolean;
  conflictType?: 'email' | 'phone';
  isGhost?: boolean;
  conflictProfileId?: string;
  conflictEmail?: string;
  message?: string;
}

export interface AddOrInviteContactResult {
  status: 'already_contact' | 'request_sent' | 'placeholder_created';
  profileId?: string;
  message: string;
  inviteUrl?: string;
}

export interface ResolveContactForDebtResult {
  profileId: string;
  isShadow: boolean;
  isNew: boolean;
  displayName: string;
}

export interface ConnectViaInviteTokenResult {
  success: boolean;
  status?: string;
  profile?: { id: string; full_name: string; avatar_url: string | null };
  error?: string;
}

function isMissingMigrationError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return (
    error.code === '42883' ||
    error.code === '42703' ||
    error.code === 'PGRST202' ||
    (typeof error.message === 'string' &&
      (error.message.includes('does not exist') || error.message.includes('Could not find the function')))
  );
}

/**
 * Searches ONLY contacts owned by `userId` and private shadows created by `userId`.
 * Never searches strangers' profiles globally.
 */
export async function searchMyContacts(
  userId: string,
  searchTerm: string,
  limit = 10
): Promise<Profile[]> {
  const clean = searchTerm.trim().toLowerCase();
  if (!userId || !clean || clean.length < 1) return [];

  const supabase = createClient();
  const seen = new Set<string>();
  const results: Profile[] = [];

  const matches = (p: Partial<Profile> | null | undefined, nickname?: string | null): boolean => {
    if (!p || !p.id || p.id === SYSTEM_PURGED_USER_ID || p.id === userId) return false;
    const nameMatch = Boolean(p.full_name && p.full_name.toLowerCase().includes(clean));
    const nickMatch = Boolean(nickname && nickname.toLowerCase().includes(clean));
    const emailMatch = Boolean(p.email && p.email.toLowerCase().includes(clean));
    const phoneDigits = clean.replace(/[^\d]/g, '');
    const pDigits = (p.phone || '').replace(/[^\d]/g, '');
    const phoneMatch =
      Boolean(p.phone && p.phone.toLowerCase().includes(clean)) ||
      Boolean(phoneDigits.length >= 4 && pDigits.includes(phoneDigits));
    return nameMatch || nickMatch || emailMatch || phoneMatch;
  };

  try {
    // Run caller's contacts join and private shadow profiles lookup in parallel
    const [contactRes, shadowRes] = await Promise.all([
      supabase
        .from('contacts')
        .select(`
          nickname,
          profile:profiles!contacts_contact_id_fkey(
            id, full_name, email, phone, avatar_url, is_shadow, is_purged, is_verified, upi_id, created_at
          )
        `)
        .eq('owner_id', userId),
      (async () => {
        try {
          return await supabase
            .from('profiles')
            .select('id, full_name, email, phone, avatar_url, is_shadow, is_purged, is_verified, upi_id, created_at')
            .eq('is_shadow', true)
            .eq('created_by', userId)
            .neq('id', SYSTEM_PURGED_USER_ID)
            .limit(50);
        } catch {
          return null;
        }
      })(),
    ]);

    const contactRows = contactRes?.data;
    if (Array.isArray(contactRows)) {
      for (const row of contactRows) {
        const prof = (row as { nickname?: string | null; profile?: Profile | Profile[] | null }).profile;
        const profile = Array.isArray(prof) ? prof[0] : prof;
        if (profile && !seen.has(profile.id) && matches(profile, row.nickname)) {
          seen.add(profile.id);
          results.push(profile as Profile);
          if (results.length >= limit) return results;
        }
      }
    }

    if (shadowRes) {
      const { data: ownShadows, error: shadowErr } = shadowRes;
      if (!shadowErr && Array.isArray(ownShadows)) {
        for (const s of ownShadows) {
          if (!seen.has(s.id) && matches(s as Profile)) {
            seen.add(s.id);
            results.push(s as Profile);
            if (results.length >= limit) return results;
          }
        }
      } else if (shadowErr && !isMissingMigrationError(shadowErr)) {
        console.warn('Private shadow search notice:', shadowErr.message);
      }
    }
  } catch (err) {
    console.warn('Error searching personal contacts:', err);
  }

  return results;
}

/**
 * Privacy-first contact add or invite flow.
 * Calls `add_or_invite_contact` RPC; never leaks stranger PII or scans profiles globally.
 */
export async function addOrInviteContact(params: {
  fullName: string;
  email?: string;
  phone?: string;
  nickname?: string;
}): Promise<AddOrInviteContactResult> {
  const supabase = createClient();
  const fullName = params.fullName.trim();
  const email = params.email?.trim().toLowerCase() || null;
  const phone = params.phone?.trim() || null;
  const nickname = params.nickname?.trim() || null;

  const { data, error } = await supabase.rpc('add_or_invite_contact', {
    p_full_name: fullName,
    p_email: email,
    p_phone: phone,
    p_nickname: nickname,
  });

  if (!error && data && typeof data === 'object') {
    if (data.success === false) {
      throw new Error(data.error || 'Could not add contact.');
    }
    return {
      status: data.status as AddOrInviteContactResult['status'],
      profileId: data.profile_id || undefined,
      message: data.message || 'Contact saved.',
      inviteUrl: data.invite_url || undefined,
    };
  }

  // Graceful fallback ONLY if migration 032 is not applied yet:
  // Create a local private shadow owned by the current user without scanning strangers' profiles.
  if (isMissingMigrationError(error)) {
    const { data: authData } = await supabase.auth.getUser();
    const uid = authData?.user?.id;
    if (!uid) throw new Error('You must be signed in to add contacts.');

    const existing = await searchMyContacts(uid, email || phone || fullName, 5);
    const match = existing.find(
      (p) =>
        (email && isSameEmail(p.email, email)) ||
        (phone && p.phone && isSamePhone(p.phone, phone))
    );
    if (match) {
      return {
        status: 'already_contact',
        profileId: match.id,
        message: `${match.full_name} is already in your contacts.`,
      };
    }

    const digits = (phone || '').replace(/[^\d]/g, '');
    const shadowEmail =
      email || `phone-${digits}-${crypto.randomUUID().slice(0, 8)}@phone.debtsync.local`;

    const { data: created, error: createErr } = await supabase
      .from('profiles')
      .insert({
        full_name: fullName,
        email: shadowEmail,
        phone,
        is_shadow: true,
      })
      .select('id')
      .single();

    if (createErr || !created?.id) {
      throw new Error(createErr?.message || 'Could not save contact placeholder.');
    }

    await supabase.from('contacts').upsert(
      { owner_id: uid, contact_id: created.id, nickname },
      { onConflict: 'owner_id,contact_id' }
    );

    return {
      status: 'placeholder_created',
      profileId: created.id,
      message: 'Private contact placeholder saved. Invite them to join DebtSync to sync ledgers.',
    };
  }

  throw new Error(error?.message || 'Could not add contact.');
}

/**
 * Resolves a counterparty for a debt or split bill via the `resolve_contact_for_debt` RPC.
 * Never scans strangers' profiles globally.
 */
export async function resolveContactForDebt(params: {
  fullName: string;
  email?: string;
  phone?: string;
}): Promise<ResolveContactForDebtResult> {
  const supabase = createClient();
  const fullName = params.fullName.trim();
  const email = params.email?.trim().toLowerCase() || null;
  const phone = params.phone?.trim() || null;

  const { data, error } = await supabase.rpc('resolve_contact_for_debt', {
    p_full_name: fullName,
    p_email: email,
    p_phone: phone,
  });

  if (!error && data && typeof data === 'object') {
    if (data.success === false || !data.profile_id) {
      throw new Error(data.error || 'Could not resolve counterparty profile.');
    }
    return {
      profileId: data.profile_id,
      isShadow: Boolean(data.is_shadow),
      isNew: Boolean(data.is_new),
      displayName: data.display_name || fullName || 'Participant',
    };
  }

  // Graceful fallback ONLY if migration 032 is not applied yet: check own contacts/shadows only
  if (isMissingMigrationError(error)) {
    const { data: authData } = await supabase.auth.getUser();
    const uid = authData?.user?.id;
    if (!uid) throw new Error('You must be signed in to record transactions.');

    if (email || phone) {
      const ownMatches = await searchMyContacts(uid, email || phone || '', 10);
      const exact = ownMatches.find(
        (p) =>
          (email && isSameEmail(p.email, email)) ||
          (phone && p.phone && isSamePhone(p.phone, phone))
      );
      if (exact) {
        return {
          profileId: exact.id,
          isShadow: Boolean(exact.is_shadow),
          isNew: false,
          displayName: exact.full_name || fullName || 'Contact',
        };
      }
    }

    const digits = (phone || '').replace(/[^\d]/g, '');
    const shadowEmail =
      email ||
      (digits
        ? `phone-${digits}-${crypto.randomUUID().slice(0, 8)}@phone.debtsync.local`
        : `shadow-${crypto.randomUUID().slice(0, 12)}@phone.debtsync.local`);

    const { data: created, error: createErr } = await supabase
      .from('profiles')
      .insert({
        full_name: fullName || (email ? email.split('@')[0] : 'Participant'),
        email: shadowEmail,
        phone,
        is_shadow: true,
      })
      .select('id, full_name')
      .single();

    if (createErr || !created?.id) {
      throw new Error(createErr?.message || 'Could not create contact placeholder.');
    }

    return {
      profileId: created.id,
      isShadow: true,
      isNew: true,
      displayName: created.full_name || fullName || 'Participant',
    };
  }

  throw new Error(error?.message || 'Could not resolve counterparty.');
}

/**
 * Connects with another DebtSync user using their private invite token link.
 */
export async function connectViaInviteToken(token: string): Promise<ConnectViaInviteTokenResult> {
  const cleanToken = token.trim();
  if (!cleanToken || cleanToken.length < 12) {
    return { success: false, error: 'Invalid invite token.' };
  }

  const supabase = createClient();
  const { data, error } = await supabase.rpc('connect_via_invite_token', {
    p_token: cleanToken,
  });

  if (error) {
    if (isMissingMigrationError(error)) {
      return {
        success: false,
        error: 'Invite link connections are being upgraded. Please try again shortly.',
      };
    }
    return { success: false, error: error.message || 'Failed to connect using invite link.' };
  }

  if (!data || data.success === false) {
    return { success: false, error: data?.error || 'Invite link is invalid or expired.' };
  }

  return {
    success: true,
    status: data.status,
    profile: data.profile,
  };
}

/**
 * Finds a profile strictly among the caller's visible scope (via scoped RPC `find_profile_by_identifier`).
 * Never executes a full-table scan on `profiles`.
 */
export async function findProfileByIdentifier(identifier: string): Promise<Profile | null> {
  const clean = identifier.trim();
  if (!clean) return null;

  const supabase = createClient();

  try {
    const { data: rpcData, error: rpcError } = await supabase.rpc('find_profile_by_identifier', {
      search_term: clean,
    });
    if (!rpcError && Array.isArray(rpcData) && rpcData.length > 0) {
      const found = rpcData.find((p: { id?: string }) => p?.id && p.id !== SYSTEM_PURGED_USER_ID);
      if (found) return found as Profile;
    }
    if (rpcError && !isMissingMigrationError(rpcError)) {
      return null;
    }
  } catch {
    return null;
  }

  // Scoped fallback if RPC isn't present: search caller's own contacts only
  try {
    const { data: authData } = await supabase.auth.getUser();
    const uid = authData?.user?.id;
    if (!uid) return null;
    const ownMatches = await searchMyContacts(uid, clean, 10);
    return (
      ownMatches.find(
        (p) =>
          (clean.includes('@') && isSameEmail(p.email, clean)) ||
          (clean.replace(/[^\d]/g, '').length >= 10 && p.phone && isSamePhone(p.phone, clean))
      ) || null
    );
  } catch {
    return null;
  }
}

/**
 * Checks whether an email (or its alias) or phone number is already registered.
 * Strictly RPC-backed — never leaks stranger emails/UUIDs or scans `profiles` on the client.
 */
export async function checkIdentifierConflict(
  email?: string,
  phone?: string,
  currentUserId?: string
): Promise<ConflictResult> {
  const cleanEmail = email?.trim().toLowerCase() || null;
  const cleanPhone = phone?.trim() || null;
  if (!cleanEmail && !cleanPhone) return { hasConflict: false };

  const supabase = createClient();

  try {
    const { data: rpcResult, error: rpcError } = await supabase.rpc('check_identifier_conflict', {
      check_email: cleanEmail,
      check_phone: cleanPhone,
      current_user_id: currentUserId || null,
    });

    if (!rpcError && rpcResult && typeof rpcResult === 'object') {
      return {
        hasConflict: Boolean(rpcResult.has_conflict),
        conflictType: rpcResult.conflict_type || undefined,
        message: rpcResult.message || undefined,
      };
    }
  } catch (err) {
    console.warn('Error checking identifier conflict:', err);
  }

  // Fail closed against leaking data (never perform client-side full-table scan)
  return { hasConflict: false };
}

export interface PhoneCheckResult {
  hasExistingAccount: boolean;
  isGhost: boolean;
  profile?: Profile;
}

/**
 * Privacy-safe phone conflict check backed by `check_identifier_conflict` RPC only.
 * Never performs a full-table scan of strangers' profiles.
 */
export async function checkPhoneRegistrationStatus(
  phone: string,
  email: string
): Promise<PhoneCheckResult> {
  void email;
  const cleanPhone = phone.trim();
  if (!cleanPhone || cleanPhone.replace(/[^\d]/g, '').length < 10) {
    return { hasExistingAccount: false, isGhost: false };
  }

  const conflict = await checkIdentifierConflict(undefined, cleanPhone);
  if (conflict.hasConflict && conflict.conflictType === 'phone') {
    return {
      hasExistingAccount: true,
      isGhost: false,
    };
  }

  return { hasExistingAccount: false, isGhost: false };
}
