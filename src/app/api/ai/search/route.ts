import { z } from "zod";
import { ApiError, handleApiError, ok, readJson } from "@/lib/api";
import { requireUser } from "@/server/auth/session";
import { checkAiSearchRateLimit, searchRoomsForQuery } from "@/server/ai/room-search";

const bodySchema = z.object({
  query: z
    .string({ required_error: "Pertanyaan wajib diisi" })
    .trim()
    .min(3, "Tuliskan kebutuhan ruangan minimal 3 karakter")
    .max(300, "Pertanyaan maksimal 300 karakter"),
});

/**
 * Pencarian ruangan bahasa alami.
 *
 * Model hanya mengubah kalimat menjadi filter; penyaringan tetap dilakukan di
 * server memakai data ruangan dan ketersediaan yang sebenarnya.
 */
export async function POST(request: Request) {
  try {
    const user = await requireUser();

    const limit = checkAiSearchRateLimit(user.id);
    if (!limit.allowed) {
      throw new ApiError(
        429,
        "RATE_LIMITED",
        `Terlalu banyak pencarian. Coba lagi dalam ${limit.retryAfterSeconds} detik.`,
      );
    }

    const body = bodySchema.parse(await readJson(request));
    const result = await searchRoomsForQuery(body.query);
    return ok(result);
  } catch (error) {
    return handleApiError(error);
  }
}
