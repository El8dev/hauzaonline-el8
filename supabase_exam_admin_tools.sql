-- ============================================================================
-- Admin Exam Tools: Per-Student Full Redo & Server-Side Regrade
-- ============================================================================
-- 1) rpc_admin_redo_exam_for_student:
--    Deletes BOTH the student's submission row AND their exam_sessions row
--    so that a specific student can truly retake the exam from scratch.
-- 2) rpc_regrade_exam:
--    Recomputes scores (and max_score) for all submissions of an exam using
--    the existing public._grade_answer() function after editing correct answers
--    or question points.
--
-- Safe to re-run (idempotent). Run in Supabase SQL Editor.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.rpc_admin_redo_exam_for_student(
  p_exam_id UUID,
  p_submission_id UUID DEFAULT NULL,
  p_student_number TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted_subs INT := 0;
  v_deleted_sessions INT := 0;
  v_clean_number TEXT := trim(COALESCE(p_student_number, ''));
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: admin login required';
  END IF;

  IF p_exam_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_exam_id');
  END IF;

  IF p_submission_id IS NOT NULL THEN
    DELETE FROM public.submissions
    WHERE id = p_submission_id AND exam_id = p_exam_id;
    GET DIAGNOSTICS v_deleted_subs = ROW_COUNT;
  END IF;

  IF v_clean_number <> '' THEN
    DELETE FROM public.exam_sessions
    WHERE exam_id = p_exam_id AND student_number = v_clean_number;
    GET DIAGNOSTICS v_deleted_sessions = ROW_COUNT;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'deleted_submissions', v_deleted_subs,
    'deleted_sessions', v_deleted_sessions
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.rpc_admin_redo_exam_for_student(UUID, UUID, TEXT) TO authenticated;


CREATE OR REPLACE FUNCTION public.rpc_regrade_exam(
  p_exam_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_max NUMERIC := 0;
  v_sub RECORD;
  v_q RECORD;
  v_score NUMERIC;
  v_ans JSONB;
  v_count INT := 0;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized: admin login required';
  END IF;

  IF p_exam_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_exam_id');
  END IF;

  SELECT COALESCE(SUM(COALESCE(points, 1)), 0)
  INTO v_max
  FROM public.questions
  WHERE exam_id = p_exam_id;

  FOR v_sub IN
    SELECT id, answers
    FROM public.submissions
    WHERE exam_id = p_exam_id
  LOOP
    v_score := 0;
    FOR v_q IN
      SELECT id, options, correct_option_index, points
      FROM public.questions
      WHERE exam_id = p_exam_id
    LOOP
      v_ans := CASE
        WHEN jsonb_typeof(v_sub.answers) = 'object' THEN v_sub.answers -> (v_q.id::text)
        ELSE NULL
      END;
      v_score := v_score + COALESCE(
        public._grade_answer(v_q.options, v_q.correct_option_index, COALESCE(v_q.points, 1), v_ans),
        0
      );
    END LOOP;

    UPDATE public.submissions
    SET score = ROUND(v_score, 2),
        max_score = ROUND(v_max, 2)
    WHERE id = v_sub.id;

    v_count := v_count + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'regraded', v_count,
    'max_score', ROUND(v_max, 2)
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.rpc_regrade_exam(UUID) TO authenticated;
