import { describe, it, expect } from "vitest";
import { scoreStudentSearchMatch, filterAndRankStudents } from "../src/studentSearch.js";

describe("studentSearch — Hawza ID <= 50 & priority ranking", () => {
  it("ranks exact Hawza number 6 first ahead of 1,500+ phone-number & partial ID distractors", () => {
    const students = [];
    // Simulate 1,500 newer students whose phones or Hawza IDs contain "6"
    for (let i = 0; i < 1500; i++) {
      students.push({
        id: `newer-${i}`,
        student_name: `طالبة ${i}`,
        surname: "تجريبي",
        member_number: i < 200 ? 6000 + i : 10000 + i,
        student_phone: `077600${String(i).padStart(5, "0")}`,
        stage: "المرحلة الأولى",
        qualification: "أ",
      });
    }
    // Add the oldest student with exact Hawza number 6 at the VERY END of the list
    const marwa = {
      id: "marwa-6",
      student_name: "مروة طاهر خلف",
      surname: "الخرساني",
      member_number: 6,
      student_phone: "07801395447",
      stage: "المرحلة الرابعة",
      qualification: "أ",
    };
    students.push(marwa);

    const results = filterAndRankStudents(students, "6");
    expect(results[0].id).toBe("marwa-6");
    // Even after slicing to the 80-item registry limit or 200-item approved limit, #6 is #1
    expect(results.slice(0, 80)[0].id).toBe("marwa-6");
    expect(results.slice(0, 200)[0].id).toBe("marwa-6");
  });

  it("supports Arabic-Indic digits (١٤), leading # (#14), and all low IDs <= 50", () => {
    const distractors = Array.from({ length: 400 }, (_, i) => ({
      id: `d-${i}`,
      student_name: `طالبة ${i}`,
      member_number: 1400 + i,
      student_phone: `07714${String(i).padStart(6, "0")}`,
    }));
    const rana = {
      id: "rana-14",
      student_name: "رنا بشير رداد",
      member_number: 14,
      student_phone: "07737042227",
    };
    const all = [...distractors, rana];

    expect(filterAndRankStudents(all, "14")[0].id).toBe("rana-14");
    expect(filterAndRankStudents(all, "١٤")[0].id).toBe("rana-14");
    expect(filterAndRankStudents(all, "#14")[0].id).toBe("rana-14");
    expect(filterAndRankStudents(all, "#١٤")[0].id).toBe("rana-14");
  });

  it("ranks Hawza prefix matches above phone-number substring matches for 2-digit queries like 50", () => {
    const phoneOnly = {
      id: "phone-50",
      student_name: "طالبة هاتف",
      member_number: 99999,
      student_phone: "07750123456",
    };
    const hawzaPrefix = {
      id: "hawza-501",
      student_name: "طالبة رقم حوزوي",
      member_number: 501,
      student_phone: "07711111111",
    };
    const hawzaExact = {
      id: "hawza-50",
      student_name: "طالبة خمسين",
      member_number: 50,
      student_phone: "07722222222",
    };

    const res = filterAndRankStudents([phoneOnly, hawzaPrefix, hawzaExact], "50");
    expect(res.map((s) => s.id)).toEqual(["hawza-50", "hawza-501", "phone-50"]);
  });

  it("handles Arabic normalization (ة/ه, أ/ا, multi-token names) and registry object shape (name/phone/hawza_number)", () => {
    const items = [
      { id: "1", name: "سارة حسين حمزة", surname: "الجبوري", phone: "0777000000", hawza_number: 5 },
      { id: "2", name: "مروة طاهر خلف", surname: "الخرساني", phone: "07801395447", hawza_number: 6 },
      { id: "3", name: "عذراء احمد علي", surname: "الخزعلي", phone: "077777777777", hawza_number: 2 },
    ];

    expect(filterAndRankStudents(items, "ساره حسين حمزه")[0].id).toBe("1");
    expect(filterAndRankStudents(items, "مروة خلف")[0].id).toBe("2");
    expect(filterAndRankStudents(items, "عذراء أحمد")[0].id).toBe("3");
    expect(filterAndRankStudents(items, "07801395447")[0].id).toBe("2");
    expect(filterAndRankStudents(items, "2")[0].id).toBe("3");
  });

  it("handles mixed name + Hawza number query without matching unrelated phones", () => {
    const unrelated = { id: "u1", student_name: "زينب علي", member_number: 900, student_phone: "07760000000" };
    const target = { id: "m6", student_name: "مروة طاهر خلف", member_number: 6, student_phone: "07801395447" };

    const res = filterAndRankStudents([unrelated, target], "مروة 6");
    expect(res.map((s) => s.id)).toEqual(["m6"]);
    expect(scoreStudentSearchMatch(unrelated, "مروة 6")).toBe(0);
  });

  it("returns original array copy when query is empty", () => {
    const items = [{ id: "a" }, { id: "b" }];
    expect(filterAndRankStudents(items, "   ").map((x) => x.id)).toEqual(["a", "b"]);
  });
});
