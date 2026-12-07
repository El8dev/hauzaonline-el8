import { describe, it, expect } from "vitest";
import {
  MAX_LECTURE_FILE_BYTES,
  MAX_LECTURE_FILE_MB,
  LECTURE_SIGNED_URL_TTL,
  AUDIO_SKIP_SECONDS,
  formatLectureSize,
  formatLectureDuration,
  validateLectureFile,
  resolveAudioUploadMime,
  resolveAttachmentUploadMime,
  getAttachmentIcon,
  buildSafeStoragePath,
  deriveLectureTitleFromFile,
  deriveAudioPartLabel,
  getLectureAudioItems,
  getLectureAttachmentItems,
  collectLectureStoragePaths,
  computeSeekTarget,
  groupLecturesBySubject,
  getSupportedRecorderMimeType,
} from "../src/lectureMedia.js";

describe("lectureMedia constants", () => {
  it("caps lecture media at 50 MB and sets 1-hour signed URL TTL", () => {
    expect(MAX_LECTURE_FILE_MB).toBe(50);
    expect(MAX_LECTURE_FILE_BYTES).toBe(50 * 1024 * 1024);
    expect(LECTURE_SIGNED_URL_TTL).toBe(3600);
    expect(AUDIO_SKIP_SECONDS).toBe(15);
  });
});

describe("formatLectureSize", () => {
  it("formats kilobytes and megabytes cleanly", () => {
    expect(formatLectureSize(0)).toBe("0 كيلوبايت");
    expect(formatLectureSize(512 * 1024)).toBe("512.0 كيلوبايت");
    expect(formatLectureSize(5.4 * 1024 * 1024)).toBe("5.40 ميغابايت");
    expect(formatLectureSize(45 * 1024 * 1024)).toBe("45.00 ميغابايت");
  });
});

describe("formatLectureDuration", () => {
  it("formats MM:SS for under 1 hour and H:MM:SS for >= 1 hour", () => {
    expect(formatLectureDuration(0)).toBe("00:00");
    expect(formatLectureDuration(65)).toBe("01:05");
    expect(formatLectureDuration(1800)).toBe("30:00");
    expect(formatLectureDuration(3909)).toBe("1:05:09");
    expect(formatLectureDuration(-5)).toBe("00:00");
    expect(formatLectureDuration(Infinity)).toBe("00:00");
  });
});

