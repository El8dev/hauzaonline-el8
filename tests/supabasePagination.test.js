import { describe, it, expect, beforeEach } from "vitest";
import "../src_old/data/datasources/supabase.js";

describe("fetchAllSupabaseRows pagination (>1000 rows)", () => {
  beforeEach(() => {
    expect(typeof window.fetchAllSupabaseRows).toBe("function");
  });

  it("fetches all 2539 rows across multiple 1000-row pages without truncation", async () => {
    const totalRows = 2539;
    const dataset = Array.from({ length: totalRows }, (_, i) => ({ id: i + 1 }));
    const ranges = [];

    const result = await window.fetchAllSupabaseRows(async (from, to) => {
      ranges.push([from, to]);
      return { data: dataset.slice(from, to + 1), error: null };
    }, 1000);

    expect(result).toHaveLength(totalRows);
    expect(result[0].id).toBe(1);
    expect(result[totalRows - 1].id).toBe(totalRows);
    expect(ranges).toEqual([
      [0, 999],
      [1000, 1999],
      [2000, 2999],
    ]);
  });

  it("handles exact page-size multiples by stopping cleanly on the empty final page", async () => {
    const dataset = Array.from({ length: 2000 }, (_, i) => ({ id: i + 1 }));
    let calls = 0;

    const result = await window.fetchAllSupabaseRows(async (from, to) => {
      calls += 1;
      return { data: dataset.slice(from, to + 1), error: null };
    }, 1000);

    expect(result).toHaveLength(2000);
    expect(calls).toBe(3);
  });

  it("propagates Supabase query errors immediately", async () => {
    await expect(
      window.fetchAllSupabaseRows(async () => ({
        data: null,
        error: new Error("network timeout"),
      }))
    ).rejects.toThrow("network timeout");
  });
});
