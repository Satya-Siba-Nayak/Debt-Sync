-- ═══════════════════════════════════════════════════════════════════════════
-- Migration 034: PostgreSQL Performance Indexes, InitPlan RLS & Hot RPC Optimization
-- ═══════════════════════════════════════════════════════════════════════════
-- Idempotent migration safe on top of 001–033.
-- Preserves all existing permissions, security invariants, function signatures,
-- and JSONB return shapes.
--
-- Sections:
--   1. Normalize profiles.is_shadow to NOT NULL DEFAULT false
--   2. Missing composite/partial/covering indexes & drop superseded/low-cardinality indexes
--   3. STABLE SECURITY DEFINER InitPlan helper functions
--   4. Upgrade active RLS policies to InitPlan & merge duplicate permissive SELECT policies
--   5. Optimize hot RPCs (trust score CTE + batch auth, auto-settle, verify_repayment,
--      reminders, check_can_request_debt)
-- ═══════════════════════════════════════════════════════════════════════════

-- ═══════════════════════════════════════════════════════════════════════════
-- 1. FIX profiles.is_shadow NULLABLE PARTIAL-INDEX MISMATCH
-- ═══════════════════════════════════════════════════════════════════════════

UPDATE public.profiles
SET is_shadow = false
WHERE is_shadow IS NULL;

ALTER TABLE public.profiles
  ALTER COLUMN is_shadow SET DEFAULT false,
  ALTER COLUMN is_shadow SET NOT NULL;

-- ═══════════════════════════════════════════════════════════════════════════
-- 2. COMPOSITE, PARTIAL & COVERING INDEXES (AND DROP SUPERSEDED ONES)
-- ═══════════════════════════════════════════════════════════════════════════

-- 2a. public.debts
CREATE INDEX IF NOT EXISTS idx_debts_lender_borrower_status
  ON public.debts(lender_id, borrower_id, status);

CREATE INDEX IF NOT EXISTS idx_debts_borrower_lender_status
  ON public.debts(borrower_id, lender_id, status);

CREATE INDEX IF NOT EXISTS idx_debts_lender_created_desc
  ON public.debts(lender_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_debts_borrower_created_desc
  ON public.debts(borrower_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_debts_created_by_status_created_desc
  ON public.debts(created_by, status, created_at DESC);

-- 2b. public.payments
CREATE INDEX IF NOT EXISTS idx_payments_debt_verified_created_inc_amt
  ON public.payments(debt_id, is_verified, created_at DESC)
  INCLUDE (amount);

CREATE INDEX IF NOT EXISTS idx_payments_debt_unverified_created_desc
  ON public.payments(debt_id, created_at DESC)
  WHERE is_verified = false;

CREATE INDEX IF NOT EXISTS idx_payments_created_at_desc
  ON public.payments(created_at DESC);

-- 2c. public.profiles
CREATE INDEX IF NOT EXISTS idx_profiles_normalized_phone_all
  ON public.profiles(public.normalize_phone(phone))
  WHERE phone IS NOT NULL AND phone != '';

CREATE INDEX IF NOT EXISTS idx_profiles_created_by_not_null
  ON public.profiles(created_by)
  WHERE created_by IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_profiles_created_at_desc
  ON public.profiles(created_at DESC);

-- 2d. public.contact_requests
CREATE INDEX IF NOT EXISTS idx_contact_requests_receiver_sender
  ON public.contact_requests(receiver_id, sender_id);

CREATE INDEX IF NOT EXISTS idx_contact_requests_receiver_pending_created_desc
  ON public.contact_requests(receiver_id, created_at DESC)
  WHERE status = 'pending';

-- 2e. public.groups
CREATE UNIQUE INDEX IF NOT EXISTS idx_groups_invite_code_lower
  ON public.groups(lower(invite_code));

-- 2f. public.group_members
CREATE INDEX IF NOT EXISTS idx_group_members_user_group
  ON public.group_members(user_id, group_id);

CREATE INDEX IF NOT EXISTS idx_group_members_group_joined_asc
  ON public.group_members(group_id, joined_at ASC);

CREATE INDEX IF NOT EXISTS idx_group_members_group_admin
  ON public.group_members(group_id, user_id)
  WHERE role = 'admin';

DROP INDEX IF EXISTS public.idx_group_members_user_id;
DROP INDEX IF EXISTS public.idx_group_members_group_id;

-- 2g. public.group_expenses
CREATE INDEX IF NOT EXISTS idx_group_expenses_group_pending_created_inc_payer
  ON public.group_expenses(group_id, created_at DESC)
  INCLUDE (paid_by)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_group_expenses_group_date_created_desc
  ON public.group_expenses(group_id, expense_date DESC, created_at DESC);

DROP INDEX IF EXISTS public.idx_group_expenses_group_id;
DROP INDEX IF EXISTS public.idx_group_expenses_status;

-- 2h. public.group_expense_votes
CREATE INDEX IF NOT EXISTS idx_group_expense_votes_voter_group_expense
  ON public.group_expense_votes(voter_id, group_id, expense_id);

DROP INDEX IF EXISTS public.idx_group_expense_votes_expense_id;
DROP INDEX IF EXISTS public.idx_group_expense_votes_voter_id;

-- 2i. public.group_settlements
CREATE INDEX IF NOT EXISTS idx_group_settlements_group_created_desc
  ON public.group_settlements(group_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_group_settlements_group_unverified_created_desc
  ON public.group_settlements(group_id, created_at DESC)
  WHERE is_verified = false;

CREATE INDEX IF NOT EXISTS idx_group_settlements_verified_by
  ON public.group_settlements(verified_by)
  WHERE verified_by IS NOT NULL;

DROP INDEX IF EXISTS public.idx_group_settlements_group_id;
DROP INDEX IF EXISTS public.idx_group_settlements_verified;

-- 2j. public.debt_edit_suggestions
CREATE INDEX IF NOT EXISTS idx_debt_edit_suggestions_debt_created_desc
  ON public.debt_edit_suggestions(debt_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_debt_edit_suggestions_debt_pending_created_desc
  ON public.debt_edit_suggestions(debt_id, created_at DESC)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_debt_edit_suggestions_responded_by
  ON public.debt_edit_suggestions(responded_by)
  WHERE responded_by IS NOT NULL;

DROP INDEX IF EXISTS public.idx_debt_edit_suggestions_debt_id;
DROP INDEX IF EXISTS public.idx_debt_edit_suggestions_debt_pending;
DROP INDEX IF EXISTS public.idx_debt_edit_suggestions_status;

-- 2k. public.push_subscriptions
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_last_used_created_desc
  ON public.push_subscriptions(user_id, last_used_at DESC, created_at DESC);

DROP INDEX IF EXISTS public.idx_push_subscriptions_user;

-- ═══════════════════════════════════════════════════════════════════════════
-- 3. STABLE SECURITY DEFINER INITPLAN HELPERS
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.is_current_user_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
  SELECT COALESCE(
    (
      SELECT (COALESCE(is_admin, false) OR COALESCE(is_super_admin, false))
      FROM public.profiles
      WHERE id = (SELECT auth.uid())
    ),
    false
  );
$$;

CREATE OR REPLACE FUNCTION public.is_current_user_isolated()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
  SELECT COALESCE(
    (
      SELECT COALESCE(is_isolated, false)
      FROM public.profiles
      WHERE id = (SELECT auth.uid())
    ),
    false
  );
$$;

-- Returns caller's auth.uid() plus any unclaimed, non-purged shadow profile IDs
-- matching the caller's verified email address (via lower(email) index; no
-- secondary_emails unnest scan and no recursive profiles RLS).
-- Checks auth.users.email_confirmed_at IS NOT NULL (matching Migration 032)
-- rather than trusting unverified JWT claims.
CREATE OR REPLACE FUNCTION public.get_my_profile_ids()
RETURNS SETOF UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
  SELECT me.uid
  FROM (SELECT (SELECT auth.uid()) AS uid) me
  WHERE me.uid IS NOT NULL
  UNION
  SELECT p.id
  FROM public.profiles p
  JOIN auth.users u
    ON u.id = (SELECT auth.uid())
   AND u.email_confirmed_at IS NOT NULL
  WHERE p.is_shadow = true
    AND p.claimed_at IS NULL
    AND COALESCE(p.is_purged, false) = false
    AND p.id != '00000000-0000-0000-0000-000000000001'::UUID
    AND NULLIF(lower(trim(u.email)), '') IS NOT NULL
    AND lower(p.email) = lower(trim(u.email));
$$;

CREATE OR REPLACE FUNCTION public.get_my_group_ids()
RETURNS SETOF UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
  SELECT gm.group_id
  FROM public.group_members gm
  WHERE gm.user_id = (SELECT auth.uid());
$$;

-- Returns all profile IDs visible to the current user via relationships
-- (contacts, debts counterparties, contact_requests peers, fellow group members).
-- Self, system tombstone, owned shadows, and admin bypass are short-circuited
-- directly in profiles_select_scoped and get_batch_trust_scores.
CREATE OR REPLACE FUNCTION public.get_visible_profile_ids()
RETURNS SETOF UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
  SELECT c.contact_id
  FROM public.contacts c
  WHERE c.owner_id = (SELECT auth.uid())
    AND (SELECT auth.uid()) IS NOT NULL
  UNION
  SELECT d.borrower_id
  FROM public.debts d
  WHERE d.lender_id = (SELECT auth.uid())
    AND (SELECT auth.uid()) IS NOT NULL
  UNION
  SELECT d.lender_id
  FROM public.debts d
  WHERE d.borrower_id = (SELECT auth.uid())
    AND (SELECT auth.uid()) IS NOT NULL
  UNION
  SELECT cr.receiver_id
  FROM public.contact_requests cr
  WHERE cr.sender_id = (SELECT auth.uid())
    AND (SELECT auth.uid()) IS NOT NULL
  UNION
  SELECT cr.sender_id
  FROM public.contact_requests cr
  WHERE cr.receiver_id = (SELECT auth.uid())
    AND (SELECT auth.uid()) IS NOT NULL
  UNION
  SELECT gm_target.user_id
  FROM public.group_members gm_self
  JOIN public.group_members gm_target
    ON gm_target.group_id = gm_self.group_id
  WHERE gm_self.user_id = (SELECT auth.uid())
    AND (SELECT auth.uid()) IS NOT NULL;
$$;

CREATE OR REPLACE FUNCTION public.can_view_profile(target_profile_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_tombstone_id CONSTANT UUID := '00000000-0000-0000-0000-000000000001'::UUID;
BEGIN
  IF v_uid IS NULL OR target_profile_id IS NULL THEN
    RETURN false;
  END IF;

  IF target_profile_id = v_uid OR target_profile_id = v_tombstone_id THEN
    RETURN true;
  END IF;

  IF public.is_current_user_admin() THEN
    RETURN true;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = target_profile_id
      AND p.is_shadow = true
      AND p.created_by = v_uid
  ) THEN
    RETURN true;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.contacts c
    WHERE c.owner_id = v_uid
      AND c.contact_id = target_profile_id
  ) THEN
    RETURN true;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.debts d
    WHERE d.lender_id = v_uid
      AND d.borrower_id = target_profile_id
  ) THEN
    RETURN true;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.debts d
    WHERE d.borrower_id = v_uid
      AND d.lender_id = target_profile_id
  ) THEN
    RETURN true;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.contact_requests cr
    WHERE cr.sender_id = v_uid
      AND cr.receiver_id = target_profile_id
  ) THEN
    RETURN true;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.contact_requests cr
    WHERE cr.receiver_id = v_uid
      AND cr.sender_id = target_profile_id
  ) THEN
    RETURN true;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.group_members gm_self
    JOIN public.group_members gm_target
      ON gm_target.group_id = gm_self.group_id
    WHERE gm_self.user_id = v_uid
      AND gm_target.user_id = target_profile_id
  ) THEN
    RETURN true;
  END IF;

  RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION public.is_current_user_admin() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_current_user_isolated() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_my_profile_ids() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_my_group_ids() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_visible_profile_ids() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_view_profile(UUID) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.is_current_user_admin() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_current_user_isolated() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_my_profile_ids() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_my_group_ids() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_visible_profile_ids() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.can_view_profile(UUID) TO authenticated, service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 4. INITPLAN RLS POLICIES & MERGED PERMISSIVE SELECT POLICIES
