-- ============================================================================
-- Fix Submission Identity: Key submissions by student_id instead of student_phone
-- ============================================================================
-- المشكلة: عندما تشترك أكثر من طالبة بنفس رقم الهاتف (student_phone)،
-- كانت دوال _submit_core و rpc_get_my_submissions تعتبرهن نفس الطالبة،
-- فتُحظر الطالبة الثانية وتظهر لها رسالة "تم أداء هذا الامتحان مسبقاً"
-- بينما لا يجد الأستاذ اسمها في سجلات الممتحنين.
--
-- هذا الملف آمن لإعادة التشغيل (Idempotent) ولا يحذف أي بيانات.
-- التعليمات: انسخ الملف كاملاً في Supabase SQL Editor واضغط Run.
-- ============================================================================

BEGIN;

-- 1) إضافة عمود student_id إلى جدول submissions
ALTER TABLE public.submissions
  ADD COLUMN IF NOT EXISTS student_id UUID REFERENCES public.students(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_submissions_student_id
  ON public.submissions (student_id);

-- 2) ربط التسليمات القديمة بـ student_id الصحيح بشكل آمن
-- المرحلة أ: مطابقة رقم الهاتف + الاسم الموحّد (الأدق، يفصل بين الطالبات المشتركات بنفس الرقم)
UPDATE public.submissions sub
SET student_id = matched.id
FROM (
  SELECT DISTINCT ON (s.id)
    s.id AS sub_id,
    st.id AS id
  FROM public.submissions s
  JOIN public.students st
    ON btrim(coalesce(st.student_phone, '')) <> ''
   AND btrim(st.student_phone) = btrim(coalesce(s.student_phone, ''))
   AND public._norm_name(st.student_name) = public._norm_name(s.student_name)
  WHERE s.student_id IS NULL
  ORDER BY s.id,
           CASE coalesce(st.status, 'approved') WHEN 'approved' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END,
           st.created_at ASC
) matched
WHERE sub.id = matched.sub_id
  AND sub.student_id IS NULL;

-- المرحلة ب: مطابقة رقم الهاتف فقط للحالات التي يكون فيها رقم الهاتف غير مكرر في جدول students
UPDATE public.submissions sub
SET student_id = matched.id
FROM (
  SELECT s.id AS sub_id,
         (array_agg(st.id ORDER BY st.created_at ASC))[1] AS id
  FROM public.submissions s
  JOIN public.students st
    ON btrim(coalesce(st.student_phone, '')) <> ''
   AND btrim(st.student_phone) = btrim(coalesce(s.student_phone, ''))
  WHERE s.student_id IS NULL
  GROUP BY s.id
  HAVING count(*) = 1
) matched
WHERE sub.id = matched.sub_id
  AND sub.student_id IS NULL;

-- المرحلة ج: مطابقة الاسم الموحّد فقط إذا كان الاسم غير مكرر في جدول students
UPDATE public.submissions sub
SET student_id = matched.id
FROM (
  SELECT s.id AS sub_id,
         (array_agg(st.id ORDER BY st.created_at ASC))[1] AS id
  FROM public.submissions s
  JOIN public.students st
    ON public._norm_name(st.student_name) <> ''
   AND public._norm_name(st.student_name) = public._norm_name(s.student_name)
  WHERE s.student_id IS NULL
  GROUP BY s.id
  HAVING count(*) = 1
) matched
WHERE sub.id = matched.sub_id
  AND sub.student_id IS NULL;

-- 3) استبدال قيد منع التكرار القديم (exam_id, student_phone) بقيد (exam_id, student_id)
DROP INDEX IF EXISTS public.submissions_exam_student_unique;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND indexname = 'submissions_exam_student_id_unique'
  ) AND NOT EXISTS (
    SELECT 1 FROM public.submissions
    WHERE student_id IS NOT NULL
    GROUP BY exam_id, student_id
    HAVING count(*) > 1
  ) THEN
    CREATE UNIQUE INDEX submissions_exam_student_id_unique
      ON public.submissions (exam_id, student_id)
      WHERE student_id IS NOT NULL;
  END IF;
END $$;

-- 4) تحديث _submit_core ليعتمد على student_id بدلاً من student_phone
CREATE OR REPLACE FUNCTION public._submit_core(p_student public.students, p_exam_id uuid, p_answers jsonb)
RETURNS public.submissions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_exam public.exams;
    v_start timestamptz;
    v_end timestamptz;
    v_score numeric := 0;
    v_q record;
    v_sub public.submissions;
    v_answers jsonb := coalesce(p_answers, '{}'::jsonb);
