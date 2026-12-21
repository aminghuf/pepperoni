export interface Env {
  DB: D1Database;
  AI: Ai;
  EMAIL?: { send(message: Record<string, unknown>): Promise<{ messageId: string }> };
  DEEPSEEK_API_KEY?: string;
  ADMIN_PASSWORD?: string;
  SESSION_SECRET?: string;
  TELEGRAM_BOT_TOKEN?: string;
  /** Optional free key from openalex.org for the weekly older-papers slot. */
  OPENALEX_API_KEY?: string;
  /** "1" = fake LLM output (local development and tests). */
  MOCK_LLM?: string;
  /** "1" = fake embeddings (local development and tests). */
  MOCK_AI?: string;
  /** "1" = use a bundled sample listing instead of arXiv/Hugging Face. */
  MOCK_SOURCES?: string;
}

export interface Candidate {
  id: string;
  title: string;
  abstract: string;
  authors: string[];
  categories: string[];
  announce_type?: string;
  hf_upvotes?: number;
  code_url?: string | null;
  thumb_url?: string | null;
}

export interface LangSummary {
  tldr: string;
  why: string;
  simple: string;
  problem: string;
  method: string;
  results: string;
  limitations: string;
  takeaway: string;
}

export interface Summary {
  en: LangSummary;
  /** Persian version; absent until generated (on demand, or always if configured). */
  fa?: LangSummary | null;
  tags: string[];
  glossary: { term: string; en: string; fa: string }[];
  difficulty: number;
  read_minutes: number;
}

export interface ItemRow {
  id: string;
  run_date: string;
  rank: number;
  status: string;
  attempts: number;
  deep: number;
  title: string;
  abstract: string;
  authors: string;
  categories: string;
  hf_upvotes: number;
  code_url: string | null;
  thumb_url: string | null;
  score_sim: number;
  score_llm: number;
  score: number;
  topic: string | null;
  reason: string | null;
  summary: string | null;
  embedding: string | null;
  model: string | null;
  prompt_version: string | null;
  created_at: string;
  kind: string;
  year: number | null;
  citations: number | null;
}

export interface Item extends Omit<ItemRow, 'authors' | 'categories' | 'summary' | 'embedding'> {
  authors: string[];
  categories: string[];
  summary: Summary | null;
}

export interface Interest {
  id: number;
  kind: 'topic' | 'exclude' | 'seed';
  label: string;
  description: string;
  weight: number;
  embedding: string | null;
  updated_at: string;
}

export interface RunRow {
  run_date: string;
  status: string;
  stage: string;
  attempts: number;
  stats: string;
  log: string;
  error: string | null;
  tokens_in: number;
  tokens_out: number;
  tokens_cached: number;
  cost_usd: number;
  lease_until: string | null;
  started_at: string | null;
  finished_at: string | null;
  updated_at: string;
}