-- ═══════════════════════════════════════════════════════════════════════════

-- 4a. public.profiles
DROP POLICY IF EXISTS "profiles_select_scoped" ON public.profiles;
CREATE POLICY "profiles_select_scoped"
  ON public.profiles FOR SELECT TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND (
      id = (SELECT auth.uid())
      OR id = '00000000-0000-0000-0000-000000000001'::UUID
      OR (is_shadow = true AND created_by = (SELECT auth.uid()))
      OR (SELECT public.is_current_user_admin())
      OR id IN (SELECT public.get_visible_profile_ids())
    )
  );

DROP POLICY IF EXISTS "profiles_insert" ON public.profiles;
CREATE POLICY "profiles_insert"
  ON public.profiles FOR INSERT TO authenticated
  WITH CHECK (
    (
      id = (SELECT auth.uid())
      AND COALESCE(is_admin, false) = false
      AND COALESCE(is_super_admin, false) = false
    )
    OR (
      is_shadow = true
      AND created_by = (SELECT auth.uid())
      AND COALESCE(is_admin, false) = false
      AND COALESCE(is_super_admin, false) = false
    )
  );

DROP POLICY IF EXISTS "profiles_update_own" ON public.profiles;
CREATE POLICY "profiles_update_own"
  ON public.profiles FOR UPDATE TO authenticated
  USING (
    id = (SELECT auth.uid())
    OR (
      is_shadow = true
      AND created_by = (SELECT auth.uid())
      AND id != '00000000-0000-0000-0000-000000000001'::UUID
    )
    OR (SELECT public.is_current_user_admin())
  )
  WITH CHECK (
    id = (SELECT auth.uid())
    OR (
      is_shadow = true
      AND created_by = (SELECT auth.uid())
      AND id != '00000000-0000-0000-0000-000000000001'::UUID
    )
    OR (SELECT public.is_current_user_admin())
  );

-- 4b. public.user_settings
DROP POLICY IF EXISTS "settings_select" ON public.user_settings;
CREATE POLICY "settings_select"
  ON public.user_settings FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "settings_insert" ON public.user_settings;
CREATE POLICY "settings_insert"
  ON public.user_settings FOR INSERT TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "settings_update" ON public.user_settings;
CREATE POLICY "settings_update"
  ON public.user_settings FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

