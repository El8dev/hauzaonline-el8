/**
 * Client-side speech audio compressor (22.05 kHz Mono MP3 @ 32 kbps).
 * Shrinks bulky lecture MP3/WAV/M4A/OGG uploads by ~65-85% in the browser before uploading
 * to Supabase Storage, while preserving clear human voice quality and universal iOS/Android playback.
 */

import { MAX_LECTURE_FILE_BYTES } from "./lectureMedia.js";

export const COMPRESS_TARGET_SAMPLE_RATE = 22050;
export const COMPRESS_TARGET_BITRATE_KBPS = 32;
export const COMPRESS_MIN_BYTES = 512 * 1024; // Skip tiny files (< 512 KB)
export const COMPRESS_SKIP_BITRATE_BPS = 44000; // Skip files already <= 44 kbps (e.g. 24kbps Telegram Opus)
export const MAX_PRECOMPRESS_AUDIO_MB = 120;
export const MAX_PRECOMPRESS_AUDIO_BYTES = MAX_PRECOMPRESS_AUDIO_MB * 1024 * 1024;

/**
 * Decide whether an audio file is a good candidate for client-side compression.
 * @param {{ size?: number, name?: string, type?: string } | null | undefined} file
 * @param {number} [durationSeconds=0]
 * @returns {{ shouldCompress: boolean, reason: string }}
 */
export function shouldAttemptCompression(file, durationSeconds = 0) {
  if (!file || !Number.isFinite(file.size) || file.size <= 0) {
    return { shouldCompress: false, reason: "invalid_file" };
  }
  if (file.size < COMPRESS_MIN_BYTES) {
    return { shouldCompress: false, reason: "already_small" };
  }
  if (file.size > MAX_PRECOMPRESS_AUDIO_BYTES) {
    return { shouldCompress: false, reason: "too_large_to_decode" };
  }
  if (Number.isFinite(durationSeconds) && durationSeconds > 10) {
    const estimatedBps = (file.size * 8) / durationSeconds;
    if (estimatedBps <= COMPRESS_SKIP_BITRATE_BPS && file.size <= MAX_LECTURE_FILE_BYTES) {
      return { shouldCompress: false, reason: "already_low_bitrate" };
    }
  }
  return { shouldCompress: true, reason: "eligible" };
}

/**
 * Downmix multi-channel Float32 PCM (and optionally box-average downsample to targetRate)
 * into a compact Int16Array block without duplicating the entire audio buffer in memory.
 * @param {Float32Array[]} channels
 * @param {number} sourceRate
 * @param {number} targetRate
 * @param {number} outStartSample
 * @param {number} outSampleCount
 * @returns {Int16Array}
 */
