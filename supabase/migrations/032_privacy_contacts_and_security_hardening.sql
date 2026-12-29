-- ═══════════════════════════════════════════════════════════════════════════
-- Migration 032: Privacy-First Contacts, Private Shadow Profiles,
--                Unified Declining-Balance Math & Full Security Hardening
-- ═══════════════════════════════════════════════════════════════════════════
-- Idempotent migration safe on top of 001–031.
-- ═══════════════════════════════════════════════════════════════════════════

-- Ensure prerequisites exist
ALTER TABLE public.debts ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT now();
ALTER TABLE public.debts ALTER COLUMN created_by DROP NOT NULL;
ALTER TABLE public.payments ALTER COLUMN paid_by DROP NOT NULL;

-- Ensure system tombstone profile exists
INSERT INTO public.profiles (
  id, email, full_name, is_shadow, is_isolated, is_purged, isolation_reason
)
VALUES (
  '00000000-0000-0000-0000-000000000001'::UUID,
  'purged-account@debtsync.local',
  'Purged Account',
  true,
  true,
  true,
  'System tombstone profile for deleted/purged accounts'
)
ON CONFLICT (id) DO UPDATE SET
  is_shadow = true,
  is_isolated = true,
  is_purged = true,
  full_name = 'Purged Account';

-- ═══════════════════════════════════════════════════════════════════════════
-- 1. PRIVATE PER-OWNER SHADOW PROFILES & DISCOVERABILITY
-- ═══════════════════════════════════════════════════════════════════════════

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS discoverability TEXT NOT NULL DEFAULT 'exact_match';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'profiles_discoverability_check'
      AND conrelid = 'public.profiles'::regclass
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_discoverability_check
      CHECK (discoverability IN ('exact_match', 'invite_only'));
  END IF;
END $$;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS invite_token TEXT;

ALTER TABLE public.profiles
  ALTER COLUMN invite_token SET DEFAULT replace(gen_random_uuid()::text, '-', '');

UPDATE public.profiles
SET invite_token = replace(gen_random_uuid()::text, '-', '')
WHERE invite_token IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'profiles_invite_token_key'
      AND conrelid = 'public.profiles'::regclass
  ) AND NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND indexname = 'profiles_invite_token_key'
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_invite_token_key UNIQUE (invite_token);
  END IF;
END $$;

-- Backfill created_by on existing shadow profiles (excluding system tombstone)
UPDATE public.profiles p
SET created_by = sub.owner_id
FROM (
  SELECT DISTINCT ON (target_id)
    target_id,
    owner_id
  FROM (
    SELECT c.contact_id AS target_id, c.owner_id, c.created_at, 1 AS prio
    FROM public.contacts c
    WHERE c.owner_id IS NOT NULL AND c.owner_id != c.contact_id
    UNION ALL
    SELECT
      CASE WHEN d.lender_id != d.created_by THEN d.lender_id ELSE d.borrower_id END AS target_id,
      d.created_by AS owner_id,
      d.created_at,
      2 AS prio
    FROM public.debts d
    WHERE d.created_by IS NOT NULL
      AND d.created_by != '00000000-0000-0000-0000-000000000001'::UUID
  ) src
  WHERE target_id IS NOT NULL
    AND target_id != '00000000-0000-0000-0000-000000000001'::UUID
    AND owner_id != target_id
  ORDER BY target_id, prio ASC, created_at ASC
) sub
WHERE p.id = sub.target_id
  AND COALESCE(p.is_shadow, false) = true
  AND p.id != '00000000-0000-0000-0000-000000000001'::UUID
  AND p.created_by IS NULL;

-- Drop global email uniqueness so multiple users can hold separate private shadows
ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_email_key;

CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_real_email_lower
  ON public.profiles (lower(email))
  WHERE COALESCE(is_shadow, false) = false;

CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_shadow_owner_email
  ON public.profiles (created_by, lower(email))
  WHERE COALESCE(is_shadow, false) = true AND created_by IS NOT NULL;