-- 4c. public.contacts
DROP POLICY IF EXISTS "contacts_select" ON public.contacts;
CREATE POLICY "contacts_select"
  ON public.contacts FOR SELECT TO authenticated
  USING (owner_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "contacts_insert" ON public.contacts;
CREATE POLICY "contacts_insert"
  ON public.contacts FOR INSERT TO authenticated
  WITH CHECK (owner_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "contacts_update" ON public.contacts;
CREATE POLICY "contacts_update"
  ON public.contacts FOR UPDATE TO authenticated
  USING (owner_id = (SELECT auth.uid()))
  WITH CHECK (owner_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "contacts_delete" ON public.contacts;
CREATE POLICY "contacts_delete"
  ON public.contacts FOR DELETE TO authenticated
  USING (owner_id = (SELECT auth.uid()));

-- 4d. public.contact_requests
DROP POLICY IF EXISTS "contact_requests_select" ON public.contact_requests;
CREATE POLICY "contact_requests_select"
  ON public.contact_requests FOR SELECT TO authenticated
  USING (sender_id = (SELECT auth.uid()) OR receiver_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "contact_requests_insert" ON public.contact_requests;
CREATE POLICY "contact_requests_insert"
  ON public.contact_requests FOR INSERT TO authenticated
  WITH CHECK (sender_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "contact_requests_update" ON public.contact_requests;
CREATE POLICY "contact_requests_update"
  ON public.contact_requests FOR UPDATE TO authenticated
  USING (receiver_id = (SELECT auth.uid()))
  WITH CHECK (receiver_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "contact_requests_delete" ON public.contact_requests;
CREATE POLICY "contact_requests_delete"
  ON public.contact_requests FOR DELETE TO authenticated
  USING (sender_id = (SELECT auth.uid()) AND status = 'pending');

-- 4e. public.debts (merge debts_select + admin_select_all_debts; anon gets 0 rows)
DROP POLICY IF EXISTS "debts_select" ON public.debts;
DROP POLICY IF EXISTS "admin_select_all_debts" ON public.debts;
CREATE POLICY "debts_select"
  ON public.debts FOR SELECT TO authenticated
  USING (
    lender_id = (SELECT auth.uid())
    OR borrower_id = (SELECT auth.uid())
    OR created_by = (SELECT auth.uid())
    OR lender_id IN (SELECT public.get_my_profile_ids())
    OR borrower_id IN (SELECT public.get_my_profile_ids())
    OR (SELECT public.is_current_user_admin())
  );

DROP POLICY IF EXISTS "debts_update" ON public.debts;
CREATE POLICY "debts_update"
  ON public.debts FOR UPDATE TO authenticated
  USING (
    lender_id = (SELECT auth.uid())
    OR borrower_id = (SELECT auth.uid())
    OR created_by = (SELECT auth.uid())
    OR lender_id IN (SELECT public.get_my_profile_ids())
    OR borrower_id IN (SELECT public.get_my_profile_ids())
    OR (SELECT public.is_current_user_admin())
  )
  WITH CHECK (
    lender_id = (SELECT auth.uid())
    OR borrower_id = (SELECT auth.uid())
    OR created_by = (SELECT auth.uid())
    OR lender_id IN (SELECT public.get_my_profile_ids())
    OR borrower_id IN (SELECT public.get_my_profile_ids())
    OR (SELECT public.is_current_user_admin())
  );

DROP POLICY IF EXISTS "prevent_isolated_user_debts" ON public.debts;
CREATE POLICY "prevent_isolated_user_debts"
  ON public.debts
  AS RESTRICTIVE
  FOR INSERT TO authenticated
  WITH CHECK (NOT (SELECT public.is_current_user_isolated()));

DROP POLICY IF EXISTS "debts_insert" ON public.debts;
CREATE POLICY "debts_insert"
  ON public.debts FOR INSERT TO authenticated
  WITH CHECK (
    created_by = (SELECT auth.uid())
    AND (lender_id = (SELECT auth.uid()) OR borrower_id = (SELECT auth.uid()))
    AND status = 'pending'
  );

DROP POLICY IF EXISTS "debts_delete_pending" ON public.debts;
CREATE POLICY "debts_delete_pending"
  ON public.debts FOR DELETE TO authenticated
  USING (
    status = 'pending'
    AND (
      created_by = (SELECT auth.uid())
      OR lender_id = (SELECT auth.uid())
      OR borrower_id = (SELECT auth.uid())
    )
  );

-- 4f. public.payments (merge payments_select + admin_select_all_payments)
DROP POLICY IF EXISTS "payments_select" ON public.payments;
DROP POLICY IF EXISTS "admin_select_all_payments" ON public.payments;
CREATE POLICY "payments_select"
  ON public.payments FOR SELECT TO authenticated
  USING (
    (SELECT public.is_current_user_admin())
    OR debt_id IN (
      SELECT d.id FROM public.debts d
      WHERE d.lender_id = (SELECT auth.uid())
         OR d.borrower_id = (SELECT auth.uid())
    )
  );

DROP POLICY IF EXISTS "payments_insert" ON public.payments;
CREATE POLICY "payments_insert"
  ON public.payments FOR INSERT TO authenticated
  WITH CHECK (
    paid_by = (SELECT auth.uid())
    AND EXISTS (
      SELECT 1 FROM public.debts d
      WHERE d.id = debt_id
        AND (d.lender_id = (SELECT auth.uid()) OR d.borrower_id = (SELECT auth.uid()))
    )
  );

DROP POLICY IF EXISTS "payments_update" ON public.payments;
CREATE POLICY "payments_update"
  ON public.payments FOR UPDATE TO authenticated
  USING (
    (SELECT public.is_current_user_admin())
    OR debt_id IN (
      SELECT d.id FROM public.debts d
      WHERE d.lender_id = (SELECT auth.uid())
         OR d.borrower_id = (SELECT auth.uid())
    )
  )
  WITH CHECK (
    (SELECT public.is_current_user_admin())
    OR debt_id IN (
      SELECT d.id FROM public.debts d
      WHERE d.lender_id = (SELECT auth.uid())
         OR d.borrower_id = (SELECT auth.uid())
    )
  );

DROP POLICY IF EXISTS "payments_delete" ON public.payments;
CREATE POLICY "payments_delete"
  ON public.payments FOR DELETE TO authenticated
  USING (
    (SELECT public.is_current_user_admin())
    OR (
      COALESCE(is_verified, false) = false
      AND (
        paid_by = (SELECT auth.uid())
        OR debt_id IN (
          SELECT d.id FROM public.debts d
          WHERE d.lender_id = (SELECT auth.uid())
        )
      )
    )
  );

-- 4g. public.activity_log (merge activity_select + admin_select_all_activity)
DROP POLICY IF EXISTS "activity_select" ON public.activity_log;
DROP POLICY IF EXISTS "admin_select_all_activity" ON public.activity_log;
CREATE POLICY "activity_select"
  ON public.activity_log FOR SELECT TO authenticated
  USING (
    (SELECT public.is_current_user_admin())
    OR user_id = (SELECT auth.uid())
    OR debt_id IN (
      SELECT d.id FROM public.debts d
      WHERE d.lender_id = (SELECT auth.uid())
         OR d.borrower_id = (SELECT auth.uid())
    )
  );

DROP POLICY IF EXISTS "activity_insert" ON public.activity_log;
CREATE POLICY "activity_insert"
  ON public.activity_log FOR INSERT TO authenticated
  WITH CHECK (
    (SELECT public.is_current_user_admin())
    OR (
      user_id = (SELECT auth.uid())
      AND action NOT LIKE 'ADMIN_%'
      AND (
        (
          debt_id IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM public.debts d
            WHERE d.id = debt_id
              AND (
                d.lender_id = (SELECT auth.uid())
                OR d.borrower_id = (SELECT auth.uid())
                OR d.created_by = (SELECT auth.uid())
              )
          )
        )
        OR (
          debt_id IS NULL
          AND action IN ('debt_cancelled_by_creator', 'profile_updated', 'settings_updated', 'contact_added', 'contact_removed')
        )
      )
    )
  );

-- 4h. public.email_logs (split FOR ALL admin policy to eliminate duplicate permissive SELECT)
DROP POLICY IF EXISTS "Users can view their own email logs" ON public.email_logs;
DROP POLICY IF EXISTS "Admins can view all email logs" ON public.email_logs;
DROP POLICY IF EXISTS "email_logs_select_scoped" ON public.email_logs;
DROP POLICY IF EXISTS "email_logs_insert_admin" ON public.email_logs;
DROP POLICY IF EXISTS "email_logs_update_admin" ON public.email_logs;
DROP POLICY IF EXISTS "email_logs_delete_admin" ON public.email_logs;

CREATE POLICY "email_logs_select_scoped"
  ON public.email_logs FOR SELECT TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR (SELECT public.is_current_user_admin())
  );

CREATE POLICY "email_logs_insert_admin"
  ON public.email_logs FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.is_current_user_admin()));

CREATE POLICY "email_logs_update_admin"
  ON public.email_logs FOR UPDATE TO authenticated
  USING ((SELECT public.is_current_user_admin()))
  WITH CHECK ((SELECT public.is_current_user_admin()));

CREATE POLICY "email_logs_delete_admin"
  ON public.email_logs FOR DELETE TO authenticated
  USING ((SELECT public.is_current_user_admin()));

-- 4i. public.push_subscriptions
DROP POLICY IF EXISTS "push_subs_select_own" ON public.push_subscriptions;
CREATE POLICY "push_subs_select_own"
  ON public.push_subscriptions FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "push_subs_delete_own" ON public.push_subscriptions;
CREATE POLICY "push_subs_delete_own"
  ON public.push_subscriptions FOR DELETE TO authenticated
  USING (user_id = (SELECT auth.uid()));

-- 4j. public.debt_edit_suggestions
DROP POLICY IF EXISTS "debt_edit_suggestions_select_scoped" ON public.debt_edit_suggestions;
CREATE POLICY "debt_edit_suggestions_select_scoped"
  ON public.debt_edit_suggestions FOR SELECT TO authenticated
  USING (
    (SELECT public.is_current_user_admin())
    OR EXISTS (
      SELECT 1 FROM public.debts d
      WHERE d.id = debt_edit_suggestions.debt_id
        AND (
          d.lender_id = (SELECT auth.uid())
          OR d.borrower_id = (SELECT auth.uid())
        )
    )
  );

-- 4k. Group tables (InitPlan via get_my_group_ids + is_current_user_admin)
DROP POLICY IF EXISTS "groups_select_member" ON public.groups;
CREATE POLICY "groups_select_member"
  ON public.groups FOR SELECT TO authenticated
  USING (
    id IN (SELECT public.get_my_group_ids())
    OR (SELECT public.is_current_user_admin())
  );

DROP POLICY IF EXISTS "group_members_select_member" ON public.group_members;
CREATE POLICY "group_members_select_member"
  ON public.group_members FOR SELECT TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR group_id IN (SELECT public.get_my_group_ids())
    OR (SELECT public.is_current_user_admin())
  );

DROP POLICY IF EXISTS "group_expenses_select_member" ON public.group_expenses;
CREATE POLICY "group_expenses_select_member"
  ON public.group_expenses FOR SELECT TO authenticated
  USING (
    group_id IN (SELECT public.get_my_group_ids())
    OR (SELECT public.is_current_user_admin())
  );

DROP POLICY IF EXISTS "group_expense_votes_select_member" ON public.group_expense_votes;
CREATE POLICY "group_expense_votes_select_member"
  ON public.group_expense_votes FOR SELECT TO authenticated
  USING (
    group_id IN (SELECT public.get_my_group_ids())
    OR (SELECT public.is_current_user_admin())
  );

DROP POLICY IF EXISTS "group_settlements_select_member" ON public.group_settlements;
CREATE POLICY "group_settlements_select_member"
  ON public.group_settlements FOR SELECT TO authenticated
  USING (
    group_id IN (SELECT public.get_my_group_ids())
    OR (SELECT public.is_current_user_admin())
  );

-- 4l. storage.objects (avatars & group-receipts buckets)
DROP POLICY IF EXISTS "Authenticated Avatar Upload" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated Avatar Update" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated Avatar Delete" ON storage.objects;

CREATE POLICY "Authenticated Avatar Upload"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  );

