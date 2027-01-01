-- ═══════════════════════════════════════════════════════════════════════════
-- Migration 033: Debt Edit Suggestions, Collaborative Groups & Consensus Voting
-- ═══════════════════════════════════════════════════════════════════════════
-- Idempotent migration safe on top of 001–032.
-- Notes on repository schema alignment:
--   - Uses public.is_current_user_admin() (repo's canonical admin helper from 013/032).
--   - Uses lower-case 3-letter currency codes (default 'inr') matching public.debts & currency.ts.
--   - Uses compound_freq IN ('daily','weekly','monthly','yearly') matching public.debts check constraint.
--   - Uses core gen_random_uuid() slices for invite_code (64 bits CSPRNG hex, zero extension schema coupling).
-- ═══════════════════════════════════════════════════════════════════════════

-- ───────────────────────────────────────────────────────────────────────────
-- 0. INTERNAL HELPERS
-- ───────────────────────────────────────────────────────────────────────────

-- Safe fire-and-forget notification webhook dispatcher (reads public.notification_config
-- established in Migration 023; silently no-ops if pg_net or config is absent).
CREATE OR REPLACE FUNCTION public._dispatch_notify_webhook(p_payload JSONB)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_url TEXT;
  v_secret TEXT;
BEGIN
  IF p_payload IS NULL THEN
    RETURN;
  END IF;

  SELECT value INTO v_url FROM public.notification_config WHERE key = 'edge_function_url';
  SELECT value INTO v_secret FROM public.notification_config WHERE key = 'webhook_secret';

  IF v_url IS NULL OR v_secret IS NULL THEN
    RETURN;
  END IF;

  PERFORM net.http_post(
    url := v_url,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-webhook-secret', v_secret
    ),
    body := p_payload
  );
EXCEPTION WHEN OTHERS THEN
  NULL;
END;
$$;

REVOKE ALL ON FUNCTION public._dispatch_notify_webhook(JSONB) FROM PUBLIC, anon, authenticated;

-- Balanced-bracket helper returning the start/end bounds (1-indexed inclusive) of a structured
-- metadata tag such as [SPLIT:{...}] or [SHARE:{...}], handling nested brackets and JSON strings.
CREATE OR REPLACE FUNCTION public._find_metadata_tag_bounds(p_text TEXT, p_prefix TEXT)
RETURNS TABLE(start_pos INT, end_pos INT)
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_start INT;
  v_len INT;
  v_pos INT;
  v_ch TEXT;
  v_depth INT := 0;
  v_in_str BOOLEAN := false;
  v_esc BOOLEAN := false;
BEGIN
  IF p_text IS NULL OR p_prefix IS NULL THEN
    RETURN;
  END IF;

  v_start := position(p_prefix IN p_text);
  IF v_start = 0 THEN
    RETURN;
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
          start_pos := v_start;
          end_pos := v_pos;
          RETURN NEXT;
          RETURN;
        END IF;
      END IF;
    END IF;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public._find_metadata_tag_bounds(TEXT, TEXT) FROM PUBLIC, anon, authenticated;