describe("validateLectureFile", () => {
  it("allows PDFs up to 50 MB (including previously blocked 25 MB and 50 MB)", () => {
    const pdf25 = { name: "book.pdf", size: 25 * 1024 * 1024, type: "application/pdf" };
    const pdf50 = { name: "large.pdf", size: 50 * 1024 * 1024, type: "application/pdf" };
    expect(validateLectureFile(pdf25, "pdf").valid).toBe(true);
    expect(validateLectureFile(pdf50, "pdf").valid).toBe(true);
  });

  it("rejects PDFs larger than 50 MB or wrong file type", () => {
    const pdf51 = { name: "too-big.pdf", size: 50 * 1024 * 1024 + 1, type: "application/pdf" };
    const notPdf = { name: "notes.docx", size: 1024 * 1024, type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" };
    expect(validateLectureFile(pdf51, "pdf").valid).toBe(false);
    expect(validateLectureFile(notPdf, "pdf").valid).toBe(false);
  });

  it("allows 30+ minute audio uploads up to 50 MB across standard and mobile MIME types", () => {
    const mp3_40mb = { name: "lecture30min.mp3", size: 40 * 1024 * 1024, type: "audio/mpeg" };
    const opusNoMime = { name: "voice.opus", size: 6 * 1024 * 1024, type: "" };
    const opusMime = { name: "voice.opus", size: 6 * 1024 * 1024, type: "audio/opus" };
    const m4aApple = { name: "lesson.m4a", size: 35 * 1024 * 1024, type: "audio/x-m4a" };
    const m4aShort = { name: "lesson.m4a", size: 5 * 1024 * 1024, type: "audio/m4a" };
    const oggOctet = { name: "2_532367.ogg", size: 8 * 1024 * 1024, type: "application/octet-stream" };
    const webmVideo = { name: "rec.webm", size: 4 * 1024 * 1024, type: "video/webm" };
    const amrAndroid = { name: "rec.amr", size: 2 * 1024 * 1024, type: "audio/amr" };
    expect(validateLectureFile(mp3_40mb, "audio").valid).toBe(true);
    expect(validateLectureFile(opusNoMime, "audio").valid).toBe(true);
    expect(validateLectureFile(opusMime, "audio").valid).toBe(true);
    expect(validateLectureFile(m4aApple, "audio").valid).toBe(true);
    expect(validateLectureFile(m4aShort, "audio").valid).toBe(true);
    expect(validateLectureFile(oggOctet, "audio").valid).toBe(true);
    expect(validateLectureFile(webmVideo, "audio").valid).toBe(true);
    expect(validateLectureFile(amrAndroid, "audio").valid).toBe(true);
  });

  it("rejects audio files over 50 MB, empty files, or non-audio files", () => {
    const audio55 = { name: "huge.mp3", size: 55 * 1024 * 1024, type: "audio/mpeg" };
    const empty = { name: "empty.mp3", size: 0, type: "audio/mpeg" };
    const video = { name: "clip.mov", size: 10 * 1024 * 1024, type: "video/quicktime" };
    const odg = { name: "تجريبية.odg", size: 1024 * 50, type: "application/vnd.oasis.opendocument.graphics" };
    expect(validateLectureFile(audio55, "audio").valid).toBe(false);
    expect(validateLectureFile(empty, "audio").valid).toBe(false);
    expect(validateLectureFile(video, "audio").valid).toBe(false);
    // Phone voice notes are often tagged video/mp4 or video/3gpp: accept by audio extension
    expect(validateLectureFile({ name: "note.m4a", size: 1024, type: "video/mp4" }, "audio").valid).toBe(true);
    expect(validateLectureFile({ name: "note.3gp", size: 1024, type: "video/3gpp" }, "audio").valid).toBe(true);
    expect(validateLectureFile(odg, "audio").valid).toBe(false);
  });
});

describe("resolveAudioUploadMime", () => {
  it("normalizes octet-stream, codecs parameters, and video/webm safely", () => {
    expect(resolveAudioUploadMime({ name: "a.ogg", type: "application/octet-stream" })).toBe("audio/ogg");
    expect(resolveAudioUploadMime({ name: "a.webm", type: "audio/webm;codecs=opus" })).toBe("audio/webm");
    expect(resolveAudioUploadMime({ name: "a.webm", type: "video/webm" })).toBe("audio/webm");
    expect(resolveAudioUploadMime({ name: "a.m4a", type: "" })).toBe("audio/mp4");
    expect(resolveAudioUploadMime({ name: "a.opus", type: "audio/opus" })).toBe("audio/opus");
  });
});

describe("buildSafeStoragePath", () => {
  it("creates clean ASCII paths even for pure Arabic filenames and prevents collisions", () => {
    const p1 = buildSafeStoragePath("audio", "الدرس الأول - الوضوء.mp3", "mp3", 0);
    const p2 = buildSafeStoragePath("audio", "الدرس الأول - الوضوء.mp3", "mp3", 1);
    expect(p1).toMatch(/^audio\/\d+_0_[a-z0-9]+_lecture\.mp3$/);
    expect(p2).toMatch(/^audio\/\d+_1_[a-z0-9]+_lecture\.mp3$/);
    expect(p1).not.toBe(p2);
  });
});

describe("deriveLectureTitleFromFile", () => {
  it("derives readable Arabic titles for batch uploads and numbers Telegram numeric IDs", () => {
    expect(deriveLectureTitleFromFile("الدرس الثالث (2).mp3", "", 0, 3)).toBe("الدرس الثالث (2)");
    expect(deriveLectureTitleFromFile("2_5323679742270907540.ogg", "مسألة الوضوء", 0, 3)).toBe("مسألة الوضوء - الجزء 1");
    expect(deriveLectureTitleFromFile("2_5323679742270907541.ogg", "مسألة الوضوء", 1, 3)).toBe("مسألة الوضوء - الجزء 2");
    expect(deriveLectureTitleFromFile("any.mp3", "الدرس الأول", 0, 1)).toBe("الدرس الأول");
  });
});

describe("computeSeekTarget", () => {
  it("clamps forward/rewind safely and handles Infinity/NaN durations", () => {
    expect(computeSeekTarget(10, 120, -15)).toBe(0);
    expect(computeSeekTarget(50, 120, 15)).toBe(65);
    expect(computeSeekTarget(115, 120, 15)).toBe(120);
    expect(computeSeekTarget(40, Infinity, 15, 180)).toBe(55);
    expect(computeSeekTarget(40, NaN, -15, 0)).toBe(25);
  });
});

describe("groupLecturesBySubject", () => {
  it("groups lectures cleanly into separate subject folders sorted by count", () => {
    const groups = groupLecturesBySubject([
      { id: "1", subject: "الفقه", audio_path: "a.mp3", created_at: "2026-11-28T01:00:00Z" },
      { id: "2", subject: "العقائد", audio_path: "b.ogg", created_at: "2026-11-28T02:00:00Z" },
      { id: "3", subject: "العقائد", audio_path: "c.ogg", pdf_path: "c.pdf", created_at: "2026-11-28T03:00:00Z" },
      { id: "4", subject: "المنطق", audio_path: "d.mp3", created_at: "2026-11-27T01:00:00Z" },
    ]);
    expect(groups.map((g) => g.subject)).toEqual(["العقائد", "الفقه", "المنطق"]);
    expect(groups[0].count).toBe(2);
    expect(groups[0].pdfCount).toBe(1);
    expect(groups[1].count).toBe(1);
  });
});

describe("getSupportedRecorderMimeType", () => {
  it("prefers opus webm when supported and falls back gracefully", () => {
    expect(getSupportedRecorderMimeType({ isTypeSupported: (t) => t === "audio/webm;codecs=opus" })).toBe("audio/webm;codecs=opus");
    expect(getSupportedRecorderMimeType({ isTypeSupported: (t) => t === "audio/mp4" })).toBe("audio/mp4");
    expect(getSupportedRecorderMimeType({ isTypeSupported: () => false })).toBe("");
  });
});

describe("multi-audio and multi-attachment lecture helpers", () => {
  it("validates PDF, images, Word/PPT attachments and blocks SVG/HTML", () => {
    expect(validateLectureFile({ name: "page10.jpg", size: 500_000, type: "image/jpeg" }, "attachment").valid).toBe(true);
    expect(validateLectureFile({ name: "summary.docx", size: 200_000, type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }, "attachment").valid).toBe(true);
    expect(validateLectureFile({ name: "book.pdf", size: 1_000_000, type: "application/pdf" }, "attachment").valid).toBe(true);
    expect(validateLectureFile({ name: "bad.svg", size: 2000, type: "image/svg+xml" }, "attachment").valid).toBe(false);
    expect(validateLectureFile({ name: "bad.html", size: 2000, type: "text/html" }, "attachment").valid).toBe(false);
    expect(resolveAttachmentUploadMime({ name: "page.png", type: "application/octet-stream" })).toBe("image/png");
    expect(getAttachmentIcon("page.jpg", "image/jpeg")).toBe("🖼️");
    expect(getAttachmentIcon("notes.pdf", "application/pdf")).toBe("📄");
  });

  it("normalizes both multi-item JSONB arrays and legacy single-column lecture rows", () => {
    const legacy = {
      audio_path: "audio/a.mp3",
      audio_duration: 120,
      audio_size: 480000,
      pdf_path: "pdf/b.pdf",
      pdf_name: "b.pdf",
      pdf_size: 100000,
    };
    expect(getLectureAudioItems(legacy)).toEqual([{ path: "audio/a.mp3", title: "", duration: 120, size: 480000 }]);
    expect(getLectureAttachmentItems(legacy)).toEqual([{ path: "pdf/b.pdf", name: "b.pdf", size: 100000, mime: "application/pdf" }]);

    const multi = {
      audio_path: "audio/1.mp3",
      audio_items: [
        { path: "audio/1.mp3", title: "الجزء 1", duration: 100, size: 400000 },
        { path: "audio/2.mp3", title: "الجزء 2", duration: 200, size: 800000 },
      ],
      attachment_items: [
        { path: "pdf/1.pdf", name: "ملخص.pdf", size: 50000, mime: "application/pdf" },
        { path: "pdf/2.jpg", name: "صفحة 10.jpg", size: 90000, mime: "image/jpeg" },
      ],
    };
    expect(getLectureAudioItems(multi).length).toBe(2);
    expect(getLectureAttachmentItems(multi).length).toBe(2);
    expect(collectLectureStoragePaths(multi)).toEqual(["audio/1.mp3", "audio/2.mp3", "pdf/1.pdf", "pdf/2.jpg"]);
    expect(deriveAudioPartLabel("2_532367.ogg", 1)).toBe("الصوتية 2");
    expect(deriveAudioPartLabel("شرح الوضوء.mp3", 0)).toBe("شرح الوضوء");
  });
});