CREATE POLICY "Authenticated Avatar Update"
  ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  )
  WITH CHECK (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  );

CREATE POLICY "Authenticated Avatar Delete"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  );

DROP POLICY IF EXISTS "Group Members Receipt Upload" ON storage.objects;
DROP POLICY IF EXISTS "Group Members Receipt Update" ON storage.objects;
DROP POLICY IF EXISTS "Group Members Receipt Delete" ON storage.objects;

CREATE POLICY "Group Members Receipt Upload"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'group-receipts'
    AND (storage.foldername(name))[2] = (SELECT auth.uid())::text
    AND CASE
      WHEN (storage.foldername(name))[1] ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        THEN (storage.foldername(name))[1]::uuid IN (SELECT public.get_my_group_ids())
      ELSE false
    END
  );

CREATE POLICY "Group Members Receipt Update"
  ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'group-receipts'
    AND (storage.foldername(name))[2] = (SELECT auth.uid())::text
    AND CASE
      WHEN (storage.foldername(name))[1] ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        THEN (storage.foldername(name))[1]::uuid IN (SELECT public.get_my_group_ids())
      ELSE false
    END
  )
  WITH CHECK (
    bucket_id = 'group-receipts'
    AND (storage.foldername(name))[2] = (SELECT auth.uid())::text
    AND CASE
      WHEN (storage.foldername(name))[1] ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        THEN (storage.foldername(name))[1]::uuid IN (SELECT public.get_my_group_ids())
      ELSE false
    END
  );

CREATE POLICY "Group Members Receipt Delete"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'group-receipts'
    AND (storage.foldername(name))[2] = (SELECT auth.uid())::text
    AND CASE
      WHEN (storage.foldername(name))[1] ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        THEN (storage.foldername(name))[1]::uuid IN (SELECT public.get_my_group_ids())
      ELSE false
    END
  );

-- ═══════════════════════════════════════════════════════════════════════════
-- 5. OPTIMIZED HOT RPCs
-- ═══════════════════════════════════════════════════════════════════════════

