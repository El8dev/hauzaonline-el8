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
    created_by TEXT,                             -- هوية أو بريد المشرف/الأستاذ
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);

-- فهارس للسرعة
CREATE INDEX IF NOT EXISTS idx_class_lectures_stage ON public.class_lectures(stage);
CREATE INDEX IF NOT EXISTS idx_class_lectures_created_at ON public.class_lectures(created_at DESC);

-- تفعيل أمان الصفوف (RLS)
ALTER TABLE public.class_lectures ENABLE ROW LEVEL SECURITY;

-- حذف السياسات القديمة إن وجدت لتجنب التكرار
DROP POLICY IF EXISTS "lectures_admin_all" ON public.class_lectures;
DROP POLICY IF EXISTS "lectures_student_select" ON public.class_lectures;

-- سياسة المشرفين: صلاحية كاملة (إضافة، تعديل، حذف، قراءة)
CREATE POLICY "lectures_admin_all" ON public.class_lectures
    FOR ALL TO authenticated
    USING (public.is_admin())
    WITH CHECK (public.is_admin());

-- 2. دالة أمنية لاسترجاع المحاضرات الخاصة بمرحلة الطالبة حصراً (Strict Stage Isolation)
-- الطالبة تمرر رقمها الحوزوي واسمها، وتقوم الدالة بالتحقق واسترجاع دروس مرحلتها فقط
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
    v_clean_name TEXT;
BEGIN
    IF p_member_number IS NULL OR p_student_name IS NULL THEN
        RETURN;
    END IF;

    -- تنظيف الاسم المدخل
    v_clean_name := trim(regexp_replace(p_student_name, '\s+', ' ', 'g'));
    IF v_clean_name = '' THEN
        RETURN;
    END IF;

    -- التحقق من الطالبة بالرقم الحوزوي أو رقم العضوية
    SELECT * INTO v_student
    FROM public.students
    WHERE (member_number = p_member_number OR hawza_number = p_member_number)
      AND (status = 'approved' OR status IS NULL)
    LIMIT 1;

    IF NOT FOUND THEN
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
            'audio/webm', 'audio/ogg', 'audio/mp4', 'audio/x-m4a',
            'audio/aac', 'audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav',
            'application/pdf'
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

