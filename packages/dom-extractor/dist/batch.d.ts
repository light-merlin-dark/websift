import type { ExtractionResult } from "./index.js";

export function extractMany(
  pages: ReadonlyArray<{ html: string; url?: string | null }>,
  options?: { workers?: number },
): Promise<Array<{ result: ExtractionResult } | { error: string }>>;
