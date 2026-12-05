import { describe, it, expect, vi, beforeEach } from "vitest";
import * as Grading from "../src/grading.js";

describe("SupabaseStudentRepository.lookupStudentSelf", () => {
  let repo;
  let mockRpc;
  let mockFrom;

  beforeEach(async () => {
    window.Grading = Grading;
    window.IStudentRepository = class {};
    mockRpc = vi.fn();
    mockFrom = vi.fn(() => {
      throw new Error("Must never fall back to direct unauthenticated students table query");
    });
    window.getSupabaseClient = () => ({ rpc: mockRpc, from: mockFrom });

    // Load repository class into window if not already loaded
    await import("../src_old/data/repositories/SupabaseStudentRepository.js");
    repo = new window.SupabaseStudentRepository();
  });

  it("rejects single-word names and short phones before hitting the network", async () => {
    await expect(repo.lookupStudentSelf("مروة", "07801395447")).rejects.toThrow("الاسم");
    await expect(repo.lookupStudentSelf("مروة طاهر", "1234")).rejects.toThrow("الواتساب");
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("normalizes Arabic-Indic phone digits and calls rpc_student_self_lookup safely", async () => {
    mockRpc.mockResolvedValueOnce({
      data: [
        {
          student_name: "مروة طاهر خلف",
          status: "approved",
          hawza_number: 6,
          stage: "المرحلة الرابعة",
          qualification: "أ",
        },
      ],
      error: null,
    });

    const result = await repo.lookupStudentSelf("  مروة   طاهر خلف ", "٠٧٨٠١٣٩٥٤٤٧");
    expect(mockRpc).toHaveBeenCalledWith("rpc_student_self_lookup", {
      p_name: "مروة طاهر خلف",
      p_phone: "07801395447",
    });
    expect(mockFrom).not.toHaveBeenCalled();
    expect(result).toEqual({
      student_name: "مروة طاهر خلف",
      status: "approved",
      hawza_number: 6,
      stage: "المرحلة الرابعة",
      qualification: "أ",
    });
  });

  it("returns null when no matching record exists and never queries the table directly", async () => {
    mockRpc.mockResolvedValueOnce({ data: [], error: null });
    const result = await repo.lookupStudentSelf("زينب علي", "07700000000");
    expect(result).toBeNull();
    expect(mockFrom).not.toHaveBeenCalled();
  });
});