export function extractMonoInt16Block(channels, sourceRate, targetRate, outStartSample, outSampleCount) {
  const numChannels = channels.length;
  const srcLen = channels[0]?.length || 0;
  const ratio = sourceRate > targetRate ? sourceRate / targetRate : 1;
  const out = new Int16Array(outSampleCount);

  for (let i = 0; i < outSampleCount; i++) {
    let sample = 0;
    if (ratio === 1) {
      const idx = outStartSample + i;
      if (idx >= srcLen) break;
      for (let ch = 0; ch < numChannels; ch++) {
        sample += channels[ch][idx];
      }
      sample /= numChannels;
    } else {
      const srcStart = Math.floor((outStartSample + i) * ratio);
      const srcEnd = Math.min(srcLen, Math.max(srcStart + 1, Math.floor((outStartSample + i + 1) * ratio)));
      if (srcStart >= srcLen) break;
      let count = 0;
      for (let s = srcStart; s < srcEnd; s++) {
        for (let ch = 0; ch < numChannels; ch++) {
          sample += channels[ch][s];
        }
        count += numChannels;
      }
      sample = count > 0 ? sample / count : 0;
    }

    const clamped = sample < -1 ? -1 : sample > 1 ? 1 : sample;
    out[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
  }

  return out;
}

/**
 * Encode channel Float32Arrays to a mono MP3 Blob asynchronously in small chunks so the UI never freezes.
 * @param {Float32Array[]} channels
 * @param {number} sourceSampleRate
 * @param {{ targetSampleRate?: number, bitrateKbps?: number, onProgress?: (pct: number) => void }} [options]
 * @returns {Promise<{ blob: Blob, byteLength: number }>}
 */
export async function encodeChannelsToMp3Blob(channels, sourceSampleRate, options = {}) {
  const targetSampleRate =
    sourceSampleRate > COMPRESS_TARGET_SAMPLE_RATE
      ? (options.targetSampleRate || COMPRESS_TARGET_SAMPLE_RATE)
      : sourceSampleRate;
  const bitrateKbps = options.bitrateKbps || COMPRESS_TARGET_BITRATE_KBPS;
  const onProgress = typeof options.onProgress === "function" ? options.onProgress : null;

  const srcLen = channels[0]?.length || 0;
  const ratio = sourceSampleRate > targetSampleRate ? sourceSampleRate / targetSampleRate : 1;
  const totalOutSamples = Math.max(0, Math.floor(srcLen / ratio));

  const { Mp3Encoder } = await import("@breezystack/lamejs");
  const encoder = new Mp3Encoder(1, targetSampleRate, bitrateKbps);
  const mp3Parts = [];
  const frameSize = 1152;
  const framesPerSlice = 80; // ~4 seconds of audio per yield (~15-30ms CPU slice)
  const samplesPerSlice = frameSize * framesPerSlice;

  let processed = 0;
  let lastReportedPct = -1;

  while (processed < totalOutSamples) {
    const sliceLen = Math.min(samplesPerSlice, totalOutSamples - processed);
    const pcmBlock = extractMonoInt16Block(channels, sourceSampleRate, targetSampleRate, processed, sliceLen);

    for (let offset = 0; offset < pcmBlock.length; offset += frameSize) {
      const sub = pcmBlock.subarray(offset, Math.min(offset + frameSize, pcmBlock.length));
      const encoded = encoder.encodeBuffer(sub);
      if (encoded.length > 0) {
        mp3Parts.push(new Uint8Array(encoded));
      }
    }

    processed += sliceLen;
    const pct = totalOutSamples > 0 ? Math.min(99, Math.round((processed / totalOutSamples) * 100)) : 99;
    if (onProgress && pct !== lastReportedPct) {
      lastReportedPct = pct;
      onProgress(pct);
    }

    // Yield to browser event loop so progress bar & touch input stay responsive
    if (processed < totalOutSamples) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  const tail = encoder.flush();
  if (tail.length > 0) {
    mp3Parts.push(new Uint8Array(tail));
  }
  if (onProgress) onProgress(100);

  const blob = new Blob(mp3Parts, { type: "audio/mpeg" });
  return { blob, byteLength: blob.size };
}

/**
 * Replace a filename's extension with `.mp3`.
 * @param {string} name
 * @returns {string}
 */
export function toMp3FileName(name) {
  const str = String(name || "lecture").trim();
  const base = str.replace(/\.[^/.]+$/, "") || "lecture";
  return `${base}.mp3`;
}

/**
 * Compress an uploaded lecture audio File in-browser to compact mono 32 kbps MP3.
 * Falls back gracefully to the original file if already optimal or if browser decoding fails.
 * @param {File} file
 * @param {{ durationHint?: number, bitrateKbps?: number, onProgress?: (pct: number) => void }} [options]
 * @returns {Promise<{ file: File, compressed: boolean, originalSize: number, finalSize: number, savedPercent: number, duration: number, reason: string }>}
 */
export async function compressLectureAudio(file, options = {}) {
  const originalSize = Number(file?.size) || 0;
  const durationHint = Number(options.durationHint) || 0;
  const fallbackResult = (reason, duration = durationHint) => ({
    file,
    compressed: false,
    originalSize,
    finalSize: originalSize,
    savedPercent: 0,
    duration,
    reason,
  });

  const decision = shouldAttemptCompression(file, durationHint);
  if (!decision.shouldCompress) {
    return fallbackResult(decision.reason);
  }

  const AudioCtx =
    typeof window !== "undefined" ? (window.AudioContext || window.webkitAudioContext) : null;
  if (!AudioCtx) {
    return fallbackResult("no_audio_context");
  }

  let audioCtx = null;
  try {
    try {
      audioCtx = new AudioCtx({ sampleRate: COMPRESS_TARGET_SAMPLE_RATE });
    } catch (_) {
      audioCtx = new AudioCtx();
    }

    if (typeof options.onProgress === "function") options.onProgress(5);
    const arrayBuffer = await file.arrayBuffer();
    const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
    const decodedDuration =
      Number.isFinite(audioBuffer.duration) && audioBuffer.duration > 0
        ? Math.round(audioBuffer.duration)
        : durationHint;

    // Re-check actual bitrate now that we know exact decoded duration
    if (decodedDuration > 10 && originalSize <= MAX_LECTURE_FILE_BYTES) {
      const actualBps = (originalSize * 8) / decodedDuration;
      if (actualBps <= COMPRESS_SKIP_BITRATE_BPS) {
        return fallbackResult("already_low_bitrate", decodedDuration);
      }
    }

    const channels = [];
    for (let ch = 0; ch < audioBuffer.numberOfChannels; ch++) {
      channels.push(audioBuffer.getChannelData(ch));
    }

    const { blob } = await encodeChannelsToMp3Blob(channels, audioBuffer.sampleRate, {
      targetSampleRate: COMPRESS_TARGET_SAMPLE_RATE,
      bitrateKbps: options.bitrateKbps || COMPRESS_TARGET_BITRATE_KBPS,
      onProgress: (pct) => {
        if (typeof options.onProgress === "function") {
          options.onProgress(Math.min(100, 10 + Math.round(pct * 0.9)));
        }
      },
    });

    const mustKeepToFitLimit = originalSize > MAX_LECTURE_FILE_BYTES && blob.size <= MAX_LECTURE_FILE_BYTES;
    const meaningfullySmaller = blob.size > 0 && blob.size < originalSize * 0.92;

    if (!mustKeepToFitLimit && !meaningfullySmaller) {
      return fallbackResult("no_significant_savings", decodedDuration);
    }

    const mp3Name = toMp3FileName(file.name);
    const compressedFile =
      typeof File === "function"
        ? new File([blob], mp3Name, { type: "audio/mpeg", lastModified: Date.now() })
        : Object.assign(blob, { name: mp3Name });

    const savedPercent = Math.max(0, Math.round(((originalSize - blob.size) / originalSize) * 100));
    return {
      file: compressedFile,
      compressed: true,
      originalSize,
      finalSize: blob.size,
      savedPercent,
      duration: decodedDuration,
      reason: "compressed",
    };
  } catch (err) {
    console.warn("Audio compression skipped (falling back to original):", err);
    return fallbackResult("decode_or_encode_failed");
  } finally {
    if (audioCtx && typeof audioCtx.close === "function") {
      try { await audioCtx.close(); } catch (_) {}
    }
  }
}
