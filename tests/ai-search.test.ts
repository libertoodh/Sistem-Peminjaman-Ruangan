import { describe, expect, it } from "vitest";
import {
  checkAiSearchRateLimit,
  parseQueryWithRules,
  resetAiSearchRateLimit,
} from "@/server/ai/room-search";

const TODAY = "2026-12-08";

describe("parseQueryWithRules", () => {
  it("mengekstrak kapasitas, tanggal relatif, jam, dan fasilitas", () => {
    const filters = parseQueryWithRules(
      "ruangan 30 orang besok jam 10 butuh proyektor",
      TODAY,
    );
    expect(filters.capacityMin).toBe(30);
    expect(filters.date).toBe("2026-12-09");
    expect(filters.startTime).toBe("10:00");
    expect(filters.keywords).toContain("proyektor");
  });

  it("menghitung durasi dan memahami jam siang", () => {
    const filters = parseQueryWithRules(
      "ruang kelas lusa jam 1 siang selama 2 jam",
      TODAY,
    );
    expect(filters.date).toBe("2026-12-10");
    expect(filters.startTime).toBe("13:00");
    expect(filters.durationHours).toBe(2);
  });

  it("membuang kata umum dari kata kunci", () => {
    const filters = parseQueryWithRules("cari ruangan untuk 40 mahasiswa", TODAY);
    expect(filters.capacityMin).toBe(40);
    expect(filters.keywords).not.toContain("ruangan");
    expect(filters.keywords).not.toContain("mahasiswa");
  });

  it("menolak durasi di luar batas 1-8 jam", () => {
    const filters = parseQueryWithRules("butuh ruangan selama 12 jam", TODAY);
    expect(filters.durationHours).toBeNull();
  });

  it("mengembalikan filter kosong bila tidak ada petunjuk", () => {
    const filters = parseQueryWithRules("carikan tempat", TODAY);
    expect(filters.capacityMin).toBeNull();
    expect(filters.date).toBeNull();
    expect(filters.startTime).toBeNull();
  });
});

describe("checkAiSearchRateLimit", () => {
  it("membatasi 20 pencarian per menit per pengguna", () => {
    resetAiSearchRateLimit();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      expect(checkAiSearchRateLimit("user-1").allowed).toBe(true);
    }
    const blocked = checkAiSearchRateLimit("user-1");
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    resetAiSearchRateLimit();
  });
});