-- ═══════════════════════════════════════════════════════════════════════════
-- 2. CORE HELPER FUNCTIONS (WITH HARDENED search_path)
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.canonicalize_email(input_email TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  clean TEXT;
  parts TEXT[];
  local_part TEXT;
  domain_part TEXT;
BEGIN
  IF input_email IS NULL OR trim(input_email) = '' THEN
    RETURN NULL;
  END IF;

  clean := lower(trim(input_email));
  parts := string_to_array(clean, '@');

  IF array_length(parts, 1) != 2 THEN
    RETURN clean;
  END IF;

  local_part := parts[1];
  domain_part := parts[2];

  IF domain_part = 'googlemail.com' THEN
    domain_part := 'gmail.com';
  END IF;

  local_part := split_part(local_part, '+', 1);

  IF domain_part = 'gmail.com' THEN
    local_part := replace(local_part, '.', '');
  END IF;

  RETURN local_part || '@' || domain_part;
END;
$$;

CREATE OR REPLACE FUNCTION public.normalize_phone(input_phone TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  digits TEXT;
BEGIN
  IF input_phone IS NULL OR trim(input_phone) = '' THEN
    RETURN NULL;
  END IF;

  digits := regexp_replace(input_phone, '\D', '', 'g');

  IF length(digits) = 0 THEN
    RETURN NULL;
  END IF;

  IF length(digits) = 10 THEN
    RETURN '91' || digits;
  END IF;

  IF length(digits) = 11 AND digits LIKE '0%' THEN
    RETURN '91' || substring(digits FROM 2);
  END IF;

  RETURN digits;
END;
$$;

CREATE OR REPLACE FUNCTION public.mask_email_for_public(p_email TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_at_pos INT;
  v_local TEXT;
  v_domain TEXT;
BEGIN
  IF p_email IS NULL OR position('@' IN p_email) = 0 THEN
    RETURN NULL;
  END IF;
  v_at_pos := position('@' IN p_email);
  v_local := substring(p_email FROM 1 FOR v_at_pos - 1);
  v_domain := substring(p_email FROM v_at_pos + 1);
  IF length(v_local) <= 1 THEN
    RETURN COALESCE(left(v_local, 1), '*') || '***@' || v_domain;
  END IF;
  RETURN left(v_local, 1) || '***' || right(v_local, 1) || '@' || v_domain;
END;
$$;

-- Balanced-bracket JSON extractor for [SHARE:{...}] / [SPLIT:{...}] tags inside notes
CREATE OR REPLACE FUNCTION public._extract_json_tag(p_text TEXT, p_prefix TEXT)
RETURNS JSONB
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_start INT;
  v_len INT;
  v_pos INT;
  v_ch TEXT;
  v_depth INT := 0;
  v_in_str BOOLEAN := false;
  v_esc BOOLEAN := false;
  v_json_str TEXT;
BEGIN
  IF p_text IS NULL OR p_prefix IS NULL THEN
    RETURN NULL;
  END IF;

  v_start := position(p_prefix IN p_text);
  IF v_start = 0 THEN
    RETURN NULL;
  END IF;

  v_len := length(p_text);
  FOR v_pos IN v_start..v_len LOOP
    v_ch := substr(p_text, v_pos, 1);
    IF v_esc THEN
      v_esc := false;
      CONTINUE;
    END IF;
    IF v_ch = '\' AND v_in_str THEN
      v_esc := true;
      CONTINUE;
    END IF;
    IF v_ch = '"' THEN
      v_in_str := NOT v_in_str;
      CONTINUE;
    END IF;
    IF NOT v_in_str THEN
      IF v_ch = '[' THEN
        v_depth := v_depth + 1;
      ELSIF v_ch = ']' THEN
        v_depth := v_depth - 1;
        IF v_depth = 0 THEN
          v_json_str := substr(p_text, v_start + length(p_prefix), v_pos - (v_start + length(p_prefix)));
          RETURN v_json_str::JSONB;
        END IF;
      END IF;
    END IF;
  END LOOP;

  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public._extract_json_tag(TEXT, TEXT) FROM PUBLIC, anon, authenticated;

-- Upgrade admin check to include is_super_admin
CREATE OR REPLACE FUNCTION public.is_current_user_admin()
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public, auth, pg_temp
AS $$
  SELECT COALESCE(
    (
      SELECT (COALESCE(is_admin, false) OR COALESCE(is_super_admin, false))
      FROM public.profiles
      WHERE id = auth.uid()
    ),
    false
  );
$$;

GRANT EXECUTE ON FUNCTION public.is_current_user_admin() TO authenticated, service_role;

-- Internal shadow merge helper (never exposed directly to clients)
CREATE OR REPLACE FUNCTION public._merge_shadow_into_user(
  p_shadow_id UUID,
  p_user_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_tombstone_id CONSTANT UUID := '00000000-0000-0000-0000-000000000001'::UUID;
BEGIN
  IF p_shadow_id IS NULL OR p_user_id IS NULL
     OR p_shadow_id = p_user_id
     OR p_shadow_id = v_tombstone_id
  THEN
    RETURN;
  END IF;

  -- Verify target really is a shadow profile
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = p_shadow_id AND COALESCE(is_shadow, false) = true
  ) THEN
    RETURN;
  END IF;

  UPDATE public.debts SET lender_id = p_user_id WHERE lender_id = p_shadow_id;
  UPDATE public.debts SET borrower_id = p_user_id WHERE borrower_id = p_shadow_id;
  UPDATE public.debts SET created_by = p_user_id WHERE created_by = p_shadow_id;

  UPDATE public.payments SET paid_by = p_user_id WHERE paid_by = p_shadow_id;
  UPDATE public.payments SET verified_by = p_user_id WHERE verified_by = p_shadow_id;
  UPDATE public.activity_log SET user_id = p_user_id WHERE user_id = p_shadow_id;

  -- Deduplicate contacts before reassigning
  DELETE FROM public.contacts
  WHERE (owner_id = p_user_id AND contact_id = p_shadow_id)
     OR (owner_id = p_shadow_id AND contact_id = p_user_id);

  DELETE FROM public.contacts c_s
  WHERE c_s.contact_id = p_shadow_id
    AND EXISTS (
      SELECT 1 FROM public.contacts c_u
      WHERE c_u.owner_id = c_s.owner_id
        AND c_u.contact_id = p_user_id
    );

  DELETE FROM public.contacts c_s
  WHERE c_s.owner_id = p_shadow_id
    AND EXISTS (
      SELECT 1 FROM public.contacts c_u
      WHERE c_u.owner_id = p_user_id
        AND c_u.contact_id = c_s.contact_id
    );

  UPDATE public.contacts SET contact_id = p_user_id WHERE contact_id = p_shadow_id;
  UPDATE public.contacts SET owner_id = p_user_id WHERE owner_id = p_shadow_id;

  DELETE FROM public.contact_requests
  WHERE sender_id = p_shadow_id OR receiver_id = p_shadow_id;

  -- Detach any shadows owned by the merged shadow
  UPDATE public.profiles SET created_by = p_user_id WHERE created_by = p_shadow_id;

  DELETE FROM public.profiles WHERE id = p_shadow_id;
END;
$$;

REVOKE ALL ON FUNCTION public._merge_shadow_into_user(UUID, UUID) FROM PUBLIC, anon, authenticated;

-- ═══════════════════════════════════════════════════════════════════════════
-- 3. REWRITE handle_new_user() (NO ON CONFLICT (email)!)
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_notify_email BOOLEAN := false;
  v_raw_notify TEXT;
  v_email TEXT;
  v_shadow RECORD;
  v_tombstone_id CONSTANT UUID := '00000000-0000-0000-0000-000000000001'::UUID;
BEGIN
  v_email := lower(trim(COALESCE(NEW.email, '')));
  v_raw_notify := lower(trim(COALESCE(NEW.raw_user_meta_data ->> 'notify_email', '')));
  IF v_raw_notify IN ('true', 't', '1', 'yes') THEN
    v_notify_email := true;
  ELSE
    v_notify_email := false;
  END IF;

  INSERT INTO public.profiles (
    id, email, full_name, phone, is_shadow, notify_email, claimed_at
  )
  VALUES (
    NEW.id,
    v_email,
    COALESCE(NULLIF(trim(NEW.raw_user_meta_data ->> 'full_name'), ''), split_part(v_email, '@', 1), 'User'),
    NULLIF(trim(NEW.raw_user_meta_data ->> 'phone'), ''),
    false,
    v_notify_email,
    now()
  )
  ON CONFLICT (id) DO UPDATE SET
    email = EXCLUDED.email,
    is_shadow = false,
    claimed_at = COALESCE(public.profiles.claimed_at, now()),
    full_name = COALESCE(NULLIF(trim(EXCLUDED.full_name), ''), public.profiles.full_name),
    phone = COALESCE(EXCLUDED.phone, public.profiles.phone);

  INSERT INTO public.user_settings (user_id)
  VALUES (NEW.id)
  ON CONFLICT (user_id) DO NOTHING;

  -- Merge ALL shadow profiles matching lower(NEW.email)
  IF v_email != '' THEN
    FOR v_shadow IN
      SELECT id
      FROM public.profiles
      WHERE COALESCE(is_shadow, false) = true
        AND id != NEW.id
        AND id != v_tombstone_id
        AND lower(email) = v_email
    LOOP
      PERFORM public._merge_shadow_into_user(v_shadow.id, NEW.id);
    END LOOP;
  END IF;

  RETURN NEW;
END;
$$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 4. SCOPED PROFILE VISIBILITY & PRIVILEGED COLUMN PROTECTION
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.can_view_profile(target_profile_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
  SELECT
    auth.uid() IS NOT NULL
    AND target_profile_id IS NOT NULL
    AND (
      target_profile_id = auth.uid()
      OR target_profile_id = '00000000-0000-0000-0000-000000000001'::UUID
      OR public.is_current_user_admin()
      OR EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = target_profile_id
          AND COALESCE(p.is_shadow, false) = true
          AND p.created_by = auth.uid()
      )
      OR EXISTS (
        SELECT 1 FROM public.contacts c
        WHERE c.owner_id = auth.uid()
          AND c.contact_id = target_profile_id
      )
      OR EXISTS (
        SELECT 1 FROM public.debts d
        WHERE (d.lender_id = auth.uid() AND d.borrower_id = target_profile_id)
           OR (d.borrower_id = auth.uid() AND d.lender_id = target_profile_id)
      )
      OR EXISTS (
        SELECT 1 FROM public.contact_requests cr
        WHERE (cr.sender_id = auth.uid() AND cr.receiver_id = target_profile_id)
           OR (cr.receiver_id = auth.uid() AND cr.sender_id = target_profile_id)
      )
    );
$$;

REVOKE ALL ON FUNCTION public.can_view_profile(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_view_profile(UUID) TO authenticated, service_role;

-- DROP BOTH overly broad SELECT policies and replace with scoped visibility
DROP POLICY IF EXISTS "profiles_select" ON public.profiles;
DROP POLICY IF EXISTS "admin_select_all_profiles" ON public.profiles;
DROP POLICY IF EXISTS "profiles_select_scoped" ON public.profiles;

CREATE POLICY "profiles_select_scoped" ON public.profiles
  FOR SELECT TO authenticated
  USING (public.can_view_profile(id));

-- Update privileged column protection trigger to protect created_by & shadow ownership
CREATE OR REPLACE FUNCTION public.protect_profile_privileged_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_jwt_role TEXT := COALESCE(
    current_setting('request.jwt.claim.role', true),
    (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'),
    ''
  );
  v_is_trusted_admin BOOLEAN := false;
  v_tombstone_id CONSTANT UUID := '00000000-0000-0000-0000-000000000001'::UUID;
BEGIN
  IF v_jwt_role = 'service_role'
     OR current_user IN ('postgres', 'supabase_admin', 'supabase_auth_admin')
  THEN
    IF v_caller_id IS NULL THEN
      RETURN NEW;
    END IF;
  END IF;

  IF v_caller_id IS NOT NULL THEN
    v_is_trusted_admin := public.is_current_user_admin();
  END IF;

  IF v_is_trusted_admin THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.is_admin := false;
    NEW.is_super_admin := false;
    NEW.is_verified := false;
    NEW.is_isolated := false;
    NEW.isolation_reason := NULL;
    NEW.is_purged := false;
    NEW.purged_at := NULL;
    NEW.needs_reverification := false;
    NEW.discoverability := COALESCE(NULLIF(NEW.discoverability, ''), 'exact_match');
    NEW.invite_token := COALESCE(NULLIF(NEW.invite_token, ''), replace(gen_random_uuid()::text, '-', ''));

    IF COALESCE(NEW.is_shadow, false) = true THEN
      NEW.created_by := v_caller_id;
    ELSIF v_caller_id IS NOT NULL AND NEW.id != v_caller_id THEN
      RAISE EXCEPTION 'Unauthorized: Cannot create a non-shadow profile for another user ID.'
        USING ERRCODE = '42501';
    ELSE
      NEW.created_by := NULL;
    END IF;

    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    NEW.is_admin := OLD.is_admin;
    NEW.is_super_admin := OLD.is_super_admin;
    NEW.is_verified := OLD.is_verified;
    NEW.is_isolated := OLD.is_isolated;
    NEW.isolation_reason := OLD.isolation_reason;
    NEW.is_purged := OLD.is_purged;
    NEW.purged_at := OLD.purged_at;
    NEW.needs_reverification := OLD.needs_reverification;
    NEW.created_by := OLD.created_by;

    IF OLD.id = v_tombstone_id THEN
      RAISE EXCEPTION 'Unauthorized: System tombstone profile cannot be modified.'
        USING ERRCODE = '42501';
    END IF;

    IF v_caller_id IS NOT NULL
       AND OLD.id != v_caller_id
       AND NOT (COALESCE(OLD.is_shadow, false) = true AND OLD.created_by = v_caller_id)
    THEN
      RAISE EXCEPTION 'Unauthorized: You can only update your own profile or shadows you created.'
        USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_profile_privileged_columns ON public.profiles;
CREATE TRIGGER trg_protect_profile_privileged_columns
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_profile_privileged_columns();

DROP POLICY IF EXISTS "profiles_insert" ON public.profiles;
CREATE POLICY "profiles_insert" ON public.profiles
  FOR INSERT TO authenticated
  WITH CHECK (
    (
      id = auth.uid()
      AND COALESCE(is_admin, false) = false
      AND COALESCE(is_super_admin, false) = false
    )
    OR (
      COALESCE(is_shadow, false) = true
      AND created_by = auth.uid()
      AND COALESCE(is_admin, false) = false
      AND COALESCE(is_super_admin, false) = false
    )
  );

DROP POLICY IF EXISTS "profiles_update_own" ON public.profiles;
CREATE POLICY "profiles_update_own" ON public.profiles
  FOR UPDATE TO authenticated
  USING (
    id = auth.uid()
    OR (
      COALESCE(is_shadow, false) = true
      AND created_by = auth.uid()
      AND id != '00000000-0000-0000-0000-000000000001'::UUID
    )
    OR public.is_current_user_admin()
  )
  WITH CHECK (
    id = auth.uid()
    OR (
      COALESCE(is_shadow, false) = true
      AND created_by = auth.uid()
      AND id != '00000000-0000-0000-0000-000000000001'::UUID
    )
    OR public.is_current_user_admin()
  );

-- ═══════════════════════════════════════════════════════════════════════════
-- 5. PRIVACY-FIRST CONTACT DISCOVERY RPCs
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.add_or_invite_contact(
  p_full_name TEXT,
  p_email TEXT DEFAULT NULL,
  p_phone TEXT DEFAULT NULL,
  p_nickname TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_name TEXT := trim(COALESCE(p_full_name, ''));
  v_email TEXT := NULLIF(lower(trim(COALESCE(p_email, ''))), '');
  v_canon_email TEXT;
  v_phone TEXT := NULLIF(trim(COALESCE(p_phone, '')), '');
  v_norm_phone TEXT;
  v_nickname TEXT := NULLIF(trim(COALESCE(p_nickname, '')), '');
  v_caller_profile RECORD;
  v_existing_contact RECORD;
  v_target_user RECORD;
  v_existing_req RECORD;
  v_shadow_id UUID;
  v_shadow_email TEXT;
  v_tombstone_id CONSTANT UUID := '00000000-0000-0000-0000-000000000001'::UUID;
BEGIN
  IF v_caller_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  IF v_name = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Please provide a contact name.');
  END IF;

  v_canon_email := public.canonicalize_email(v_email);
  v_norm_phone := public.normalize_phone(v_phone);
  IF v_norm_phone IS NOT NULL AND length(v_norm_phone) < 10 THEN
    v_norm_phone := NULL;
  END IF;

  IF v_email IS NULL AND v_norm_phone IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Please provide a valid email address or phone number.');
  END IF;

  SELECT email, phone, secondary_emails INTO v_caller_profile
  FROM public.profiles WHERE id = v_caller_id;

  -- Prevent adding self
  IF (v_canon_email IS NOT NULL AND (
        public.canonicalize_email(v_caller_profile.email) = v_canon_email
        OR v_canon_email = ANY(SELECT public.canonicalize_email(unnest(COALESCE(v_caller_profile.secondary_emails, '{}'::TEXT[]))))
      ))
     OR (v_norm_phone IS NOT NULL AND v_caller_profile.phone IS NOT NULL AND public.normalize_phone(v_caller_profile.phone) = v_norm_phone)
  THEN
    RETURN jsonb_build_object('success', false, 'error', 'You cannot add yourself as a contact.');
  END IF;

  -- 1. Already in caller's contacts?
  SELECT p.id, p.full_name INTO v_existing_contact
  FROM public.contacts c
  JOIN public.profiles p ON p.id = c.contact_id
  WHERE c.owner_id = v_caller_id
    AND p.id != v_tombstone_id
    AND (
      (v_canon_email IS NOT NULL AND (
        lower(p.email) = v_email
        OR public.canonicalize_email(p.email) = v_canon_email
        OR v_canon_email = ANY(SELECT public.canonicalize_email(unnest(COALESCE(p.secondary_emails, '{}'::TEXT[]))))
      ))
      OR (v_norm_phone IS NOT NULL AND p.phone IS NOT NULL AND public.normalize_phone(p.phone) = v_norm_phone)
    )
  LIMIT 1;

  IF FOUND THEN
    IF v_nickname IS NOT NULL THEN
      UPDATE public.contacts SET nickname = v_nickname
      WHERE owner_id = v_caller_id AND contact_id = v_existing_contact.id;
    END IF;
    RETURN jsonb_build_object(
      'success', true,
      'status', 'already_contact',
      'profile_id', v_existing_contact.id,
      'message', COALESCE(v_existing_contact.full_name, v_name) || ' is already in your contacts.'
    );
  END IF;

  -- 2. Exact match against real discoverable user (never partial, never invite_only)
  SELECT p.id, p.invite_token INTO v_target_user
  FROM public.profiles p
  WHERE COALESCE(p.is_shadow, false) = false
    AND COALESCE(p.is_purged, false) = false
    AND COALESCE(p.is_isolated, false) = false
    AND COALESCE(p.discoverability, 'exact_match') = 'exact_match'
    AND p.id != v_caller_id
    AND p.id != v_tombstone_id
    AND (
      (v_canon_email IS NOT NULL AND (
        lower(p.email) = v_email
        OR public.canonicalize_email(p.email) = v_canon_email
        OR v_canon_email = ANY(SELECT public.canonicalize_email(unnest(COALESCE(p.secondary_emails, '{}'::TEXT[]))))
      ))
      OR (v_norm_phone IS NOT NULL AND p.phone IS NOT NULL AND public.normalize_phone(p.phone) = v_norm_phone)
    )
  LIMIT 1;

  IF FOUND THEN
    -- If target already sent a pending request to caller, auto-accept
    IF EXISTS (
      SELECT 1 FROM public.contact_requests
      WHERE sender_id = v_target_user.id AND receiver_id = v_caller_id AND status = 'pending'
    ) THEN
      UPDATE public.contact_requests
      SET status = 'accepted', responded_at = now()
      WHERE sender_id = v_target_user.id AND receiver_id = v_caller_id;

      INSERT INTO public.contacts (owner_id, contact_id, nickname)
      VALUES (v_caller_id, v_target_user.id, v_nickname)
      ON CONFLICT (owner_id, contact_id) DO UPDATE SET nickname = COALESCE(EXCLUDED.nickname, public.contacts.nickname);

      INSERT INTO public.contacts (owner_id, contact_id)
      VALUES (v_target_user.id, v_caller_id)
      ON CONFLICT (owner_id, contact_id) DO NOTHING;

      RETURN jsonb_build_object(
        'success', true,
        'status', 'already_contact',
        'profile_id', v_target_user.id,
        'message', 'Connection accepted! You are now mutually connected.'
      );
    END IF;

    -- Check existing outgoing request (do not spam declined requests or leak PII)
    SELECT id, status INTO v_existing_req
    FROM public.contact_requests
    WHERE sender_id = v_caller_id AND receiver_id = v_target_user.id;

    IF NOT FOUND THEN
      INSERT INTO public.contact_requests (sender_id, receiver_id, status)
      VALUES (v_caller_id, v_target_user.id, 'pending')
      ON CONFLICT (sender_id, receiver_id) DO NOTHING;
    ELSIF v_existing_req.status = 'accepted' THEN
      INSERT INTO public.contacts (owner_id, contact_id, nickname)
      VALUES (v_caller_id, v_target_user.id, v_nickname)
      ON CONFLICT (owner_id, contact_id) DO NOTHING;
      INSERT INTO public.contacts (owner_id, contact_id)
      VALUES (v_target_user.id, v_caller_id)
      ON CONFLICT (owner_id, contact_id) DO NOTHING;
      RETURN jsonb_build_object(
        'success', true,
        'status', 'already_contact',
        'profile_id', v_target_user.id,
        'message', 'You are already connected with this person.'
      );
    END IF;

    -- Neutral response: never return stranger's profile_id or email
    RETURN jsonb_build_object(
      'success', true,
      'status', 'request_sent',
      'message', 'Connection request sent. Once accepted, they will appear in your contacts.'
    );
  END IF;

  -- 3. No exact match or user is invite_only -> reuse own shadow or create private shadow
  SELECT p.id INTO v_shadow_id
  FROM public.profiles p
  WHERE COALESCE(p.is_shadow, false) = true
    AND p.created_by = v_caller_id
    AND p.id != v_tombstone_id
    AND (
      (v_email IS NOT NULL AND lower(p.email) = v_email)
      OR (v_norm_phone IS NOT NULL AND p.phone IS NOT NULL AND public.normalize_phone(p.phone) = v_norm_phone)
    )
  LIMIT 1;

  IF v_shadow_id IS NULL THEN
    v_shadow_email := COALESCE(
      v_email,
      'phone-' || v_norm_phone || '-' || left(replace(gen_random_uuid()::text, '-', ''), 8) || '@phone.debtsync.local'
    );

    INSERT INTO public.profiles (email, full_name, phone, is_shadow, created_by)
    VALUES (v_shadow_email, v_name, v_phone, true, v_caller_id)
    RETURNING id INTO v_shadow_id;
  END IF;

  INSERT INTO public.contacts (owner_id, contact_id, nickname)
  VALUES (v_caller_id, v_shadow_id, v_nickname)
  ON CONFLICT (owner_id, contact_id) DO UPDATE SET nickname = COALESCE(EXCLUDED.nickname, public.contacts.nickname);

  RETURN jsonb_build_object(
    'success', true,
    'status', 'placeholder_created',
    'profile_id', v_shadow_id,
    'message', 'Private contact placeholder saved. Invite them to join DebtSync to sync ledgers.'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.add_or_invite_contact(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_or_invite_contact(TEXT, TEXT, TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.resolve_contact_for_debt(
  p_full_name TEXT,
  p_email TEXT DEFAULT NULL,
  p_phone TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_name TEXT := trim(COALESCE(p_full_name, ''));
  v_email TEXT := NULLIF(lower(trim(COALESCE(p_email, ''))), '');
  v_canon_email TEXT;
  v_phone TEXT := NULLIF(trim(COALESCE(p_phone, '')), '');
  v_norm_phone TEXT;
  v_found RECORD;
  v_shadow_id UUID;
  v_shadow_email TEXT;
  v_tombstone_id CONSTANT UUID := '00000000-0000-0000-0000-000000000001'::UUID;
BEGIN
  IF v_caller_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  v_canon_email := public.canonicalize_email(v_email);
  v_norm_phone := public.normalize_phone(v_phone);
  IF v_norm_phone IS NOT NULL AND length(v_norm_phone) < 10 THEN
    v_norm_phone := NULL;
  END IF;

  IF v_email IS NULL AND v_norm_phone IS NULL THEN
    IF v_name = '' THEN
      RETURN jsonb_build_object('success', false, 'error', 'Please provide a name, email, or phone number.');
    END IF;
    v_shadow_email := 'shadow-' || left(replace(gen_random_uuid()::text, '-', ''), 12) || '@phone.debtsync.local';
    INSERT INTO public.profiles (email, full_name, is_shadow, created_by)
    VALUES (v_shadow_email, v_name, true, v_caller_id)
    RETURNING id INTO v_shadow_id;

    RETURN jsonb_build_object(
      'success', true,
      'profile_id', v_shadow_id,
      'is_shadow', true,
      'is_new', true,
      'display_name', v_name
    );
  END IF;

  -- 1. Check caller's own contacts first
  SELECT p.id, COALESCE(p.is_shadow, false) AS is_shadow, p.full_name
  INTO v_found
  FROM public.contacts c
  JOIN public.profiles p ON p.id = c.contact_id
  WHERE c.owner_id = v_caller_id
    AND p.id != v_tombstone_id
    AND (
      (v_canon_email IS NOT NULL AND (
        lower(p.email) = v_email
        OR public.canonicalize_email(p.email) = v_canon_email
        OR v_canon_email = ANY(SELECT public.canonicalize_email(unnest(COALESCE(p.secondary_emails, '{}'::TEXT[]))))
      ))
      OR (v_norm_phone IS NOT NULL AND p.phone IS NOT NULL AND public.normalize_phone(p.phone) = v_norm_phone)
    )
  ORDER BY COALESCE(p.is_shadow, false) ASC
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'success', true,
      'profile_id', v_found.id,
      'is_shadow', v_found.is_shadow,
      'is_new', false,
      'display_name', COALESCE(NULLIF(v_found.full_name, ''), NULLIF(v_name, ''), 'Contact')
    );
  END IF;

  -- 2. Check caller's own private shadows
  SELECT p.id, p.full_name INTO v_found
  FROM public.profiles p
  WHERE COALESCE(p.is_shadow, false) = true
    AND p.created_by = v_caller_id
    AND p.id != v_tombstone_id
    AND (
      (v_email IS NOT NULL AND lower(p.email) = v_email)
      OR (v_norm_phone IS NOT NULL AND p.phone IS NOT NULL AND public.normalize_phone(p.phone) = v_norm_phone)
    )
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'success', true,
      'profile_id', v_found.id,
      'is_shadow', true,
      'is_new', false,
      'display_name', COALESCE(NULLIF(v_found.full_name, ''), NULLIF(v_name, ''), 'Contact')
    );
  END IF;

  -- 3. Check exact-match real discoverable users
  SELECT p.id, p.full_name INTO v_found
  FROM public.profiles p
  WHERE COALESCE(p.is_shadow, false) = false
    AND COALESCE(p.is_purged, false) = false
    AND COALESCE(p.is_isolated, false) = false
    AND COALESCE(p.discoverability, 'exact_match') = 'exact_match'
    AND p.id != v_caller_id
    AND p.id != v_tombstone_id
    AND (
      (v_canon_email IS NOT NULL AND (
        lower(p.email) = v_email
        OR public.canonicalize_email(p.email) = v_canon_email
        OR v_canon_email = ANY(SELECT public.canonicalize_email(unnest(COALESCE(p.secondary_emails, '{}'::TEXT[]))))
      ))
      OR (v_norm_phone IS NOT NULL AND p.phone IS NOT NULL AND public.normalize_phone(p.phone) = v_norm_phone)
    )
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'success', true,
      'profile_id', v_found.id,
      'is_shadow', false,
      'is_new', false,
      'display_name', COALESCE(NULLIF(v_found.full_name, ''), NULLIF(v_name, ''), 'Participant')
    );
  END IF;

  -- 4. Create new private shadow owned by caller
  v_shadow_email := COALESCE(
    v_email,
    'phone-' || v_norm_phone || '-' || left(replace(gen_random_uuid()::text, '-', ''), 8) || '@phone.debtsync.local'
  );
  IF v_name = '' THEN
    v_name := COALESCE(split_part(v_email, '@', 1), 'Contact');
  END IF;

  INSERT INTO public.profiles (email, full_name, phone, is_shadow, created_by)
  VALUES (v_shadow_email, v_name, v_phone, true, v_caller_id)
  RETURNING id INTO v_shadow_id;

  RETURN jsonb_build_object(
    'success', true,
    'profile_id', v_shadow_id,
    'is_shadow', true,
    'is_new', true,
    'display_name', v_name
  );
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_contact_for_debt(TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_contact_for_debt(TEXT, TEXT, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.connect_via_invite_token(p_token TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_clean_token TEXT := trim(COALESCE(p_token, ''));
  v_target RECORD;
  v_existing_req RECORD;
  v_tombstone_id CONSTANT UUID := '00000000-0000-0000-0000-000000000001'::UUID;
BEGIN
  IF v_caller_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  IF length(v_clean_token) < 12 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid invite token.');
  END IF;

  SELECT id, full_name, avatar_url INTO v_target
  FROM public.profiles
  WHERE invite_token = v_clean_token
    AND COALESCE(is_shadow, false) = false
    AND COALESCE(is_isolated, false) = false
    AND COALESCE(is_purged, false) = false
    AND id != v_tombstone_id
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invite link is invalid or has been rotated.');
  END IF;

  IF v_target.id = v_caller_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'You cannot connect with yourself using your own invite link.');
  END IF;

  -- Already connected?
  IF EXISTS (
    SELECT 1 FROM public.contacts
    WHERE owner_id = v_caller_id AND contact_id = v_target.id
  ) THEN
    RETURN jsonb_build_object(
      'success', true,
      'status', 'already_contact',
      'profile', jsonb_build_object('id', v_target.id, 'full_name', v_target.full_name, 'avatar_url', v_target.avatar_url)
    );
  END IF;

  -- Reciprocal pending request -> auto-accept
  IF EXISTS (
    SELECT 1 FROM public.contact_requests
    WHERE sender_id = v_target.id AND receiver_id = v_caller_id AND status = 'pending'
  ) THEN
    UPDATE public.contact_requests
    SET status = 'accepted', responded_at = now()
    WHERE sender_id = v_target.id AND receiver_id = v_caller_id;

    INSERT INTO public.contacts (owner_id, contact_id)
    VALUES (v_caller_id, v_target.id), (v_target.id, v_caller_id)
    ON CONFLICT (owner_id, contact_id) DO NOTHING;

    RETURN jsonb_build_object(
      'success', true,
      'status', 'accepted',
      'profile', jsonb_build_object('id', v_target.id, 'full_name', v_target.full_name, 'avatar_url', v_target.avatar_url)
    );
  END IF;

  SELECT id, status INTO v_existing_req
  FROM public.contact_requests
  WHERE sender_id = v_caller_id AND receiver_id = v_target.id;

  IF FOUND THEN
    IF v_existing_req.status = 'accepted' THEN
      INSERT INTO public.contacts (owner_id, contact_id)
      VALUES (v_caller_id, v_target.id), (v_target.id, v_caller_id)
      ON CONFLICT (owner_id, contact_id) DO NOTHING;
      RETURN jsonb_build_object(
        'success', true,
        'status', 'already_contact',
        'profile', jsonb_build_object('id', v_target.id, 'full_name', v_target.full_name, 'avatar_url', v_target.avatar_url)
      );
    ELSIF v_existing_req.status = 'declined' THEN
      RETURN jsonb_build_object('success', false, 'error', 'This user previously declined your connection request.');
    END IF;

    RETURN jsonb_build_object(
      'success', true,
      'status', 'pending',
      'profile', jsonb_build_object('id', v_target.id, 'full_name', v_target.full_name, 'avatar_url', v_target.avatar_url)
    );
  END IF;

  INSERT INTO public.contact_requests (sender_id, receiver_id, status)
  VALUES (v_caller_id, v_target.id, 'pending')
  ON CONFLICT (sender_id, receiver_id) DO NOTHING;

  RETURN jsonb_build_object(
    'success', true,
    'status', 'request_sent',
    'profile', jsonb_build_object('id', v_target.id, 'full_name', v_target.full_name, 'avatar_url', v_target.avatar_url)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.connect_via_invite_token(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.connect_via_invite_token(TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.claim_verified_email_shadows()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_email TEXT;
  v_confirmed_at TIMESTAMPTZ;
  v_shadow RECORD;
  v_merged_count INT := 0;
  v_tombstone_id CONSTANT UUID := '00000000-0000-0000-0000-000000000001'::UUID;
BEGIN
  IF v_caller_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'merged_count', 0, 'error', 'Authentication required.');
  END IF;

  SELECT lower(trim(email)), email_confirmed_at
  INTO v_email, v_confirmed_at
  FROM auth.users
  WHERE id = v_caller_id;

  IF v_email IS NULL OR v_email = '' OR v_confirmed_at IS NULL THEN
    RETURN jsonb_build_object('success', false, 'merged_count', 0, 'error', 'Verified email address required.');
  END IF;

  FOR v_shadow IN
    SELECT id
    FROM public.profiles
    WHERE COALESCE(is_shadow, false) = true
      AND id != v_caller_id
      AND id != v_tombstone_id
      AND lower(email) = v_email
  LOOP
    PERFORM public._merge_shadow_into_user(v_shadow.id, v_caller_id);
    v_merged_count := v_merged_count + 1;
  END LOOP;

  RETURN jsonb_build_object('success', true, 'merged_count', v_merged_count);
END;
$$;

REVOKE ALL ON FUNCTION public.claim_verified_email_shadows() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_verified_email_shadows() TO authenticated;

CREATE OR REPLACE FUNCTION public.regenerate_invite_token()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_new_token TEXT;
BEGIN
  IF v_caller_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  v_new_token := replace(gen_random_uuid()::text, '-', '');

  UPDATE public.profiles
  SET invite_token = v_new_token
  WHERE id = v_caller_id;

  RETURN jsonb_build_object('success', true, 'invite_token', v_new_token);
END;
$$;

REVOKE ALL ON FUNCTION public.regenerate_invite_token() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.regenerate_invite_token() TO authenticated;

-- ═══════════════════════════════════════════════════════════════════════════
-- 6. LOCK DOWN LEAKY RPCs & UNIFIED search_path
-- ═══════════════════════════════════════════════════════════════════════════

-- Scoped find_profile_by_identifier (authenticated only + can_view_profile)
CREATE OR REPLACE FUNCTION public.find_profile_by_identifier(search_term TEXT)
RETURNS TABLE (
  id UUID,
  email TEXT,
  full_name TEXT,
  phone TEXT,
  is_shadow BOOLEAN,
  secondary_emails TEXT[]
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
  SELECT p.id, p.email, p.full_name, p.phone, p.is_shadow, p.secondary_emails
  FROM public.profiles p
  WHERE auth.uid() IS NOT NULL
    AND public.can_view_profile(p.id)
    AND p.id != '00000000-0000-0000-0000-000000000001'::UUID
    AND (
      lower(p.email) = lower(trim(search_term))
      OR public.canonicalize_email(p.email) = public.canonicalize_email(search_term)
      OR (
        lower(trim(search_term)) = ANY(SELECT lower(unnest(COALESCE(p.secondary_emails, '{}'::TEXT[]))))
        OR public.canonicalize_email(search_term) = ANY(SELECT public.canonicalize_email(unnest(COALESCE(p.secondary_emails, '{}'::TEXT[]))))
      )
      OR (
        p.phone IS NOT NULL
        AND length(COALESCE(public.normalize_phone(search_term), '')) >= 10
        AND public.normalize_phone(p.phone) = public.normalize_phone(search_term)
      )
    )
  ORDER BY COALESCE(p.is_shadow, false) ASC, p.created_at ASC
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.find_profile_by_identifier(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.find_profile_by_identifier(TEXT) TO authenticated;

-- check_identifier_conflict: never return email or UUID
CREATE OR REPLACE FUNCTION public.check_identifier_conflict(
  check_email TEXT,
  check_phone TEXT,
  current_user_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_effective_uid UUID := NULL;
  canon_email TEXT;
  norm_phone TEXT;
  v_exists BOOLEAN := false;
BEGIN
  -- Prevent spoofing current_user_id to probe own/others' accounts
  IF current_user_id IS NOT NULL AND auth.uid() = current_user_id THEN
    v_effective_uid := current_user_id;
  END IF;

  canon_email := public.canonicalize_email(check_email);
  norm_phone := public.normalize_phone(check_phone);

  IF canon_email IS NOT NULL AND canon_email != '' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE COALESCE(p.is_shadow, false) = false
        AND (v_effective_uid IS NULL OR p.id != v_effective_uid)
        AND (
          public.canonicalize_email(p.email) = canon_email
          OR canon_email = ANY(SELECT public.canonicalize_email(unnest(COALESCE(p.secondary_emails, '{}'::TEXT[]))))
        )
    ) INTO v_exists;

    IF v_exists THEN
      RETURN jsonb_build_object(
        'has_conflict', true,
        'conflict_type', 'email',
        'message', 'An account already exists with this email address or its alias.'
      );
    END IF;
  END IF;

  IF norm_phone IS NOT NULL AND length(norm_phone) >= 10 THEN
    SELECT EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE COALESCE(p.is_shadow, false) = false
        AND (v_effective_uid IS NULL OR p.id != v_effective_uid)
        AND p.phone IS NOT NULL
        AND public.normalize_phone(p.phone) = norm_phone
    ) INTO v_exists;

    IF v_exists THEN
      RETURN jsonb_build_object(
        'has_conflict', true,
        'conflict_type', 'phone',
        'message', 'This phone number is already registered to another account.'
      );
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'has_conflict', false,
    'conflict_type', NULL,
    'message', NULL
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.check_identifier_conflict(TEXT, TEXT, UUID) TO anon, authenticated, service_role;

-- resolve_login_identifier: exact full email/secondary OR exact normalized phone (>=10 digits), real accounts only
CREATE OR REPLACE FUNCTION public.resolve_login_identifier(p_identifier TEXT)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_cleaned TEXT;
  v_norm_phone TEXT;
  v_primary_email TEXT;
BEGIN
  IF p_identifier IS NULL OR trim(p_identifier) = '' THEN
    RETURN NULL;
  END IF;

  v_cleaned := lower(trim(p_identifier));

  IF position('@' IN v_cleaned) > 0 THEN
    SELECT p.email INTO v_primary_email
    FROM public.profiles p
    WHERE COALESCE(p.is_shadow, false) = false
      AND lower(p.email) = v_cleaned
    LIMIT 1;

    IF v_primary_email IS NOT NULL THEN
      RETURN v_primary_email;
    END IF;

    SELECT p.email INTO v_primary_email
    FROM public.profiles p
    WHERE COALESCE(p.is_shadow, false) = false
      AND v_cleaned = ANY(SELECT lower(unnest(COALESCE(p.secondary_emails, '{}'::TEXT[]))))
    LIMIT 1;

    IF v_primary_email IS NOT NULL THEN
      RETURN v_primary_email;
    END IF;

    RETURN v_cleaned;
  END IF;

  v_norm_phone := public.normalize_phone(v_cleaned);
  IF v_norm_phone IS NOT NULL AND length(v_norm_phone) >= 10 THEN
    SELECT p.email INTO v_primary_email
    FROM public.profiles p
    WHERE COALESCE(p.is_shadow, false) = false
      AND p.phone IS NOT NULL
      AND public.normalize_phone(p.phone) = v_norm_phone
    LIMIT 1;

    IF v_primary_email IS NOT NULL THEN
      RETURN v_primary_email;
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

GRANT EXECUTE ON FUNCTION public.resolve_login_identifier(TEXT) TO anon, authenticated;

-- check_account_status_for_login: mask primary_email for secondary match, never leak shadow details
CREATE OR REPLACE FUNCTION public.check_account_status_for_login(p_identifier TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_cleaned TEXT;
  v_canon TEXT;
  v_primary_email TEXT;
  v_is_shadow BOOLEAN;
BEGIN
  IF p_identifier IS NULL OR trim(p_identifier) = '' OR position('@' IN p_identifier) = 0 THEN
    RETURN jsonb_build_object('status', 'invalid', 'message', 'Please enter a valid email address.');
  END IF;

  v_cleaned := lower(trim(p_identifier));
  v_canon := COALESCE(public.canonicalize_email(v_cleaned), v_cleaned);

  SELECT email, COALESCE(is_shadow, false)
  INTO v_primary_email, v_is_shadow
  FROM public.profiles
  WHERE COALESCE(is_shadow, false) = false
    AND (lower(email) = v_cleaned OR public.canonicalize_email(email) = v_canon)
  LIMIT 1;

  IF v_primary_email IS NOT NULL THEN
    RETURN jsonb_build_object(
      'status', 'primary',
      'primary_email', v_primary_email
    );
  END IF;

  SELECT email INTO v_primary_email
  FROM public.profiles
  WHERE COALESCE(is_shadow, false) = false
    AND (
      v_cleaned = ANY(SELECT lower(unnest(COALESCE(secondary_emails, '{}'::TEXT[]))))
      OR v_canon = ANY(SELECT public.canonicalize_email(unnest(COALESCE(secondary_emails, '{}'::TEXT[]))))
    )
  LIMIT 1;

  IF v_primary_email IS NOT NULL THEN
    RETURN jsonb_build_object(
      'status', 'secondary',
      'primary_email', public.mask_email_for_public(v_primary_email),
      'message', 'This email is registered as a secondary email. Please sign in with your primary email address.'
    );
  END IF;

  RETURN jsonb_build_object(
    'status', 'not_found',
    'message', 'If you have not created an account yet, please sign up using this email address.'
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.check_account_status_for_login(TEXT) TO anon, authenticated, service_role;

-- Harden trust score RPCs: revoke anon, require can_view_profile, cap batch at 50
CREATE OR REPLACE FUNCTION public.calculate_user_trust_score(p_user_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_jwt_role TEXT := COALESCE(
    current_setting('request.jwt.claim.role', true),
    (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'),
    ''
  );
  v_is_isolated BOOLEAN := FALSE;
  v_is_verified BOOLEAN := FALSE;
  v_is_purged BOOLEAN := FALSE;
  v_today DATE := (now() AT TIME ZONE 'UTC')::DATE;

  v_confirmed_debts_count INT := 0;
  v_active_debts_count INT := 0;
  v_settled_debts_count INT := 0;
  v_disputed_debts_count INT := 0;
  v_rejected_created_count INT := 0;

  v_overdue_active_count INT := 0;
  v_moderate_overdue_count INT := 0;
  v_severe_delinquent_count INT := 0;
  v_overdue_penalty INT := 0;

  v_on_time_settlements INT := 0;
  v_late_settlements INT := 0;
  v_undated_settlements INT := 0;
  v_on_time_points INT := 0;
  v_late_points INT := 0;
  v_undated_points INT := 0;

  v_peer_count INT := 0;
  v_total_borrowed_principal NUMERIC := 0;
  v_total_borrower_cleared NUMERIC := 0;
  v_total_lent_settled NUMERIC := 0;
  v_effective_volume NUMERIC := 0;
  v_clearance_ratio INT := 100;

  v_disputed_payments_count INT := 0;
  v_total_disputes INT := 0;
  v_dispute_penalty INT := 0;
  v_declined_penalty INT := 0;

  v_is_calibrated BOOLEAN := FALSE;
  v_raw_score INT := 650;
  v_score INT := 650;
  v_rating TEXT := 'Good';
  v_rating_color TEXT := 'text-blue-500';

  v_payment_history INT := 0;
  v_debt_clearance INT := 0;
  v_network_breadth INT := 0;
  v_dispute_cleanliness INT := 0;

  v_factors JSONB := '[]'::JSONB;
  v_tips JSONB := '[]'::JSONB;
  v_rec RECORD;
  v_days_past_due INT;
  v_debt_verified_paid NUMERIC;
BEGIN
  IF v_jwt_role != 'service_role' THEN
    IF auth.uid() IS NULL OR NOT public.can_view_profile(p_user_id) THEN
      RETURN jsonb_build_object(
        'score', -1,
        'rating', 'No Score',
        'ratingColor', 'text-[var(--outline)]',
        'factors', '[]'::JSONB,
        'tips', '[]'::JSONB,
        'pillars', jsonb_build_object(
          'paymentHistory', 0,
          'debtClearance', 0,
          'networkBreadth', 0,
          'disputeCleanliness', 0
        ),
        'isCalibrated', false,
        'overdueActiveCount', 0,
        'error', 'Unauthorized'
      );
    END IF;
  END IF;

  IF p_user_id IS NULL OR p_user_id = '00000000-0000-0000-0000-000000000001'::UUID THEN
    RETURN jsonb_build_object(
      'score', -1,
      'rating', 'No Score',
      'ratingColor', 'text-[var(--outline)]',
      'factors', jsonb_build_array(
        jsonb_build_object(
          'name', 'No Credit History',
          'impact', 'neutral',
          'points', 0,
          'description', 'No confirmed loan, debt, or repayment agreements on record. Unrated (-1) until first active or settled agreement.',
          'icon', 'history_toggle_off'
        )
      ),
      'tips', jsonb_build_array('Complete your first loan, debt, or repayment transaction to generate a calibrated network score.'),
      'pillars', jsonb_build_object(
        'paymentHistory', 0,
        'debtClearance', 0,
        'networkBreadth', 0,
        'disputeCleanliness', 0
      ),
      'isCalibrated', false,
      'overdueActiveCount', 0
    );
  END IF;

  SELECT
    COALESCE(is_isolated, FALSE),
    COALESCE(is_verified, FALSE),
    COALESCE(is_purged, FALSE)
  INTO v_is_isolated, v_is_verified, v_is_purged
  FROM public.profiles
  WHERE id = p_user_id;

  IF v_is_purged THEN
    RETURN jsonb_build_object(
      'score', -1,
      'rating', 'No Score',
      'ratingColor', 'text-[var(--outline)]',
      'factors', '[]'::JSONB,
      'tips', '[]'::JSONB,
      'pillars', jsonb_build_object(
        'paymentHistory', 0,
        'debtClearance', 0,
        'networkBreadth', 0,
        'disputeCleanliness', 0
      ),
      'isCalibrated', false,
      'overdueActiveCount', 0
    );
  END IF;

  SELECT
    COUNT(*) FILTER (WHERE d.status IN ('active', 'settled', 'disputed')),
    COUNT(*) FILTER (WHERE d.status = 'active'),
    COUNT(*) FILTER (WHERE d.status = 'settled'),
    COUNT(*) FILTER (WHERE d.status = 'disputed'),
    COUNT(*) FILTER (WHERE d.status = 'declined' AND d.created_by = p_user_id),
    COUNT(DISTINCT CASE
      WHEN d.status IN ('active', 'settled') THEN
        CASE WHEN d.lender_id = p_user_id THEN d.borrower_id ELSE d.lender_id END
      ELSE NULL
    END)
  INTO
    v_confirmed_debts_count,
    v_active_debts_count,
    v_settled_debts_count,
    v_disputed_debts_count,
    v_rejected_created_count,
    v_peer_count
  FROM public.debts d
  JOIN public.profiles pl ON pl.id = d.lender_id
  JOIN public.profiles pb ON pb.id = d.borrower_id
  WHERE (d.lender_id = p_user_id OR d.borrower_id = p_user_id)
    AND d.status != 'purged'
    AND d.lender_id != '00000000-0000-0000-0000-000000000001'::UUID
    AND d.borrower_id != '00000000-0000-0000-0000-000000000001'::UUID
    AND COALESCE(pl.is_purged, FALSE) = FALSE
    AND COALESCE(pb.is_purged, FALSE) = FALSE
    AND NOT (
      COALESCE(d.notes, '') LIKE '%[TRANSACTION PURGED BY ADMIN%'
      OR COALESCE(d.notes, '') LIKE '%[ADMIN_PURGED:%'
    );

  IF v_confirmed_debts_count = 0 THEN
    RETURN jsonb_build_object(
      'score', -1,
      'rating', 'No Score',
      'ratingColor', 'text-[var(--outline)]',
      'factors', jsonb_build_array(
        jsonb_build_object(
          'name', 'No Credit History',
          'impact', 'neutral',
          'points', 0,
          'description', 'No confirmed loan, debt, or repayment agreements on record. Unrated (-1) until first active or settled agreement.',
          'icon', 'history_toggle_off'
        )
      ),
      'tips', jsonb_build_array('Complete your first loan, debt, or repayment transaction to generate a calibrated network score.'),
      'pillars', jsonb_build_object(
        'paymentHistory', 0,
        'debtClearance', 0,
        'networkBreadth', 0,
        'disputeCleanliness', 0
      ),
      'isCalibrated', false,
      'overdueActiveCount', 0
    );
  END IF;

  v_factors := v_factors || jsonb_build_array(
    jsonb_build_object(
      'name', 'Starting Baseline',
      'impact', 'neutral',
      'points', 650,
      'description', 'Neutral benchmark for all verified DebtSync participants',
      'icon', 'shield'
    )
  );

  FOR v_rec IN
    SELECT
      d.id, d.lender_id, d.borrower_id, COALESCE(d.principal, 0) AS principal,
      d.status, d.due_date, d.settled_at
    FROM public.debts d
    JOIN public.profiles pl ON pl.id = d.lender_id
    JOIN public.profiles pb ON pb.id = d.borrower_id
    WHERE (d.lender_id = p_user_id OR d.borrower_id = p_user_id)
      AND d.status IN ('active', 'settled', 'disputed')
      AND d.lender_id != '00000000-0000-0000-0000-000000000001'::UUID
      AND d.borrower_id != '00000000-0000-0000-0000-000000000001'::UUID
      AND COALESCE(pl.is_purged, FALSE) = FALSE
      AND COALESCE(pb.is_purged, FALSE) = FALSE
      AND NOT (
        COALESCE(d.notes, '') LIKE '%[TRANSACTION PURGED BY ADMIN%'
        OR COALESCE(d.notes, '') LIKE '%[ADMIN_PURGED:%'
      )
  LOOP
    SELECT COALESCE(SUM(p.amount), 0)
    INTO v_debt_verified_paid
    FROM public.payments p
    WHERE p.debt_id = v_rec.id
      AND COALESCE(p.is_verified, FALSE) = TRUE
      AND NOT (COALESCE(p.note, '') LIKE '%[DISPUTED]%');

    SELECT v_disputed_payments_count + COUNT(*)
    INTO v_disputed_payments_count
    FROM public.payments p
    WHERE p.debt_id = v_rec.id
      AND p.paid_by = p_user_id
      AND (COALESCE(p.note, '') LIKE '%[DISPUTED]%');

    IF v_rec.borrower_id = p_user_id THEN
      v_total_borrowed_principal := v_total_borrowed_principal + v_rec.principal;

      IF v_rec.status = 'settled' THEN
        v_total_borrower_cleared := v_total_borrower_cleared + GREATEST(v_rec.principal, v_debt_verified_paid);
      ELSE
        v_total_borrower_cleared := v_total_borrower_cleared + LEAST(v_rec.principal, v_debt_verified_paid);
      END IF;

      IF v_rec.status = 'active' AND v_rec.due_date IS NOT NULL THEN
        v_days_past_due := v_today - (v_rec.due_date::DATE);
        IF v_days_past_due >= 1 THEN
          v_overdue_active_count := v_overdue_active_count + 1;
          IF v_days_past_due > 30 THEN
            v_severe_delinquent_count := v_severe_delinquent_count + 1;
          ELSIF v_days_past_due > 7 THEN
            v_moderate_overdue_count := v_moderate_overdue_count + 1;
          END IF;
        END IF;
      END IF;
    ELSE
      IF v_rec.status = 'settled' THEN
        v_total_lent_settled := v_total_lent_settled + GREATEST(v_rec.principal, v_debt_verified_paid);
      ELSE
        v_total_lent_settled := v_total_lent_settled + v_debt_verified_paid;
      END IF;
    END IF;

    IF v_rec.status = 'settled' THEN
      IF v_rec.due_date IS NULL OR v_rec.settled_at IS NULL THEN
        v_undated_settlements := v_undated_settlements + 1;
      ELSE
        IF (v_rec.settled_at AT TIME ZONE 'UTC')::DATE <= (v_rec.due_date::DATE + 1) THEN
          v_on_time_settlements := v_on_time_settlements + 1;
        ELSE
          IF v_rec.borrower_id = p_user_id THEN
            v_late_settlements := v_late_settlements + 1;
          ELSE
            v_on_time_settlements := v_on_time_settlements + 1;
          END IF;
        END IF;
      END IF;
    END IF;
  END LOOP;

  IF v_overdue_active_count > 0 THEN
    v_overdue_penalty := -(v_overdue_active_count * 25 + v_moderate_overdue_count * 10 + v_severe_delinquent_count * 30);
    v_factors := v_factors || jsonb_build_array(
      jsonb_build_object(
        'name', 'Active Overdue Debts',
        'impact', 'negative',
        'points', v_overdue_penalty,
        'description', format('%s active debt%s past due (%s severely delinquent >30 days)', v_overdue_active_count, CASE WHEN v_overdue_active_count > 1 THEN 's are' ELSE ' is' END, v_severe_delinquent_count),
        'icon', 'warning'
      )
    );
    v_tips := v_tips || jsonb_build_array(format('Clear your %s overdue active debt%s immediately to recover %s points.', v_overdue_active_count, CASE WHEN v_overdue_active_count > 1 THEN 's' ELSE '' END, abs(v_overdue_penalty)));
  ELSIF v_active_debts_count > 0 THEN
    v_factors := v_factors || jsonb_build_array(
      jsonb_build_object(
        'name', 'Current on Active Ledgers',
        'impact', 'positive',
        'points', 15,
        'description', format('%s active agreement%s maintained in good standing with zero overdue balances', v_active_debts_count, CASE WHEN v_active_debts_count > 1 THEN 's' ELSE '' END),
        'icon', 'task_alt'
      )
    );
  END IF;

  IF v_on_time_settlements > 0 THEN
    v_on_time_points := LEAST(184, LEAST(8, v_on_time_settlements) * 18 + GREATEST(0, v_on_time_settlements - 8) * 8);
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'On-Time Settlements', 'impact', 'positive', 'points', v_on_time_points, 'description', format('%s debt%s settled on or before agreed due date', v_on_time_settlements, CASE WHEN v_on_time_settlements > 1 THEN 's' ELSE '' END), 'icon', 'verified'));
  END IF;

  IF v_late_settlements > 0 THEN
    v_late_points := -LEAST(72, v_late_settlements * 12);
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Late Settlements', 'impact', 'negative', 'points', v_late_points, 'description', format('%s debt%s settled past the due date (-12 each)', v_late_settlements, CASE WHEN v_late_settlements > 1 THEN 's' ELSE '' END), 'icon', 'history_toggle_off'));
    v_tips := v_tips || jsonb_build_array('Settling on or before agreed due dates earns +18 points per debt instead of losing points.');
  END IF;

  IF v_undated_settlements > 0 THEN
    v_undated_points := LEAST(80, LEAST(5, v_undated_settlements) * 12 + GREATEST(0, v_undated_settlements - 5) * 5);
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Completed Open Settlements', 'impact', 'positive', 'points', v_undated_points, 'description', format('%s open agreement%s settled in full', v_undated_settlements, CASE WHEN v_undated_settlements > 1 THEN 's' ELSE '' END), 'icon', 'check_circle'));
  END IF;

  IF v_peer_count >= 5 THEN
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Broad Network Trust', 'impact', 'positive', 'points', 40, 'description', format('Transactions confirmed across %s distinct counterparties', v_peer_count), 'icon', 'hub'));
  ELSIF v_peer_count >= 3 THEN
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Diverse Peer Network', 'impact', 'positive', 'points', 25, 'description', format('Active trusted relationships with %s unique counterparties', v_peer_count), 'icon', 'groups'));
  ELSIF v_peer_count = 2 THEN
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Growing Peer Network', 'impact', 'positive', 'points', 12, 'description', 'Verified ledger history across 2 distinct counterparties', 'icon', 'group_add'));
  ELSIF v_confirmed_debts_count > 3 AND v_peer_count <= 1 THEN
    v_tips := v_tips || jsonb_build_array('Transact with more unique network peers to prove broad community trustworthiness.');
  END IF;

  v_effective_volume := ROUND((v_total_borrower_cleared + (v_total_lent_settled * 0.5))::NUMERIC, 2);
  IF v_effective_volume >= 50000 THEN
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'High Capital Velocity', 'impact', 'positive', 'points', 45, 'description', format('Substantial proven settlement volume (₹%s cleared)', ROUND(v_effective_volume)::TEXT), 'icon', 'workspace_premium'));
  ELSIF v_effective_volume >= 10000 THEN
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Proven Settlement Volume', 'impact', 'positive', 'points', 25, 'description', format('Established volume of ₹%s successfully cleared', ROUND(v_effective_volume)::TEXT), 'icon', 'payments'));
  ELSIF v_effective_volume >= 2500 THEN
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Active Settlement Volume', 'impact', 'positive', 'points', 15, 'description', format('Settlements totaling ₹%s verified on-ledger', ROUND(v_effective_volume)::TEXT), 'icon', 'payments'));
  ELSIF v_effective_volume >= 500 THEN
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Initial Settlement Volume', 'impact', 'positive', 'points', 8, 'description', format('Initial ₹%s in verified settlements recorded', ROUND(v_effective_volume)::TEXT), 'icon', 'payments'));
  END IF;

  IF v_total_borrowed_principal > 0 THEN
    v_clearance_ratio := LEAST(100, ROUND((v_total_borrower_cleared / v_total_borrowed_principal) * 100)::INT);
  ELSE
    v_clearance_ratio := CASE WHEN v_settled_debts_count > 0 THEN 100 ELSE 90 END;
  END IF;

  IF v_clearance_ratio >= 85 AND v_settled_debts_count > 0 THEN
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'High Debt Clearance Rate', 'impact', 'positive', 'points', 30, 'description', format('%s%% of lifetime obligations satisfied', v_clearance_ratio), 'icon', 'speed'));
  ELSIF v_clearance_ratio >= 60 AND v_settled_debts_count > 0 THEN
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Solid Clearance Progress', 'impact', 'positive', 'points', 15, 'description', format('%s%% of lifetime obligations satisfied', v_clearance_ratio), 'icon', 'trending_up'));
  ELSIF v_clearance_ratio < 40 AND v_overdue_active_count > 0 THEN
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Low Clearance Velocity', 'impact', 'negative', 'points', -25, 'description', format('Only %s%% of obligations satisfied with active delinquent debts', v_clearance_ratio), 'icon', 'trending_down'));
    v_tips := v_tips || jsonb_build_array('Maintain an obligations clearance rate above 85% to earn +30 bonus points.');
  END IF;

  v_total_disputes := v_disputed_debts_count + v_disputed_payments_count;
  IF v_total_disputes > 0 THEN
    v_dispute_penalty := -(v_total_disputes * 40);
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Contested Disputes', 'impact', 'negative', 'points', v_dispute_penalty, 'description', format('%s contested transaction dispute%s on record (-40 each)', v_total_disputes, CASE WHEN v_total_disputes > 1 THEN 's' ELSE '' END), 'icon', 'gavel'));
    v_tips := v_tips || jsonb_build_array('Resolve all open transaction disputes to lift point deductions.');
  END IF;

  IF v_rejected_created_count >= 2 THEN
    v_declined_penalty := -LEAST(100, (v_rejected_created_count - 1) * 20);
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Rejected Outbound Proposals', 'impact', 'negative', 'points', v_declined_penalty, 'description', format('%s outbound debt proposals rejected by counterparties', v_rejected_created_count), 'icon', 'cancel'));
    v_tips := v_tips || jsonb_build_array('Ensure counterparty consensus before sending debt terms to avoid rejected proposals.');
  END IF;

  IF v_is_isolated THEN
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Account Isolated by Admin', 'impact', 'negative', 'points', -150, 'description', 'Account placed in restricted security quarantine by platform administrator', 'icon', 'security'));
    v_tips := v_tips || jsonb_build_array('Contact support or platform admin to review account isolation status.');
  END IF;

  IF v_is_verified THEN
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Admin-Verified Account', 'impact', 'positive', 'points', 25, 'description', 'Identity and contact details independently verified by administrator', 'icon', 'verified_user'));
  END IF;

  v_is_calibrated := (v_confirmed_debts_count >= 3 OR v_settled_debts_count >= 1);
  IF NOT v_is_calibrated THEN
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Building History', 'impact', 'neutral', 'points', 0, 'description', 'Score is provisional until at least 3 transactions or 1 settlement are confirmed', 'icon', 'hourglass_empty'));
    v_tips := v_tips || jsonb_build_array('Complete your first settled transaction to establish full score calibration.');
  END IF;

  SELECT COALESCE(SUM((elem->>'points')::INT), 650) INTO v_raw_score
  FROM jsonb_array_elements(v_factors) AS elem;
  v_score := LEAST(850, GREATEST(300, v_raw_score));

  IF v_score >= 800 THEN v_rating := 'Exceptional'; v_rating_color := 'text-emerald-500';
  ELSIF v_score >= 740 THEN v_rating := 'Very Good'; v_rating_color := 'text-green-500';
  ELSIF v_score >= 670 THEN v_rating := 'Good'; v_rating_color := 'text-blue-500';
  ELSIF v_score >= 580 THEN v_rating := 'Fair'; v_rating_color := 'text-amber-500';
  ELSE v_rating := 'Poor'; v_rating_color := 'text-red-500';
  END IF;

  v_payment_history := LEAST(100, GREATEST(20, ROUND(100 - (v_overdue_active_count * 25 + v_late_settlements * 15 + CASE WHEN v_total_disputes > 0 THEN 30 ELSE 0 END) + (v_on_time_settlements + v_undated_settlements) * 8)::INT));
  v_debt_clearance := LEAST(100, GREATEST(15, v_clearance_ratio));
  v_network_breadth := LEAST(100, GREATEST(20, ROUND((v_peer_count::NUMERIC / 5.0) * 80.0 + CASE WHEN v_settled_debts_count > 0 THEN 20 ELSE 0 END)::INT));
  v_dispute_cleanliness := GREATEST(0, LEAST(100, ROUND(100 - v_total_disputes * 35 - GREATEST(0, v_rejected_created_count - 1) * 15)::INT));

  IF v_score < 850 AND jsonb_array_length(v_tips) = 0 THEN
    v_tips := v_tips || jsonb_build_array('Maintain timely on-ledger repayments to keep your score in the prime 750+ tier.');
  END IF;

  RETURN jsonb_build_object(
    'score', v_score,
    'rating', v_rating,
    'ratingColor', v_rating_color,
    'factors', v_factors,
    'tips', v_tips,
    'pillars', jsonb_build_object(
      'paymentHistory', v_payment_history,
      'debtClearance', v_debt_clearance,
      'networkBreadth', v_network_breadth,
      'disputeCleanliness', v_dispute_cleanliness
    ),
    'isCalibrated', v_is_calibrated,
    'overdueActiveCount', v_overdue_active_count
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_batch_trust_scores(p_user_ids UUID[])
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid UUID;
  v_result JSONB := '{}'::JSONB;
BEGIN
  IF auth.uid() IS NULL OR p_user_ids IS NULL OR array_length(p_user_ids, 1) IS NULL THEN
    RETURN v_result;
  END IF;

  FOR v_uid IN
    SELECT DISTINCT u
    FROM unnest(p_user_ids) AS u
    WHERE u IS NOT NULL
    LIMIT 50
  LOOP
    IF public.can_view_profile(v_uid) THEN
      v_result := v_result || jsonb_build_object(v_uid::TEXT, public.calculate_user_trust_score(v_uid));
    END IF;
  END LOOP;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.calculate_user_trust_score(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_batch_trust_scores(UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.calculate_user_trust_score(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_batch_trust_scores(UUID[]) TO authenticated, service_role;

-- Harden check_can_request_debt: ignore p_caller_override unless called inside a trigger
CREATE OR REPLACE FUNCTION public.check_can_request_debt(
  p_target_id UUID,
  p_caller_override UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_caller_id UUID;
  v_is_contact BOOLEAN := false;
  v_has_active_debts BOOLEAN := false;
  v_declined_count INT := 0;
  v_contact_req RECORD;
  v_rec RECORD;
BEGIN
  IF pg_trigger_depth() > 0 AND p_caller_override IS NOT NULL THEN
    v_caller_id := p_caller_override;
  ELSE
    v_caller_id := auth.uid();
  END IF;

  IF v_caller_id IS NULL THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'unauthenticated', 'message', 'Authentication required.');
  END IF;

  IF p_target_id IS NULL OR p_target_id = v_caller_id THEN
    RETURN jsonb_build_object('allowed', true);
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.contacts
    WHERE owner_id = v_caller_id AND contact_id = p_target_id
  ) INTO v_is_contact;

  IF v_is_contact THEN
    RETURN jsonb_build_object('allowed', true, 'requires_connection', false, 'is_contact', true);
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.debts
    WHERE (
      (lender_id = v_caller_id AND borrower_id = p_target_id)
      OR (borrower_id = v_caller_id AND lender_id = p_target_id)
    )
    AND status IN ('active', 'settled')
  ) INTO v_has_active_debts;

  IF v_has_active_debts THEN
    RETURN jsonb_build_object('allowed', true, 'requires_connection', false, 'has_history', true);
  END IF;

  FOR v_rec IN
    SELECT id, status, created_at
    FROM public.debts
    WHERE created_by = v_caller_id
      AND (
        (lender_id = v_caller_id AND borrower_id = p_target_id)
        OR (borrower_id = v_caller_id AND lender_id = p_target_id)
      )
    ORDER BY created_at DESC
  LOOP
    IF v_rec.status IN ('active', 'settled') THEN
      EXIT;
    ELSIF v_rec.status = 'declined' THEN
      v_declined_count := v_declined_count + 1;
    END IF;
  END LOOP;

  IF v_declined_count > 0 THEN
    SELECT id, status INTO v_contact_req
    FROM public.contact_requests
    WHERE sender_id = v_caller_id AND receiver_id = p_target_id
    LIMIT 1;

    IF FOUND THEN
      IF v_contact_req.status = 'accepted' THEN
        INSERT INTO public.contacts (owner_id, contact_id)
        VALUES (v_caller_id, p_target_id), (p_target_id, v_caller_id)
        ON CONFLICT (owner_id, contact_id) DO NOTHING;

        RETURN jsonb_build_object('allowed', true, 'requires_connection', false, 'contact_request_status', 'accepted');
      ELSIF v_contact_req.status = 'pending' THEN
        RETURN jsonb_build_object(
          'allowed', false,
          'requires_connection', true,
          'contact_request_status', 'pending',
          'contact_request_id', v_contact_req.id,
          'declined_count', v_declined_count,
          'reason', 'connect_pending',
          'code', 'ERR_CONNECT_REQUEST_PENDING',
          'message', 'This person declined your previous request. Your connection request is currently pending their approval.'
        );
      ELSIF v_contact_req.status = 'declined' THEN
        RETURN jsonb_build_object(
          'allowed', false,
          'requires_connection', true,
          'contact_request_status', 'declined',
          'contact_request_id', v_contact_req.id,
          'declined_count', v_declined_count,
          'reason', 'connect_declined',
          'code', 'ERR_CONNECT_REQUEST_DECLINED',
          'message', 'This person declined your transaction and declined to connect. To protect user privacy, you cannot send requests to them.'
        );
      END IF;
    END IF;

    RETURN jsonb_build_object(
      'allowed', false,
      'requires_connection', true,
      'contact_request_status', 'none',
      'declined_count', v_declined_count,
      'reason', 'must_connect',
      'code', 'ERR_MUST_CONNECT_FIRST',
      'message', 'This person declined your previous request. To prevent spam, you must send a connection request and be accepted as a contact before sending new transaction requests.'
    );
  END IF;

  RETURN jsonb_build_object('allowed', true, 'requires_connection', false, 'first_interaction', true);
END;
$$;

REVOKE ALL ON FUNCTION public.check_can_request_debt(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_can_request_debt(UUID, UUID) TO authenticated, service_role;

-- Harden resolve_ghost_profile_by_phone: REQUIRE phone_confirmed_at IS NOT NULL and exact confirmed match
CREATE OR REPLACE FUNCTION public.resolve_ghost_profile_by_phone(
  p_phone TEXT,
  p_user_id UUID,
  p_user_email TEXT,
  p_keep_ghost_email_as_secondary BOOLEAN DEFAULT true
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_auth_phone TEXT;
  v_phone_confirmed_at TIMESTAMPTZ;
  v_norm_input TEXT;
  v_norm_auth TEXT;
  v_ghost RECORD;
  v_merged_count INT := 0;
  v_ghost_emails TEXT[] := ARRAY[]::TEXT[];
  v_existing_secondaries TEXT[];
BEGIN
  IF v_caller_id IS NULL OR v_caller_id != p_user_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Caller ID mismatch', 'merged_count', 0);
  END IF;

  SELECT phone, phone_confirmed_at
  INTO v_auth_phone, v_phone_confirmed_at
  FROM auth.users
  WHERE id = v_caller_id;

  IF v_auth_phone IS NULL OR v_phone_confirmed_at IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Verified phone confirmation required to claim phone shadows.', 'merged_count', 0);
  END IF;

  v_norm_input := public.normalize_phone(p_phone);
  v_norm_auth := public.normalize_phone(v_auth_phone);

  IF v_norm_input IS NULL OR v_norm_auth IS NULL OR length(v_norm_auth) < 10 OR v_norm_input != v_norm_auth THEN
    RETURN jsonb_build_object('success', false, 'error', 'Phone number does not match confirmed phone number.', 'merged_count', 0);
  END IF;

  FOR v_ghost IN
    SELECT id, email
    FROM public.profiles
    WHERE COALESCE(is_shadow, false) = true
      AND id != v_caller_id
      AND id != '00000000-0000-0000-0000-000000000001'::UUID
      AND phone IS NOT NULL
      AND public.normalize_phone(phone) = v_norm_auth
  LOOP
    IF v_ghost.email IS NOT NULL
       AND v_ghost.email NOT LIKE '%@phone.debtsync.local'
       AND lower(trim(v_ghost.email)) != lower(trim(COALESCE(p_user_email, '')))
    THEN
      v_ghost_emails := array_append(v_ghost_emails, lower(trim(v_ghost.email)));
    END IF;

    PERFORM public._merge_shadow_into_user(v_ghost.id, v_caller_id);
    v_merged_count := v_merged_count + 1;
  END LOOP;

  IF v_merged_count > 0 AND p_keep_ghost_email_as_secondary AND array_length(v_ghost_emails, 1) > 0 THEN
    SELECT COALESCE(secondary_emails, ARRAY[]::TEXT[]) INTO v_existing_secondaries
    FROM public.profiles WHERE id = v_caller_id;

    SELECT ARRAY(
      SELECT DISTINCT e FROM unnest(v_existing_secondaries || v_ghost_emails) AS e
      WHERE e IS NOT NULL AND length(trim(e)) > 0
    ) INTO v_existing_secondaries;

    UPDATE public.profiles
    SET secondary_emails = v_existing_secondaries
    WHERE id = v_caller_id;
  END IF;

  RETURN jsonb_build_object('success', true, 'merged_count', v_merged_count, 'merged_emails', v_ghost_emails);
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_ghost_profile_by_phone(TEXT, UUID, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_ghost_profile_by_phone(TEXT, UUID, TEXT, BOOLEAN) TO authenticated;

-- Harden get_debt_for_acceptance with p_share_token & strict PII redaction
DROP FUNCTION IF EXISTS public.get_debt_for_acceptance(UUID);
DROP FUNCTION IF EXISTS public.get_debt_for_acceptance(UUID, TEXT);

CREATE OR REPLACE FUNCTION public.get_debt_for_acceptance(
  p_debt_id UUID,
  p_share_token TEXT DEFAULT NULL
)
RETURNS TABLE (
  id UUID,
  created_by UUID,
  lender_id UUID,
  borrower_id UUID,
  principal DECIMAL(12,2),
  currency TEXT,
  interest_type TEXT,
  interest_rate DECIMAL(7,4),
  compound_freq TEXT,
  status TEXT,
  notes TEXT,
  due_date TIMESTAMPTZ,
  settled_at TIMESTAMPTZ,
  split_group_id UUID,
  split_details JSONB,
  accepted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ,
  lender_name TEXT,
  lender_email TEXT,
  lender_avatar TEXT,
  borrower_name TEXT,
  borrower_email TEXT,
  borrower_avatar TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_caller_email TEXT;
  v_caller_secondaries TEXT[] := ARRAY[]::TEXT[];
  v_is_admin BOOLEAN := false;
  v_is_participant BOOLEAN := false;
  v_debt RECORD;
  v_lender RECORD;
  v_borrower RECORD;
  v_share_meta JSONB;
  v_split_meta JSONB;
  v_token_valid BOOLEAN := false;
  v_safe_share JSONB;
  v_safe_split JSONB;
  v_safe_payments JSONB := '[]'::JSONB;
  v_safe_participants JSONB := '[]'::JSONB;
  v_safe_notes TEXT := NULL;
BEGIN
  SELECT * INTO v_debt FROM public.debts d WHERE d.id = p_debt_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT lp.full_name, lp.email, lp.avatar_url INTO v_lender FROM public.profiles lp WHERE lp.id = v_debt.lender_id;
  SELECT bp.full_name, bp.email, bp.avatar_url INTO v_borrower FROM public.profiles bp WHERE bp.id = v_debt.borrower_id;

  IF v_caller_id IS NOT NULL THEN
    SELECT
      lower(p.email),
      COALESCE(p.secondary_emails, ARRAY[]::TEXT[]),
      (COALESCE(p.is_admin, false) OR COALESCE(p.is_super_admin, false))
    INTO v_caller_email, v_caller_secondaries, v_is_admin
    FROM public.profiles p
    WHERE p.id = v_caller_id;

    v_is_participant := (
      v_is_admin
      OR v_debt.lender_id = v_caller_id
      OR v_debt.borrower_id = v_caller_id
      OR v_debt.created_by = v_caller_id
      OR (
        v_caller_email IS NOT NULL AND (
          lower(COALESCE(v_lender.email, '')) = v_caller_email
          OR lower(COALESCE(v_borrower.email, '')) = v_caller_email
          OR lower(COALESCE(v_lender.email, '')) = ANY(SELECT lower(unnest(v_caller_secondaries)))
          OR lower(COALESCE(v_borrower.email, '')) = ANY(SELECT lower(unnest(v_caller_secondaries)))
        )
      )
    );

    -- Check split_details participants strictly by JSON userId/email
    IF NOT v_is_participant THEN
      v_split_meta := COALESCE(v_debt.split_details, public._extract_json_tag(v_debt.notes, '[SPLIT:'));
      IF v_split_meta IS NOT NULL THEN
        IF (v_split_meta ->> 'payerId') = v_caller_id::TEXT THEN
          v_is_participant := true;
        ELSIF jsonb_typeof(v_split_meta -> 'participants') = 'array' THEN
          SELECT EXISTS (
            SELECT 1 FROM jsonb_array_elements(v_split_meta -> 'participants') pt
            WHERE (pt ->> 'userId') = v_caller_id::TEXT
               OR (
                 v_caller_email IS NOT NULL AND (
                   lower(COALESCE(pt ->> 'email', '')) = v_caller_email
                   OR lower(COALESCE(pt ->> 'email', '')) = ANY(SELECT lower(unnest(v_caller_secondaries)))
                 )
               )
          ) INTO v_is_participant;
        END IF;
      END IF;
    END IF;
  END IF;

  -- Authenticated participant or admin gets full record
  IF v_is_participant THEN
    RETURN QUERY SELECT
      v_debt.id, v_debt.created_by, v_debt.lender_id, v_debt.borrower_id,
      v_debt.principal, v_debt.currency, v_debt.interest_type, v_debt.interest_rate,
      v_debt.compound_freq, v_debt.status, v_debt.notes, v_debt.due_date,
      v_debt.settled_at, v_debt.split_group_id, v_debt.split_details,
      v_debt.accepted_at, v_debt.created_at,
      v_lender.full_name, v_lender.email, v_lender.avatar_url,
      v_borrower.full_name, v_borrower.email, v_borrower.avatar_url;
    RETURN;
  END IF;

  -- Non-participant: require valid p_share_token matching globalToken while globalEnabled = true
  v_share_meta := public._extract_json_tag(v_debt.notes, '[SHARE:');
  IF v_share_meta IS NOT NULL
     AND COALESCE((v_share_meta ->> 'globalEnabled')::BOOLEAN, false) = true
     AND NULLIF(trim(COALESCE(p_share_token, '')), '') IS NOT NULL
     AND NULLIF(trim(COALESCE(v_share_meta ->> 'globalToken', '')), '') IS NOT NULL
     AND (v_share_meta ->> 'globalToken') = trim(p_share_token)
     AND v_debt.status != 'declined'
  THEN
    v_token_valid := true;
  END IF;

  IF NOT v_token_valid THEN
    RETURN;
  END IF;

  -- Redact snapshot payments (strip note, transaction_ref, payer IDs)
  IF jsonb_typeof(v_share_meta #> '{snapshot,payments}') = 'array' THEN
    SELECT COALESCE(jsonb_agg(
      jsonb_build_object(
        'id', p -> 'id',
        'amount', p -> 'amount',
        'currency', p -> 'currency',
        'created_at', p -> 'created_at',
        'is_verified', p -> 'is_verified',
        'verified_at', p -> 'verified_at',
        'payment_method', p -> 'payment_method'
      )
    ), '[]'::JSONB)
    INTO v_safe_payments
    FROM jsonb_array_elements(v_share_meta #> '{snapshot,payments}') p;
  END IF;

  -- Strip globalToken, private notes, auditLog, and enabledBy/disabledBy PII
  v_safe_share := jsonb_build_object(
    'globalEnabled', true,
    'snapshot', jsonb_build_object(
      'dueDate', v_debt.due_date,
      'settledAt', v_debt.settled_at,
      'payments', v_safe_payments,
      'updatedAt', v_share_meta #> '{snapshot,updatedAt}'
    )
  );

  -- Redact split_details (strip email, phone, private notes)
  v_split_meta := COALESCE(v_debt.split_details, public._extract_json_tag(v_debt.notes, '[SPLIT:'));
  IF v_split_meta IS NOT NULL THEN
    IF jsonb_typeof(v_split_meta -> 'participants') = 'array' THEN
      SELECT COALESCE(jsonb_agg(
        jsonb_build_object(
          'name', pt -> 'name',
          'isPayer', pt -> 'isPayer',
          'shareAmount', pt -> 'shareAmount',
          'percentage', pt -> 'percentage',
          'status', pt -> 'status'
        )
      ), '[]'::JSONB)
      INTO v_safe_participants
      FROM jsonb_array_elements(v_split_meta -> 'participants') pt;
    END IF;

    v_safe_split := jsonb_build_object(
      'groupId', v_split_meta -> 'groupId',
      'title', v_split_meta -> 'title',
      'totalAmount', v_split_meta -> 'totalAmount',
      'currency', v_split_meta -> 'currency',
      'splitMode', v_split_meta -> 'splitMode',
      'payerName', v_split_meta -> 'payerName',
      'includePayerInSplit', v_split_meta -> 'includePayerInSplit',
      'participants', v_safe_participants,
      'createdAt', v_split_meta -> 'createdAt'
    );
  END IF;

  v_safe_notes := '[SHARE:' || v_safe_share::TEXT || ']';
  IF v_safe_split IS NOT NULL THEN
    v_safe_notes := '[SPLIT:' || v_safe_split::TEXT || '] ' || v_safe_notes;
  END IF;
  IF v_debt.status = 'purged' THEN
    v_safe_notes := '[TRANSACTION PURGED BY ADMIN] ' || v_safe_notes;
  END IF;

  RETURN QUERY SELECT
    v_debt.id, NULL::UUID, v_debt.lender_id, v_debt.borrower_id,
    v_debt.principal, v_debt.currency, v_debt.interest_type, v_debt.interest_rate,
    v_debt.compound_freq, v_debt.status, v_safe_notes, v_debt.due_date,
    v_debt.settled_at, v_debt.split_group_id, v_safe_split,
    v_debt.accepted_at, v_debt.created_at,
    v_lender.full_name, public.mask_email_for_public(v_lender.email), v_lender.avatar_url,
    v_borrower.full_name, public.mask_email_for_public(v_borrower.email), v_borrower.avatar_url;
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_debt_for_acceptance(UUID, TEXT) TO anon, authenticated, service_role;

-- Restrict maintenance RPCs to service_role ONLY
REVOKE ALL ON FUNCTION public.check_and_send_due_date_reminders() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_and_send_due_date_reminders() TO service_role;

REVOKE ALL ON FUNCTION public.purge_settled_debt_orphaned_payments() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_settled_debt_orphaned_payments() TO service_role;

-- Harden register_push_subscription: validate HTTPS Web Push host allowlist + cap at 10 per user
CREATE OR REPLACE FUNCTION public.register_push_subscription(
  p_endpoint TEXT,
  p_p256dh TEXT,
  p_auth TEXT,
  p_user_agent TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_host TEXT;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not authenticated');
  END IF;
  IF p_endpoint IS NULL OR p_p256dh IS NULL OR p_auth IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid subscription');
  END IF;
  IF p_endpoint !~ '^https://' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Push endpoint must use HTTPS');
  END IF;

  v_host := lower((regexp_match(p_endpoint, '^https://([^/:?#]+)'))[1]);
  IF v_host IS NULL OR NOT (
    v_host = 'fcm.googleapis.com'
    OR v_host = 'updates.push.services.mozilla.com'
    OR v_host = 'web.push.apple.com'
    OR v_host = 'notify.windows.com'
    OR v_host = 'android.googleapis.com'
    OR v_host ~ '^wns2-[a-z0-9-]+\.notify\.windows\.com$'
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unsupported Web Push endpoint host');
  END IF;

  INSERT INTO public.push_subscriptions (user_id, endpoint, p256dh, auth, user_agent, last_used_at)
  VALUES (v_user_id, p_endpoint, p_p256dh, p_auth, left(p_user_agent, 300), now())
  ON CONFLICT (endpoint) DO UPDATE SET
    user_id = EXCLUDED.user_id,
    p256dh = EXCLUDED.p256dh,
    auth = EXCLUDED.auth,
    user_agent = EXCLUDED.user_agent,
    last_used_at = now();

  -- Evict oldest subscriptions beyond cap of 10 per user
  DELETE FROM public.push_subscriptions
  WHERE id IN (
    SELECT id FROM public.push_subscriptions
    WHERE user_id = v_user_id
    ORDER BY last_used_at DESC, created_at DESC
    OFFSET 10
  );

  RETURN jsonb_build_object('success', true);
END;
$$;

GRANT EXECUTE ON FUNCTION public.register_push_subscription(TEXT, TEXT, TEXT, TEXT) TO authenticated;

-- Update search_path on remaining helper/trigger functions
CREATE OR REPLACE FUNCTION public.check_debt_request_cooldown(p_target_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_declined_count INT := 0;
  v_last_declined_at TIMESTAMPTZ := NULL;
  v_cooldown_until TIMESTAMPTZ;
  v_rec RECORD;
BEGIN
  IF v_caller_id IS NULL OR p_target_id IS NULL OR p_target_id = v_caller_id THEN
    RETURN jsonb_build_object('allowed', true);
  END IF;

  FOR v_rec IN
    SELECT status, created_at
    FROM public.debts
    WHERE created_by = v_caller_id
      AND (
        (lender_id = v_caller_id AND borrower_id = p_target_id)
        OR (borrower_id = v_caller_id AND lender_id = p_target_id)
      )
    ORDER BY created_at DESC
  LOOP
    IF v_rec.status IN ('active', 'settled') THEN
      EXIT;
    ELSIF v_rec.status = 'declined' THEN
      v_declined_count := v_declined_count + 1;
      IF v_last_declined_at IS NULL THEN
        v_last_declined_at := v_rec.created_at;
      END IF;
    END IF;
  END LOOP;

  IF v_declined_count >= 4 THEN
    v_cooldown_until := v_last_declined_at + INTERVAL '30 days';
    IF now() < v_cooldown_until THEN
      RETURN jsonb_build_object('allowed', false, 'reason', 'cooldown_30d', 'code', 'ERR_DEBT_REQUEST_COOLDOWN_30D', 'declined_count', v_declined_count, 'cooldown_until', v_cooldown_until);
    END IF;
  ELSIF v_declined_count = 3 THEN
    v_cooldown_until := v_last_declined_at + INTERVAL '3 days';
    IF now() < v_cooldown_until THEN
      RETURN jsonb_build_object('allowed', false, 'reason', 'cooldown_3d', 'code', 'ERR_DEBT_REQUEST_COOLDOWN_3D', 'declined_count', v_declined_count, 'cooldown_until', v_cooldown_until);
    END IF;
  END IF;

  RETURN jsonb_build_object('allowed', true, 'declined_count', v_declined_count, 'remaining_attempts', CASE WHEN v_declined_count < 3 THEN 3 - v_declined_count ELSE 1 END);
END;
$$;

CREATE OR REPLACE FUNCTION public.respond_to_contact_request(
  p_request_id UUID,
  p_decision TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_req RECORD;
  v_user_id UUID := auth.uid();
  v_dec TEXT;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not authenticated');
  END IF;

  SELECT * INTO v_req FROM public.contact_requests WHERE id = p_request_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Contact request not found');
  END IF;

  IF v_req.receiver_id != v_user_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only the recipient can respond to this request');
  END IF;

  v_dec := lower(trim(COALESCE(p_decision, '')));
  IF v_dec IN ('approve', 'accept', 'accepted') THEN
    v_dec := 'accepted';
  ELSIF v_dec IN ('reject', 'decline', 'declined') THEN
    v_dec := 'declined';
  ELSE
    RETURN jsonb_build_object('success', false, 'error', 'Invalid decision.');
  END IF;

  UPDATE public.contact_requests
  SET status = v_dec, responded_at = now()
  WHERE id = p_request_id;

  IF v_dec = 'accepted' THEN
    INSERT INTO public.contacts (owner_id, contact_id)
    VALUES (v_req.sender_id, v_req.receiver_id), (v_req.receiver_id, v_req.sender_id)
    ON CONFLICT (owner_id, contact_id) DO NOTHING;
  END IF;

  RETURN jsonb_build_object('success', true, 'status', v_dec);
END;
$$;

GRANT EXECUTE ON FUNCTION public.respond_to_contact_request(UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.check_debt_spam_on_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_target_id UUID;
  v_perm JSONB;
BEGIN
  IF NEW.created_by = NEW.lender_id THEN
    v_target_id := NEW.borrower_id;
  ELSE
    v_target_id := NEW.lender_id;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = NEW.created_by
      AND (COALESCE(is_admin, false) = true OR COALESCE(is_super_admin, false) = true)
  ) THEN
    RETURN NEW;
  END IF;

  IF v_target_id IS NOT NULL AND v_target_id != NEW.created_by THEN
    v_perm := public.check_can_request_debt(v_target_id, NEW.created_by);
    IF COALESCE((v_perm->>'allowed')::boolean, true) = false THEN
      RAISE EXCEPTION '%', COALESCE(v_perm->>'message', 'This user declined your previous request. You must connect with them first before sending new transaction requests.')
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_check_debt_spam ON public.debts;
CREATE TRIGGER trg_check_debt_spam
  BEFORE INSERT ON public.debts
  FOR EACH ROW
  EXECUTE FUNCTION public.check_debt_spam_on_insert();

-- ═══════════════════════════════════════════════════════════════════════════
-- 7. UNIFIED DECLINING-BALANCE OBLIGATION MATH (Matches src/lib/utils/interest.ts)
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.calculate_debt_obligation(
  p_debt_id UUID,
  p_as_of TIMESTAMPTZ DEFAULT NOW()
)
RETURNS NUMERIC(15,2)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_debt RECORD;
  v_payment RECORD;
  v_balance NUMERIC := 0;
  v_cursor TIMESTAMPTZ;
  v_seg_ts TIMESTAMPTZ;
  v_days NUMERIC;
  v_years NUMERIC;
  v_rate NUMERIC;
  v_n NUMERIC;
  v_total_paid NUMERIC := 0;
  v_eff_as_of TIMESTAMPTZ := COALESCE(p_as_of, NOW());
BEGIN
  SELECT * INTO v_debt FROM public.debts WHERE id = p_debt_id;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  IF v_debt.status IN ('declined', 'purged', 'settled')
     OR v_debt.lender_id = '00000000-0000-0000-0000-000000000001'::UUID
     OR v_debt.borrower_id = '00000000-0000-0000-0000-000000000001'::UUID
     OR COALESCE(v_debt.notes, '') LIKE '%[TRANSACTION PURGED BY ADMIN%'
     OR COALESCE(v_debt.notes, '') LIKE '%[ADMIN_PURGED:%'
  THEN
    RETURN 0;
  END IF;

  -- Pending or interest-free debts accrue 0 interest
  IF v_debt.status = 'pending'
     OR v_debt.interest_type = 'none'
     OR COALESCE(v_debt.interest_rate, 0) <= 0
  THEN
    SELECT COALESCE(SUM(p.amount), 0) INTO v_total_paid
    FROM public.payments p
    WHERE p.debt_id = p_debt_id
      AND COALESCE(p.is_verified, false) = true
      AND NOT (COALESCE(p.note, '') LIKE '%[DISPUTED]%')
      AND p.created_at <= v_eff_as_of;

    v_balance := ROUND(GREATEST(0, v_debt.principal::NUMERIC - v_total_paid), 2);
    RETURN CASE WHEN v_balance <= 0.01 THEN 0.00 ELSE v_balance END;
  END IF;

  -- Declining-balance accrual starting from created_at (365.0 day-count)
  v_balance := ROUND(v_debt.principal::NUMERIC, 2);
  v_cursor := v_debt.created_at;
  v_rate := v_debt.interest_rate::NUMERIC / 100.0;
  v_n := CASE v_debt.compound_freq
    WHEN 'daily' THEN 365.0
    WHEN 'weekly' THEN 52.0
    WHEN 'yearly' THEN 1.0
    ELSE 12.0
  END;

  FOR v_payment IN
    SELECT p.amount, p.created_at
    FROM public.payments p
    WHERE p.debt_id = p_debt_id
      AND COALESCE(p.is_verified, false) = true
      AND NOT (COALESCE(p.note, '') LIKE '%[DISPUTED]%')
      AND p.created_at <= v_eff_as_of
    ORDER BY p.created_at ASC, p.id ASC
  LOOP
    v_seg_ts := GREATEST(v_cursor, v_payment.created_at);
    v_days := GREATEST(0, EXTRACT(EPOCH FROM (v_seg_ts - v_cursor)) / 86400.0);
    IF v_balance > 0 AND v_days > 0 THEN
      v_years := v_days / 365.0;
      IF v_debt.interest_type = 'simple' THEN
        v_balance := v_balance * (1.0 + v_rate * v_years);
      ELSIF v_debt.interest_type = 'compound' THEN
        v_balance := v_balance * POWER(1.0 + v_rate / v_n, v_n * v_years);
      END IF;
    END IF;
    v_cursor := v_seg_ts;
    v_balance := GREATEST(0, v_balance - v_payment.amount::NUMERIC);
  END LOOP;

  -- Final accrual segment to p_as_of
  v_days := GREATEST(0, EXTRACT(EPOCH FROM (v_eff_as_of - v_cursor)) / 86400.0);
  IF v_balance > 0 AND v_days > 0 THEN
    v_years := v_days / 365.0;
    IF v_debt.interest_type = 'simple' THEN
      v_balance := v_balance * (1.0 + v_rate * v_years);
    ELSIF v_debt.interest_type = 'compound' THEN
      v_balance := v_balance * POWER(1.0 + v_rate / v_n, v_n * v_years);
    END IF;
  END IF;

  v_balance := ROUND(GREATEST(0, v_balance), 2);
  RETURN CASE WHEN v_balance <= 0.01 THEN 0.00 ELSE v_balance END;
END;
$$;

REVOKE ALL ON FUNCTION public.calculate_debt_obligation(UUID, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.calculate_debt_obligation(UUID, TIMESTAMPTZ) TO authenticated, service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 8. RLS & FINANCIAL TRIGGER EXPLOIT CLOSURES
-- ═══════════════════════════════════════════════════════════════════════════

-- DEBTS: Restrictive isolation policy + tightened insert policy
DROP POLICY IF EXISTS "prevent_isolated_user_debts" ON public.debts;
CREATE POLICY "prevent_isolated_user_debts" ON public.debts
  AS RESTRICTIVE
  FOR INSERT TO authenticated
  WITH CHECK (
    NOT COALESCE(
      (SELECT is_isolated FROM public.profiles WHERE id = auth.uid()),
      false
    )
  );

DROP POLICY IF EXISTS "debts_insert" ON public.debts;
CREATE POLICY "debts_insert" ON public.debts
  FOR INSERT TO authenticated
  WITH CHECK (
    created_by = auth.uid()
    AND (lender_id = auth.uid() OR borrower_id = auth.uid())
    AND status = 'pending'
  );

-- Enforce strict debt state & immutability
CREATE OR REPLACE FUNCTION public.enforce_debt_state_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_is_admin BOOLEAN := false;
  v_is_internal_settle BOOLEAN := current_setting('debtsync.internal_auto_settle', true) = '1';
BEGIN
  IF v_caller_id IS NULL OR v_is_internal_settle THEN
    RETURN NEW;
  END IF;

  v_is_admin := public.is_current_user_admin();
  IF v_is_admin THEN
    RETURN NEW;
  END IF;

  -- Block creator from self-accepting their own pending debt
  IF OLD.status = 'pending' AND NEW.status = 'active' THEN
    IF OLD.created_by IS NOT NULL AND OLD.created_by = v_caller_id AND OLD.lender_id != OLD.borrower_id THEN
      RAISE EXCEPTION 'Unauthorized: You cannot accept your own pending transaction request. Only the counterparty can accept.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Block reopening settled, declined, or purged debts
  IF OLD.status IN ('settled', 'declined', 'purged') AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'Invalid state transition: Cannot modify status of a % transaction.', OLD.status
      USING ERRCODE = '42501';
  END IF;

  -- Block borrower from manually marking a debt as settled
  IF NEW.status = 'settled' AND OLD.status != 'settled' AND v_caller_id != OLD.lender_id THEN
    RAISE EXCEPTION 'Unauthorized: Only the lender can settle this transaction.'
      USING ERRCODE = '42501';
  END IF;

  -- Lock core structural & financial columns once no longer pending
  IF OLD.status != 'pending' THEN
    IF NEW.lender_id IS DISTINCT FROM OLD.lender_id
       OR NEW.borrower_id IS DISTINCT FROM OLD.borrower_id
       OR NEW.created_by IS DISTINCT FROM OLD.created_by
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
       OR NEW.accepted_at IS DISTINCT FROM OLD.accepted_at
       OR NEW.due_date IS DISTINCT FROM OLD.due_date
       OR NEW.principal IS DISTINCT FROM OLD.principal
       OR NEW.currency IS DISTINCT FROM OLD.currency
       OR NEW.interest_type IS DISTINCT FROM OLD.interest_type
       OR NEW.interest_rate IS DISTINCT FROM OLD.interest_rate
       OR NEW.compound_freq IS DISTINCT FROM OLD.compound_freq
    THEN
      RAISE EXCEPTION 'Immutable ledger terms: Agreement parties, dates, and financial terms cannot be modified after acceptance.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_debt_state_integrity ON public.debts;
CREATE TRIGGER trg_enforce_debt_state_integrity
  BEFORE UPDATE ON public.debts
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_debt_state_integrity();

-- PAYMENTS: Remove unverified secondary_emails/phone lender impersonation
CREATE OR REPLACE FUNCTION public.enforce_payment_verification_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_debt RECORD;
  v_is_admin BOOLEAN := false;
  v_is_authorized_lender BOOLEAN := false;
  v_auth_email TEXT;
  v_email_confirmed TIMESTAMPTZ;
BEGIN
  IF v_caller_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_debt FROM public.debts WHERE id = NEW.debt_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Associated debt record not found.' USING ERRCODE = 'P0002';
  END IF;

  v_is_admin := public.is_current_user_admin();
  IF v_is_admin THEN
    RETURN NEW;
  END IF;

  IF v_caller_id = v_debt.lender_id THEN
    v_is_authorized_lender := true;
  ELSE
    SELECT lower(trim(email)), email_confirmed_at
    INTO v_auth_email, v_email_confirmed
    FROM auth.users WHERE id = v_caller_id;

    IF v_auth_email IS NOT NULL AND v_email_confirmed IS NOT NULL THEN
      IF EXISTS (
        SELECT 1 FROM public.profiles lp
        WHERE lp.id = v_debt.lender_id
          AND COALESCE(lp.is_shadow, false) = true
          AND lower(lp.email) = v_auth_email
      ) THEN
        v_is_authorized_lender := true;
      END IF;
    END IF;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF v_debt.status IN ('pending', 'declined', 'purged') THEN
      RAISE EXCEPTION 'Cannot record repayments on a % transaction. The agreement must be active first.', v_debt.status
        USING ERRCODE = '42501';
    END IF;

    IF NOT v_is_authorized_lender THEN
      NEW.is_verified := false;
      NEW.verified_by := NULL;
      NEW.verified_at := NULL;
    END IF;

    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF (NEW.is_verified IS DISTINCT FROM OLD.is_verified OR NEW.verified_by IS DISTINCT FROM OLD.verified_by)
       AND NOT v_is_authorized_lender
    THEN
      RAISE EXCEPTION 'Unauthorized: Only the lender can verify repayments.'
        USING ERRCODE = '42501';
    END IF;

    IF OLD.is_verified = true AND NEW.amount IS DISTINCT FROM OLD.amount THEN
      RAISE EXCEPTION 'Immutable payment: Verified repayment amounts cannot be modified.'
        USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_payment_verification_integrity ON public.payments;
CREATE TRIGGER trg_enforce_payment_verification_integrity
  BEFORE INSERT OR UPDATE ON public.payments
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_payment_verification_integrity();

-- Prevent non-admin deletion of verified payments (Trigger + RLS)
CREATE OR REPLACE FUNCTION public.prevent_verified_payment_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND COALESCE(OLD.is_verified, false) = true AND NOT public.is_current_user_admin() THEN
    RAISE EXCEPTION 'Immutable payment: Verified repayment records cannot be deleted.'
      USING ERRCODE = '42501';
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_verified_payment_delete ON public.payments;
CREATE TRIGGER trg_prevent_verified_payment_delete
  BEFORE DELETE ON public.payments
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_verified_payment_delete();

DROP POLICY IF EXISTS "payments_insert" ON public.payments;
CREATE POLICY "payments_insert" ON public.payments
  FOR INSERT TO authenticated
  WITH CHECK (
    paid_by = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.debts d
      WHERE d.id = debt_id
        AND (d.lender_id = auth.uid() OR d.borrower_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS "payments_delete" ON public.payments;
CREATE POLICY "payments_delete" ON public.payments
  FOR DELETE TO authenticated
  USING (
    public.is_current_user_admin()
    OR (
      COALESCE(is_verified, false) = false
      AND (
        paid_by = auth.uid()
        OR debt_id IN (SELECT id FROM public.debts WHERE lender_id = auth.uid())
      )
    )
  );

-- Auto-settle trigger wired to unified calculate_debt_obligation()
CREATE OR REPLACE FUNCTION public.auto_settle_debt_on_payment_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_target_debt_id UUID := COALESCE(NEW.debt_id, OLD.debt_id);
  v_debt_status TEXT;
  v_remaining NUMERIC(15,2);
BEGIN
  IF v_target_debt_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT status INTO v_debt_status FROM public.debts WHERE id = v_target_debt_id;
  IF NOT FOUND OR v_debt_status != 'active' THEN
    RETURN NEW;
  END IF;

  v_remaining := public.calculate_debt_obligation(v_target_debt_id, NOW());
  IF v_remaining <= 0.01 THEN
    PERFORM set_config('debtsync.internal_auto_settle', '1', true);
    UPDATE public.debts
    SET status = 'settled',
        settled_at = COALESCE(settled_at, NOW()),
        updated_at = NOW()
    WHERE id = v_target_debt_id AND status = 'active';
    PERFORM set_config('debtsync.internal_auto_settle', '0', true);
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_payments_auto_settle_debt ON public.payments;
CREATE TRIGGER trg_payments_auto_settle_debt
  AFTER INSERT OR UPDATE OF is_verified, amount ON public.payments
  FOR EACH ROW
  EXECUTE FUNCTION public.auto_settle_debt_on_payment_change();

-- Drop ALL ambiguous overloads of verify_repayment & verify_all_repayments
DROP FUNCTION IF EXISTS public.verify_repayment(UUID);
DROP FUNCTION IF EXISTS public.verify_repayment(UUID, BOOLEAN);
DROP FUNCTION IF EXISTS public.verify_repayment(UUID, TEXT);
DROP FUNCTION IF EXISTS public.verify_repayment(UUID, TEXT, BOOLEAN);
DROP FUNCTION IF EXISTS public.verify_repayment(UUID, TEXT, BOOLEAN, BOOLEAN, JSONB);
DROP FUNCTION IF EXISTS public.verify_all_repayments(UUID[]);
DROP FUNCTION IF EXISTS public.verify_all_repayments(UUID[], TEXT);

CREATE OR REPLACE FUNCTION public.verify_repayment(
  p_payment_id UUID,
  p_decision TEXT DEFAULT 'accepted',
  p_should_settle BOOLEAN DEFAULT NULL,
  p_suppress_notification BOOLEAN DEFAULT false,
  p_extra_details JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_payment RECORD;
  v_debt RECORD;
  v_total_verified NUMERIC(15, 2) := 0;
  v_remaining NUMERIC(15, 2) := 0;
  v_settled BOOLEAN := false;
  v_disputed_note TEXT;
  v_decision TEXT;
  v_is_lender BOOLEAN := false;
  v_auth_email TEXT;
  v_email_confirmed TIMESTAMPTZ;
  v_log_details JSONB;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not authenticated');
  END IF;

  SELECT * INTO v_payment FROM public.payments WHERE id = p_payment_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Payment record not found');
  END IF;

  SELECT * INTO v_debt FROM public.debts WHERE id = v_payment.debt_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Associated debt not found');
  END IF;

  IF v_debt.lender_id = v_user_id OR public.is_current_user_admin() THEN
    v_is_lender := true;
  ELSE
    SELECT lower(trim(email)), email_confirmed_at
    INTO v_auth_email, v_email_confirmed
    FROM auth.users WHERE id = v_user_id;

    IF v_auth_email IS NOT NULL AND v_email_confirmed IS NOT NULL THEN
      IF EXISTS (
        SELECT 1 FROM public.profiles lp
        WHERE lp.id = v_debt.lender_id
          AND COALESCE(lp.is_shadow, false) = true
          AND lower(lp.email) = v_auth_email
      ) THEN
        v_is_lender := true;
      END IF;
    END IF;
  END IF;

  IF NOT v_is_lender THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only the lender or an administrator can verify or dispute repayments');
  END IF;

  v_decision := lower(trim(COALESCE(p_decision, 'accepted')));

  IF v_decision IN ('declined', 'disputed', 'reject', 'dispute') THEN
    v_disputed_note := COALESCE(v_payment.note, '');
    IF v_disputed_note NOT LIKE '%[DISPUTED]%' THEN
      v_disputed_note := CASE
        WHEN length(trim(v_disputed_note)) > 0 THEN v_disputed_note || ' [DISPUTED]'
        ELSE 'Disputed by lender [DISPUTED]'
      END;
    END IF;

    UPDATE public.payments
    SET is_verified = false, verified_by = v_user_id, verified_at = NOW(), note = v_disputed_note
    WHERE id = p_payment_id;

    v_log_details := jsonb_build_object(
      'payment_id', p_payment_id,
      'amount', v_payment.amount,
      'note', v_disputed_note,
      'disputed_by', v_user_id,
      'suppress_notification', COALESCE(p_suppress_notification, false)
    );
    IF p_extra_details IS NOT NULL THEN
      v_log_details := v_log_details || p_extra_details;
    END IF;

    INSERT INTO public.activity_log (debt_id, user_id, action, details)
    VALUES (v_debt.id, v_user_id, 'payment_disputed', v_log_details);

    RETURN jsonb_build_object('success', true, 'disputed', true, 'debt_settled', false, 'amount', v_payment.amount, 'debt_id', v_debt.id);
  END IF;

  UPDATE public.payments
  SET is_verified = true, verified_by = v_user_id, verified_at = NOW()
  WHERE id = p_payment_id;

  SELECT COALESCE(SUM(amount), 0) INTO v_total_verified
  FROM public.payments
  WHERE debt_id = v_debt.id
    AND is_verified = true
    AND NOT (COALESCE(note, '') LIKE '%[DISPUTED]%');

  v_remaining := public.calculate_debt_obligation(v_debt.id, NOW());
  IF p_should_settle IS NOT NULL THEN
    v_settled := p_should_settle;
  ELSE
    v_settled := (v_remaining <= 0.01);
  END IF;

  IF v_settled AND v_debt.status != 'settled' THEN
    PERFORM set_config('debtsync.internal_auto_settle', '1', true);
    UPDATE public.debts
    SET status = 'settled', settled_at = COALESCE(settled_at, NOW()), updated_at = NOW()
    WHERE id = v_debt.id;
    PERFORM set_config('debtsync.internal_auto_settle', '0', true);
  END IF;

  v_log_details := jsonb_build_object(
    'payment_id', p_payment_id,
    'amount', v_payment.amount,
    'debt_settled', v_settled,
    'verified_by', v_user_id,
    'suppress_notification', COALESCE(p_suppress_notification, false)
  );
  IF p_extra_details IS NOT NULL THEN
    v_log_details := v_log_details || p_extra_details;
  END IF;

  INSERT INTO public.activity_log (debt_id, user_id, action, details)
  VALUES (v_debt.id, v_user_id, 'payment_verified', v_log_details);

  RETURN jsonb_build_object(
    'success', true,
    'verified', true,
    'debt_settled', v_settled,
    'total_verified', v_total_verified,
    'remaining', v_remaining,
    'amount', v_payment.amount,
    'debt_id', v_debt.id
  );
EXCEPTION
  WHEN OTHERS THEN
    PERFORM set_config('debtsync.internal_auto_settle', '0', true);
    RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$$;

-- Fix IDOR in verify_all_repayments: authorize rows BEFORE summing or building breakdown
CREATE OR REPLACE FUNCTION public.verify_all_repayments(
  p_payment_ids UUID[],
  p_decision TEXT DEFAULT 'accepted'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_is_admin BOOLEAN := false;
  v_auth_email TEXT;
  v_email_confirmed TIMESTAMPTZ;
  v_authorized_ids UUID[] := ARRAY[]::UUID[];
  v_pid UUID;
  v_processed_count INTEGER := 0;
  v_total_amount NUMERIC(15, 2) := 0;
  v_breakdown JSONB := '[]'::jsonb;
  v_last_res JSONB;
  v_idx INTEGER := 0;
  v_total_items INTEGER := 0;
  v_p_row RECORD;
  v_extra JSONB;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not authenticated');
  END IF;

  IF p_payment_ids IS NULL OR COALESCE(array_length(p_payment_ids, 1), 0) = 0 THEN
    RETURN jsonb_build_object('success', true, 'verified_count', 0, 'total_amount', 0);
  END IF;

  v_is_admin := public.is_current_user_admin();
  SELECT lower(trim(email)), email_confirmed_at
  INTO v_auth_email, v_email_confirmed
  FROM auth.users WHERE id = v_user_id;

  -- Strictly filter to authorized lender rows BEFORE summing or disclosing breakdown
  FOR v_p_row IN
    SELECT p.id, p.amount, p.debt_id, d.principal, d.interest_rate
    FROM public.payments p
    JOIN public.debts d ON d.id = p.debt_id
    LEFT JOIN public.profiles lp ON lp.id = d.lender_id
    WHERE p.id = ANY(p_payment_ids)
      AND (
        v_is_admin
        OR d.lender_id = v_user_id
        OR (
          v_auth_email IS NOT NULL
          AND v_email_confirmed IS NOT NULL
          AND COALESCE(lp.is_shadow, false) = true
          AND lower(lp.email) = v_auth_email
        )
      )
  LOOP
    v_authorized_ids := array_append(v_authorized_ids, v_p_row.id);
    v_total_amount := v_total_amount + COALESCE(v_p_row.amount, 0);
    v_breakdown := v_breakdown || jsonb_build_array(
      jsonb_build_object(
        'payment_id', v_p_row.id,
        'debt_id', v_p_row.debt_id,
        'allocated', v_p_row.amount,
        'principal', v_p_row.principal,
        'rate', COALESCE(v_p_row.interest_rate, 0)
      )
    );
  END LOOP;

  v_total_items := COALESCE(array_length(v_authorized_ids, 1), 0);
  IF v_total_items = 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'No authorized payments found to verify.');
  END IF;

  FOREACH v_pid IN ARRAY v_authorized_ids LOOP
    v_idx := v_idx + 1;
    IF v_total_items > 1 AND v_idx = 1 THEN
      v_extra := jsonb_build_object(
        'is_bulk', true,
        'total_bulk_amount', v_total_amount,
        'allocations_count', v_total_items,
        'breakdown', v_breakdown
      );
      v_last_res := public.verify_repayment(v_pid, p_decision, NULL, false, v_extra);
    ELSE
      v_last_res := public.verify_repayment(v_pid, p_decision, NULL, v_total_items > 1, NULL);
    END IF;

    IF COALESCE((v_last_res->>'success')::boolean, false) = true THEN
      v_processed_count := v_processed_count + 1;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'verified_count', v_processed_count,
    'total_requested', array_length(p_payment_ids, 1),
    'total_amount', v_total_amount
  );
EXCEPTION
  WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$$;

GRANT EXECUTE ON FUNCTION public.verify_repayment(UUID, TEXT, BOOLEAN, BOOLEAN, JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.verify_all_repayments(UUID[], TEXT) TO authenticated, service_role;

-- Scope auto_settle_cleared_debts to caller's own debts (or all for service_role)
CREATE OR REPLACE FUNCTION public.auto_settle_cleared_debts()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_debt RECORD;
  v_caller_id UUID := auth.uid();
  v_settled_ids UUID[] := ARRAY[]::UUID[];
BEGIN
  PERFORM set_config('debtsync.internal_auto_settle', '1', true);

  FOR v_debt IN
    SELECT id FROM public.debts
    WHERE status = 'active'
      AND (v_caller_id IS NULL OR lender_id = v_caller_id OR borrower_id = v_caller_id)
  LOOP
    IF public.calculate_debt_obligation(v_debt.id, NOW()) <= 0.01 THEN
      UPDATE public.debts
      SET status = 'settled', settled_at = COALESCE(settled_at, NOW()), updated_at = NOW()
      WHERE id = v_debt.id AND status = 'active';
      v_settled_ids := array_append(v_settled_ids, v_debt.id);
    END IF;
  END LOOP;

  PERFORM set_config('debtsync.internal_auto_settle', '0', true);

  RETURN jsonb_build_object(
    'success', true,
    'settled_count', COALESCE(array_length(v_settled_ids, 1), 0),
    'settled_debt_ids', v_settled_ids
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.auto_settle_cleared_debts() TO authenticated, service_role;

-- CONTACT REQUESTS: Only receiver can update; sender can delete own pending
DROP POLICY IF EXISTS "contact_requests_update" ON public.contact_requests;
CREATE POLICY "contact_requests_update" ON public.contact_requests
  FOR UPDATE TO authenticated
  USING (receiver_id = auth.uid())
  WITH CHECK (receiver_id = auth.uid());

DROP POLICY IF EXISTS "contact_requests_delete" ON public.contact_requests;
CREATE POLICY "contact_requests_delete" ON public.contact_requests
  FOR DELETE TO authenticated
  USING (sender_id = auth.uid() AND status = 'pending');

-- ACTIVITY LOG: Block non-admins from inserting ADMIN_% or forged debt_id = NULL rows
DROP POLICY IF EXISTS "activity_insert" ON public.activity_log;
CREATE POLICY "activity_insert" ON public.activity_log
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_current_user_admin()
    OR (
      user_id = auth.uid()
      AND action NOT LIKE 'ADMIN_%'
      AND (
        (
          debt_id IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM public.debts d
            WHERE d.id = debt_id
              AND (d.lender_id = auth.uid() OR d.borrower_id = auth.uid() OR d.created_by = auth.uid())
          )
        )
        OR (
          debt_id IS NULL
          AND action IN ('debt_cancelled_by_creator', 'profile_updated', 'settings_updated', 'contact_added', 'contact_removed')
        )
      )
    )
  );

-- DELETE USER ACCOUNT: Use tombstone UUID for created_by on reassigned settled debts
CREATE OR REPLACE FUNCTION public.delete_user_account()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_active_debt_count INT := 0;
  v_tombstone_id CONSTANT UUID := '00000000-0000-0000-0000-000000000001'::UUID;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not authenticated');
  END IF;

  SELECT COUNT(*) INTO v_active_debt_count
  FROM public.debts
  WHERE (lender_id = v_user_id OR borrower_id = v_user_id)
    AND status IN ('active', 'pending', 'disputed');

  IF v_active_debt_count > 0 THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Account deletion blocked: You still have ' || v_active_debt_count || ' active or pending debt(s). All obligations must be settled first.'
    );
  END IF;

  INSERT INTO public.profiles (
    id, email, full_name, is_shadow, is_isolated, is_purged, isolation_reason
  )
  VALUES (
    v_tombstone_id, 'purged-account@debtsync.local', 'Purged Account', true, true, true,
    'System tombstone profile for deleted/purged accounts'
  )
  ON CONFLICT (id) DO NOTHING;

  DELETE FROM public.debts
  WHERE (lender_id = v_user_id OR borrower_id = v_user_id) AND status = 'declined';

  DELETE FROM public.debts
  WHERE (lender_id = v_user_id AND borrower_id IN (v_user_id, v_tombstone_id))
     OR (borrower_id = v_user_id AND lender_id IN (v_user_id, v_tombstone_id));

  UPDATE public.debts SET lender_id = v_tombstone_id, created_by = v_tombstone_id WHERE lender_id = v_user_id;
  UPDATE public.debts SET borrower_id = v_tombstone_id, created_by = v_tombstone_id WHERE borrower_id = v_user_id;
  UPDATE public.debts SET created_by = v_tombstone_id WHERE created_by = v_user_id;
  UPDATE public.payments SET paid_by = v_tombstone_id WHERE paid_by = v_user_id;
  UPDATE public.payments SET verified_by = NULL WHERE verified_by = v_user_id;
  UPDATE public.activity_log SET user_id = NULL WHERE user_id = v_user_id;

  DELETE FROM public.contact_requests WHERE sender_id = v_user_id OR receiver_id = v_user_id;
  DELETE FROM public.contacts WHERE owner_id = v_user_id OR contact_id = v_user_id;
  DELETE FROM public.user_settings WHERE user_id = v_user_id;
  DELETE FROM public.profiles WHERE id = v_user_id;
  DELETE FROM auth.users WHERE id = v_user_id;

  RETURN jsonb_build_object('success', true);
EXCEPTION
  WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$$;

GRANT EXECUTE ON FUNCTION public.delete_user_account() TO authenticated;

-- STORAGE.OBJECTS (avatars bucket): Scope mutations to user's own folder
DROP POLICY IF EXISTS "Authenticated Avatar Upload" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated Avatar Update" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated Avatar Delete" ON storage.objects;

CREATE POLICY "Authenticated Avatar Upload"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

CREATE POLICY "Authenticated Avatar Update"
  ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = auth.uid()::text
  )
  WITH CHECK (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

CREATE POLICY "Authenticated Avatar Delete"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

-- ═══════════════════════════════════════════════════════════════════════════
-- 9. HARDEN 014 ADMIN RPCs (is_current_user_admin + self/super-admin/tombstone guards)
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.admin_toggle_user_isolation(
  target_user_id UUID,
  isolate BOOLEAN,
  reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_tombstone_id CONSTANT UUID := '00000000-0000-0000-0000-000000000001'::UUID;
  v_target RECORD;
BEGIN
  IF NOT public.is_current_user_admin() THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized. Administrator privileges required.');
  END IF;
  IF target_user_id = auth.uid() THEN
    RETURN jsonb_build_object('success', false, 'error', 'Administrators cannot isolate their own account.');
  END IF;
  IF target_user_id = v_tombstone_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Protected system tombstone profile cannot be modified.');
  END IF;

  SELECT id, COALESCE(is_super_admin, false) AS is_super_admin INTO v_target
  FROM public.profiles WHERE id = target_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'User profile not found.');
  END IF;
  IF v_target.is_super_admin THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot isolate a super-admin account.');
  END IF;

  UPDATE public.profiles
  SET
    is_isolated = isolate,
    isolation_reason = CASE WHEN isolate THEN COALESCE(reason, 'Isolated by platform administrator for security review.') ELSE NULL END
  WHERE id = target_user_id;

  INSERT INTO public.activity_log (user_id, action, details)
  VALUES (
    auth.uid(),
    CASE WHEN isolate THEN 'ADMIN_USER_ISOLATED' ELSE 'ADMIN_USER_RESTORED' END,
    jsonb_build_object('target_user_id', target_user_id, 'isolated', isolate, 'reason', reason, 'timestamp', now())
  );

  RETURN jsonb_build_object('success', true, 'message', CASE WHEN isolate THEN 'User account placed in isolation.' ELSE 'User account restored from isolation.' END);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_toggle_user_verification(
  target_user_id UUID,
  verified BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_tombstone_id CONSTANT UUID := '00000000-0000-0000-0000-000000000001'::UUID;
  v_target RECORD;
BEGIN
  IF NOT public.is_current_user_admin() THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized. Administrator privileges required.');
  END IF;
  IF target_user_id = auth.uid() THEN
    RETURN jsonb_build_object('success', false, 'error', 'Administrators cannot modify verification on their own account.');
  END IF;
  IF target_user_id = v_tombstone_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Protected system tombstone profile cannot be modified.');
  END IF;

  SELECT id, COALESCE(is_super_admin, false) AS is_super_admin INTO v_target
  FROM public.profiles WHERE id = target_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'User profile not found.');
  END IF;
  IF v_target.is_super_admin THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot modify verification on a super-admin account.');
  END IF;

  UPDATE public.profiles
  SET is_verified = verified, needs_reverification = false
  WHERE id = target_user_id;

  INSERT INTO public.activity_log (user_id, action, details)
  VALUES (
    auth.uid(),
    CASE WHEN verified THEN 'ADMIN_USER_VERIFIED' ELSE 'ADMIN_USER_UNVERIFIED' END,
    jsonb_build_object('target_user_id', target_user_id, 'verified', verified, 'timestamp', now())
  );

  RETURN jsonb_build_object('success', true, 'message', CASE WHEN verified THEN 'User marked as Admin-Verified.' ELSE 'User verification cleared.' END);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_force_reverification(target_user_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_tombstone_id CONSTANT UUID := '00000000-0000-0000-0000-000000000001'::UUID;
  v_target RECORD;
BEGIN
  IF NOT public.is_current_user_admin() THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized. Administrator privileges required.');
  END IF;
  IF target_user_id = auth.uid() THEN
    RETURN jsonb_build_object('success', false, 'error', 'Administrators cannot force reverification on their own account.');
  END IF;
  IF target_user_id = v_tombstone_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Protected system tombstone profile cannot be modified.');
  END IF;

  SELECT id, COALESCE(is_super_admin, false) AS is_super_admin INTO v_target
  FROM public.profiles WHERE id = target_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'User profile not found.');
  END IF;
  IF v_target.is_super_admin THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot force reverification on a super-admin account.');
  END IF;

  UPDATE public.profiles
  SET needs_reverification = true, is_verified = false
  WHERE id = target_user_id;

  INSERT INTO public.activity_log (user_id, action, details)
  VALUES (
    auth.uid(),
    'ADMIN_FORCE_REVERIFICATION',
    jsonb_build_object('target_user_id', target_user_id, 'timestamp', now())
  );

  RETURN jsonb_build_object('success', true, 'message', 'Reverification requirement flagged for user.');
END;
$$;

DROP FUNCTION IF EXISTS public.admin_delete_user(UUID);
DROP FUNCTION IF EXISTS public.admin_delete_user(UUID, BOOLEAN);

CREATE OR REPLACE FUNCTION public.admin_delete_user(
  target_user_id UUID,
  p_force_cascade BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_target_profile RECORD;
  v_active_debts_count INT := 0;
  v_total_debts_count INT := 0;
  v_tombstone_id CONSTANT UUID := '00000000-0000-0000-0000-000000000001'::UUID;
  v_preserved_debts_count INT := 0;
  v_purge_notice TEXT;
BEGIN
  IF NOT public.is_current_user_admin() THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Admin privileges required.');
  END IF;

  IF target_user_id = auth.uid() THEN
    RETURN jsonb_build_object('success', false, 'error', 'Administrators cannot purge their own account via this tool.');
  END IF;

  IF target_user_id = v_tombstone_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'System Protection: The Purged Account tombstone profile cannot be deleted.');
  END IF;

  SELECT * INTO v_target_profile FROM public.profiles WHERE id = target_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Target profile not found.');
  END IF;

  IF COALESCE(v_target_profile.is_super_admin, false) OR COALESCE(v_target_profile.is_admin, false) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot delete an administrator or super-admin account.');
  END IF;

  SELECT COUNT(*) INTO v_active_debts_count
  FROM public.debts
  WHERE (lender_id = target_user_id OR borrower_id = target_user_id)
    AND status IN ('active', 'pending');

  SELECT COUNT(*) INTO v_total_debts_count
  FROM public.debts
  WHERE (lender_id = target_user_id OR borrower_id = target_user_id);

  IF v_active_debts_count > 0 AND NOT p_force_cascade THEN
    RETURN jsonb_build_object(
      'success', false,
      'has_active_debts', true,
      'active_count', v_active_debts_count,
      'total_count', v_total_debts_count,
      'error', 'Cannot purge account: user has ' || v_active_debts_count || ' active transaction(s). Force cascade confirmation required.'
    );
  END IF;

  DELETE FROM public.debts
  WHERE (lender_id = target_user_id AND borrower_id IN (target_user_id, v_tombstone_id))
     OR (borrower_id = target_user_id AND lender_id IN (target_user_id, v_tombstone_id));

  v_purge_notice := '[TRANSACTION PURGED BY ADMIN: Counterparty account (' || COALESCE(v_target_profile.full_name, v_target_profile.email, 'User') || ') was purged by an administrator. For inquiries or disputes, contact support@satya-nayak.dev]';

  WITH updated_lender AS (
    UPDATE public.debts
    SET status = 'purged', lender_id = v_tombstone_id,
        created_by = CASE WHEN created_by = target_user_id THEN v_tombstone_id ELSE created_by END,
        notes = CASE WHEN COALESCE(notes, '') LIKE '%[TRANSACTION PURGED BY ADMIN%' THEN notes ELSE v_purge_notice || COALESCE(E'\n' || notes, '') END,
        updated_at = NOW()
    WHERE lender_id = target_user_id
    RETURNING id
  ),
  updated_borrower AS (
    UPDATE public.debts
    SET status = 'purged', borrower_id = v_tombstone_id,
        created_by = CASE WHEN created_by = target_user_id THEN v_tombstone_id ELSE created_by END,
        notes = CASE WHEN COALESCE(notes, '') LIKE '%[TRANSACTION PURGED BY ADMIN%' THEN notes ELSE v_purge_notice || COALESCE(E'\n' || notes, '') END,
        updated_at = NOW()
    WHERE borrower_id = target_user_id
    RETURNING id
  )
  SELECT (SELECT count(*) FROM updated_lender) + (SELECT count(*) FROM updated_borrower)
  INTO v_preserved_debts_count;

  UPDATE public.debts SET created_by = v_tombstone_id WHERE created_by = target_user_id;
  UPDATE public.payments SET paid_by = v_tombstone_id WHERE paid_by = target_user_id;
  UPDATE public.payments SET verified_by = NULL WHERE verified_by = target_user_id;
  UPDATE public.activity_log SET user_id = NULL WHERE user_id = target_user_id;

  DELETE FROM public.contact_requests WHERE sender_id = target_user_id OR receiver_id = target_user_id;
  DELETE FROM public.contacts WHERE owner_id = target_user_id OR contact_id = target_user_id;
  DELETE FROM public.user_settings WHERE user_id = target_user_id;
  DELETE FROM public.profiles WHERE id = target_user_id;

  BEGIN
    DELETE FROM auth.users WHERE id = target_user_id;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  INSERT INTO public.activity_log (user_id, action, details)
  VALUES (
    auth.uid(),
    'ADMIN_USER_PURGED',
    jsonb_build_object(
      'target_user_id', target_user_id,
      'target_email', v_target_profile.email,
      'target_name', v_target_profile.full_name,
      'target_phone', v_target_profile.phone,
      'preserved_counterparty_debts', v_preserved_debts_count,
      'active_debts_count', v_active_debts_count,
      'admin_id', auth.uid(),
      'support_contact', 'support@satya-nayak.dev',
      'purged_at', NOW()
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'message', 'User account successfully purged. Counterparty transactions preserved and marked as (Transaction purged by admin).',
    'purged_debts_count', v_preserved_debts_count
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_toggle_user_isolation(UUID, BOOLEAN, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_toggle_user_verification(UUID, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_force_reverification(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_delete_user(UUID, BOOLEAN) TO authenticated, service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 10. PERFORMANCE & SECURITY INDEXES
-- ═══════════════════════════════════════════════════════════════════════════

CREATE INDEX IF NOT EXISTS idx_debts_active_due_date
  ON public.debts(due_date)
  WHERE status = 'active' AND due_date IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_debts_created_by ON public.debts(created_by);
CREATE INDEX IF NOT EXISTS idx_debts_status ON public.debts(status);
CREATE INDEX IF NOT EXISTS idx_payments_paid_by ON public.payments(paid_by);
CREATE INDEX IF NOT EXISTS idx_payments_verified_by ON public.payments(verified_by);
CREATE INDEX IF NOT EXISTS idx_contacts_contact_id ON public.contacts(contact_id);
CREATE INDEX IF NOT EXISTS idx_activity_log_user_created ON public.activity_log(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_log_debt_action_created ON public.activity_log(debt_id, action, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_profiles_email_lower ON public.profiles(lower(email));
CREATE INDEX IF NOT EXISTS idx_profiles_shadow_created_by
  ON public.profiles(created_by)
  WHERE COALESCE(is_shadow, false) = true;