-- 5a. Trust Score RPCs (1 profile lookup + 1 single CTE, zero per-debt loops)
CREATE OR REPLACE FUNCTION public._calculate_user_trust_score_unchecked(p_user_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_tombstone_id CONSTANT UUID := '00000000-0000-0000-0000-000000000001'::UUID;
  v_today DATE := (now() AT TIME ZONE 'UTC')::DATE;

  v_is_isolated BOOLEAN := FALSE;
  v_is_verified BOOLEAN := FALSE;
  v_is_purged BOOLEAN := FALSE;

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
BEGIN
  IF p_user_id IS NULL OR p_user_id = v_tombstone_id THEN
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

  IF COALESCE(v_is_purged, FALSE) THEN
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

  WITH eligible_debts AS (
    SELECT
      d.id,
      d.created_by,
      d.lender_id,
      d.borrower_id,
      COALESCE(d.principal, 0) AS principal,
      d.status,
      d.due_date,
      d.settled_at
    FROM public.debts d
    JOIN public.profiles pl ON pl.id = d.lender_id
    JOIN public.profiles pb ON pb.id = d.borrower_id
    WHERE (d.lender_id = p_user_id OR d.borrower_id = p_user_id)
      AND d.status != 'purged'
      AND d.lender_id != v_tombstone_id
      AND d.borrower_id != v_tombstone_id
      AND COALESCE(pl.is_purged, FALSE) = FALSE
      AND COALESCE(pb.is_purged, FALSE) = FALSE
      AND NOT (
        COALESCE(d.notes, '') LIKE '%[TRANSACTION PURGED BY ADMIN%'
        OR COALESCE(d.notes, '') LIKE '%[ADMIN_PURGED:%'
      )
  ),
  pay_agg AS (
    SELECT
      p.debt_id,
      COALESCE(SUM(p.amount) FILTER (
        WHERE p.is_verified = TRUE
          AND NOT (COALESCE(p.note, '') LIKE '%[DISPUTED]%')
      ), 0) AS verified_paid,
      COUNT(*) FILTER (
        WHERE p.paid_by = p_user_id
          AND (COALESCE(p.note, '') LIKE '%[DISPUTED]%')
      ) AS disputed_cnt
    FROM public.payments p
    WHERE p.debt_id IN (
      SELECT ed.id
      FROM eligible_debts ed
      WHERE ed.status IN ('active', 'settled', 'disputed')
    )
    GROUP BY p.debt_id
  ),
  joined AS (
    SELECT
      ed.*,
      COALESCE(pa.verified_paid, 0) AS verified_paid,
      COALESCE(pa.disputed_cnt, 0) AS disputed_cnt
    FROM eligible_debts ed
    LEFT JOIN pay_agg pa ON pa.debt_id = ed.id
  )
  SELECT
    COUNT(*) FILTER (WHERE status IN ('active', 'settled', 'disputed'))::INT,
    COUNT(*) FILTER (WHERE status = 'active')::INT,
    COUNT(*) FILTER (WHERE status = 'settled')::INT,
    COUNT(*) FILTER (WHERE status = 'disputed')::INT,
    COUNT(*) FILTER (WHERE status = 'declined' AND created_by = p_user_id)::INT,
    COUNT(DISTINCT CASE
      WHEN status IN ('active', 'settled') THEN
        CASE WHEN lender_id = p_user_id THEN borrower_id ELSE lender_id END
      ELSE NULL
    END)::INT,
    COALESCE(SUM(disputed_cnt) FILTER (WHERE status IN ('active', 'settled', 'disputed')), 0)::INT,
    COALESCE(SUM(principal) FILTER (
      WHERE status IN ('active', 'settled', 'disputed')
        AND borrower_id = p_user_id
    ), 0),
    COALESCE(SUM(
      CASE
        WHEN status = 'settled' THEN GREATEST(principal, verified_paid)
        ELSE LEAST(principal, verified_paid)
      END
    ) FILTER (
      WHERE status IN ('active', 'settled', 'disputed')
        AND borrower_id = p_user_id
    ), 0),
    COALESCE(SUM(
      CASE
        WHEN status = 'settled' THEN GREATEST(principal, verified_paid)
        ELSE verified_paid
      END
    ) FILTER (
      WHERE status IN ('active', 'settled', 'disputed')
        AND borrower_id != p_user_id
    ), 0),
    COUNT(*) FILTER (
      WHERE status = 'active'
        AND borrower_id = p_user_id
        AND due_date IS NOT NULL
        AND (v_today - due_date::DATE) >= 1
    )::INT,
    COUNT(*) FILTER (
      WHERE status = 'active'
        AND borrower_id = p_user_id
        AND due_date IS NOT NULL
        AND (v_today - due_date::DATE) > 7
        AND (v_today - due_date::DATE) <= 30
    )::INT,
    COUNT(*) FILTER (
      WHERE status = 'active'
        AND borrower_id = p_user_id
        AND due_date IS NOT NULL
        AND (v_today - due_date::DATE) > 30
    )::INT,
    COUNT(*) FILTER (
      WHERE status = 'settled'
        AND (due_date IS NULL OR settled_at IS NULL)
    )::INT,
    COUNT(*) FILTER (
      WHERE status = 'settled'
        AND due_date IS NOT NULL
        AND settled_at IS NOT NULL
        AND (
          (settled_at AT TIME ZONE 'UTC')::DATE <= (due_date::DATE + 1)
          OR borrower_id != p_user_id
        )
    )::INT,
    COUNT(*) FILTER (
      WHERE status = 'settled'
        AND due_date IS NOT NULL
        AND settled_at IS NOT NULL
        AND (settled_at AT TIME ZONE 'UTC')::DATE > (due_date::DATE + 1)
        AND borrower_id = p_user_id
    )::INT
  INTO
    v_confirmed_debts_count,
    v_active_debts_count,
    v_settled_debts_count,
    v_disputed_debts_count,
    v_rejected_created_count,
    v_peer_count,
    v_disputed_payments_count,
    v_total_borrowed_principal,
    v_total_borrower_cleared,
    v_total_lent_settled,
    v_overdue_active_count,
    v_moderate_overdue_count,
    v_severe_delinquent_count,
    v_undated_settlements,
    v_on_time_settlements,
    v_late_settlements
  FROM joined;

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

  IF v_overdue_active_count > 0 THEN
    v_overdue_penalty := -(v_overdue_active_count * 25 + v_moderate_overdue_count * 10 + v_severe_delinquent_count * 30);
    v_raw_score := v_raw_score + v_overdue_penalty;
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
    v_raw_score := v_raw_score + 15;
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
    v_raw_score := v_raw_score + v_on_time_points;
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'On-Time Settlements', 'impact', 'positive', 'points', v_on_time_points, 'description', format('%s debt%s settled on or before agreed due date', v_on_time_settlements, CASE WHEN v_on_time_settlements > 1 THEN 's' ELSE '' END), 'icon', 'verified'));
  END IF;

  IF v_late_settlements > 0 THEN
    v_late_points := -LEAST(72, v_late_settlements * 12);
    v_raw_score := v_raw_score + v_late_points;
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Late Settlements', 'impact', 'negative', 'points', v_late_points, 'description', format('%s debt%s settled past the due date (-12 each)', v_late_settlements, CASE WHEN v_late_settlements > 1 THEN 's' ELSE '' END), 'icon', 'history_toggle_off'));
    v_tips := v_tips || jsonb_build_array('Settling on or before agreed due dates earns +18 points per debt instead of losing points.');
  END IF;

  IF v_undated_settlements > 0 THEN
    v_undated_points := LEAST(80, LEAST(5, v_undated_settlements) * 12 + GREATEST(0, v_undated_settlements - 5) * 5);
    v_raw_score := v_raw_score + v_undated_points;
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Completed Open Settlements', 'impact', 'positive', 'points', v_undated_points, 'description', format('%s open agreement%s settled in full', v_undated_settlements, CASE WHEN v_undated_settlements > 1 THEN 's' ELSE '' END), 'icon', 'check_circle'));
  END IF;

  IF v_peer_count >= 5 THEN
    v_raw_score := v_raw_score + 40;
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Broad Network Trust', 'impact', 'positive', 'points', 40, 'description', format('Transactions confirmed across %s distinct counterparties', v_peer_count), 'icon', 'hub'));
  ELSIF v_peer_count >= 3 THEN
    v_raw_score := v_raw_score + 25;
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Diverse Peer Network', 'impact', 'positive', 'points', 25, 'description', format('Active trusted relationships with %s unique counterparties', v_peer_count), 'icon', 'groups'));
  ELSIF v_peer_count = 2 THEN
    v_raw_score := v_raw_score + 12;
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Growing Peer Network', 'impact', 'positive', 'points', 12, 'description', 'Verified ledger history across 2 distinct counterparties', 'icon', 'group_add'));
  ELSIF v_confirmed_debts_count > 3 AND v_peer_count <= 1 THEN
    v_tips := v_tips || jsonb_build_array('Transact with more unique network peers to prove broad community trustworthiness.');
  END IF;

  v_effective_volume := ROUND((v_total_borrower_cleared + (v_total_lent_settled * 0.5))::NUMERIC, 2);
  IF v_effective_volume >= 50000 THEN
    v_raw_score := v_raw_score + 45;
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'High Capital Velocity', 'impact', 'positive', 'points', 45, 'description', format('Substantial proven settlement volume (₹%s cleared)', ROUND(v_effective_volume)::TEXT), 'icon', 'workspace_premium'));
  ELSIF v_effective_volume >= 10000 THEN
    v_raw_score := v_raw_score + 25;
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Proven Settlement Volume', 'impact', 'positive', 'points', 25, 'description', format('Established volume of ₹%s successfully cleared', ROUND(v_effective_volume)::TEXT), 'icon', 'payments'));
  ELSIF v_effective_volume >= 2500 THEN
    v_raw_score := v_raw_score + 15;
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Active Settlement Volume', 'impact', 'positive', 'points', 15, 'description', format('Settlements totaling ₹%s verified on-ledger', ROUND(v_effective_volume)::TEXT), 'icon', 'payments'));
  ELSIF v_effective_volume >= 500 THEN
    v_raw_score := v_raw_score + 8;
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Initial Settlement Volume', 'impact', 'positive', 'points', 8, 'description', format('Initial ₹%s in verified settlements recorded', ROUND(v_effective_volume)::TEXT), 'icon', 'payments'));
  END IF;

  IF v_total_borrowed_principal > 0 THEN
    v_clearance_ratio := LEAST(100, ROUND((v_total_borrower_cleared / v_total_borrowed_principal) * 100)::INT);
  ELSE
    v_clearance_ratio := CASE WHEN v_settled_debts_count > 0 THEN 100 ELSE 90 END;
  END IF;

  IF v_clearance_ratio >= 85 AND v_settled_debts_count > 0 THEN
    v_raw_score := v_raw_score + 30;
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'High Debt Clearance Rate', 'impact', 'positive', 'points', 30, 'description', format('%s%% of lifetime obligations satisfied', v_clearance_ratio), 'icon', 'speed'));
  ELSIF v_clearance_ratio >= 60 AND v_settled_debts_count > 0 THEN
    v_raw_score := v_raw_score + 15;
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Solid Clearance Progress', 'impact', 'positive', 'points', 15, 'description', format('%s%% of lifetime obligations satisfied', v_clearance_ratio), 'icon', 'trending_up'));
  ELSIF v_clearance_ratio < 40 AND v_overdue_active_count > 0 THEN
    v_raw_score := v_raw_score - 25;
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Low Clearance Velocity', 'impact', 'negative', 'points', -25, 'description', format('Only %s%% of obligations satisfied with active delinquent debts', v_clearance_ratio), 'icon', 'trending_down'));
    v_tips := v_tips || jsonb_build_array('Maintain an obligations clearance rate above 85% to earn +30 bonus points.');
  END IF;

  v_total_disputes := v_disputed_debts_count + v_disputed_payments_count;
  IF v_total_disputes > 0 THEN
    v_dispute_penalty := -(v_total_disputes * 40);
    v_raw_score := v_raw_score + v_dispute_penalty;
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Contested Disputes', 'impact', 'negative', 'points', v_dispute_penalty, 'description', format('%s contested transaction dispute%s on record (-40 each)', v_total_disputes, CASE WHEN v_total_disputes > 1 THEN 's' ELSE '' END), 'icon', 'gavel'));
    v_tips := v_tips || jsonb_build_array('Resolve all open transaction disputes to lift point deductions.');
  END IF;

  IF v_rejected_created_count >= 2 THEN
    v_declined_penalty := -LEAST(100, (v_rejected_created_count - 1) * 20);
    v_raw_score := v_raw_score + v_declined_penalty;
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Rejected Outbound Proposals', 'impact', 'negative', 'points', v_declined_penalty, 'description', format('%s outbound debt proposals rejected by counterparties', v_rejected_created_count), 'icon', 'cancel'));
    v_tips := v_tips || jsonb_build_array('Ensure counterparty consensus before sending debt terms to avoid rejected proposals.');
  END IF;

  IF COALESCE(v_is_isolated, FALSE) THEN
    v_raw_score := v_raw_score - 150;
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Account Isolated by Admin', 'impact', 'negative', 'points', -150, 'description', 'Account placed in restricted security quarantine by platform administrator', 'icon', 'security'));
    v_tips := v_tips || jsonb_build_array('Contact support or platform admin to review account isolation status.');
  END IF;

  IF COALESCE(v_is_verified, FALSE) THEN
    v_raw_score := v_raw_score + 25;
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Admin-Verified Account', 'impact', 'positive', 'points', 25, 'description', 'Identity and contact details independently verified by administrator', 'icon', 'verified_user'));
  END IF;

  v_is_calibrated := (v_confirmed_debts_count >= 3 OR v_settled_debts_count >= 1);
  IF NOT v_is_calibrated THEN
    v_factors := v_factors || jsonb_build_array(jsonb_build_object('name', 'Building History', 'impact', 'neutral', 'points', 0, 'description', 'Score is provisional until at least 3 transactions or 1 settlement are confirmed', 'icon', 'hourglass_empty'));
    v_tips := v_tips || jsonb_build_array('Complete your first settled transaction to establish full score calibration.');
  END IF;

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

