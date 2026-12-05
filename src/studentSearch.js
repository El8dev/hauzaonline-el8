import { normalizeArabic, toLatinDigits, normalizePhone } from "./grading.js";

/**
 * Computes a relevance score (> 0 if matched, 0 if not matched) for searching a student record.
 * Guarantees that exact Hawza number matches (especially short numbers <= 50 such as 6, 14, 30, 49)
 * always rank first instead of being buried behind hundreds of phone-number substring matches.
 */
export function scoreStudentSearchMatch(student, rawQuery, extraText = "") {
  const trimmed = String(rawQuery ?? "").trim();
  if (!trimmed) return 1;

  const query = normalizeArabic(trimmed);
  const latin = toLatinDigits(trimmed).trim();
  const digits = latin.replace(/\D/g, "");
  const isPureNumber = Boolean(digits) && /^[#+\d\s\-()]+$/.test(latin);

  const rawHawza = student?.member_number ?? student?.hawza_number ?? "";
  const hawzaStr =
    rawHawza !== null && rawHawza !== undefined && String(rawHawza).trim() !== "غير محدد"
      ? toLatinDigits(String(rawHawza)).replace(/\D/g, "")
      : "";

  const rawPhone = String(student?.student_phone ?? student?.phone ?? "").trim();
  const normPhone = normalizePhone(rawPhone);

  const firstName = student?.student_name ?? student?.name ?? "";
  const surname = student?.surname ?? "";
  const firstNameNorm = normalizeArabic(firstName);
  const fullName = normalizeArabic(`${firstName} ${surname}`);
  const textPool = normalizeArabic(
    `${firstName} ${surname} ${student?.stage || ""} ${student?.qualification || ""} ${student?.province || ""} ${student?.city || ""} ${extraText || ""}`,
  );

  if (isPureNumber) {
    if (hawzaStr && hawzaStr === digits) return 100;
    if (normPhone && (normPhone === digits || rawPhone === digits)) return 92;
    if (hawzaStr && hawzaStr.startsWith(digits)) return 72;
    if (hawzaStr && hawzaStr.includes(digits)) return 52;
    if (
      (normPhone && normPhone.includes(digits)) ||
      (rawPhone && rawPhone.includes(digits))
    ) {
      // Short 1–2 digit queries (e.g. "6", "14", "50") match hundreds of phone numbers as substrings;
      // keep phone substring lowest so exact/partial Hawza IDs always rank above them.
      return digits.length <= 2 ? 15 : 35;
    }
    return 0;
  }

  if (!query) return 0;

  if (firstNameNorm === query || fullName === query) return 95;
  if (fullName.startsWith(query)) return 85;
  if (fullName.includes(query)) return 75;

  const tokens = query.split(" ").filter(Boolean);
  if (tokens.length > 1 && fullName && tokens.every((t) => fullName.includes(t))) {
    return 68;
  }
  if (textPool.includes(query)) return 45;

  const poolWithIds = `${textPool} ${hawzaStr} ${normPhone}`.trim();
  const latinTokens = toLatinDigits(query).split(" ").filter(Boolean);
  if (latinTokens.length > 1 && latinTokens.every((t) => poolWithIds.includes(t))) {
    const exactHawzaToken = hawzaStr && latinTokens.includes(hawzaStr);
    return exactHawzaToken ? 90 : 40;
  }

  return 0;
}

/**
 * Filters and ranks an array of student items by search relevance while preserving
 * the input array's relative order for items with the same relevance score.
 */
export function filterAndRankStudents(items, rawQuery, getStudent = (x) => x, getExtraText = () => "") {
  if (!Array.isArray(items)) return [];
  const trimmed = String(rawQuery ?? "").trim();
  if (!trimmed) return items.slice();

  const scored = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const score = scoreStudentSearchMatch(getStudent(item), trimmed, getExtraText(item));
    if (score > 0) {
      scored.push({ item, score, index: i });
    }
  }

  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index));
  return scored.map((entry) => entry.item);
}
