import { describe, it, expect, vi, beforeEach } from "vitest";
import "../src_old/domain/entities/Exam.js";
import "../src_old/domain/entities/Question.js";
import "../src_old/domain/usecases/GetExamUseCase.js";
import "../src_old/domain/usecases/SubmitExamUseCase.js";
import "../src_old/presentation/controllers/ExamTakerController.js";

describe("ExamTakerController session resume & guard", () => {
  let controller;
  let mockView;
  let mockRpc;

  const activeExam = {
    id: "exam-1",
    title: "المنطق",
    start_time: new Date(Date.now() - 60_000).toISOString(),
    end_time: new Date(Date.now() + 3600_000).toISOString(),
    target_stage: "المرحلة الأولى",
    target_sections: ["الكل"],
  };

  beforeEach(() => {
    mockRpc = vi.fn();
    window.getSupabaseClient = () => ({ rpc: mockRpc });
    window.SupabaseExamRepository = class {
      getExamById = vi.fn().mockResolvedValue(activeExam);
      getExamQuestions = vi.fn().mockResolvedValue([
        { id: "q1", question_text: "سؤال 1", options: [{ text: "أ" }, { text: "ب" }], points: 5 },
      ]);
    };
    window.SupabaseSubmissionRepository = class {
      getMySubmissions = vi.fn().mockResolvedValue([]);
      submitExam = vi.fn().mockResolvedValue({ id: "sub-1" });
    };

    mockView = {
      currentStudent: {
        id: "st-1",
        studentName: "فاطمة علي",
        loginName: "فاطمة علي",
        memberNumber: 123,
        studentPhone: "07700000000",
        stage: "المرحلة الأولى",
        qualification: "أ",
      },
      showLoading: vi.fn(),
      hideLoading: vi.fn(),
      showError: vi.fn(),
      onExamNotFound: vi.fn(),
      onExamEnded: vi.fn(),
      onExamNotStarted: vi.fn(),
      onExamAlreadyTaken: vi.fn(),
      onExamNotAllowed: vi.fn(),
      checkExamAccess: vi.fn().mockResolvedValue({ allowed: true }),
      renderExamTaker: vi.fn(),
      onExamSubmitted: vi.fn(),
    };

    controller = new window.ExamTakerController(mockView);
  });

  it("allows resuming an unsubmitted exam when rpc_start_exam_session returns resumed=true", async () => {
    mockRpc.mockResolvedValue({
      data: { allowed: true, resumed: true, started_at: new Date().toISOString() },
      error: null,
    });

    await controller.loadExam("exam-1");

    expect(mockView.onExamNotAllowed).not.toHaveBeenCalled();
    expect(mockView.renderExamTaker).toHaveBeenCalledTimes(1);
    expect(mockView.renderExamTaker.mock.calls[0][0].resumed).toBe(true);
  });

  it("still lets the student take the exam if session tracking RPC fails transiently", async () => {
    mockRpc.mockResolvedValue({
      data: null,
      error: { message: "network timeout" },
    });

    await controller.loadExam("exam-1");

    expect(mockView.showError).not.toHaveBeenCalled();
    expect(mockView.onExamNotAllowed).not.toHaveBeenCalled();
    expect(mockView.renderExamTaker).toHaveBeenCalledTimes(1);
  });

  it("still blocks students who already submitted the exam", async () => {
    controller.submissionRepository.getMySubmissions.mockResolvedValue([
      { exam_id: "exam-1", submitted_at: new Date().toISOString() },
    ]);

    await controller.loadExam("exam-1");

    expect(mockView.onExamAlreadyTaken).toHaveBeenCalledTimes(1);
    expect(mockView.renderExamTaker).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
  });
});
