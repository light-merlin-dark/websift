export interface ExtractOptions {
  url?: string | null;
  mode?: "article" | "main_content";
  format?: "text" | "markdown";
  trace?: boolean;
  frontmatter?: boolean;
}

export interface ExtractionTraceBlock {
  id: number;
  tag: string;
  text: string;
  bodyScore: number;
  fields: string[];
}

export interface ExtractionResult {
  modelVersion: string;
  isArticle: boolean;
  isArticleConfidence: number;
  title: string | null;
  titleConfidence: number;
  authors: string[];
  authorConfidences: number[];
  bylineConfidence: number;
  authorPresence: number | null;
  publishedAt: string | null;
  publishedAtRaw: string | null;
  publishedAtConfidence: number;
  bodyText: string | null;
  markdown?: string | null;
  bodyConfidence: number;
  bodyBlockIds: number[];
  trace?: {
    blocks: ExtractionTraceBlock[];
    fieldBlocks: { title: number[]; author: number[]; date: number[]; body: number[] };
  };
}

export interface BatchItemResult<T = Omit<ExtractionResult, "modelVersion">> {
  status: "ok";
  result: T;
}

export interface BatchItemError {
  status: "error";
  error: { code: string; message: string };
}

export interface BatchResult<T = Omit<ExtractionResult, "modelVersion">> {
  modelVersion: string;
  results: (BatchItemResult<T> | BatchItemError)[];
}

export class ExtractError extends Error {
  readonly code: string;
  constructor(code: string, message: string);
}

export const modelVersion: string;
export function extract(html: string, options?: ExtractOptions): Promise<ExtractionResult>;
export function extractWithWeights(html: string, weightBytes: Uint8Array, options?: ExtractOptions): ExtractionResult;
export function extractMany(htmls: string[], options?: ExtractOptions): Promise<BatchResult>;
