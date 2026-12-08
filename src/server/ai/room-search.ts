import { z } from "zod";
import { bookingRules } from "@/lib/config";
import { ApiError } from "@/lib/api";
import {
  addDaysToDateString,
  isValidDateString,
  isValidTimeString,
  todayWita,
} from "@/lib/time";
import { listRooms } from "@/server/services/rooms";
import { getDayOverview, type DayOverview } from "@/server/services/availability";

/**
 * Pencarian ruangan bahasa alami.
 *
 * Alur: pertanyaan pengguna -> ekstraksi filter (LLM bila `AI_API_KEY` tersedia,
 * selain itu parser kata kunci) -> penyaringan & pemeringkatan memakai data
 * ruangan + ketersediaan yang sudah ada.
 *
 * Model tidak pernah menyentuh database dan tidak pernah menulis data; ia hanya
 * mengubah kalimat menjadi filter terstruktur yang divalidasi dengan Zod.
 */

export interface RoomFilters {
  capacityMin: number | null;
  date: string | null;
  startTime: string | null;
  durationHours: number | null;
  keywords: string[];
}

export interface RoomSearchResult {
  id: string;
  name: string;
  building: string;
  floor: number;
  capacity: number;
  category: string | null;
  facilities: string[];
  imageUrl: string | null;
  availableHours: number | null;
  totalHours: number | null;
  matchedFacilities: string[];
  reason: string;
  bookingHref: string | null;
}

export interface RoomSearchResponse {
  query: string;
  filters: RoomFilters;
  source: "ai" | "rule";
  results: RoomSearchResult[];
  note: string | null;
}

const MAX_RESULTS = 6;

/* -------------------------------------------------------------------------- */
/* Ekstraksi filter                                                            */
/* -------------------------------------------------------------------------- */

const aiFiltersSchema = z.object({
  capacityMin: z.number().int().min(1).max(1000).nullable().catch(null),
  date: z.string().nullable().catch(null),
  startTime: z.string().nullable().catch(null),
  durationHours: z.number().min(1).max(8).nullable().catch(null),
  keywords: z.array(z.string().min(2).max(40)).max(6).catch([]),
});

const STOPWORDS = new Set([
  "yang",
  "untuk",
  "buat",
  "bikin",
  "di",
  "ke",
  "dari",
  "dan",
  "atau",
  "dengan",
  "perlu",
  "butuh",
  "mau",
  "ingin",
  "cari",
  "carikan",
  "tolong",
  "bisa",
  "ada",
  "apa",
  "saja",
  "itu",
  "ini",
  "pada",
  "tanggal",
  "selama",
  "lebih",
  "paling",
  "sekitar",
  "kurang",
  "maksimal",
  "minimal",
  "orang",
  "peserta",
  "mahasiswa",
  "siswa",
  "dosen",
  "tamu",
  "ruangan",
  "ruang",
  "kampus",
  "idb",
  "bali",
  "hari",
  "besok",
  "lusa",
  "jam",
  "pukul",
  "pagi",
  "siang",
  "sore",
  "malam",
  "dekat",
  "yang",
]);

const FACILITY_HINTS = [
  "proyektor",
  "projektor",
  "lcd",
  "ac",
  "pendingin",
  "wifi",
  "internet",
  "papan tulis",
  "whiteboard",
  "sound",
  "speaker",
  "mikrofon",
  "mic",
  "komputer",
  "imac",
  "laptop",
  "meja",
  "kursi",
  "panggung",
  "dapur",
  "kulkas",
  "cermin",
  "lampu",
  "foto",
  "kamera",
  "maket",
  "pola",
  "cetak",
  "grafika",
];

function normalizeCapacity(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return null;
  const rounded = Math.round(n);
  if (rounded < 1 || rounded > 1000) return null;
  return rounded;
}

function normalizeDate(value: unknown, today: string): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  if (trimmed === "hari ini" || trimmed === "today") return today;
  if (trimmed === "besok" || trimmed === "esok" || trimmed === "tomorrow") {
    return addDaysToDateString(today, 1);
  }
  if (trimmed === "lusa") return addDaysToDateString(today, 2);
  if (isValidDateString(trimmed)) return trimmed;
  return null;
}

function normalizeTime(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = value.trim().match(/^(\d{1,2})(?:[.:](\d{2}))?$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2] ?? "0");
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  const time = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  return isValidTimeString(time) ? time : null;
}

function normalizeDuration(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return null;
  const hours = Math.round(n);
  if (hours < 1 || hours > 8) return null;
  return hours;
}

