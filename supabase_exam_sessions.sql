-- ============================================================================
-- Exam Sessions Tracking (Record exam entry while allowing safe resume before submit)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.exam_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_id UUID NOT NULL REFERENCES public.exams(id) ON DELETE CASCADE,
  student_number TEXT NOT NULL,
  student_name TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (exam_id, student_number)
);

ALTER TABLE public.exam_sessions ENABLE ROW LEVEL SECURITY;

-- Atomically record exam entry and allow resuming an unsubmitted exam session.
-- Returns { "allowed": true, "resumed": false } on first entry,
-- or { "allowed": true, "resumed": true, "started_at": ... } when re-entering before submit.
CREATE OR REPLACE FUNCTION public.rpc_start_exam_session(
  p_exam_id UUID,
  p_student_number TEXT,
  p_student_name TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing_started_at TIMESTAMPTZ;
  v_clean_number TEXT := trim(COALESCE(p_student_number, ''));
BEGIN
  IF p_exam_id IS NULL OR v_clean_number = '' THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'invalid_input');
  END IF;

  INSERT INTO public.exam_sessions (exam_id, student_number, student_name)
  VALUES (p_exam_id, v_clean_number, p_student_name)
  ON CONFLICT (exam_id, student_number) DO NOTHING;

  IF FOUND THEN
    RETURN jsonb_build_object('allowed', true, 'resumed', false);
  END IF;

  SELECT started_at INTO v_existing_started_at
  FROM public.exam_sessions
  WHERE exam_id = p_exam_id AND student_number = v_clean_number;

  -- Allow resuming an unsubmitted exam session after accidental exit, page refresh, or network drop
  RETURN jsonb_build_object(
    'allowed', true,
    'resumed', true,
    'started_at', v_existing_started_at
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.rpc_start_exam_session(UUID, TEXT, TEXT) TO anon, authenticated;


-- Admin-only RPC to reset exam session(s) so a student (or all students) can retake an exam.
CREATE OR REPLACE FUNCTION public.rpc_reset_exam_session(
  p_exam_id UUID,
  p_student_number TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted_count INT;
  v_clean_number TEXT := trim(COALESCE(p_student_number, ''));
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: admin login required';
  END IF;

  IF p_exam_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_exam_id');
  END IF;

  IF v_clean_number <> '' THEN
    DELETE FROM public.exam_sessions
    WHERE exam_id = p_exam_id AND student_number = v_clean_number;
  ELSE
    DELETE FROM public.exam_sessions
    WHERE exam_id = p_exam_id;
  END IF;

  GET DIAGNOSTICS v_deleted_count = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'deleted', v_deleted_count);
END;
$$;

GRANT EXECUTE ON FUNCTION public.rpc_reset_exam_session(UUID, TEXT) TO authenticated;


-- Admin-only RPC to list exam sessions (to see students who entered but haven't submitted)
CREATE OR REPLACE FUNCTION public.rpc_get_exam_sessions(
  p_exam_id UUID
)
RETURNS TABLE (
  student_number TEXT,
  student_name TEXT,
  started_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: admin login required';
  END IF;

  RETURN QUERY
  SELECT es.student_number, es.student_name, es.started_at
  FROM public.exam_sessions es
  WHERE es.exam_id = p_exam_id
  ORDER BY es.started_at DESC;
END;
$$;

GRANT EXECUTE ON FUNCTION public.rpc_get_exam_sessions(UUID) TO authenticated;
