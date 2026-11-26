/**
 * Lecture media validation, formatting, and codec helpers.
 * Keeps client-side limits aligned with the 50 MB Supabase `lectures_media` bucket.
 */

export const MAX_LECTURE_FILE_MB = 50;
export const MAX_LECTURE_FILE_BYTES = MAX_LECTURE_FILE_MB * 1024 * 1024;
export const LECTURE_SIGNED_URL_TTL = 3600; // 1 hour to safely cover 30+ min lectures & seeks

export const ALLOWED_AUDIO_MIME_TYPES = new Set([
  "audio/webm",
  "audio/ogg",
  "audio/mp4",
  "audio/x-m4a",
  "audio/aac",
  "audio/mpeg",
  "audio/mp3",
  "audio/wav",
  "audio/x-wav",
]);

export const ALLOWED_AUDIO_EXTENSIONS = new Set([
  "webm",
  "ogg",
  "opus",
  "mp4",
  "m4a",
  "aac",
  "mp3",
  "wav",
]);

/**
 * Format a byte count into a human-readable Arabic size string (KB or MB).
 * @param {number} bytes
 * @returns {string}
 */
export function formatLectureSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 كيلوبايت";
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} ميغابايت`;
  }
  return `${(bytes / 1024).toFixed(1)} كيلوبايت`;
}

/**
 * Format a duration in seconds as MM:SS (or H:MM:SS when >= 1 hour).
 * @param {number} totalSeconds
 * @returns {string}
 */
export function formatLectureDuration(totalSeconds) {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return "00:00";
  const sec = Math.floor(totalSeconds);
  const hours = Math.floor(sec / 3600);
  const minutes = Math.floor((sec % 3600) / 60);
  const remSeconds = sec % 60;
  const mm = minutes.toString().padStart(2, "0");
  const ss = remSeconds.toString().padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

/**
 * Validate a lecture upload file ("audio" or "pdf") against size and type rules.
 * @param {{ name?: string, size: number, type?: string } | null | undefined} file
 * @param {"audio" | "pdf"} kind
 * @returns {{ valid: boolean, error?: string, sizeLabel?: string, mb?: string }}
 */
export function validateLectureFile(file, kind) {
  if (!file) return { valid: false, error: "لم يتم اختيار ملف." };

  const size = Number(file.size) || 0;
  const mb = (size / (1024 * 1024)).toFixed(2);
  const sizeLabel = formatLectureSize(size);

  if (size <= 0) {
    return { valid: false, error: "الملف المحدد فارغ.", mb, sizeLabel };
  }

  if (size > MAX_LECTURE_FILE_BYTES) {
    return {
      valid: false,
      error: `❌ حجم الملف (${mb} ميغابايت) يتجاوز الحد الأقصى المسموح (${MAX_LECTURE_FILE_MB} ميغابايت).`,
      mb,
      sizeLabel,
    };
  }

  const baseMime = (file.type || "").split(";")[0].trim().toLowerCase();
  const hasExplicitMime = Boolean(baseMime) && baseMime !== "application/octet-stream";
  const ext = (file.name || "").split(".").pop()?.trim().toLowerCase() || "";

  if (kind === "pdf") {
    const isPdf = hasExplicitMime ? baseMime === "application/pdf" : ext === "pdf";
    if (!isPdf) {
      return { valid: false, error: "❌ يرجى اختيار ملف بصيغة PDF صالحة.", mb, sizeLabel };
    }
  } else if (kind === "audio") {
    const isValidAudio = hasExplicitMime
      ? ALLOWED_AUDIO_MIME_TYPES.has(baseMime)
      : ALLOWED_AUDIO_EXTENSIONS.has(ext);
    if (!isValidAudio) {
      return {
        valid: false,
        error: "❌ صيغة الملف الصوتي غير مدعومة (المسموح: WebM, Opus, OGG, MP3, M4A, AAC, WAV).",
        mb,
        sizeLabel,
      };
    }
  }

  return { valid: true, mb, sizeLabel };
}

/**
 * Select the most storage-efficient supported MediaRecorder MIME type.
 * @param {typeof MediaRecorder | undefined} MediaRecorderCtor
 * @returns {string}
 */
export function getSupportedRecorderMimeType(MediaRecorderCtor) {
  if (!MediaRecorderCtor || typeof MediaRecorderCtor.isTypeSupported !== "function") {
    return "audio/webm;codecs=opus";
  }
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
  for (const candidate of candidates) {
    if (MediaRecorderCtor.isTypeSupported(candidate)) return candidate;
  }
  return "";
}