function normalizeKeywords(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const keywords: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const keyword = item.trim().toLowerCase();
    if (keyword.length < 2 || keyword.length > 40) continue;
    if (seen.has(keyword)) continue;
    seen.add(keyword);
    keywords.push(keyword);
    if (keywords.length >= 6) break;
  }
  return keywords;
}

/** Parser cadangan tanpa LLM: cukup untuk kalimat umum berbahasa Indonesia. */
export function parseQueryWithRules(query: string, today = todayWita()): RoomFilters {
  const text = query.toLowerCase();

  const capacityMatch = text.match(
    /(\d{1,4})\s*(?:orang|peserta|mahasiswa|siswa|dosen|tamu|kursi)/,
  );
  const capacityMin = capacityMatch ? normalizeCapacity(capacityMatch[1]) : null;

  let date: string | null = null;
  if (/\b(hari ini|today)\b/.test(text)) date = today;
  else if (/\b(besok|esok|tomorrow)\b/.test(text)) date = addDaysToDateString(today, 1);
  else if (/\blusa\b/.test(text)) date = addDaysToDateString(today, 2);
  else {
    const isoMatch = text.match(/\b(\d{4}-\d{2}-\d{2})\b/);
    if (isoMatch && isValidDateString(isoMatch[1])) date = isoMatch[1];
  }

  let startTime: string | null = null;
  const timeMatch = text.match(/(?:jam|pukul)\s*(\d{1,2})(?:[.:](\d{2}))?\s*(pagi|siang|sore|malam)?/);
  if (timeMatch) {
    let hour = Number(timeMatch[1]);
    const minute = Number(timeMatch[2] ?? "0");
    const period = timeMatch[3];
    if (period && ["siang", "sore", "malam"].includes(period) && hour < 12) hour += 12;
    if (period === "pagi" && hour === 12) hour = 0;
    startTime = normalizeTime(`${hour}:${String(minute).padStart(2, "0")}`);
  }

  const durationMatch = text.match(/(\d{1,2})\s*jam/);
  const durationHours = durationMatch ? normalizeDuration(durationMatch[1]) : null;

  const keywords: string[] = [];
  for (const hint of FACILITY_HINTS) {
    if (text.includes(hint)) keywords.push(hint);
  }
  if (keywords.length < 6) {
    for (const rawToken of text.split(/[^a-z0-9-]+/)) {
      if (rawToken.length < 3) continue;
      if (STOPWORDS.has(rawToken)) continue;
      if (/^\d+$/.test(rawToken)) continue;
      if (keywords.includes(rawToken)) continue;
      keywords.push(rawToken);
      if (keywords.length >= 6) break;
    }
  }

  return {
    capacityMin,
    date,
    startTime,
    durationHours,
    keywords: normalizeKeywords(keywords),
  };
}

export function aiSearchConfigured(): boolean {
  return Boolean(process.env.AI_API_KEY);
}

/**
 * Minta model mengubah kalimat menjadi filter terstruktur. Mengembalikan null
 * bila AI tidak dikonfigurasi, gagal, atau hasilnya tidak valid — pemanggil
 * akan memakai parser kata kunci.
 */