BEGIN
    IF p_student.id IS NULL THEN
        RAISE EXCEPTION 'STUDENT_NOT_FOUND';
    END IF;

    SELECT * INTO v_exam FROM public.exams WHERE id = p_exam_id;
    IF v_exam.id IS NULL THEN
        RAISE EXCEPTION 'EXAM_NOT_FOUND';
    END IF;

    v_start := public._ts(v_exam.start_time);
    v_end := public._ts(v_exam.end_time);
    IF v_start IS NOT NULL AND now() < v_start - interval '2 minutes' THEN
        RAISE EXCEPTION 'EXAM_NOT_STARTED';
    END IF;
    -- مهلة 10 دقائق بعد نهاية الوقت لضعف الشبكة والتسليم التلقائي
    IF v_end IS NOT NULL AND now() > v_end + interval '10 minutes' THEN
        RAISE EXCEPTION 'EXAM_ENDED';
    END IF;

    IF jsonb_typeof(v_answers) <> 'object' THEN
        v_answers := '{}'::jsonb;
    END IF;

    -- قفل لمنع التسليم المزدوج المتزامن لنفس الطالبة (بمعرّفها الفريد) ونفس الامتحان
    PERFORM pg_advisory_xact_lock(hashtext(p_exam_id::text || ':' || p_student.id::text));

    IF EXISTS (
        SELECT 1 FROM public.submissions s
        WHERE s.exam_id = p_exam_id
          AND (
            s.student_id = p_student.id
            OR (
              s.student_id IS NULL
              AND btrim(coalesce(s.student_phone, '')) <> ''
              AND btrim(s.student_phone) = btrim(coalesce(p_student.student_phone, ''))
              AND public._norm_name(s.student_name) = public._norm_name(p_student.student_name)
            )
          )
    ) THEN
        RAISE EXCEPTION 'ALREADY_SUBMITTED';
    END IF;

    FOR v_q IN SELECT id, options, correct_option_index, points FROM public.questions WHERE exam_id = p_exam_id LOOP
        v_score := v_score + public._grade_answer(v_q.options, v_q.correct_option_index, v_q.points, v_answers -> (v_q.id::text));
    END LOOP;

    INSERT INTO public.submissions (exam_id, student_id, student_phone, student_name, answers, score, "examTitle", subject)
    VALUES (p_exam_id, p_student.id, p_student.student_phone, p_student.student_name, v_answers, round(v_score, 2), v_exam.title, v_exam.subject)
    RETURNING * INTO v_sub;

    RETURN v_sub;
END;
$$;

-- 5) تحديث rpc_get_my_submissions ليعتمد على student_id بدلاً من student_phone
CREATE OR REPLACE FUNCTION public.rpc_get_my_submissions(p_name text, p_number int)
RETURNS TABLE (
    id uuid,
    exam_id uuid,
    score numeric,
    max_score numeric,
    submitted_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v public.students := public._resolve_student(p_name, p_number);
BEGIN
    IF v.id IS NULL THEN
        RAISE EXCEPTION 'STUDENT_NOT_FOUND';
    END IF;
    RETURN QUERY
    SELECT s.id,
           s.exam_id,
           s.score::numeric,
           (SELECT coalesce(sum(q.points), 0)::numeric FROM public.questions q WHERE q.exam_id = s.exam_id) AS max_score,
           s.submitted_at
    FROM public.submissions s
    WHERE s.student_id = v.id
       OR (
         s.student_id IS NULL
         AND btrim(coalesce(s.student_phone, '')) <> ''
         AND btrim(s.student_phone) = btrim(coalesce(v.student_phone, ''))
         AND public._norm_name(s.student_name) = public._norm_name(v.student_name)
       )
    ORDER BY s.submitted_at DESC;
END;
$$;

GRANT EXECUTE ON FUNCTION public.rpc_get_my_submissions(text, int) TO anon, authenticated;

COMMIT;

-- ملخص التحقق بعد التشغيل
SELECT
  count(*) AS total_submissions,
  count(student_id) AS linked_with_student_id,
  count(*) FILTER (WHERE student_id IS NULL) AS unlinked_legacy
FROM public.submissions;
