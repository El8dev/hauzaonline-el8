import { describe, it, expect } from "vitest";
import {
  COMPRESS_TARGET_SAMPLE_RATE,
  COMPRESS_TARGET_BITRATE_KBPS,
  shouldAttemptCompression,
  extractMonoInt16Block,
  encodeChannelsToMp3Blob,
  toMp3FileName,
} from "../src/audioCompressor.js";

describe("shouldAttemptCompression", () => {
  it("skips tiny files (< 512 KB) and already low-bitrate Telegram Opus/OGG voice notes", () => {
    expect(shouldAttemptCompression({ name: "tiny.mp3", size: 200 * 1024 }).shouldCompress).toBe(false);
    // 20 minutes @ 24 kbps = ~3.6 MB -> already super compact
    expect(shouldAttemptCompression({ name: "voice.ogg", size: 3.6 * 1024 * 1024 }, 1200).shouldCompress).toBe(false);
  });

  it("compresses bulky high-bitrate lectures including files between 50 MB and 120 MB", () => {
    // 30 min @ 128 kbps = ~28.8 MB -> should compress
    expect(shouldAttemptCompression({ name: "mantiq.mp3", size: 28.8 * 1024 * 1024 }, 1800).shouldCompress).toBe(true);
    // 75 MB raw audio -> should compress down under 50 MB
    expect(shouldAttemptCompression({ name: "long.wav", size: 75 * 1024 * 1024 }, 0).shouldCompress).toBe(true);
    // > 120 MB -> rejected to protect mobile RAM
    expect(shouldAttemptCompression({ name: "huge.wav", size: 140 * 1024 * 1024 }, 0).shouldCompress).toBe(false);
  });
});

describe("extractMonoInt16Block", () => {
  it("downmixes stereo 44.1 kHz Float32 audio into mono 22.05 kHz Int16 samples", () => {
    const left = new Float32Array([0.5, 0.5, -0.5, -0.5]);
    const right = new Float32Array([0.5, 0.5, -0.5, -0.5]);
    const out = extractMonoInt16Block([left, right], 44100, 22050, 0, 2);
    expect(out.length).toBe(2);
    expect(out[0]).toBeGreaterThan(15000);
    expect(out[1]).toBeLessThan(-15000);
  });
});

describe("encodeChannelsToMp3Blob", () => {
  it("encodes speech-rate stereo audio into a compact 32 kbps mono MP3 blob with progress callbacks", async () => {
    const sr = 44100;
    const durationSec = 5;
    const len = sr * durationSec;
    const left = new Float32Array(len);
    const right = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const v = Math.sin((2 * Math.PI * 300 * i) / sr) * 0.4;
      left[i] = v;
      right[i] = v;
    }

    const progressValues = [];
    const { blob, byteLength } = await encodeChannelsToMp3Blob([left, right], sr, {
      targetSampleRate: COMPRESS_TARGET_SAMPLE_RATE,
      bitrateKbps: COMPRESS_TARGET_BITRATE_KBPS,
      onProgress: (p) => progressValues.push(p),
    });

    expect(blob.type).toBe("audio/mpeg");
    // 5 seconds @ 32 kbps = ~20 KB (versus ~882 KB raw stereo 16-bit PCM = >95% smaller)
    expect(byteLength).toBeGreaterThan(10_000);
    expect(byteLength).toBeLessThan(35_000);
    expect(progressValues[progressValues.length - 1]).toBe(100);
  });
});

describe("toMp3FileName", () => {
  it("converts audio extensions cleanly to .mp3 while preserving Arabic names", () => {
    expect(toMp3FileName("الدرس الأول.wav")).toBe("الدرس الأول.mp3");
    expect(toMp3FileName("2_532367.ogg")).toBe("2_532367.mp3");
    expect(toMp3FileName("lecture")).toBe("lecture.mp3");
  });
});