async function extractFiltersWithAi(
  query: string,
  today: string,
): Promise<RoomFilters | null> {
  const apiKey = process.env.AI_API_KEY;
  if (!apiKey) return null;

  const baseUrl = (process.env.AI_BASE_URL ?? "https://api.openai.com/v1").replace(/\/$/, "");
  const model = process.env.AI_MODEL ?? "gpt-4o-mini";

  const systemPrompt = [
    "Kamu asisten pencarian ruangan kampus Institut Desain dan Bisnis Bali (IDB Bali).",
    `Hari ini (WITA, Asia/Makassar): ${today}.`,
    "Ubah permintaan pengguna menjadi filter pencarian. Balas HANYA JSON valid tanpa penjelasan.",
    "Skema JSON:",
    '{"capacityMin": number|null, "date": "yyyy-MM-dd"|null, "startTime": "HH:mm"|null, "durationHours": number|null, "keywords": string[]}',
    "Aturan:",
    "- Isi null bila pengguna tidak menyebutkannya.",
    "- Tanggal relatif dihitung dari hari ini: 'besok' = +1 hari, 'lusa' = +2 hari.",
    "- Jam memakai format 24 jam WITA.",
    "- durationHours antara 1 dan 8. Bila pengguna menyebut jam mulai dan selesai, hitung selisihnya.",
    "- keywords: maksimal 6 kata/frasa penting tentang jenis ruangan atau fasilitas (mis. 'proyektor', 'studio foto', 'ac'). Jangan masukkan kata umum seperti 'ruangan', 'kampus', 'orang'.",
  ].join("\n");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);

  try {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: 300,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: query },
        ],
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      console.error("[ai] provider menolak permintaan:", response.status);
      return null;
    }

    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = payload.choices?.[0]?.message?.content;
    if (!content) return null;

    const parsed = aiFiltersSchema.safeParse(JSON.parse(content));
    if (!parsed.success) return null;

    return {
      capacityMin: normalizeCapacity(parsed.data.capacityMin),
      date: normalizeDate(parsed.data.date, today),
      startTime: normalizeTime(parsed.data.startTime),
      durationHours: normalizeDuration(parsed.data.durationHours),
      keywords: normalizeKeywords(parsed.data.keywords),
    };
  } catch (error) {
    console.error("[ai] gagal memanggil model:", error instanceof Error ? error.message : error);
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export async function extractFilters(
  query: string,
  today = todayWita(),
): Promise<{ filters: RoomFilters; source: "ai" | "rule" }> {
  const aiFilters = await extractFiltersWithAi(query, today);
  if (aiFilters) return { filters: aiFilters, source: "ai" };

  const rules = parseQueryWithRules(query, today);
  return {
    filters: {
      capacityMin: rules.capacityMin,
      date: rules.date,
      startTime: rules.startTime,
      durationHours: rules.durationHours,
      keywords: rules.keywords,
    },
    source: "rule",
  };
}

/* -------------------------------------------------------------------------- */
/* Pencarian                                                                   */
/* -------------------------------------------------------------------------- */

function haystack(room: {
  name: string;
  building: string;
  category: string | null;
  description: string | null;
  facilities: string[];
}): string {
  return [
    room.name,
    room.building,
    room.category ?? "",
    room.description ?? "",
    room.facilities.join(" "),
  ]
    .join(" ")
    .toLowerCase();
}

function slotAvailability(
  overview: DayOverview,
  roomId: string,
  startTime: string,
  durationHours: number,
): { ok: boolean; reason: string | null } {
  const room = overview.rooms.find((item) => item.room.id === roomId);
  if (!room) return { ok: false, reason: "Ruangan tidak aktif pada tanggal tersebut." };

  const startHour = Number.parseInt(startTime.slice(0, 2), 10);
  const endHour = startHour + durationHours;
  if (startHour < bookingRules.openHour || endHour > bookingRules.closeHour) {
    return {
      ok: false,
      reason: `Di luar jam operasional (${bookingRules.openHour}:00–${bookingRules.closeHour}:00 WITA).`,
    };
  }

  for (let hour = startHour; hour < endHour; hour += 1) {
    const slot = room.slots[hour - bookingRules.openHour];
    if (!slot || slot.status !== "AVAILABLE") {
      return { ok: false, reason: "Sudah terisi atau diblokir pada jam tersebut." };
    }
  }
  return { ok: true, reason: null };
}

function buildReason(input: {
  capacity: number;
  startTime: string | null;
  durationHours: number | null;
  matchedFacilities: string[];
}): string {
  const parts: string[] = [];
  if (input.capacity > 0) parts.push(`kapasitas ${input.capacity} orang`);
  else parts.push("kapasitas belum tercatat");
  if (input.startTime) {
    const startHour = Number.parseInt(input.startTime.slice(0, 2), 10);
    if (input.durationHours) {
      const endTime = `${String(startHour + input.durationHours).padStart(2, "0")}:00`;
      parts.push(`tersedia ${input.startTime}–${endTime} WITA`);
    } else {
      parts.push(`tersedia mulai ${input.startTime} WITA`);
    }
  }
  if (input.matchedFacilities.length > 0) {
    parts.push(`fasilitas cocok: ${input.matchedFacilities.slice(0, 3).join(", ")}`);
  }
  return parts.join(" · ");
}

export async function searchRoomsForQuery(rawQuery: string): Promise<RoomSearchResponse> {
  const query = rawQuery.trim();
  if (query.length < 3) {
    throw new ApiError(422, "VALIDATION_ERROR", "Tuliskan kebutuhan ruangan minimal 3 karakter.");
  }
  if (query.length > 300) {
    throw new ApiError(422, "VALIDATION_ERROR", "Pertanyaan terlalu panjang (maksimal 300 karakter).");
  }

  const today = todayWita();
  const { filters, source } = await extractFilters(query, today);

  const rooms = await listRooms();
  const overview = filters.date ? await getDayOverview(filters.date) : null;
  const availabilityByRoom = new Map(
    (overview?.rooms ?? []).map((item) => [
      item.room.id,
      { availableHours: item.availableHours, totalHours: item.slots.length },
    ]),
  );

  const results: Array<RoomSearchResult & { score: number }> = [];

  for (const room of rooms) {
    // Kapasitas 0 berarti belum tercatat (lihat README), bukan nol orang.
    // Ruangan seperti itu tetap ditampilkan agar tidak menyembunyikan pilihan.
    if (
      filters.capacityMin &&
      room.capacity > 0 &&
      room.capacity < filters.capacityMin
    ) {
      continue;
    }

    const text = haystack(room);
    const matchedFacilities: string[] = [];
    let keywordScore = 0;

    for (const keyword of filters.keywords) {
      const inFacility = room.facilities.find((facility) =>
        facility.toLowerCase().includes(keyword),
      );
      if (inFacility) {
        keywordScore += 3;
        if (!matchedFacilities.includes(inFacility)) matchedFacilities.push(inFacility);
        continue;
      }
      if (text.includes(keyword)) {
        keywordScore += room.name.toLowerCase().includes(keyword) ? 2 : 1;
      }
    }

    // Bila pengguna menyebut fasilitas/kata kunci, hanya tampilkan yang cocok.
    if (filters.keywords.length > 0 && keywordScore === 0) continue;

    if (filters.date && filters.startTime && overview) {
      // Tanpa durasi eksplisit, minimal pastikan jam mulainya masih kosong.
      const hoursForCheck = filters.durationHours ?? 1;
      const check = slotAvailability(overview, room.id, filters.startTime, hoursForCheck);
      if (!check.ok) continue;
    }

    const availability = availabilityByRoom.get(room.id);
    const startHour = filters.startTime
      ? Number.parseInt(filters.startTime.slice(0, 2), 10)
      : null;

    const bookingParams = new URLSearchParams({ roomId: room.id });
    if (filters.date) bookingParams.set("date", filters.date);
    if (filters.startTime) bookingParams.set("start", filters.startTime);
    if (filters.startTime && filters.durationHours) {
      bookingParams.set(
        "end",
        `${String(startHour! + filters.durationHours).padStart(2, "0")}:00`,
      );
    }

    results.push({
      id: room.id,
      name: room.name,
      building: room.building,
      floor: room.floor,
      capacity: room.capacity,
      category: room.category,
      facilities: room.facilities,
      imageUrl: room.imageUrl,
      availableHours: availability?.availableHours ?? null,
      totalHours: availability?.totalHours ?? null,
      matchedFacilities,
      reason: buildReason({
        capacity: room.capacity,
        startTime: filters.startTime,
        durationHours: filters.durationHours,
        matchedFacilities,
      }),
      bookingHref:
        filters.date && filters.startTime && filters.durationHours
          ? `/pengajuan/baru?${bookingParams.toString()}`
          : null,
      score:
        keywordScore +
        (filters.capacityMin && room.capacity >= filters.capacityMin ? 2 : 0) +
        (filters.startTime ? 3 : 0) +
        Math.min(room.capacity, 200) / 200,
    });
  }

  results.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, "id"));

  return {
    query,
    filters,
    source,
    results: results.slice(0, MAX_RESULTS).map(({ score: _score, ...rest }) => rest),
    note:
      source === "rule"
        ? "AI belum aktif, jadi pencarian memakai pencocokan kata kunci sederhana."
        : null,
  };
}

/* -------------------------------------------------------------------------- */
/* Pembatas laju sederhana                                                     */
/* -------------------------------------------------------------------------- */

const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 20;
const hits = new Map<string, { count: number; resetAt: number }>();

export function checkAiSearchRateLimit(key: string): {
  allowed: boolean;
  retryAfterSeconds: number;
} {
  const now = Date.now();
  const entry = hits.get(key);
  if (!entry || entry.resetAt <= now) {
    hits.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return { allowed: true, retryAfterSeconds: 0 };
  }
  if (entry.count >= RATE_MAX) {
    return { allowed: false, retryAfterSeconds: Math.ceil((entry.resetAt - now) / 1000) };
  }
  entry.count += 1;
  return { allowed: true, retryAfterSeconds: 0 };
}

/** Untuk pengujian. */
export function resetAiSearchRateLimit(): void {
  hits.clear();
}
