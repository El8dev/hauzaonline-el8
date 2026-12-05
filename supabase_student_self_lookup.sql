-- ====================================================================
-- دالة الاستعلام الآمن للطالبة عن حالة تسجيلها ورقمها الحوزوي
-- تطلب تطابق الاسم (كلمتان فأكثر بعد التوحيد) + رقم الواتساب معاً
-- ولا تسمح بتصفّح دليل الطالبات أو كشف أرقام الهواتف
-- ====================================================================

CREATE OR REPLACE FUNCTION public.rpc_student_self_lookup(
  p_name text,
  p_phone text
)
RETURNS TABLE (
  student_name text,
  status text,
  hawza_number integer,
  stage text,
  qualification text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_norm_input text;
  v_words text[];
  v_input_phone text;
  v_input_phone_canon text;
  v_rec record;
  v_db_norm text;
  v_db_full text;
  v_db_words text[];
  v_db_phone text;
  v_db_phone_canon text;
BEGIN
  IF p_name IS NULL OR p_phone IS NULL THEN
    RETURN;
  END IF;

  v_norm_input := public._norm_name(p_name);
  IF v_norm_input IS NULL OR v_norm_input = '' THEN
    RETURN;
  END IF;
  v_words := string_to_array(v_norm_input, ' ');
  IF coalesce(array_length(v_words, 1), 0) < 2 THEN
    RETURN;
  END IF;

  v_input_phone := regexp_replace(
    translate(coalesce(p_phone, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'),
    '[^0-9]',
    '',
    'g'
  );
  IF length(v_input_phone) < 8 THEN
    RETURN;
  END IF;

  v_input_phone_canon := CASE
    WHEN v_input_phone ~ '^009647[0-9]{9}$' THEN substr(v_input_phone, 6)
    WHEN v_input_phone ~ '^9647[0-9]{9}$' THEN substr(v_input_phone, 4)
    WHEN v_input_phone ~ '^07[0-9]{9}$' THEN substr(v_input_phone, 2)
    ELSE regexp_replace(v_input_phone, '^0+', '')
  END;

  FOR v_rec IN
    SELECT
      s.student_name,
      s.surname,
      s.student_phone,
      coalesce(s.status, 'approved') AS status,
      coalesce(s.member_number, s.hawza_number) AS hawza_num,
      s.stage,
      s.qualification
    FROM public.students s
    WHERE s.student_phone IS NOT NULL
      AND right(
            regexp_replace(
              translate(s.student_phone, '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'),
              '[^0-9]',
              '',
              'g'
            ),
            8
          ) = right(v_input_phone, 8)
    ORDER BY
      CASE WHEN coalesce(s.status, 'approved') = 'approved' THEN 0 ELSE 1 END,
      s.created_at DESC
  LOOP
    v_db_phone := regexp_replace(
      translate(coalesce(v_rec.student_phone, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'),
      '[^0-9]',
      '',
      'g'
    );
    v_db_phone_canon := CASE
      WHEN v_db_phone ~ '^009647[0-9]{9}$' THEN substr(v_db_phone, 6)
      WHEN v_db_phone ~ '^9647[0-9]{9}$' THEN substr(v_db_phone, 4)
      WHEN v_db_phone ~ '^07[0-9]{9}$' THEN substr(v_db_phone, 2)
      ELSE regexp_replace(v_db_phone, '^0+', '')
    END;

    IF v_db_phone <> v_input_phone AND v_db_phone_canon <> v_input_phone_canon THEN
      CONTINUE;
    END IF;

    v_db_norm := public._norm_name(coalesce(v_rec.student_name, ''));
    v_db_full := public._norm_name(coalesce(v_rec.student_name, '') || ' ' || coalesce(v_rec.surname, ''));
    v_db_words := string_to_array(v_db_norm, ' ');

    IF v_db_norm <> '' AND (
      v_db_norm = v_norm_input
      OR v_db_full = v_norm_input
      OR (
        coalesce(array_length(v_db_words, 1), 0) >= 2
        AND v_words[1] = v_db_words[1]
        AND v_words[2] = v_db_words[2]
      )
    ) THEN
      RETURN QUERY SELECT
        v_rec.student_name,
        v_rec.status,
        CASE WHEN v_rec.status = 'approved' THEN v_rec.hawza_num ELSE NULL END,
        CASE WHEN v_rec.status = 'approved' THEN v_rec.stage ELSE NULL END,
        CASE WHEN v_rec.status = 'approved' THEN v_rec.qualification ELSE NULL END;
      RETURN;
    END IF;
  END LOOP;

  RETURN;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_student_self_lookup(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_student_self_lookup(text, text) TO anon, authenticated;
