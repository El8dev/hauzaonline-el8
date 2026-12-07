/**
 * Lecture media validation, formatting, MIME normalization, multi-audio / multi-attachment
 * helpers, audio seeking, and subject grouping utilities.
 * Keeps client-side limits aligned with the 50 MB Supabase `lectures_media` bucket.
 */

export const MAX_LECTURE_FILE_MB = 50;
export const MAX_LECTURE_FILE_BYTES = MAX_LECTURE_FILE_MB * 1024 * 1024;
export const MAX_PRECOMPRESS_AUDIO_MB = 120;
export const MAX_PRECOMPRESS_AUDIO_BYTES = MAX_PRECOMPRESS_AUDIO_MB * 1024 * 1024;
export const LECTURE_SIGNED_URL_TTL = 3600; // 1 hour to safely cover 30+ min lectures & seeks
export const AUDIO_SKIP_SECONDS = 15;

export const ALLOWED_AUDIO_MIME_TYPES = new Set([
  "audio/webm",
  "video/webm",
  "audio/ogg",
  "audio/x-ogg",
  "audio/opus",
  "audio/mp4",
  "audio/x-m4a",
  "audio/m4a",
  "audio/mp4a-latm",
  "audio/aac",
  "audio/x-aac",
  "audio/vnd.dlna.adts",
  "audio/mpeg",
  "audio/mp3",
  "audio/x-mpeg",
  "audio/mpeg3",
  "audio/x-mpeg-3",
  "audio/wav",
  "audio/x-wav",
  "audio/amr",
  "audio/3gpp",
  "audio/3gpp2",
  "audio/flac",
]);

export const ALLOWED_AUDIO_EXTENSIONS = new Set([
  "webm",
  "ogg",
  "oga",
  "opus",
  "mp4",
  "m4a",
  "aac",
  "mp3",
  "wav",
  "amr",
  "3gp",
  "3gpp",
  "flac",
]);

export const ALLOWED_ATTACHMENT_MIME_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain",
]);

export const ALLOWED_ATTACHMENT_EXTENSIONS = new Set([
  "pdf",
  "jpg",
  "jpeg",
  "png",
  "webp",
  "doc",
  "docx",
  "ppt",
  "pptx",
  "txt",
]);

const EXT_TO_MIME = {
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  m4a: "audio/mp4",
  mp4: "audio/mp4",
  webm: "audio/webm",
  wav: "audio/wav",
  aac: "audio/aac",
  amr: "audio/amr",
  "3gp": "audio/3gpp",
  "3gpp": "audio/3gpp",
  flac: "audio/flac",
};

const ATTACHMENT_EXT_TO_MIME = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  txt: "text/plain",
};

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
 * Resolve a safe Supabase-accepted audio Content-Type (never empty, never octet-stream, no ;codecs=).
 * @param {{ name?: string, type?: string } | null | undefined} file
 * @returns {string}
 */
export function resolveAudioUploadMime(file) {
  const baseMime = (file?.type || "").split(";")[0].trim().toLowerCase();
  if (baseMime === "video/webm") return "audio/webm";
  if (baseMime && baseMime !== "application/octet-stream" && ALLOWED_AUDIO_MIME_TYPES.has(baseMime)) {
    return baseMime;
  }
  const ext = (file?.name || "").split(".").pop()?.trim().toLowerCase() || "";
  return EXT_TO_MIME[ext] || "audio/mpeg";
}

/**
 * Resolve a safe Supabase-accepted attachment Content-Type (PDF, images, Word/PPT/TXT).
 * @param {{ name?: string, type?: string } | null | undefined} file
 * @returns {string}
 */
export function resolveAttachmentUploadMime(file) {
  const baseMime = (file?.type || "").split(";")[0].trim().toLowerCase();
  if (baseMime === "image/jpg") return "image/jpeg";
  if (baseMime && baseMime !== "application/octet-stream" && ALLOWED_ATTACHMENT_MIME_TYPES.has(baseMime)) {
    return baseMime;
  }
  const ext = (file?.name || "").split(".").pop()?.trim().toLowerCase() || "";
  return ATTACHMENT_EXT_TO_MIME[ext] || "application/pdf";
}

/**
 * Choose a clean icon for an attached lecture file based on extension or MIME type.
 * @param {string} [name]
 * @param {string} [mime]
 * @returns {string}
 */
