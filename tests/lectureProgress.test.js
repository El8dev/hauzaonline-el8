import { describe, it, expect } from "vitest";
import {
  getStudentProgressStorageKey,
  loadLectureProgressMap,
  getLectureProgress,
  saveLecturePlaybackPosition,
  setLectureCompleted,
  getResumeSeconds,
  getLecturesCompletionStats,
  findLastInProgressLecture,
} from "../src/lectureProgress.js";

function createMemoryStorage() {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
  };
}

describe("lectureProgress persistence and resume", () => {
  it("isolates saved progress per student on shared devices", () => {
    const store = createMemoryStorage();
    const s1 = { id: "stu-1", memberNumber: 101 };
    const s2 = { id: "stu-2", memberNumber: 202 };

    saveLecturePlaybackPosition(s1, "lec-a", 125, 600, {}, store);
    saveLecturePlaybackPosition(s2, "lec-a", 45, 600, {}, store);

    expect(getStudentProgressStorageKey(s1)).not.toBe(getStudentProgressStorageKey(s2));
    expect(getLectureProgress(s1, "lec-a", store).currentTime).toBe(125);
    expect(getLectureProgress(s2, "lec-a", store).currentTime).toBe(45);
  });

  it("saves resume timestamps >= 5s and automatically marks completed at >= 90% or ended", () => {
    const store = createMemoryStorage();
    const stu = { id: "stu-1" };

    const early = saveLecturePlaybackPosition(stu, "lec-1", 3, 600, {}, store);
    expect(getResumeSeconds(early)).toBe(0);
    expect(early.completed).toBe(false);

    const mid = saveLecturePlaybackPosition(stu, "lec-1", 240, 600, {}, store);
    expect(getResumeSeconds(mid)).toBe(240);
    expect(mid.completed).toBe(false);

    const nearEnd = saveLecturePlaybackPosition(stu, "lec-1", 550, 600, {}, store);
    expect(nearEnd.completed).toBe(true);
    expect(getResumeSeconds(nearEnd)).toBe(0);

    const ended = saveLecturePlaybackPosition(stu, "lec-2", 600, 600, { forceCompleted: true }, store);
    expect(ended.completed).toBe(true);
    expect(ended.currentTime).toBe(0);
  });

  it("supports manual completed toggle and computes subject completion stats", () => {
    const store = createMemoryStorage();
    const stu = { id: "stu-3" };

    setLectureCompleted(stu, "l1", true, store);
    saveLecturePlaybackPosition(stu, "l2", 95, 500, {}, store);

    const map = loadLectureProgressMap(stu, store);
    const stats = getLecturesCompletionStats([{ id: "l1" }, { id: "l2" }, { id: "l3" }, { id: "l4" }], map);
    expect(stats).toEqual({ total: 4, completedCount: 1, inProgressCount: 1, percent: 25 });

    const last = findLastInProgressLecture([{ id: "l1" }, { id: "l2" }, { id: "l3" }], map);
    expect(last?.lecture.id).toBe("l2");
    expect(last?.progress.currentTime).toBe(95);

    const unchecked = setLectureCompleted(stu, "l1", false, store);
    expect(unchecked.completed).toBe(false);
  });

  it("supports allowAutoComplete: false for multi-track parent progress", () => {
    const store = createMemoryStorage();
    const stu = { id: "stu-4" };

    const partial = saveLecturePlaybackPosition(
      stu,
      "multi-lec",
      590,
      600,
      { allowAutoComplete: false },
      store
    );
    expect(partial.completed).toBe(false);
    expect(partial.currentTime).toBe(590);
    expect(getResumeSeconds(partial)).toBe(590);
  });
});
