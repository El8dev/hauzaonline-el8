/**
 * Per-student lecture playback progress & completion persistence.
 * Stores last played second and listened/completed status in localStorage,
 * scoped per student so shared family devices keep each student's progress separate.
 */

export const LECTURE_PROGRESS_STORAGE_PREFIX = "MZMZ_LECTURE_PROGRESS_V1_";
export const MIN_RESUME_SECONDS = 5;
export const COMPLETE_PROGRESS_RATIO = 0.9;
export const COMPLETE_REMAINING_SECONDS = 10;

/**
 * Derive a stable storage key for the current student.
 * @param {{ id?: string, memberNumber?: string | number, hawzaNumber?: string | number, studentPhone?: string } | null | undefined} student
 * @returns {string}
 */
export function getStudentProgressStorageKey(student) {
  const raw =
    student?.id ||
    student?.memberNumber ||
    student?.hawzaNumber ||
    student?.studentPhone ||
    "guest";
  return `${LECTURE_PROGRESS_STORAGE_PREFIX}${String(raw).trim()}`;
}

function getSafeStorage(storage) {
  if (storage) return storage;
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch (_) {}
  return null;
}

/**
 * Load all saved lecture progress entries for a student.
 * @param {object | null | undefined} student
 * @param {Storage} [storage]
 * @returns {Record<string, { currentTime: number, duration: number, completed: boolean, updatedAt: number }>}
 */
export function loadLectureProgressMap(student, storage) {
  const store = getSafeStorage(storage);
  if (!store) return {};
  try {
    const raw = store.getItem(getStudentProgressStorageKey(student));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch (_) {
    return {};
  }
}

function writeLectureProgressMap(student, map, storage) {
  const store = getSafeStorage(storage);
  if (!store) return;
  try {
    store.setItem(getStudentProgressStorageKey(student), JSON.stringify(map));
  } catch (_) {}
}

/**
 * Get saved progress for a single lecture.
 * @param {object | null | undefined} student
 * @param {string} lectureId
 * @param {Storage} [storage]
 */
export function getLectureProgress(student, lectureId, storage) {
  if (!lectureId) return null;
  const map = loadLectureProgressMap(student, storage);
  return map[lectureId] || null;
}

/**
 * Save playback timestamp for a lecture and automatically mark it completed near the end.
 * @param {object | null | undefined} student
 * @param {string} lectureId
 * @param {number} currentTime
 * @param {number} duration
 * @param {{ forceCompleted?: boolean }} [options]
 * @param {Storage} [storage]
 */
export function saveLecturePlaybackPosition(student, lectureId, currentTime, duration, options = {}, storage) {
  if (!lectureId) return null;
  const map = loadLectureProgressMap(student, storage);
  const prev = map[lectureId] || { currentTime: 0, duration: 0, completed: false, updatedAt: 0 };

  const safeDur = Number.isFinite(duration) && duration > 0 ? Math.round(duration) : (prev.duration || 0);
  const safeCur = Number.isFinite(currentTime) && currentTime > 0 ? Math.floor(currentTime) : 0;

  const allowAutoComplete = options.allowAutoComplete !== false;
  const reachedEnd =
    Boolean(options.forceCompleted) ||
    (allowAutoComplete &&
      safeDur >= 15 &&
      (safeCur / safeDur >= COMPLETE_PROGRESS_RATIO || safeDur - safeCur <= COMPLETE_REMAINING_SECONDS));

  const completed = Boolean(prev.completed || reachedEnd);
  const storedTime = options.forceCompleted ? 0 : (safeDur > 0 ? Math.min(safeDur, safeCur) : safeCur);

  const entry = {
    currentTime: storedTime,
    duration: safeDur,
    completed,
    updatedAt: Date.now(),
  };

  map[lectureId] = entry;
  writeLectureProgressMap(student, map, storage);
  return entry;
}

/**
 * Manually toggle whether a lecture is marked as listened/completed.
 * @param {object | null | undefined} student
 * @param {string} lectureId
 * @param {boolean} completed
 * @param {Storage} [storage]
 */
export function setLectureCompleted(student, lectureId, completed, storage) {
  if (!lectureId) return null;
  const map = loadLectureProgressMap(student, storage);
  const prev = map[lectureId] || { currentTime: 0, duration: 0, completed: false, updatedAt: 0 };
  const nextCompleted = Boolean(completed);
  const entry = {
    currentTime: nextCompleted ? 0 : (prev.completed ? 0 : prev.currentTime || 0),
    duration: prev.duration || 0,
    completed: nextCompleted,
    updatedAt: Date.now(),
  };
  map[lectureId] = entry;
  writeLectureProgressMap(student, map, storage);
  return entry;
}

/**
 * Determine whether a saved progress entry should offer a resume timestamp.
 * @param {{ currentTime?: number, duration?: number, completed?: boolean } | null | undefined} entry
 * @returns {number} seconds to resume from, or 0 if starting from the beginning
 */
export function getResumeSeconds(entry) {
  if (!entry || entry.completed) return 0;
  const cur = Number(entry.currentTime) || 0;
  const dur = Number(entry.duration) || 0;
  if (cur < MIN_RESUME_SECONDS) return 0;
  if (dur > 0 && dur - cur <= 3) return 0;
  return cur;
}

/**
 * Compute completion stats for a list of lectures (e.g., inside a subject folder).
 * @param {Array<{ id: string }>} lectures
 * @param {Record<string, { currentTime?: number, duration?: number, completed?: boolean }>} progressMap
 */
export function getLecturesCompletionStats(lectures, progressMap) {
  const total = Array.isArray(lectures) ? lectures.length : 0;
  if (total === 0) return { total: 0, completedCount: 0, inProgressCount: 0, percent: 0 };

  let completedCount = 0;
  let inProgressCount = 0;
  for (const lec of lectures) {
    const entry = progressMap?.[lec.id];
    if (!entry) continue;
    if (entry.completed) completedCount += 1;
    else if (getResumeSeconds(entry) > 0) inProgressCount += 1;
  }

  return {
    total,
    completedCount,
    inProgressCount,
    percent: Math.round((completedCount / total) * 100),
  };
}

/**
 * Find the most recently paused (in-progress) lecture for a "Continue Listening" banner.
 * @param {Array<{ id: string }>} lectures
 * @param {Record<string, { currentTime?: number, duration?: number, completed?: boolean, updatedAt?: number }>} progressMap
 */
export function findLastInProgressLecture(lectures, progressMap) {
  if (!Array.isArray(lectures) || !progressMap) return null;
  let bestLecture = null;
  let bestEntry = null;
  for (const lec of lectures) {
    const entry = progressMap[lec.id];
    if (!entry || getResumeSeconds(entry) <= 0) continue;
    if (!bestEntry || (entry.updatedAt || 0) > (bestEntry.updatedAt || 0)) {
      bestLecture = lec;
      bestEntry = entry;
    }
  }
  return bestLecture ? { lecture: bestLecture, progress: bestEntry } : null;
}
