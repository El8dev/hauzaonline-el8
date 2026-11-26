import { describe, it, expect } from "vitest";
import {
  MAX_LECTURE_FILE_BYTES,
  MAX_LECTURE_FILE_MB,
  LECTURE_SIGNED_URL_TTL,
  formatLectureSize,
  formatLectureDuration,
  validateLectureFile,
  getSupportedRecorderMimeType,
} from "../src/lectureMedia.js";

describe("lectureMedia constants", () => {
  it("caps lecture media at 50 MB and sets 1-hour signed URL TTL", () => {
    expect(MAX_LECTURE_FILE_MB).toBe(50);
    expect(MAX_LECTURE_FILE_BYTES).toBe(50 * 1024 * 1024);
    expect(LECTURE_SIGNED_URL_TTL).toBe(3600);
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

  it("allows 30+ minute audio uploads up to 50 MB across standard MIME types and extensions", () => {
    const mp3_40mb = { name: "lecture30min.mp3", size: 40 * 1024 * 1024, type: "audio/mpeg" };
    const opusNoMime = { name: "voice.opus", size: 6 * 1024 * 1024, type: "" };
    const m4aApple = { name: "lesson.m4a", size: 35 * 1024 * 1024, type: "audio/x-m4a" };
    expect(validateLectureFile(mp3_40mb, "audio").valid).toBe(true);
    expect(validateLectureFile(opusNoMime, "audio").valid).toBe(true);
    expect(validateLectureFile(m4aApple, "audio").valid).toBe(true);
  });

  it("rejects audio files over 50 MB, empty files, or non-audio files", () => {
    const audio55 = { name: "huge.mp3", size: 55 * 1024 * 1024, type: "audio/mpeg" };
    const empty = { name: "empty.mp3", size: 0, type: "audio/mpeg" };
    const video = { name: "clip.mp4", size: 10 * 1024 * 1024, type: "video/mp4" };
    expect(validateLectureFile(audio55, "audio").valid).toBe(false);
    expect(validateLectureFile(empty, "audio").valid).toBe(false);
    expect(validateLectureFile(video, "audio").valid).toBe(false);
  });
});

describe("getSupportedRecorderMimeType", () => {
  it("prefers opus webm when supported and falls back gracefully", () => {
    expect(getSupportedRecorderMimeType({ isTypeSupported: (t) => t === "audio/webm;codecs=opus" })).toBe("audio/webm;codecs=opus");
    expect(getSupportedRecorderMimeType({ isTypeSupported: (t) => t === "audio/mp4" })).toBe("audio/mp4");
    expect(getSupportedRecorderMimeType({ isTypeSupported: () => false })).toBe("");
  });
});