-- Strips all [SPLIT:...] and [SHARE:...] balanced metadata tags from a note string.
CREATE OR REPLACE FUNCTION public._strip_debt_metadata_tags(p_text TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_res TEXT := COALESCE(p_text, '');
  v_prefix TEXT;
  v_bounds RECORD;
  v_safety INT;
  v_before TEXT;
  v_after TEXT;
BEGIN
  IF trim(v_res) = '' THEN
    RETURN NULL;
  END IF;

  FOREACH v_prefix IN ARRAY ARRAY['[SPLIT:', '[SHARE:'] LOOP
    v_safety := 0;
    WHILE position(v_prefix IN v_res) > 0 AND v_safety < 5 LOOP
      v_safety := v_safety + 1;
      SELECT * INTO v_bounds FROM public._find_metadata_tag_bounds(v_res, v_prefix) LIMIT 1;
      IF NOT FOUND THEN
        EXIT;
      END IF;
      v_before := NULLIF(trim(substr(v_res, 1, v_bounds.start_pos - 1)), '');
      v_after := NULLIF(trim(substr(v_res, v_bounds.end_pos + 1)), '');
      v_res := COALESCE(concat_ws(' ', v_before, v_after), '');
    END LOOP;
  END LOOP;

  RETURN NULLIF(trim(v_res), '');
END;
$$;

REVOKE ALL ON FUNCTION public._strip_debt_metadata_tags(TEXT) FROM PUBLIC, anon, authenticated;

-- Safely merges updated user notes with any existing [SPLIT:...] and [SHARE:...] metadata tags
-- from the current debts.notes value (preventing loss or spoofing of metadata tags).
CREATE OR REPLACE FUNCTION public._merge_debt_notes_preserving_tags(
  p_existing_notes TEXT,
  p_new_notes TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_clean_new TEXT := public._strip_debt_metadata_tags(p_new_notes);
  v_remaining TEXT;
  v_prefix TEXT;
  v_bounds RECORD;
  v_safety INT;
  v_tag TEXT;
  v_tags TEXT[] := '{}'::text[];
  v_before TEXT;
  v_after TEXT;
BEGIN
  FOREACH v_prefix IN ARRAY ARRAY['[SPLIT:', '[SHARE:'] LOOP
    v_remaining := COALESCE(p_existing_notes, '');
    v_safety := 0;
    WHILE position(v_prefix IN v_remaining) > 0 AND v_safety < 5 LOOP
      v_safety := v_safety + 1;
      SELECT * INTO v_bounds FROM public._find_metadata_tag_bounds(v_remaining, v_prefix) LIMIT 1;
      IF NOT FOUND THEN
        EXIT;
      END IF;
      v_tag := substr(v_remaining, v_bounds.start_pos, v_bounds.end_pos - v_bounds.start_pos + 1);
      v_tags := array_append(v_tags, v_tag);
      v_before := COALESCE(substr(v_remaining, 1, v_bounds.start_pos - 1), '');
      v_after := COALESCE(substr(v_remaining, v_bounds.end_pos + 1), '');
      v_remaining := v_before || ' ' || v_after;
    END LOOP;
  END LOOP;

  IF array_length(v_tags, 1) IS NULL THEN
    RETURN v_clean_new;
  END IF;

  IF v_clean_new IS NULL THEN
    RETURN array_to_string(v_tags, ' ');
  END IF;

  RETURN v_clean_new || ' ' || array_to_string(v_tags, ' ');
END;
$$;

REVOKE ALL ON FUNCTION public._merge_debt_notes_preserving_tags(TEXT, TEXT) FROM PUBLIC, anon, authenticated;

-- ───────────────────────────────────────────────────────────────────────────
-- 1. DEBT EDIT SUGGESTIONS
-- ───────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.debt_edit_suggestions (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  debt_id                UUID NOT NULL REFERENCES public.debts(id) ON DELETE CASCADE,
  suggested_by           UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  proposed_principal     NUMERIC(14,2) NOT NULL CHECK (proposed_principal > 0),
  proposed_currency      TEXT NOT NULL DEFAULT 'inr' CHECK (char_length(trim(proposed_currency)) = 3),
  proposed_interest_type TEXT NOT NULL DEFAULT 'none' CHECK (proposed_interest_type IN ('none', 'simple', 'compound')),
  proposed_interest_rate NUMERIC(6,3) NOT NULL DEFAULT 0 CHECK (proposed_interest_rate >= 0 AND proposed_interest_rate <= 100),
  proposed_compound_freq TEXT CHECK (proposed_compound_freq IS NULL OR proposed_compound_freq IN ('daily', 'weekly', 'monthly', 'yearly')),
  proposed_due_date      TIMESTAMPTZ,
  proposed_notes         TEXT,
  reason                 TEXT,
  status                 TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected', 'superseded')),
  responded_by           UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  responded_at           TIMESTAMPTZ,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_debt_edit_suggestions_debt_id
  ON public.debt_edit_suggestions(debt_id);
CREATE INDEX IF NOT EXISTS idx_debt_edit_suggestions_suggested_by
  ON public.debt_edit_suggestions(suggested_by);
CREATE INDEX IF NOT EXISTS idx_debt_edit_suggestions_status
  ON public.debt_edit_suggestions(status);
CREATE INDEX IF NOT EXISTS idx_debt_edit_suggestions_debt_pending
  ON public.debt_edit_suggestions(debt_id) WHERE status = 'pending';

ALTER TABLE public.debt_edit_suggestions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.debt_edit_suggestions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.debt_edit_suggestions TO authenticated;

DROP POLICY IF EXISTS "debt_edit_suggestions_select_scoped" ON public.debt_edit_suggestions;
CREATE POLICY "debt_edit_suggestions_select_scoped"
  ON public.debt_edit_suggestions FOR SELECT TO authenticated
  USING (
    public.is_current_user_admin()
    OR EXISTS (
      SELECT 1 FROM public.debts d
      WHERE d.id = debt_edit_suggestions.debt_id
        AND (d.lender_id = auth.uid() OR d.borrower_id = auth.uid())
    )
  );

-- RPC: suggest_debt_edit
CREATE OR REPLACE FUNCTION public.suggest_debt_edit(
  p_debt_id UUID,
  p_principal NUMERIC,
  p_currency TEXT,
  p_interest_type TEXT,
  p_interest_rate NUMERIC,
  p_compound_freq TEXT,
  p_due_date TIMESTAMPTZ,
  p_notes TEXT,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_is_isolated BOOLEAN := false;
  v_debt public.debts%ROWTYPE;
  v_currency TEXT := lower(trim(COALESCE(p_currency, '')));
  v_interest_type TEXT := lower(trim(COALESCE(p_interest_type, 'none')));
  v_interest_rate NUMERIC(6,3);
  v_compound_freq TEXT := NULLIF(lower(trim(COALESCE(p_compound_freq, ''))), '');
  v_clean_notes TEXT := public._strip_debt_metadata_tags(p_notes);
  v_reason TEXT := NULLIF(trim(COALESCE(p_reason, '')), '');
  v_suggestion public.debt_edit_suggestions%ROWTYPE;
BEGIN
  IF v_caller_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  SELECT COALESCE(is_isolated, false) INTO v_is_isolated
  FROM public.profiles WHERE id = v_caller_id;

  IF NOT FOUND OR v_is_isolated THEN
    RETURN jsonb_build_object('success', false, 'error', 'Your account is restricted from submitting edit suggestions.');
  END IF;

  SELECT * INTO v_debt
  FROM public.debts
  WHERE id = p_debt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Transaction not found.');
  END IF;

  IF v_debt.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Edit suggestions can only be submitted on pending transactions.');
  END IF;

  IF v_debt.created_by IS NULL OR v_debt.created_by = v_caller_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only the recipient of a pending transaction can suggest edits.');
  END IF;

  IF v_debt.lender_id <> v_caller_id AND v_debt.borrower_id <> v_caller_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'You are not a participant in this transaction.');
  END IF;

  IF p_principal IS NULL OR p_principal <= 0 OR p_principal > 9999999999.99 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Proposed principal must be greater than 0 and within ledger limits.');
  END IF;

  IF char_length(v_currency) <> 3 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Currency must be a valid 3-letter ISO code.');
  END IF;

  IF v_interest_type NOT IN ('none', 'simple', 'compound') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid interest type.');
  END IF;

  IF v_interest_type = 'none' THEN
    v_interest_rate := 0;
    v_compound_freq := NULL;
  ELSE
    IF p_interest_rate IS NULL OR p_interest_rate < 0 OR p_interest_rate > 100 THEN
      RETURN jsonb_build_object('success', false, 'error', 'Interest rate must be between 0 and 100.');
    END IF;
    v_interest_rate := round(p_interest_rate, 3);
    IF v_interest_type = 'compound' THEN
      v_compound_freq := COALESCE(v_compound_freq, 'monthly');
      IF v_compound_freq NOT IN ('daily', 'weekly', 'monthly', 'yearly') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Invalid compounding frequency.');
      END IF;
    ELSE
      v_compound_freq := NULL;
    END IF;
  END IF;

  IF v_reason IS NOT NULL AND char_length(v_reason) > 500 THEN
    v_reason := left(v_reason, 500);
  END IF;

  -- Supersede any previous pending suggestion on this debt
  UPDATE public.debt_edit_suggestions
  SET status = 'superseded',
      responded_at = now()
  WHERE debt_id = p_debt_id
    AND status = 'pending';

  INSERT INTO public.debt_edit_suggestions (
    debt_id,
    suggested_by,
    proposed_principal,
    proposed_currency,
    proposed_interest_type,
    proposed_interest_rate,
    proposed_compound_freq,
    proposed_due_date,
    proposed_notes,
    reason,
    status
  )
  VALUES (
    p_debt_id,
    v_caller_id,
    round(p_principal, 2),
    v_currency,
    v_interest_type,
    v_interest_rate,
    v_compound_freq,
    p_due_date,
    v_clean_notes,
    v_reason,
    'pending'
  )
  RETURNING * INTO v_suggestion;

  INSERT INTO public.activity_log (user_id, debt_id, action, details)
  VALUES (
    v_caller_id,
    p_debt_id,
    'debt_edit_suggested',
    jsonb_build_object(
      'suggestion_id', v_suggestion.id,
      'proposed_principal', v_suggestion.proposed_principal,
      'proposed_currency', v_suggestion.proposed_currency,
      'proposed_interest_type', v_suggestion.proposed_interest_type,
      'proposed_interest_rate', v_suggestion.proposed_interest_rate,
      'proposed_compound_freq', v_suggestion.proposed_compound_freq,
      'proposed_due_date', v_suggestion.proposed_due_date,
      'reason', v_suggestion.reason,
      'amount', v_suggestion.proposed_principal,
      'currency', v_suggestion.proposed_currency
    )
  );

  RETURN jsonb_build_object('success', true, 'suggestion', row_to_json(v_suggestion));
END;
$$;

REVOKE ALL ON FUNCTION public.suggest_debt_edit(UUID, NUMERIC, TEXT, TEXT, NUMERIC, TEXT, TIMESTAMPTZ, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.suggest_debt_edit(UUID, NUMERIC, TEXT, TEXT, NUMERIC, TEXT, TIMESTAMPTZ, TEXT, TEXT) TO authenticated;

-- RPC: respond_to_debt_edit_suggestion
CREATE OR REPLACE FUNCTION public.respond_to_debt_edit_suggestion(
  p_suggestion_id UUID,
  p_decision TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_is_isolated BOOLEAN := false;
  v_decision TEXT := lower(trim(COALESCE(p_decision, '')));
  v_suggestion public.debt_edit_suggestions%ROWTYPE;
  v_debt public.debts%ROWTYPE;
  v_merged_notes TEXT;
  v_action TEXT;
BEGIN
  IF v_caller_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  IF v_decision NOT IN ('accepted', 'rejected') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Decision must be either accepted or rejected.');
  END IF;

  SELECT COALESCE(is_isolated, false) INTO v_is_isolated
  FROM public.profiles WHERE id = v_caller_id;

  IF NOT FOUND OR v_is_isolated THEN
    RETURN jsonb_build_object('success', false, 'error', 'Your account is restricted from responding to edit suggestions.');
  END IF;

  SELECT * INTO v_suggestion
  FROM public.debt_edit_suggestions
  WHERE id = p_suggestion_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Edit suggestion not found.');
  END IF;

  SELECT * INTO v_debt
  FROM public.debts
  WHERE id = v_suggestion.debt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Parent transaction not found.');
  END IF;

  IF v_suggestion.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false, 'error', 'This edit suggestion is no longer pending.');
  END IF;

  IF v_debt.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false, 'error', 'This transaction is no longer pending.');
  END IF;

  IF v_debt.created_by IS NULL OR v_debt.created_by <> v_caller_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only the transaction creator can accept or reject edit suggestions.');
  END IF;

  IF v_decision = 'accepted' THEN
    v_merged_notes := public._merge_debt_notes_preserving_tags(v_debt.notes, v_suggestion.proposed_notes);

    UPDATE public.debts
    SET principal = v_suggestion.proposed_principal,
        currency = v_suggestion.proposed_currency,
        interest_type = v_suggestion.proposed_interest_type,
        interest_rate = v_suggestion.proposed_interest_rate,
        compound_freq = v_suggestion.proposed_compound_freq,
        due_date = v_suggestion.proposed_due_date,
        notes = v_merged_notes,
        updated_at = now()
    WHERE id = v_debt.id;

    v_action := 'debt_edit_accepted';
  ELSE
    v_action := 'debt_edit_rejected';
  END IF;

  UPDATE public.debt_edit_suggestions
  SET status = v_decision,
      responded_by = v_caller_id,
      responded_at = now()
  WHERE id = v_suggestion.id;

  INSERT INTO public.activity_log (user_id, debt_id, action, details)
  VALUES (
    v_caller_id,
    v_debt.id,
    v_action,
    jsonb_build_object(
      'suggestion_id', v_suggestion.id,
      'decision', v_decision,
      'proposed_principal', v_suggestion.proposed_principal,
      'proposed_currency', v_suggestion.proposed_currency,
      'amount', v_suggestion.proposed_principal,
      'currency', v_suggestion.proposed_currency
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'decision', v_decision,
    'debt_id', v_debt.id,
    'suggestion_id', v_suggestion.id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.respond_to_debt_edit_suggestion(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.respond_to_debt_edit_suggestion(UUID, TEXT) TO authenticated;

-- ───────────────────────────────────────────────────────────────────────────
-- 2. COLLABORATIVE GROUP PROJECT MANAGEMENT TABLES
-- ───────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.groups (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name        TEXT NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 80),
  description TEXT,
  category    TEXT NOT NULL DEFAULT 'project' CHECK (category IN ('project', 'trip', 'household', 'event', 'other')),
  currency    TEXT NOT NULL DEFAULT 'inr' CHECK (char_length(trim(currency)) = 3),
  invite_code TEXT NOT NULL UNIQUE DEFAULT (
    substr(replace(gen_random_uuid()::text, '-', ''), 1, 12) ||
    substr(replace(gen_random_uuid()::text, '-', ''), 1, 4)
  ),
  created_by  UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  is_archived BOOLEAN NOT NULL DEFAULT false,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.group_members (
  id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id  UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  user_id   UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  role      TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (group_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.group_expenses (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id           UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  paid_by            UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  title              TEXT NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 120),
  amount             NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  currency           TEXT NOT NULL DEFAULT 'inr' CHECK (char_length(trim(currency)) = 3),
  category           TEXT NOT NULL DEFAULT 'general',
  split_mode         TEXT NOT NULL DEFAULT 'equal_all' CHECK (split_mode IN ('equal_all', 'equal_selected', 'exact')),
  split_shares       JSONB NOT NULL DEFAULT '{}'::jsonb,
  expense_date       DATE NOT NULL DEFAULT CURRENT_DATE,
  notes              TEXT,
  receipt_urls       TEXT[] NOT NULL DEFAULT '{}'::text[],
  status             TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  required_approvals INT NOT NULL DEFAULT 0 CHECK (required_approvals >= 0),
  approved_at        TIMESTAMPTZ,
  rejected_at        TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.group_expense_votes (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  expense_id UUID NOT NULL REFERENCES public.group_expenses(id) ON DELETE CASCADE,
  group_id   UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  voter_id   UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  vote       TEXT NOT NULL CHECK (vote IN ('approve', 'reject')),
  comment    TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (expense_id, voter_id)
);

CREATE TABLE IF NOT EXISTS public.group_settlements (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id     UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  from_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  to_user_id   UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  amount       NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  currency     TEXT NOT NULL DEFAULT 'inr' CHECK (char_length(trim(currency)) = 3),
  reference_id TEXT,
  receipt_url  TEXT,
  notes        TEXT,
  is_verified  BOOLEAN NOT NULL DEFAULT false,
  verified_by  UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  verified_at  TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (from_user_id <> to_user_id)
);

CREATE INDEX IF NOT EXISTS idx_groups_created_by ON public.groups(created_by);
CREATE INDEX IF NOT EXISTS idx_group_members_group_id ON public.group_members(group_id);
CREATE INDEX IF NOT EXISTS idx_group_members_user_id ON public.group_members(user_id);
CREATE INDEX IF NOT EXISTS idx_group_expenses_group_id ON public.group_expenses(group_id);
CREATE INDEX IF NOT EXISTS idx_group_expenses_paid_by ON public.group_expenses(paid_by);
CREATE INDEX IF NOT EXISTS idx_group_expenses_status ON public.group_expenses(status);
CREATE INDEX IF NOT EXISTS idx_group_expense_votes_expense_id ON public.group_expense_votes(expense_id);
CREATE INDEX IF NOT EXISTS idx_group_expense_votes_group_id ON public.group_expense_votes(group_id);
CREATE INDEX IF NOT EXISTS idx_group_expense_votes_voter_id ON public.group_expense_votes(voter_id);
CREATE INDEX IF NOT EXISTS idx_group_settlements_group_id ON public.group_settlements(group_id);
CREATE INDEX IF NOT EXISTS idx_group_settlements_from_user ON public.group_settlements(from_user_id);
CREATE INDEX IF NOT EXISTS idx_group_settlements_to_user ON public.group_settlements(to_user_id);
CREATE INDEX IF NOT EXISTS idx_group_settlements_verified ON public.group_settlements(is_verified);

-- ───────────────────────────────────────────────────────────────────────────
-- 3. GROUP MEMBERSHIP & CONSENSUS HELPER FUNCTIONS
-- ───────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.is_group_member(
  p_group_id UUID,
  p_user_id UUID DEFAULT auth.uid()
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    p_group_id IS NOT NULL
    AND p_user_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.group_members gm
      WHERE gm.group_id = p_group_id
        AND gm.user_id = p_user_id
    );
$$;

REVOKE ALL ON FUNCTION public.is_group_member(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_group_member(UUID, UUID) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.is_group_admin(
  p_group_id UUID,
  p_user_id UUID DEFAULT auth.uid()
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    p_group_id IS NOT NULL
    AND p_user_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.group_members gm
      WHERE gm.group_id = p_group_id
        AND gm.user_id = p_user_id
        AND gm.role = 'admin'
    );
$$;

REVOKE ALL ON FUNCTION public.is_group_admin(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_group_admin(UUID, UUID) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.group_required_approvals(p_member_count INT)
RETURNS INT
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
BEGIN
  IF COALESCE(p_member_count, 0) <= 1 THEN
    RETURN 0;
  END IF;
  IF p_member_count = 2 THEN
    RETURN 1;
  END IF;
  RETURN LEAST(p_member_count - 1, GREATEST(2, ((p_member_count - 1) / 2) + 1));
END;
$$;

GRANT EXECUTE ON FUNCTION public.group_required_approvals(INT) TO authenticated, service_role;

-- Extend can_view_profile(target_profile_id) from Migration 032 so group co-members can see
-- each other's profiles while preserving all existing privacy invariants.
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
      OR EXISTS (
        SELECT 1
        FROM public.group_members gm_self
        JOIN public.group_members gm_target
          ON gm_target.group_id = gm_self.group_id
        WHERE gm_self.user_id = auth.uid()
          AND gm_target.user_id = target_profile_id
      )
    );
$$;

REVOKE ALL ON FUNCTION public.can_view_profile(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_view_profile(UUID) TO authenticated, service_role;

-- ───────────────────────────────────────────────────────────────────────────
-- 4. RLS & GRANTS FOR ALL 5 GROUP TABLES
-- ───────────────────────────────────────────────────────────────────────────

ALTER TABLE public.groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_expense_votes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_settlements ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.groups FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.group_members FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.group_expenses FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.group_expense_votes FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.group_settlements FROM PUBLIC, anon, authenticated;

GRANT SELECT ON public.groups TO authenticated;
GRANT SELECT ON public.group_members TO authenticated;
GRANT SELECT ON public.group_expenses TO authenticated;
GRANT SELECT ON public.group_expense_votes TO authenticated;
GRANT SELECT ON public.group_settlements TO authenticated;

DROP POLICY IF EXISTS "groups_select_member" ON public.groups;
CREATE POLICY "groups_select_member"
  ON public.groups FOR SELECT TO authenticated
  USING (public.is_group_member(id) OR public.is_current_user_admin());

DROP POLICY IF EXISTS "group_members_select_member" ON public.group_members;
CREATE POLICY "group_members_select_member"
  ON public.group_members FOR SELECT TO authenticated
  USING (public.is_group_member(group_id) OR public.is_current_user_admin());

DROP POLICY IF EXISTS "group_expenses_select_member" ON public.group_expenses;
CREATE POLICY "group_expenses_select_member"
  ON public.group_expenses FOR SELECT TO authenticated
  USING (public.is_group_member(group_id) OR public.is_current_user_admin());

DROP POLICY IF EXISTS "group_expense_votes_select_member" ON public.group_expense_votes;
CREATE POLICY "group_expense_votes_select_member"
  ON public.group_expense_votes FOR SELECT TO authenticated
  USING (public.is_group_member(group_id) OR public.is_current_user_admin());

DROP POLICY IF EXISTS "group_settlements_select_member" ON public.group_settlements;
CREATE POLICY "group_settlements_select_member"
  ON public.group_settlements FOR SELECT TO authenticated
  USING (public.is_group_member(group_id) OR public.is_current_user_admin());

-- ───────────────────────────────────────────────────────────────────────────
-- 5. GROUP MANAGEMENT, EXPENSE, VOTING & SETTLEMENT RPCs
-- ───────────────────────────────────────────────────────────────────────────

-- RPC: create_group
CREATE OR REPLACE FUNCTION public.create_group(
  p_name TEXT,
  p_description TEXT DEFAULT NULL,
  p_category TEXT DEFAULT 'project',
  p_currency TEXT DEFAULT 'inr',
  p_member_ids UUID[] DEFAULT '{}'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_is_isolated BOOLEAN := false;
  v_name TEXT := trim(COALESCE(p_name, ''));
  v_description TEXT := NULLIF(trim(COALESCE(p_description, '')), '');
  v_category TEXT := lower(trim(COALESCE(p_category, 'project')));
  v_currency TEXT := lower(trim(COALESCE(p_currency, 'inr')));
  v_group public.groups%ROWTYPE;
  v_mid UUID;
  v_added_count INT := 1;
  v_tombstone_id CONSTANT UUID := '00000000-0000-0000-0000-000000000001'::UUID;
BEGIN
  IF v_caller_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  SELECT COALESCE(is_isolated, false) INTO v_is_isolated
  FROM public.profiles WHERE id = v_caller_id;

  IF NOT FOUND OR v_is_isolated THEN
    RETURN jsonb_build_object('success', false, 'error', 'Your account is restricted from creating groups.');
  END IF;

  IF char_length(v_name) < 1 OR char_length(v_name) > 80 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Group name must be between 1 and 80 characters.');
  END IF;

  IF v_category NOT IN ('project', 'trip', 'household', 'event', 'other') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid group category.');
  END IF;

  IF char_length(v_currency) <> 3 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Currency must be a valid 3-letter ISO code.');
  END IF;

  IF v_description IS NOT NULL AND char_length(v_description) > 500 THEN
    v_description := left(v_description, 500);
  END IF;

  INSERT INTO public.groups (name, description, category, currency, created_by)
  VALUES (v_name, v_description, v_category, v_currency, v_caller_id)
  RETURNING * INTO v_group;

  INSERT INTO public.group_members (group_id, user_id, role)
  VALUES (v_group.id, v_caller_id, 'admin');

  IF p_member_ids IS NOT NULL THEN
    FOREACH v_mid IN ARRAY p_member_ids LOOP
      IF v_mid IS NULL OR v_mid = v_caller_id OR v_mid = v_tombstone_id THEN
        CONTINUE;
      END IF;
      IF public.can_view_profile(v_mid) AND EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = v_mid
          AND COALESCE(p.is_isolated, false) = false
          AND COALESCE(p.is_purged, false) = false
      ) THEN
        INSERT INTO public.group_members (group_id, user_id, role)
        VALUES (v_group.id, v_mid, 'member')
        ON CONFLICT (group_id, user_id) DO NOTHING;
        IF FOUND THEN
          v_added_count := v_added_count + 1;
        END IF;
      END IF;
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'group', row_to_json(v_group),
    'member_count', v_added_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_group(TEXT, TEXT, TEXT, TEXT, UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_group(TEXT, TEXT, TEXT, TEXT, UUID[]) TO authenticated;

-- RPC: join_group_by_invite
CREATE OR REPLACE FUNCTION public.join_group_by_invite(p_invite_code TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_is_isolated BOOLEAN := false;
  v_code TEXT := lower(trim(COALESCE(p_invite_code, '')));
  v_group public.groups%ROWTYPE;
  v_already BOOLEAN := false;
BEGIN
  IF v_caller_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  SELECT COALESCE(is_isolated, false) INTO v_is_isolated
  FROM public.profiles WHERE id = v_caller_id;

  IF NOT FOUND OR v_is_isolated THEN
    RETURN jsonb_build_object('success', false, 'error', 'Your account is restricted from joining groups.');
  END IF;

  IF v_code = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invite code is required.');
  END IF;

  SELECT * INTO v_group
  FROM public.groups
  WHERE lower(invite_code) = v_code
    AND is_archived = false;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid or archived group invite code.');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.group_members
    WHERE group_id = v_group.id AND user_id = v_caller_id
  ) THEN
    v_already := true;
  ELSE
    INSERT INTO public.group_members (group_id, user_id, role)
    VALUES (v_group.id, v_caller_id, 'member')
    ON CONFLICT (group_id, user_id) DO NOTHING;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'already_member', v_already,
    'group', row_to_json(v_group)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.join_group_by_invite(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.join_group_by_invite(TEXT) TO authenticated;

-- RPC: add_group_member
CREATE OR REPLACE FUNCTION public.add_group_member(
  p_group_id UUID,
  p_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_is_isolated BOOLEAN := false;
  v_group public.groups%ROWTYPE;
  v_already BOOLEAN := false;
  v_tombstone_id CONSTANT UUID := '00000000-0000-0000-0000-000000000001'::UUID;
BEGIN
  IF v_caller_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  SELECT COALESCE(is_isolated, false) INTO v_is_isolated
  FROM public.profiles WHERE id = v_caller_id;

  IF NOT FOUND OR v_is_isolated THEN
    RETURN jsonb_build_object('success', false, 'error', 'Your account is restricted from managing group members.');
  END IF;

  SELECT * INTO v_group FROM public.groups WHERE id = p_group_id;
  IF NOT FOUND OR v_group.is_archived THEN
    RETURN jsonb_build_object('success', false, 'error', 'Group not found or archived.');
  END IF;

  IF NOT public.is_group_admin(p_group_id, v_caller_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only group admins can add members directly.');
  END IF;

  IF p_user_id IS NULL OR p_user_id = v_tombstone_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid user.');
  END IF;

  IF NOT public.can_view_profile(p_user_id) OR NOT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = p_user_id
      AND COALESCE(p.is_isolated, false) = false
      AND COALESCE(p.is_purged, false) = false
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'You can only add eligible contacts or share the invite code.');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.group_members
    WHERE group_id = p_group_id AND user_id = p_user_id
  ) THEN
    v_already := true;
  ELSE
    INSERT INTO public.group_members (group_id, user_id, role)
    VALUES (p_group_id, p_user_id, 'member')
    ON CONFLICT (group_id, user_id) DO NOTHING;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'already_member', v_already,
    'group_id', p_group_id,
    'user_id', p_user_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.add_group_member(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_group_member(UUID, UUID) TO authenticated;

-- RPC: remove_group_member
CREATE OR REPLACE FUNCTION public.remove_group_member(
  p_group_id UUID,
  p_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_is_isolated BOOLEAN := false;
  v_target public.group_members%ROWTYPE;
  v_member_count INT;
  v_admin_count INT;
BEGIN
  IF v_caller_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  SELECT COALESCE(is_isolated, false) INTO v_is_isolated
  FROM public.profiles WHERE id = v_caller_id;

  IF NOT FOUND OR v_is_isolated THEN
    RETURN jsonb_build_object('success', false, 'error', 'Your account is restricted from modifying group membership.');
  END IF;

  -- Lock group row to serialize concurrent admin removals
  PERFORM 1 FROM public.groups WHERE id = p_group_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Group not found.');
  END IF;

  IF p_user_id <> v_caller_id AND NOT public.is_group_admin(p_group_id, v_caller_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only group admins can remove other members.');
  END IF;

  SELECT * INTO v_target
  FROM public.group_members
  WHERE group_id = p_group_id AND user_id = p_user_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Member is not in this group.');
  END IF;

  SELECT
    COUNT(*)::int,
    COUNT(*) FILTER (WHERE role = 'admin')::int
  INTO v_member_count, v_admin_count
  FROM public.group_members
  WHERE group_id = p_group_id;

  IF v_target.role = 'admin' AND v_admin_count <= 1 AND v_member_count > 1 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot remove the last group admin while other members remain.');
  END IF;

  DELETE FROM public.group_members
  WHERE group_id = p_group_id AND user_id = p_user_id;

  RETURN jsonb_build_object(
    'success', true,
    'group_id', p_group_id,
    'user_id', p_user_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.remove_group_member(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.remove_group_member(UUID, UUID) TO authenticated;

-- RPC: create_group_expense
CREATE OR REPLACE FUNCTION public.create_group_expense(
  p_group_id UUID,
  p_title TEXT,
  p_amount NUMERIC,
  p_currency TEXT,
  p_category TEXT,
  p_split_mode TEXT,
  p_split_shares JSONB,
  p_expense_date DATE,
  p_notes TEXT DEFAULT NULL,
  p_receipt_urls TEXT[] DEFAULT '{}'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_is_isolated BOOLEAN := false;
  v_group public.groups%ROWTYPE;
  v_title TEXT := trim(COALESCE(p_title, ''));
  v_currency TEXT := lower(trim(COALESCE(p_currency, 'inr')));
  v_category TEXT := COALESCE(NULLIF(left(trim(COALESCE(p_category, 'general')), 40), ''), 'general');
  v_split_mode TEXT := lower(trim(COALESCE(p_split_mode, 'equal_all')));
  v_receipt_urls TEXT[] := COALESCE(p_receipt_urls, '{}'::text[]);
  v_notes TEXT := NULLIF(trim(COALESCE(p_notes, '')), '');
  v_uuid_regex CONSTANT TEXT := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_entry RECORD;
  v_share_count INT := 0;
  v_share_sum NUMERIC := 0;
  v_share_val NUMERIC;
  v_member_count INT;
  v_required INT;
  v_status TEXT;
  v_approved_at TIMESTAMPTZ := NULL;
  v_expense public.group_expenses%ROWTYPE;
  v_recipient_ids UUID[];
BEGIN
  IF v_caller_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  SELECT COALESCE(is_isolated, false) INTO v_is_isolated
  FROM public.profiles WHERE id = v_caller_id;

  IF NOT FOUND OR v_is_isolated THEN
    RETURN jsonb_build_object('success', false, 'error', 'Your account is restricted from logging group expenses.');
  END IF;

  SELECT * INTO v_group FROM public.groups WHERE id = p_group_id;
  IF NOT FOUND OR v_group.is_archived THEN
    RETURN jsonb_build_object('success', false, 'error', 'Group not found or archived.');
  END IF;

  IF NOT public.is_group_member(p_group_id, v_caller_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'You must be a member of this group to log expenses.');
  END IF;

  IF char_length(v_title) < 1 OR char_length(v_title) > 120 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Expense title must be between 1 and 120 characters.');
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 OR p_amount > 999999999999.99 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Expense amount must be greater than 0.');
  END IF;

  IF char_length(v_currency) <> 3 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Currency must be a valid 3-letter ISO code.');
  END IF;

  IF v_split_mode NOT IN ('equal_all', 'equal_selected', 'exact') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid split mode.');
  END IF;

  IF COALESCE(array_length(v_receipt_urls, 1), 0) > 4 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Maximum of 4 receipt images allowed per expense.');
  END IF;

  IF p_split_shares IS NULL OR jsonb_typeof(p_split_shares) <> 'object' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Split shares must be a JSON object.');
  END IF;

  FOR v_entry IN SELECT key, value FROM jsonb_each(p_split_shares) LOOP
    v_share_count := v_share_count + 1;
    IF v_entry.key !~ v_uuid_regex OR NOT public.is_group_member(p_group_id, v_entry.key::uuid) THEN
      RETURN jsonb_build_object('success', false, 'error', 'Every split participant must be a member of this group.');
    END IF;
    IF jsonb_typeof(v_entry.value) <> 'number' THEN
      RETURN jsonb_build_object('success', false, 'error', 'Split share amounts must be numeric.');
    END IF;
    v_share_val := (v_entry.value::text)::numeric;
    IF v_share_val < 0 THEN
      RETURN jsonb_build_object('success', false, 'error', 'Split share amounts cannot be negative.');
    END IF;
    v_share_sum := v_share_sum + v_share_val;
  END LOOP;

  IF v_share_count = 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'At least one split participant is required.');
  END IF;

  IF abs(v_share_sum - round(p_amount, 2)) > 0.02 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Split shares must sum to the total expense amount (within 0.02 tolerance).');
  END IF;

  SELECT COUNT(*)::int INTO v_member_count
  FROM public.group_members
  WHERE group_id = p_group_id;

  v_required := public.group_required_approvals(v_member_count);

  IF v_required = 0 THEN
    v_status := 'approved';
    v_approved_at := now();
  ELSE
    v_status := 'pending';
  END IF;

  INSERT INTO public.group_expenses (
    group_id,
    paid_by,
    title,
    amount,
    currency,
    category,
    split_mode,
    split_shares,
    expense_date,
    notes,
    receipt_urls,
    status,
    required_approvals,
    approved_at
  )
  VALUES (
    p_group_id,
    v_caller_id,
    v_title,
    round(p_amount, 2),
    v_currency,
    v_category,
    v_split_mode,
    p_split_shares,
    COALESCE(p_expense_date, CURRENT_DATE),
    v_notes,
    v_receipt_urls,
    v_status,
    v_required,
    v_approved_at
  )
  RETURNING * INTO v_expense;

  IF v_status = 'pending' THEN
    SELECT COALESCE(array_agg(user_id), '{}'::uuid[])
    INTO v_recipient_ids
    FROM public.group_members
    WHERE group_id = p_group_id
      AND user_id <> v_caller_id;

    IF COALESCE(array_length(v_recipient_ids, 1), 0) > 0 THEN
      PERFORM public._dispatch_notify_webhook(jsonb_build_object(
        'event', 'group_expense_created',
        'actor_id', v_caller_id,
        'recipient_ids', to_jsonb(v_recipient_ids),
        'details', jsonb_build_object(
          'group_id', p_group_id,
          'group_name', v_group.name,
          'expense_id', v_expense.id,
          'title', v_expense.title,
          'amount', v_expense.amount,
          'currency', v_expense.currency,
          'required_approvals', v_required
        )
      ));
    END IF;
  END IF;

  RETURN jsonb_build_object('success', true, 'expense', row_to_json(v_expense));
END;
$$;

REVOKE ALL ON FUNCTION public.create_group_expense(UUID, TEXT, NUMERIC, TEXT, TEXT, TEXT, JSONB, DATE, TEXT, TEXT[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_group_expense(UUID, TEXT, NUMERIC, TEXT, TEXT, TEXT, JSONB, DATE, TEXT, TEXT[]) TO authenticated;

-- RPC: vote_group_expense
CREATE OR REPLACE FUNCTION public.vote_group_expense(
  p_expense_id UUID,
  p_vote TEXT,
  p_comment TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_is_isolated BOOLEAN := false;
  v_vote TEXT := lower(trim(COALESCE(p_vote, '')));
  v_comment TEXT := NULLIF(left(trim(COALESCE(p_comment, '')), 300), '');
  v_expense public.group_expenses%ROWTYPE;
  v_group_name TEXT;
  v_member_count INT;
  v_other_members INT;
  v_req INT;
  v_approve_count INT;
  v_reject_count INT;
BEGIN
  IF v_caller_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  IF v_vote NOT IN ('approve', 'reject') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Vote must be approve or reject.');
  END IF;

  SELECT COALESCE(is_isolated, false) INTO v_is_isolated
  FROM public.profiles WHERE id = v_caller_id;

  IF NOT FOUND OR v_is_isolated THEN
    RETURN jsonb_build_object('success', false, 'error', 'Your account is restricted from voting on expenses.');
  END IF;

  SELECT * INTO v_expense
  FROM public.group_expenses
  WHERE id = p_expense_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Group expense not found.');
  END IF;

  IF NOT public.is_group_member(v_expense.group_id, v_caller_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only group members can vote on this expense.');
  END IF;

  IF v_expense.paid_by = v_caller_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'You cannot vote on an expense you paid for.');
  END IF;

  IF v_expense.status <> 'pending' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Voting is closed for this expense.');
  END IF;

  INSERT INTO public.group_expense_votes (expense_id, group_id, voter_id, vote, comment)
  VALUES (v_expense.id, v_expense.group_id, v_caller_id, v_vote, v_comment)
  ON CONFLICT (expense_id, voter_id) DO UPDATE SET
    vote = EXCLUDED.vote,
    comment = EXCLUDED.comment,
    updated_at = now();

  SELECT COUNT(*)::int INTO v_member_count
  FROM public.group_members
  WHERE group_id = v_expense.group_id;

  v_other_members := GREATEST(0, v_member_count - 1);
  IF v_other_members = 0 THEN
    v_req := 0;
  ELSE
    v_req := LEAST(GREATEST(1, v_expense.required_approvals), v_other_members);
  END IF;

  SELECT
    COUNT(*) FILTER (WHERE v.vote = 'approve')::int,
    COUNT(*) FILTER (WHERE v.vote = 'reject')::int
  INTO v_approve_count, v_reject_count
  FROM public.group_expense_votes v
  JOIN public.group_members gm
    ON gm.group_id = v_expense.group_id
   AND gm.user_id = v.voter_id
  WHERE v.expense_id = v_expense.id
    AND v.voter_id <> v_expense.paid_by;

  SELECT name INTO v_group_name FROM public.groups WHERE id = v_expense.group_id;

  IF v_approve_count >= v_req THEN
    UPDATE public.group_expenses
    SET status = 'approved',
        approved_at = now(),
        updated_at = now()
    WHERE id = v_expense.id
    RETURNING * INTO v_expense;

    PERFORM public._dispatch_notify_webhook(jsonb_build_object(
      'event', 'group_expense_approved',
      'actor_id', v_caller_id,
      'recipient_ids', jsonb_build_array(v_expense.paid_by),
      'details', jsonb_build_object(
        'group_id', v_expense.group_id,
        'group_name', v_group_name,
        'expense_id', v_expense.id,
        'title', v_expense.title,
        'amount', v_expense.amount,
        'currency', v_expense.currency,
        'approve_count', v_approve_count,
        'required_approvals', v_req
      )
    ));
  ELSIF v_reject_count > (v_other_members - v_req) THEN
    UPDATE public.group_expenses
    SET status = 'rejected',
        rejected_at = now(),
        updated_at = now()
    WHERE id = v_expense.id
    RETURNING * INTO v_expense;

    PERFORM public._dispatch_notify_webhook(jsonb_build_object(
      'event', 'group_expense_rejected',
      'actor_id', v_caller_id,
      'recipient_ids', jsonb_build_array(v_expense.paid_by),
      'details', jsonb_build_object(
        'group_id', v_expense.group_id,
        'group_name', v_group_name,
        'expense_id', v_expense.id,
        'title', v_expense.title,
        'amount', v_expense.amount,
        'currency', v_expense.currency,
        'reject_count', v_reject_count,
        'required_approvals', v_req
      )
    ));
  ELSE
    UPDATE public.group_expenses
    SET updated_at = now()
    WHERE id = v_expense.id
    RETURNING * INTO v_expense;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'expense', row_to_json(v_expense),
    'approve_count', v_approve_count,
    'reject_count', v_reject_count,
    'required_approvals', v_req,
    'other_members', v_other_members
  );
END;
$$;

REVOKE ALL ON FUNCTION public.vote_group_expense(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.vote_group_expense(UUID, TEXT, TEXT) TO authenticated;

-- RPC: record_group_settlement
CREATE OR REPLACE FUNCTION public.record_group_settlement(
  p_group_id UUID,
  p_to_user_id UUID,
  p_amount NUMERIC,
  p_currency TEXT,
  p_reference_id TEXT DEFAULT NULL,
  p_receipt_url TEXT DEFAULT NULL,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_is_isolated BOOLEAN := false;
  v_group public.groups%ROWTYPE;
  v_currency TEXT := lower(trim(COALESCE(p_currency, 'inr')));
  v_ref TEXT := NULLIF(left(trim(COALESCE(p_reference_id, '')), 120), '');
  v_receipt_url TEXT := NULLIF(trim(COALESCE(p_receipt_url, '')), '');
  v_notes TEXT := NULLIF(left(trim(COALESCE(p_notes, '')), 400), '');
  v_settlement public.group_settlements%ROWTYPE;
BEGIN
  IF v_caller_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  SELECT COALESCE(is_isolated, false) INTO v_is_isolated
  FROM public.profiles WHERE id = v_caller_id;

  IF NOT FOUND OR v_is_isolated THEN
    RETURN jsonb_build_object('success', false, 'error', 'Your account is restricted from recording settlements.');
  END IF;

  SELECT * INTO v_group FROM public.groups WHERE id = p_group_id;
  IF NOT FOUND OR v_group.is_archived THEN
    RETURN jsonb_build_object('success', false, 'error', 'Group not found or archived.');
  END IF;

  IF p_to_user_id IS NULL OR p_to_user_id = v_caller_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Settlement recipient must be a different group member.');
  END IF;

  IF NOT public.is_group_member(p_group_id, v_caller_id) OR NOT public.is_group_member(p_group_id, p_to_user_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Both parties must be members of this group.');
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 OR p_amount > 999999999999.99 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Settlement amount must be greater than 0.');
  END IF;

  IF char_length(v_currency) <> 3 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Currency must be a valid 3-letter ISO code.');
  END IF;

  INSERT INTO public.group_settlements (
    group_id,
    from_user_id,
    to_user_id,
    amount,
    currency,
    reference_id,
    receipt_url,
    notes,
    is_verified
  )
  VALUES (
    p_group_id,
    v_caller_id,
    p_to_user_id,
    round(p_amount, 2),
    v_currency,
    v_ref,
    v_receipt_url,
    v_notes,
    false
  )
  RETURNING * INTO v_settlement;

  PERFORM public._dispatch_notify_webhook(jsonb_build_object(
    'event', 'group_settlement_recorded',
    'actor_id', v_caller_id,
    'recipient_ids', jsonb_build_array(p_to_user_id),
    'details', jsonb_build_object(
      'group_id', p_group_id,
      'group_name', v_group.name,
      'settlement_id', v_settlement.id,
      'amount', v_settlement.amount,
      'currency', v_settlement.currency,
      'transaction_ref', v_settlement.reference_id
    )
  ));

  RETURN jsonb_build_object('success', true, 'settlement', row_to_json(v_settlement));
END;
$$;

REVOKE ALL ON FUNCTION public.record_group_settlement(UUID, UUID, NUMERIC, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_group_settlement(UUID, UUID, NUMERIC, TEXT, TEXT, TEXT, TEXT) TO authenticated;

-- RPC: verify_group_settlement
CREATE OR REPLACE FUNCTION public.verify_group_settlement(p_settlement_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_is_isolated BOOLEAN := false;
  v_settlement public.group_settlements%ROWTYPE;
  v_group_name TEXT;
BEGIN
  IF v_caller_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  SELECT COALESCE(is_isolated, false) INTO v_is_isolated
  FROM public.profiles WHERE id = v_caller_id;

  IF NOT FOUND OR v_is_isolated THEN
    RETURN jsonb_build_object('success', false, 'error', 'Your account is restricted from verifying settlements.');
  END IF;

  SELECT * INTO v_settlement
  FROM public.group_settlements
  WHERE id = p_settlement_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Settlement not found.');
  END IF;

  IF v_settlement.to_user_id <> v_caller_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only the settlement recipient can verify receipt of funds.');
  END IF;

  IF v_settlement.is_verified THEN
    RETURN jsonb_build_object('success', false, 'error', 'This settlement has already been verified.');
  END IF;

  UPDATE public.group_settlements
  SET is_verified = true,
      verified_by = v_caller_id,
      verified_at = now()
  WHERE id = v_settlement.id
  RETURNING * INTO v_settlement;

  SELECT name INTO v_group_name FROM public.groups WHERE id = v_settlement.group_id;

  PERFORM public._dispatch_notify_webhook(jsonb_build_object(
    'event', 'group_settlement_verified',
    'actor_id', v_caller_id,
    'recipient_ids', jsonb_build_array(v_settlement.from_user_id),
    'details', jsonb_build_object(
      'group_id', v_settlement.group_id,
      'group_name', v_group_name,
      'settlement_id', v_settlement.id,
      'amount', v_settlement.amount,
      'currency', v_settlement.currency,
      'transaction_ref', v_settlement.reference_id
    )
  ));

  RETURN jsonb_build_object('success', true, 'settlement', row_to_json(v_settlement));
END;
$$;

REVOKE ALL ON FUNCTION public.verify_group_settlement(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.verify_group_settlement(UUID) TO authenticated;

-- ───────────────────────────────────────────────────────────────────────────
-- 6. STORAGE BUCKET: group-receipts (5 MB, JPEG/PNG/WEBP/HEIC)
-- ───────────────────────────────────────────────────────────────────────────

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'group-receipts',
  'group-receipts',
  true,
  5242880,
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/heic']
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "Public Group Receipts Read" ON storage.objects;
DROP POLICY IF EXISTS "Group Members Receipt Upload" ON storage.objects;
DROP POLICY IF EXISTS "Group Members Receipt Update" ON storage.objects;
DROP POLICY IF EXISTS "Group Members Receipt Delete" ON storage.objects;

CREATE POLICY "Public Group Receipts Read"
  ON storage.objects FOR SELECT
  USING (bucket_id = 'group-receipts');

CREATE POLICY "Group Members Receipt Upload"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'group-receipts'
    AND (storage.foldername(name))[2] = auth.uid()::text
    AND CASE
      WHEN (storage.foldername(name))[1] ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        THEN public.is_group_member((storage.foldername(name))[1]::uuid)
      ELSE false
    END
  );

CREATE POLICY "Group Members Receipt Update"
  ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'group-receipts'
    AND (storage.foldername(name))[2] = auth.uid()::text
    AND CASE
      WHEN (storage.foldername(name))[1] ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        THEN public.is_group_member((storage.foldername(name))[1]::uuid)
      ELSE false
    END
  )
  WITH CHECK (
    bucket_id = 'group-receipts'
    AND (storage.foldername(name))[2] = auth.uid()::text
    AND CASE
      WHEN (storage.foldername(name))[1] ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        THEN public.is_group_member((storage.foldername(name))[1]::uuid)
      ELSE false
    END
  );

CREATE POLICY "Group Members Receipt Delete"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'group-receipts'
    AND (storage.foldername(name))[2] = auth.uid()::text
    AND CASE
      WHEN (storage.foldername(name))[1] ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        THEN public.is_group_member((storage.foldername(name))[1]::uuid)
      ELSE false
    END
  );

-- ───────────────────────────────────────────────────────────────────────────
-- 7. UPDATE ACTIVITY LOG NOTIFICATION TRIGGER (preserving 030 bulk logic)
-- ───────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.trg_activity_log_notify()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_details JSONB := COALESCE(NEW.details, '{}'::jsonb);
BEGIN
  IF NEW.user_id IS NULL OR NEW.action NOT IN (
    'repayment_reported',
    'payment_made',
    'payment_verified',
    'payment_disputed',
    'debt_accepted',
    'debt_declined',
    'debt_pending_edited',
    'debt_edit_suggested',
    'debt_edit_accepted',
    'debt_edit_rejected',
    'debt_cancelled_by_creator',
    'global_share_enabled'
  ) THEN
    RETURN NEW;
  END IF;

  -- Skip notification dispatch for sub-items of a bulk payment or bulk verification
  IF COALESCE((v_details->>'suppress_notification')::boolean, false) = true THEN
    RETURN NEW;
  END IF;

  -- Promote total_bulk_amount into 'amount' for consolidated bulk notifications
  IF COALESCE((v_details->>'is_bulk')::boolean, false) = true AND (v_details ? 'total_bulk_amount') THEN
    v_details := v_details || jsonb_build_object(
      'individual_amount', v_details->'amount',
      'amount', v_details->'total_bulk_amount'
    );
  END IF;

  PERFORM public._dispatch_notify_webhook(jsonb_build_object(
    'event', NEW.action,
    'log_id', NEW.id,
    'debt_id', NEW.debt_id,
    'actor_id', NEW.user_id,
    'details', v_details
  ));
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_activity_log_notify ON public.activity_log;
CREATE TRIGGER trg_activity_log_notify
  AFTER INSERT ON public.activity_log
  FOR EACH ROW EXECUTE FUNCTION public.trg_activity_log_notify();

-- ───────────────────────────────────────────────────────────────────────────
-- 8. ENABLE SUPABASE REALTIME FOR ALL 6 NEW TABLES (IDEMPOTENT)
-- ───────────────────────────────────────────────────────────────────────────

DO $$
DECLARE
  v_tbl TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH v_tbl IN ARRAY ARRAY[
      'debt_edit_suggestions',
      'groups',
      'group_members',
      'group_expenses',
      'group_expense_votes',
      'group_settlements'
    ] LOOP
      IF NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = v_tbl
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', v_tbl);
      END IF;
    END LOOP;
  END IF;
END $$;