REVOKE ALL ON FUNCTION public._calculate_user_trust_score_unchecked(UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.calculate_user_trust_score(p_user_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_jwt_role TEXT := COALESCE(
    current_setting('request.jwt.claim.role', true),
    (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'),
    ''
  );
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

  RETURN public._calculate_user_trust_score_unchecked(p_user_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.get_batch_trust_scores(p_user_ids UUID[])
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_is_admin BOOLEAN;
  v_result JSONB;
  v_tombstone_id CONSTANT UUID := '00000000-0000-0000-0000-000000000001'::UUID;
BEGIN
  IF v_caller_id IS NULL OR p_user_ids IS NULL OR array_length(p_user_ids, 1) IS NULL THEN
    RETURN '{}'::JSONB;
  END IF;

  v_is_admin := public.is_current_user_admin();

  WITH requested AS (
    SELECT DISTINCT u AS uid
    FROM unnest(p_user_ids) AS u
    WHERE u IS NOT NULL
    LIMIT 50
  ),
  authorized AS (
    SELECT r.uid
    FROM requested r
    WHERE v_is_admin
       OR r.uid = v_caller_id
       OR r.uid = v_tombstone_id
       OR EXISTS (
         SELECT 1 FROM public.profiles p
         WHERE p.id = r.uid
           AND p.is_shadow = true
           AND p.created_by = v_caller_id
       )
       OR r.uid IN (SELECT public.get_visible_profile_ids())
  )
  SELECT COALESCE(
    jsonb_object_agg(a.uid::TEXT, public._calculate_user_trust_score_unchecked(a.uid)),
    '{}'::JSONB
  )
  INTO v_result
  FROM authorized a;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.calculate_user_trust_score(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_batch_trust_scores(UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.calculate_user_trust_score(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_batch_trust_scores(UUID[]) TO authenticated, service_role;

-- 5b. calculate_debt_obligation (use p.is_verified = true for clean index usage)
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

  IF v_debt.status = 'pending'
     OR v_debt.interest_type = 'none'
     OR COALESCE(v_debt.interest_rate, 0) <= 0
  THEN
    SELECT COALESCE(SUM(p.amount), 0) INTO v_total_paid
    FROM public.payments p
    WHERE p.debt_id = p_debt_id
      AND p.is_verified = true
      AND NOT (COALESCE(p.note, '') LIKE '%[DISPUTED]%')
      AND p.created_at <= v_eff_as_of;

    v_balance := ROUND(GREATEST(0, v_debt.principal::NUMERIC - v_total_paid), 2);
    RETURN CASE WHEN v_balance <= 0.01 THEN 0.00 ELSE v_balance END;
  END IF;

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
      AND p.is_verified = true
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

-- 5c. auto_settle_cleared_debts (set-based for non-interest; loop only interest-bearing w/ verified payments)
CREATE OR REPLACE FUNCTION public.auto_settle_cleared_debts()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_tombstone_id CONSTANT UUID := '00000000-0000-0000-0000-000000000001'::UUID;
  v_caller_id UUID := auth.uid();
  v_now TIMESTAMPTZ := NOW();
  v_debt RECORD;
  v_settled_ids UUID[] := ARRAY[]::UUID[];
BEGIN
  PERFORM set_config('debtsync.internal_auto_settle', '1', true);

  -- 1. Set-based settlement for active non-interest / 0%-rate debts
  WITH candidate_non_interest AS (
    SELECT d.id, d.principal
    FROM public.debts d
    WHERE d.status = 'active'
      AND (v_caller_id IS NULL OR d.lender_id = v_caller_id OR d.borrower_id = v_caller_id)
      AND (d.interest_type = 'none' OR COALESCE(d.interest_rate, 0) <= 0)
      AND d.lender_id != v_tombstone_id
      AND d.borrower_id != v_tombstone_id
      AND NOT (
        COALESCE(d.notes, '') LIKE '%[TRANSACTION PURGED BY ADMIN%'
        OR COALESCE(d.notes, '') LIKE '%[ADMIN_PURGED:%'
      )
  ),
  cleared AS (
    SELECT c.id
    FROM candidate_non_interest c
    JOIN (
      SELECT p.debt_id, SUM(p.amount) AS total_paid
      FROM public.payments p
      WHERE p.debt_id IN (SELECT id FROM candidate_non_interest)
        AND p.is_verified = true
        AND NOT (COALESCE(p.note, '') LIKE '%[DISPUTED]%')
        AND p.created_at <= v_now
      GROUP BY p.debt_id
    ) pa ON pa.debt_id = c.id
    WHERE ROUND(GREATEST(0, c.principal::NUMERIC - pa.total_paid), 2) <= 0.01
  ),
  updated AS (
    UPDATE public.debts d
    SET status = 'settled',
        settled_at = COALESCE(d.settled_at, v_now),
        updated_at = v_now
    FROM cleared c
    WHERE d.id = c.id
      AND d.status = 'active'
    RETURNING d.id
  )
  SELECT COALESCE(array_agg(id), ARRAY[]::UUID[])
  INTO v_settled_ids
  FROM updated;

  -- 2. Loop calculate_debt_obligation only for active interest-bearing debts with verified payments
  FOR v_debt IN
    SELECT d.id
    FROM public.debts d
    WHERE d.status = 'active'
      AND (v_caller_id IS NULL OR d.lender_id = v_caller_id OR d.borrower_id = v_caller_id)
      AND d.interest_type != 'none'
      AND COALESCE(d.interest_rate, 0) > 0
      AND d.lender_id != v_tombstone_id
      AND d.borrower_id != v_tombstone_id
      AND NOT (
        COALESCE(d.notes, '') LIKE '%[TRANSACTION PURGED BY ADMIN%'
        OR COALESCE(d.notes, '') LIKE '%[ADMIN_PURGED:%'
      )
      AND EXISTS (
        SELECT 1 FROM public.payments p
        WHERE p.debt_id = d.id
          AND p.is_verified = true
          AND NOT (COALESCE(p.note, '') LIKE '%[DISPUTED]%')
      )
  LOOP
    IF public.calculate_debt_obligation(v_debt.id, v_now) <= 0.01 THEN
      UPDATE public.debts
      SET status = 'settled',
          settled_at = COALESCE(settled_at, v_now),
          updated_at = v_now
      WHERE id = v_debt.id
        AND status = 'active';
      IF FOUND THEN
        v_settled_ids := array_append(v_settled_ids, v_debt.id);
      END IF;
    END IF;
  END LOOP;

  PERFORM set_config('debtsync.internal_auto_settle', '0', true);

  RETURN jsonb_build_object(
    'success', true,
    'settled_count', COALESCE(array_length(v_settled_ids, 1), 0),
    'settled_debt_ids', v_settled_ids
  );
EXCEPTION
  WHEN OTHERS THEN
    PERFORM set_config('debtsync.internal_auto_settle', '0', true);
    RAISE;
END;
$$;

REVOKE ALL ON FUNCTION public.auto_settle_cleared_debts() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.auto_settle_cleared_debts() TO authenticated, service_role;

-- 5d. auto_settle_debt_on_payment_change & verify_repayment (eliminate duplicate calculation & UPDATE)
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
  IF current_setting('debtsync.in_verify_repayment', true) = '1' THEN
    RETURN NEW;
  END IF;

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
          AND lp.is_shadow = true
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

    PERFORM set_config('debtsync.in_verify_repayment', '1', true);
    UPDATE public.payments
    SET is_verified = false, verified_by = v_user_id, verified_at = NOW(), note = v_disputed_note
    WHERE id = p_payment_id;
    PERFORM set_config('debtsync.in_verify_repayment', '0', true);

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

  -- Suppress trg_payments_auto_settle_debt so obligation & debt UPDATE run at most once
  PERFORM set_config('debtsync.in_verify_repayment', '1', true);
  UPDATE public.payments
  SET is_verified = true, verified_by = v_user_id, verified_at = NOW()
  WHERE id = p_payment_id;
  PERFORM set_config('debtsync.in_verify_repayment', '0', true);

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
    PERFORM set_config('debtsync.in_verify_repayment', '0', true);
    PERFORM set_config('debtsync.internal_auto_settle', '0', true);
    RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$$;

REVOKE ALL ON FUNCTION public.verify_repayment(UUID, TEXT, BOOLEAN, BOOLEAN, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.verify_repayment(UUID, TEXT, BOOLEAN, BOOLEAN, JSONB) TO authenticated, service_role;

-- 5e. send_payment_reminder (collapse 2 activity_log COUNT(*) scans into 1 FILTER scan)
CREATE OR REPLACE FUNCTION public.send_payment_reminder(
  p_debt_id UUID,
  p_channel TEXT DEFAULT 'both'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_debt RECORD;
  v_now TIMESTAMPTZ := now();
  v_channel TEXT := LOWER(COALESCE(p_channel, 'both'));
  v_email_count INT := 0;
  v_push_count INT := 0;
  v_channel_to_use TEXT;
BEGIN
  IF v_caller_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not authenticated');
  END IF;

  IF v_channel NOT IN ('email', 'push', 'both') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid reminder channel. Must be email, push, or both.');
  END IF;

  SELECT * INTO v_debt
  FROM public.debts
  WHERE id = p_debt_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Transaction agreement not found');
  END IF;

  IF v_debt.status != 'active' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Payment reminders can only be sent for active agreements');
  END IF;

  IF v_debt.lender_id != v_caller_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only the lender can send payment reminders for this agreement');
  END IF;

  -- Single index scan on idx_activity_log_debt_action_created
  SELECT
    COUNT(*) FILTER (WHERE COALESCE(details->>'channel', 'both') IN ('email', 'both'))::INT,
    COUNT(*) FILTER (WHERE COALESCE(details->>'channel', 'both') IN ('push', 'both'))::INT
  INTO v_email_count, v_push_count
  FROM public.activity_log
  WHERE debt_id = p_debt_id
    AND action = 'payment_reminder'
    AND created_at >= (v_now - interval '7 days');

  IF v_channel = 'email' AND v_email_count >= 2 THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Weekly email reminder limit reached (2/2 already sent in the last 7 days).',
      'email_count', v_email_count,
      'push_count', v_push_count
    );
  END IF;

  IF v_channel = 'push' AND v_push_count >= 3 THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Weekly push notification reminder limit reached (3/3 already sent in the last 7 days).',
      'email_count', v_email_count,
      'push_count', v_push_count
    );
  END IF;

  IF v_channel = 'both' THEN
    IF v_email_count >= 2 AND v_push_count >= 3 THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'Both weekly reminder limits reached (2 emails, 3 push notifications).',
        'email_count', v_email_count,
        'push_count', v_push_count
      );
    ELSIF v_email_count >= 2 THEN
      v_channel_to_use := 'push';
    ELSIF v_push_count >= 3 THEN
      v_channel_to_use := 'email';
    ELSE
      v_channel_to_use := 'both';
    END IF;
  ELSE
    v_channel_to_use := v_channel;
  END IF;

  INSERT INTO public.activity_log (user_id, debt_id, action, details)
  VALUES (
    v_caller_id,
    p_debt_id,
    'payment_reminder',
    jsonb_build_object(
      'channel', v_channel_to_use,
      'borrower_id', v_debt.borrower_id,
      'lender_id', v_debt.lender_id,
      'amount', v_debt.principal,
      'currency', v_debt.currency,
      'timestamp', v_now
    )
  );

  PERFORM public.dispatch_notification(jsonb_build_object(
    'event', 'payment_reminder',
    'debt_id', p_debt_id,
    'actor_id', v_caller_id,
    'details', jsonb_build_object(
      'channel', v_channel_to_use,
      'amount', v_debt.principal,
      'currency', v_debt.currency,
      'borrower_id', v_debt.borrower_id,
      'lender_id', v_debt.lender_id
    )
  ));

  RETURN jsonb_build_object(
    'success', true,
    'channel', v_channel_to_use,
    'email_count', CASE WHEN v_channel_to_use IN ('email', 'both') THEN v_email_count + 1 ELSE v_email_count END,
    'push_count', CASE WHEN v_channel_to_use IN ('push', 'both') THEN v_push_count + 1 ELSE v_push_count END,
    'email_remaining', GREATEST(0, 2 - (CASE WHEN v_channel_to_use IN ('email', 'both') THEN v_email_count + 1 ELSE v_email_count END)),
    'push_remaining', GREATEST(0, 3 - (CASE WHEN v_channel_to_use IN ('push', 'both') THEN v_push_count + 1 ELSE v_push_count END))
  );
END;
$$;

REVOKE ALL ON FUNCTION public.send_payment_reminder(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.send_payment_reminder(UUID, TEXT) TO authenticated;

-- 5f. check_and_send_due_date_reminders (range predicate leverages idx_debts_active_due_date)
CREATE OR REPLACE FUNCTION public.check_and_send_due_date_reminders()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_window_start TIMESTAMPTZ := (v_now::date + 1)::timestamptz;
  v_window_end TIMESTAMPTZ := (v_now::date + 2)::timestamptz;
  v_debt RECORD;
  v_sent_count INT := 0;
  v_processed_count INT := 0;
  v_already_sent BOOLEAN;
BEGIN
  FOR v_debt IN
    SELECT d.id, d.lender_id, d.borrower_id, d.principal, d.currency, d.due_date, d.notes
    FROM public.debts d
    WHERE d.status = 'active'
      AND d.due_date IS NOT NULL
      AND d.due_date >= v_window_start
      AND d.due_date < v_window_end
  LOOP
    v_processed_count := v_processed_count + 1;

    SELECT EXISTS (
      SELECT 1 FROM public.activity_log
      WHERE debt_id = v_debt.id
        AND action = 'due_date_reminder'
        AND (
          created_at >= (v_now - interval '48 hours')
          OR (details->>'due_date')::text = v_debt.due_date::text
        )
    ) INTO v_already_sent;

    IF NOT v_already_sent THEN
      INSERT INTO public.activity_log (user_id, debt_id, action, details)
      VALUES (
        v_debt.lender_id,
        v_debt.id,
        'due_date_reminder',
        jsonb_build_object(
          'channel', 'both',
          'due_date', v_debt.due_date,
          'amount', v_debt.principal,
          'currency', v_debt.currency,
          'borrower_id', v_debt.borrower_id,
          'lender_id', v_debt.lender_id,
          'timestamp', v_now
        )
      );

      PERFORM public.dispatch_notification(jsonb_build_object(
        'event', 'due_date_reminder',
        'debt_id', v_debt.id,
        'actor_id', v_debt.lender_id,
        'details', jsonb_build_object(
          'channel', 'both',
          'amount', v_debt.principal,
          'currency', v_debt.currency,
          'due_date', v_debt.due_date,
          'borrower_id', v_debt.borrower_id,
          'lender_id', v_debt.lender_id
        )
      ));

      v_sent_count := v_sent_count + 1;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'processed_count', v_processed_count,
    'reminders_sent', v_sent_count,
    'checked_at', v_now
  );
END;
$$;

-- Restrict maintenance RPC strictly to service_role (preserving Migration 032 hardening)
REVOKE ALL ON FUNCTION public.check_and_send_due_date_reminders() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_and_send_due_date_reminders() TO service_role;

-- 5g. check_can_request_debt (replace post-check loop with single declined-count query)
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

  SELECT COUNT(*)::INT
  INTO v_declined_count
  FROM public.debts
  WHERE created_by = v_caller_id
    AND status = 'declined'
    AND (
      (lender_id = v_caller_id AND borrower_id = p_target_id)
      OR (borrower_id = v_caller_id AND lender_id = p_target_id)
    );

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
