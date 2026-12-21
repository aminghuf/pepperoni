export { normalizeSummary, mockSummary } from '../src/prompts';
import { extractJSON } from '../src/llm';
export const extractJSONSafe = (s: string) => extractJSON<unknown>(s);
