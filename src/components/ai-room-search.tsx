"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowRight, MapPin, Search, Sparkles, Users } from "lucide-react";
import { Badge, Button, Card, Input, cn } from "@/components/ui";
import type { RoomSearchResponse } from "@/server/ai/room-search";

const EXAMPLES = [
  "Ruangan 30 orang besok jam 10 butuh proyektor",
  "Studio foto dengan pencahayaan alami",
  "Ruang kelas untuk 40 mahasiswa lusa pagi",
  "Aula untuk 100 orang selama 4 jam",
];

function formatDate(value: string | null): string | null {
  if (!value) return null;
  const [year, month, day] = value.split("-");
  if (!year || !month || !day) return value;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return new Intl.DateTimeFormat("id-ID", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Asia/Makassar",
  }).format(date);
}

export function AiRoomSearch() {
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<RoomSearchResponse | null>(null);

  async function run(text: string) {
    const trimmed = text.trim();
    if (trimmed.length < 3 || loading) return;

    setQuery(trimmed);
    setLoading(true);
    setError(null);

    try {
      const response = await fetch("/api/ai/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: trimmed }),
      });
      const payload = await response.json().catch(() => null);

      if (!response.ok) {
        const message =
          payload?.error?.message ??
          "Pencarian gagal diproses. Coba lagi atau gunakan filter biasa di bawah.";
        setError(message);
        setData(null);
        return;
      }

      setData(payload.data as RoomSearchResponse);
    } catch {
      setError("Tidak dapat menghubungi server. Periksa koneksi lalu coba lagi.");
      setData(null);
    } finally {
      setLoading(false);
    }
  }

  const filters = data?.filters;
  const activeFilters = filters
    ? [
        filters.capacityMin ? `minimal ${filters.capacityMin} orang` : null,
        formatDate(filters.date),
        filters.startTime
          ? `${filters.startTime}${filters.durationHours ? ` (${filters.durationHours} jam)` : ""} WITA`
          : null,
        ...filters.keywords.slice(0, 4),
      ].filter((value): value is string => Boolean(value))
    : [];

  return (
    <Card className="p-4 sm:p-5">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-700 ring-1 ring-inset ring-brand-200">
          <Sparkles className="h-4 w-4" aria-hidden />
        </span>
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-ink-900">Cari ruangan dengan bahasa sehari-hari</h2>
          <p className="mt-0.5 text-xs text-ink-500">
            Tulis kebutuhan Anda seperti mengobrol. Sistem mencarikan ruangan yang muat dan
            masih kosong pada waktu tersebut.
          </p>
        </div>
      </div>

      <form
        className="mt-4 flex flex-col gap-2 sm:flex-row"
        onSubmit={(event) => {
          event.preventDefault();
          void run(query);
        }}
      >
        <label htmlFor="ai-room-query" className="sr-only">
          Kebutuhan ruangan
        </label>
        <div className="relative flex-1">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400"
            aria-hidden
          />
          <Input
            id="ai-room-query"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            maxLength={300}
            placeholder='Contoh: "ruangan 30 orang besok jam 10 butuh proyektor"'
            className="pl-9"
            aria-describedby="ai-room-query-hint"
          />
        </div>
        <Button type="submit" loading={loading} disabled={query.trim().length < 3}>
          {loading ? "Mencari" : "Cari"}
        </Button>
      </form>
      <p id="ai-room-query-hint" className="mt-1.5 text-[11px] text-ink-400">
        Maksimal 300 karakter. Pencarian ini tidak menyimpan riwayat pertanyaan Anda.
      </p>

      <div className="mt-3 flex flex-wrap gap-1.5" aria-label="Contoh pencarian">
        {EXAMPLES.map((example) => (
          <button
            key={example}
            type="button"
            onClick={() => void run(example)}
            disabled={loading}
            className={cn(
              "rounded-full bg-sand-100 px-2.5 py-1 text-[11px] font-medium text-ink-600",
              "ring-1 ring-inset ring-stone-200 transition hover:bg-sand-200 hover:text-ink-800",
              "disabled:cursor-not-allowed disabled:opacity-60",
            )}
          >
            {example}
          </button>
        ))}
      </div>

      {error ? (
        <p role="alert" className="mt-4 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-800 ring-1 ring-inset ring-rose-200">
          {error}
        </p>
      ) : null}

      <div aria-live="polite" aria-busy={loading} className="mt-4">
        {data ? (
          <div className="space-y-3">
            {activeFilters.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-ink-400">
                  Dipahami sebagai
                </span>
                {activeFilters.map((filter) => (
                  <Badge key={filter} className="bg-brand-50 text-brand-800 ring-brand-200">
                    {filter}
                  </Badge>
                ))}
              </div>
            ) : null}

            <p className="text-xs text-ink-500">
              {data.results.length > 0
                ? `${data.results.length} ruangan paling sesuai`
                : "Tidak ada ruangan yang cocok dengan semua kriteria"}
              {data.source === "ai" ? " · dianalisis AI" : " · mode kata kunci"}
            </p>

            {data.note ? (
              <p className="rounded-lg bg-amber-50 px-3 py-2 text-[11px] text-amber-800 ring-1 ring-inset ring-amber-200">
                {data.note}
              </p>
            ) : null}

            {data.results.length === 0 ? (
              <p className="rounded-lg bg-sand-50 px-3 py-2 text-xs text-ink-600 ring-1 ring-inset ring-stone-200">
                Coba longgarkan kriteria: kurangi jumlah peserta, ganti jam, atau hapus
                permintaan fasilitas tertentu.
              </p>
            ) : (
              <ul className="grid gap-3 sm:grid-cols-2">
                {data.results.map((room) => (
                  <li
                    key={room.id}
                    className="rounded-xl border border-stone-200 bg-white p-3.5 transition-colors hover:border-brand-300"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <Link
                          href={`/ruangan/${room.id}`}
                          className="block truncate text-sm font-semibold text-ink-900 hover:text-brand-800"
                        >
                          {room.name}
                        </Link>
                        <p className="mt-0.5 flex items-center gap-1 text-[11px] text-ink-500">
                          <MapPin className="h-3 w-3" aria-hidden />
                          {room.floor > 0
                            ? `${room.building}, lantai ${room.floor}`
                            : room.building}
                        </p>
                      </div>
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-sand-50 px-2 py-1 text-[11px] font-semibold text-ink-700 ring-1 ring-inset ring-stone-200">
                        <Users className="h-3 w-3 text-ink-400" aria-hidden />
                        {room.capacity > 0 ? `${room.capacity} orang` : "Belum tercatat"}
                      </span>
                    </div>

                    {room.reason ? (
                      <p className="mt-2 text-[11px] leading-relaxed text-ink-600">{room.reason}</p>
                    ) : null}

                    {room.matchedFacilities.length > 0 ? (
                      <ul className="mt-2 flex flex-wrap gap-1">
                        {room.matchedFacilities.slice(0, 3).map((facility) => (
                          <li
                            key={facility}
                            className="rounded-md bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800"
                          >
                            {facility}
                          </li>
                        ))}
                      </ul>
                    ) : null}

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-stone-100 pt-2.5">
                      <span className="text-[11px] text-ink-500">
                        {room.availableHours !== null && room.totalHours !== null
                          ? `${room.availableHours}/${room.totalHours} jam tersedia`
                          : "Ketersediaan per jam ada di detail"}
                      </span>
                      <div className="flex items-center gap-3 text-xs font-medium">
                        <Link
                          href={room.bookingHref ?? `/pengajuan/baru?roomId=${room.id}`}
                          className="inline-flex items-center gap-1 text-brand-700 hover:underline"
                        >
                          Ajukan
                          <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                        </Link>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </div>
    </Card>
  );
}
