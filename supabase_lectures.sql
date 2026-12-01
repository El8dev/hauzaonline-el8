-- ====================================================================
-- supabase_lectures.sql
-- نظام إدارة المحاضرات والدروس الصوتية وملفات PDF لكل مرحلة دراسية
-- 1. جدول المحاضرات (public.class_lectures)
-- 2. تأمين الوصول وعزل المراحل دراسياً (Strict Stage Isolation)
-- 3. دالة آمنة لاسترجاع محاضرات الطالبة بحسب مرحلتها المسجلة فقط
-- 4. إعداد حاويات التخزين (Storage Buckets):
--    - lectures_media: حاوية خاصة (Private) للملفات الصوتية وPDF
--    - app_releases: حاوية عامة (Public) لتنزيل ملف تثبيت التطبيق APK
-- ====================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. إنشاء جدول المحاضرات الدراسية
CREATE TABLE IF NOT EXISTS public.class_lectures (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    stage TEXT NOT NULL,                         -- المرحلة الدراسية (المرحلة الأولى، الثانية، الخ)
    section TEXT,                                -- الشعبة الدراسية (اختياري: أ، ب، ج، د) أو فارغ للكل
    subject TEXT NOT NULL,                       -- اسم المادة (الفقه، العقائد، المنطق، الخ)
    title TEXT NOT NULL,                         -- عنوان المحاضرة
    description TEXT,                            -- وصف أو محاور المحاضرة
    audio_path TEXT,                             -- مسار الملف الصوتي في حاوية lectures_media
    audio_duration INT DEFAULT 0,                -- مدة التسجيل بالثواني
    audio_size BIGINT DEFAULT 0,                 -- حجم الملف الصوتي بالبايت
    pdf_path TEXT,                               -- مسار ملف PDF في حاوية lectures_media
    pdf_name TEXT,                               -- الاسم الأصلي لملف PDF
    pdf_size BIGINT DEFAULT 0,                   -- حجم ملف PDF بالبايت
    audio_items JSONB NOT NULL DEFAULT '[]'::jsonb,       -- قائمة الصوتيات داخل المحاضرة الواحدة
    attachment_items JSONB NOT NULL DEFAULT '[]'::jsonb,  -- قائمة الملفات المرفقة (PDF/صور/مستندات)
    created_by TEXT,                             -- هوية أو بريد المشرف/الأستاذ
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE public.class_lectures
    ADD COLUMN IF NOT EXISTS audio_items JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS attachment_items JSONB NOT NULL DEFAULT '[]'::jsonb;

-- فهارس للسرعة
CREATE INDEX IF NOT EXISTS idx_class_lectures_stage ON public.class_lectures(stage);
CREATE INDEX IF NOT EXISTS idx_class_lectures_created_at ON public.class_lectures(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_class_lectures_stage_created_at ON public.class_lectures(stage, created_at DESC);

-- صلاحيات الجدول للمشرفين المسجلين فقط
GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.class_lectures TO authenticated;
GRANT ALL ON TABLE public.class_lectures TO service_role;

-- تفعيل أمان الصفوف (RLS)
ALTER TABLE public.class_lectures ENABLE ROW LEVEL SECURITY;

-- حذف السياسات القديمة إن وجدت لتجنب التكرار
DROP POLICY IF EXISTS "lectures_admin_all" ON public.class_lectures;
DROP POLICY IF EXISTS "class_lectures_admin_all" ON public.class_lectures;
DROP POLICY IF EXISTS "lectures_student_select" ON public.class_lectures;

-- سياسة المشرفين: صلاحية كاملة (إضافة، تعديل، حذف، قراءة) مع تحسين الأداء عبر InitPlan
CREATE POLICY "lectures_admin_all" ON public.class_lectures
    FOR ALL TO authenticated
    USING ((SELECT public.is_admin()))
    WITH CHECK ((SELECT public.is_admin()));

-- 2. دالة أمنية لاسترجاع المحاضرات الخاصة بمرحلة الطالبة حصراً (Strict Stage Isolation)
-- الطالبة تمرر رقمها الحوزوي واسمها، وتقوم الدالة بالتحقق من تطابق الاسم والرقم معاً قبل إرجاع دروس مرحلتها فقط
CREATE OR REPLACE FUNCTION public.rpc_get_student_lectures(
    p_member_number INT,
    p_student_name TEXT
)
RETURNS SETOF public.class_lectures
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
    v_student public.students%ROWTYPE;
    v_norm_input TEXT;
    v_words TEXT[];
    v_db_norm TEXT;
    v_db_full TEXT;
    v_db_words TEXT[];
    v_matched BOOLEAN := false;
BEGIN
    IF p_member_number IS NULL OR p_student_name IS NULL THEN
        RETURN;
    END IF;

    -- توحيد وتنظيف الاسم المدخل (الزخرفة، التشكيل، الهمزات، الياء، التاء المربوطة، المسافات)
    v_norm_input := lower(translate(
        btrim(regexp_replace(
            regexp_replace(
                regexp_replace(
                    normalize(coalesce(p_student_name, ''), NFKC),
                    '[\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]', '', 'g'
                ),
                '[^\u0621-\u063A\u0641-\u064A\u0671-\u06D3\u06D5A-Za-z[:space:]]', ' ', 'g'
            ),
            '\s+', ' ', 'g'
        )),
        'أإآىیکھة', 'اااييكهه'
    ));

    IF v_norm_input = '' THEN
        RETURN;
    END IF;
    v_words := string_to_array(v_norm_input, ' ');

    -- التحقق من الطالبة بتطابق الرقم الحوزوي والاسم معاً (منع تعداد بيانات المراحل عبر تخمين الأرقام)
    FOR v_student IN
        SELECT *
        FROM public.students
        WHERE (member_number = p_member_number OR hawza_number = p_member_number)
          AND (status = 'approved' OR status IS NULL)
        ORDER BY created_at
    LOOP
        v_db_norm := lower(translate(
            btrim(regexp_replace(
                regexp_replace(
                    regexp_replace(
                        normalize(coalesce(v_student.student_name, ''), NFKC),
                        '[\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]', '', 'g'
                    ),
                    '[^\u0621-\u063A\u0641-\u064A\u0671-\u06D3\u06D5A-Za-z[:space:]]', ' ', 'g'
                ),
                '\s+', ' ', 'g'
            )),
            'أإآىیکھة', 'اااييكهه'
        ));
        v_db_full := lower(translate(
            btrim(regexp_replace(
                regexp_replace(
                    regexp_replace(
                        normalize(coalesce(v_student.student_name, '') || ' ' || coalesce(v_student.surname, ''), NFKC),
                        '[\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]', '', 'g'
                    ),
                    '[^\u0621-\u063A\u0641-\u064A\u0671-\u06D3\u06D5A-Za-z[:space:]]', ' ', 'g'
                ),
                '\s+', ' ', 'g'
            )),
            'أإآىیکھة', 'اااييكهه'
        ));
        v_db_words := string_to_array(v_db_norm, ' ');

        IF v_db_norm <> '' AND (
            v_db_norm = v_norm_input
            OR v_db_full = v_norm_input
            OR (coalesce(array_length(v_words, 1), 0) >= 2 AND coalesce(array_length(v_db_words, 1), 0) >= 2 AND v_words[1] = v_db_words[1] AND v_words[2] = v_db_words[2])
        ) THEN
            v_matched := true;
            EXIT;
        END IF;
    END LOOP;

    IF NOT v_matched THEN
        RETURN;
    END IF;

    -- التأكد من وجود مرحلة مسجلة للطالبة
    IF v_student.stage IS NULL OR trim(v_student.stage) = '' THEN
        RETURN;
    END IF;

    -- إرجاع محاضرات مرحلة الطالبة حصراً (مع مراعاة الشعبة إذا كانت محددة)
    RETURN QUERY
    SELECT *
    FROM public.class_lectures
    WHERE stage = v_student.stage
      AND (
          section IS NULL 
          OR section = '' 
          OR v_student.qualification IS NULL 
          OR section = v_student.qualification
      )
    ORDER BY created_at DESC;
END;
$$;

GRANT EXECUTE ON FUNCTION public.rpc_get_student_lectures(INT, TEXT) TO anon, authenticated;

-- 3. إعداد حاويات التخزين في Supabase Storage (إذا لم تكن منشأة)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES 
    (
        'lectures_media', 
        'lectures_media', 
        false, -- حاوية خاصة لمنع المشاركة المباشرة (Signed URLs only)
        52428800, -- حد أقصى 50 ميغابايت لكل ملف (يدعم التسجيلات الطويلة +30 دقيقة وملفات PDF الأكبر)
        ARRAY[
            'audio/mpeg', 'audio/mp3', 'audio/x-mpeg', 'audio/mpeg3', 'audio/x-mpeg-3',
            'audio/mp4', 'audio/x-m4a', 'audio/m4a', 'audio/mp4a-latm',
            'audio/ogg', 'audio/x-ogg', 'audio/opus',
            'audio/webm', 'video/webm',
            'audio/wav', 'audio/x-wav',
            'audio/aac', 'audio/x-aac', 'audio/vnd.dlna.adts',
            'audio/amr', 'audio/3gpp', 'audio/3gpp2', 'audio/flac',
            'application/pdf',
            'image/jpeg', 'image/jpg', 'image/png', 'image/webp',
            'application/msword',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'application/vnd.ms-powerpoint',
            'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            'text/plain'
        ]
    ),
    (
        'app_releases', 
        'app_releases', 
        true, -- حاوية عامة لتنزيل ملف التطبيق APK
        104857600, -- حد أقصى 100 ميغابايت
        ARRAY['application/vnd.android.package-archive', 'application/octet-stream']
    )
ON CONFLICT (id) DO UPDATE SET 
    public = EXCLUDED.public,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

-- سياسات تخزين lectures_media (خاص)
DROP POLICY IF EXISTS "lectures_storage_admin_all" ON storage.objects;
DROP POLICY IF EXISTS "lectures_storage_read" ON storage.objects;

-- المشرف: تحكم كامل بالرفع والحذف في lectures_media
CREATE POLICY "lectures_storage_admin_all" ON storage.objects
    FOR ALL TO authenticated
    USING (bucket_id = 'lectures_media' AND public.is_admin())
    WITH CHECK (bucket_id = 'lectures_media' AND public.is_admin());

-- الطالبات والمستخدمون: توليد روابط موقوتة للقراءة فقط
-- ملاحظة أمنية: لإلغاء صلاحية anon هنا كلياً يُنصح مستقبلاً بنقل createSignedUrl إلى Supabase Edge Function
CREATE POLICY "lectures_storage_read" ON storage.objects
    FOR SELECT TO anon, authenticated
    USING (bucket_id = 'lectures_media');

-- سياسات تخزين app_releases (تنزيل التطبيق)
DROP POLICY IF EXISTS "app_releases_public_read" ON storage.objects;
DROP POLICY IF EXISTS "app_releases_admin_all" ON storage.objects;

CREATE POLICY "app_releases_public_read" ON storage.objects
    FOR SELECT TO anon, authenticated
    USING (bucket_id = 'app_releases');

CREATE POLICY "app_releases_admin_all" ON storage.objects
    FOR ALL TO authenticated
    USING (bucket_id = 'app_releases' AND public.is_admin())
    WITH CHECK (bucket_id = 'app_releases' AND public.is_admin());