export function getAttachmentIcon(name = "", mime = "") {
  const ext = String(name || "").split(".").pop()?.toLowerCase() || "";
  const m = String(mime || "").toLowerCase();
  if (ext === "pdf" || m === "application/pdf") return "📄";
  if (["jpg", "jpeg", "png", "webp"].includes(ext) || m.startsWith("image/")) return "🖼️";
  if (["ppt", "pptx"].includes(ext) || m.includes("presentation") || m.includes("powerpoint")) return "📊";
  if (["doc", "docx", "txt"].includes(ext) || m.includes("word") || m === "text/plain") return "📝";
  return "📎";
}

/**
 * Build a collision-free ASCII storage path inside lectures_media.
 * @param {"audio" | "pdf"} folder
 * @param {string} originalName
 * @param {string} fallbackExt
 * @param {number} [batchIndex=0]
 * @returns {string}
 */
export function buildSafeStoragePath(folder, originalName, fallbackExt = "mp3", batchIndex = 0) {
  const nameStr = String(originalName || "");
  const dotIdx = nameStr.lastIndexOf(".");
  const rawBase = dotIdx > 0 ? nameStr.slice(0, dotIdx) : nameStr;
  const rawExt = dotIdx > 0 ? nameStr.slice(dotIdx + 1).toLowerCase().replace(/[^a-z0-9]/g, "") : "";
  const ext = rawExt || fallbackExt;

  const cleanBase = rawBase
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .replace(/[_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);

  const label = /[a-zA-Z0-9]/.test(cleanBase) ? cleanBase : (folder === "pdf" ? "file" : "lecture");
  const rand = Math.random().toString(36).slice(2, 6);
  return `${folder}/${Date.now()}_${batchIndex}_${rand}_${label}.${ext}`;
}

/**
 * Strip file extension and normalize separators into a readable default lecture/part title.
 * Detects Telegram/auto numeric filenames (e.g. 2_5323679742270907540.ogg) and falls back to baseTitle + part number.
 * @param {string} fileName
 * @param {string} baseTitle
 * @param {number} index
 * @param {number} totalCount
 * @returns {string}
 */
export function deriveLectureTitleFromFile(fileName, baseTitle, index = 0, totalCount = 1) {
  const trimmedBase = String(baseTitle || "").trim();
  const rawName = String(fileName || "").trim();
  const withoutExt = rawName.replace(/\.[^/.]+$/, "");
  const readableName = withoutExt.replace(/[_\-]+/g, " ").replace(/\s+/g, " ").trim();

  const isAutoNumericName =
    !readableName ||
    /^[\d\s()]+$/.test(readableName) ||
    /^(?:audio|voice|ptt|rec|recording|aud|wa|telegram|clip)[\s\d()]*$/i.test(readableName);

  if (totalCount <= 1) {
    return trimmedBase || (!isAutoNumericName ? readableName : "محاضرة صوتية");
  }

  if (!isAutoNumericName) {
    return trimmedBase ? `${trimmedBase} - ${readableName}` : readableName;
  }

  const prefix = trimmedBase || "محاضرة صوتية";
  return `${prefix} - الجزء ${index + 1}`;
}

/**
 * Derive a short part label for an audio track inside a single multi-audio lecture.
 * @param {string} fileName
 * @param {number} index
 * @returns {string}
 */
export function deriveAudioPartLabel(fileName, index = 0) {
  const rawName = String(fileName || "").trim();
  const withoutExt = rawName.replace(/\.[^/.]+$/, "");
  const readableName = withoutExt.replace(/[_\-]+/g, " ").replace(/\s+/g, " ").trim();
  const isAutoNumericName =
    !readableName ||
    /^[\d\s()]+$/.test(readableName) ||
    /^(?:audio|voice|ptt|rec|recording|aud|wa|telegram|clip)[\s\d()]*$/i.test(readableName);
  return isAutoNumericName ? `الصوتية ${index + 1}` : readableName;
}

/**
 * Validate a lecture upload file ("audio", "pdf", or "attachment") against size and type rules.
 * Accepts valid extensions even when OS/browser reports uncommon MIME types.
 * @param {{ name?: string, size: number, type?: string } | null | undefined} file
 * @param {"audio" | "pdf" | "attachment"} kind
 * @param {{ allowPreCompression?: boolean }} [options]
 * @returns {{ valid: boolean, error?: string, sizeLabel?: string, mb?: string, resolvedMime?: string }}
 */
export function validateLectureFile(file, kind, options = {}) {
  if (!file) return { valid: false, error: "لم يتم اختيار ملف." };

  const size = Number(file.size) || 0;
  const mb = (size / (1024 * 1024)).toFixed(2);
  const sizeLabel = formatLectureSize(size);

  if (size <= 0) {
    return { valid: false, error: "الملف المحدد فارغ.", mb, sizeLabel };
  }

  const maxBytes =
    kind === "audio" && options.allowPreCompression
      ? MAX_PRECOMPRESS_AUDIO_BYTES
      : MAX_LECTURE_FILE_BYTES;
  const maxMb =
    kind === "audio" && options.allowPreCompression
      ? MAX_PRECOMPRESS_AUDIO_MB
      : MAX_LECTURE_FILE_MB;

  if (size > maxBytes) {
    return {
      valid: false,
      error: `❌ حجم الملف (${mb} ميغابايت) يتجاوز الحد الأقصى المسموح (${maxMb} ميغابايت).`,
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
    return { valid: true, mb, sizeLabel, resolvedMime: "application/pdf" };
  }

  if (kind === "attachment") {
    const isExplicitlyDangerous =
      hasExplicitMime &&
      (baseMime === "image/svg+xml" ||
        baseMime === "text/html" ||
        baseMime.includes("javascript") ||
        baseMime.startsWith("video/") ||
        baseMime.startsWith("audio/"));

    const isValidAttachment =
      !isExplicitlyDangerous &&
      (ALLOWED_ATTACHMENT_MIME_TYPES.has(baseMime) ||
        (!hasExplicitMime && ALLOWED_ATTACHMENT_EXTENSIONS.has(ext)) ||
        (ext === "pdf" && baseMime === "application/pdf") ||
        (ALLOWED_ATTACHMENT_EXTENSIONS.has(ext) &&
          (baseMime.startsWith("image/") || baseMime.startsWith("application/") || baseMime === "text/plain")));

    if (!isValidAttachment) {
      return {
        valid: false,
        error: "❌ صيغة الملف غير مدعومة (المسموح: PDF، صور JPG/PNG/WebP، Word، PowerPoint، أو TXT).",
        mb,
        sizeLabel,
      };
    }

    return { valid: true, mb, sizeLabel, resolvedMime: resolveAttachmentUploadMime(file) };
  }

  if (kind === "audio") {
    const isExplicitlyNonAudio =
      hasExplicitMime &&
      ((baseMime.startsWith("video/") && baseMime !== "video/webm" && !ALLOWED_AUDIO_EXTENSIONS.has(ext)) ||
        baseMime.startsWith("image/") ||
        baseMime.startsWith("text/") ||
        baseMime === "application/pdf" ||
        baseMime.startsWith("application/vnd."));

    const isValidAudio =
      !isExplicitlyNonAudio &&
      (ALLOWED_AUDIO_MIME_TYPES.has(baseMime) ||
        ((!hasExplicitMime || baseMime.startsWith("audio/") || baseMime.startsWith("video/") || baseMime === "application/ogg") &&
          ALLOWED_AUDIO_EXTENSIONS.has(ext)));

    if (!isValidAudio) {
      return {
        valid: false,
        error: "❌ صيغة الملف الصوتي غير مدعومة (المسموح: MP3, OGG, Opus, M4A, WebM, AAC, WAV, AMR, FLAC).",
        mb,
        sizeLabel,
      };
    }

    return { valid: true, mb, sizeLabel, resolvedMime: resolveAudioUploadMime(file) };
  }

  return { valid: true, mb, sizeLabel };
}

/**
 * Normalize a lecture record into an array of audio items (supports multi-audio JSONB and legacy single audio_path).
 * @param {object | null | undefined} lecture
 * @returns {Array<{ path: string, title: string, duration: number, size: number }>}
 */
export function getLectureAudioItems(lecture) {
  if (!lecture) return [];
  let raw = lecture.audio_items;
  if (typeof raw === "string") {
    try { raw = JSON.parse(raw); } catch (_) { raw = []; }
  }
  if (Array.isArray(raw) && raw.length > 0) {
    return raw
      .filter((it) => it && typeof it.path === "string" && it.path.trim() !== "")
      .map((it) => ({
        path: it.path.trim(),
        title: String(it.title || "").trim(),
        duration: Number(it.duration) || 0,
        size: Number(it.size) || 0,
      }));
  }
  if (lecture.audio_path) {
    return [
      {
        path: String(lecture.audio_path).trim(),
        title: "",
        duration: Number(lecture.audio_duration) || 0,
        size: Number(lecture.audio_size) || 0,
      },
    ];
  }
  return [];
}

/**
 * Normalize a lecture record into an array of attachment items (supports multi-file JSONB and legacy single pdf_path).
 * @param {object | null | undefined} lecture
 * @returns {Array<{ path: string, name: string, size: number, mime: string }>}
 */
export function getLectureAttachmentItems(lecture) {
  if (!lecture) return [];
  let raw = lecture.attachment_items;
  if (typeof raw === "string") {
    try { raw = JSON.parse(raw); } catch (_) { raw = []; }
  }
  if (Array.isArray(raw) && raw.length > 0) {
    return raw
      .filter((it) => it && typeof it.path === "string" && it.path.trim() !== "")
      .map((it) => ({
        path: it.path.trim(),
        name: String(it.name || "ملف مرفق").trim(),
        size: Number(it.size) || 0,
        mime: String(it.mime || "application/pdf").trim(),
      }));
  }
  if (lecture.pdf_path) {
    return [
      {
        path: String(lecture.pdf_path).trim(),
        name: String(lecture.pdf_name || "ملخص الدرس (PDF)").trim(),
        size: Number(lecture.pdf_size) || 0,
        mime: "application/pdf",
      },
    ];
  }
  return [];
}

/**
 * Collect all unique storage paths referenced by a lecture for clean storage removal on delete.
 * @param {object | null | undefined} lecture
 * @returns {string[]}
 */
export function collectLectureStoragePaths(lecture) {
  if (!lecture) return [];
  const set = new Set();
  if (lecture.audio_path) set.add(String(lecture.audio_path).trim());
  if (lecture.pdf_path) set.add(String(lecture.pdf_path).trim());
  for (const a of getLectureAudioItems(lecture)) set.add(a.path);
  for (const f of getLectureAttachmentItems(lecture)) set.add(f.path);
  return Array.from(set).filter(Boolean);
}

/**
 * Compute a safe seek target in seconds for skip (-15s/+15s) or scrubbing,
 * gracefully handling NaN / Infinity durations on OGG & WebM streams.
 * @param {number} currentTime
 * @param {number} duration
 * @param {number} deltaSeconds
 * @param {number} [fallbackDuration=0]
 * @returns {number}
 */
export function computeSeekTarget(currentTime, duration, deltaSeconds, fallbackDuration = 0) {
  const cur = Number.isFinite(currentTime) && currentTime > 0 ? currentTime : 0;
  const finiteDur =
    Number.isFinite(duration) && duration > 0
      ? duration
      : Number.isFinite(fallbackDuration) && fallbackDuration > 0
        ? fallbackDuration
        : 0;
  const raw = cur + (Number.isFinite(deltaSeconds) ? deltaSeconds : 0);
  if (raw <= 0) return 0;
  if (finiteDur > 0) return Math.min(finiteDur, raw);
  return raw;
}

/**
 * Group an array of lectures into separate subject folders with metadata.
 * @param {Array<object>} lectures
 * @returns {Array<{ subject: string, count: number, audioCount: number, pdfCount: number, latestAt: string | null, lectures: Array }>}
 */
export function groupLecturesBySubject(lectures) {
  if (!Array.isArray(lectures) || lectures.length === 0) return [];
  const map = new Map();
  for (const lec of lectures) {
    const subj = String(lec?.subject || "").trim() || "مواد عامة";
    if (!map.has(subj)) {
      map.set(subj, {
        subject: subj,
        count: 0,
        audioCount: 0,
        pdfCount: 0,
        latestAt: null,
        lectures: [],
      });
    }
    const group = map.get(subj);
    group.lectures.push(lec);
    group.count += 1;
    group.audioCount += getLectureAudioItems(lec).length;
    group.pdfCount += getLectureAttachmentItems(lec).length;
    if (lec?.created_at && (!group.latestAt || lec.created_at > group.latestAt)) {
      group.latestAt = lec.created_at;
    }
  }
  return Array.from(map.values()).sort((a, b) => b.count - a.count || a.subject.localeCompare(b.subject, "ar"));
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
