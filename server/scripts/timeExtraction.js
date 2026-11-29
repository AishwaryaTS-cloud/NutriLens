/**
 * Developer tool: times one label read end to end for a photo, at one or more thinking levels, so you
 * can see whether a slow photo is slow because of image preparation, model reasoning, or the network.
 *
 *   node server/scripts/timeExtraction.js photo.jpg                 (uses GEMINI_THINKING_LEVEL)
 *   node server/scripts/timeExtraction.js photo.jpg minimal low medium high
 *
 * Reads GEMINI_API_KEY / GEMINI_MODEL from the root .env. Each level is one real Gemini request, so it
 * uses free-tier quota. Prints timings, sizes and token counts only: never the key or the label text.
 */
import dotenv from 'dotenv';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createGeminiClient } from '../../ai/gemini/geminiClient.js';
import { extractLabel } from '../../ai/gemini/labelExtractor.js';
import { parseEnv } from '../config/env.js';
import { prepareImage } from '../utils/imagePrep.js';

dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)) });

const [file, ...levelArgs] = process.argv.slice(2);
if (!file) {
  console.error('Usage: node server/scripts/timeExtraction.js <photo.jpg|png|webp> [minimal|low|medium|high ...]');
  process.exit(1);
}

const env = parseEnv(process.env);
if (!env.geminiApiKey) {
  console.error('GEMINI_API_KEY is not set in .env.');
  process.exit(1);
}

const original = readFileSync(file);
const t0 = performance.now();
const prepared = await prepareImage(original);
console.log(`image: ${(original.length / 1024).toFixed(0)} KB in -> ${prepared.width}x${prepared.height}, ${(prepared.buffer.length / 1024).toFixed(0)} KB sent, contrast stretch: ${prepared.enhanced}, preparation ${Math.round(performance.now() - t0)} ms`);
console.log(`model: ${env.geminiModel}   timeout budget: ${env.geminiTimeoutMs} ms\n`);

for (const level of levelArgs.length ? levelArgs : [env.geminiThinkingLevel]) {
  const entries = [];
  const logger = { info: (m, meta) => entries.push({ m, ...meta }), warn: (m, meta) => entries.push({ m, ...meta }), error: () => {} };
  const client = createGeminiClient({ apiKey: env.geminiApiKey, model: env.geminiModel, timeoutMs: env.geminiTimeoutMs, logger });
  const started = performance.now();
  try {
    const result = await extractLabel({ client, buffer: prepared.buffer, mimeType: prepared.mimeType, thinkingLevel: level });
    const r = entries.find((e) => e.m === 'gemini response') ?? {};
    console.log(`${level.padEnd(8)} ${String(Math.round(performance.now() - started)).padStart(6)} ms   tokens: prompt ${r.promptTokens ?? '?'}, thinking ${r.thoughtTokens ?? '?'}, output ${r.outputTokens ?? '?'}   status: ${result.status}`);
  } catch (err) {
    console.log(`${level.padEnd(8)} ${String(Math.round(performance.now() - started)).padStart(6)} ms   FAILED: ${err.code ?? err.name}`);
  }
}
