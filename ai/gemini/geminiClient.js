/**
 * Minimal Gemini REST client (official Gemini API, generateContent). Uses the built-in fetch, so
 * no SDK dependency. The API key is sent in a header (never in the URL) and never logged.
 * Server-side only: the key must never reach the browser.
 */
export class GeminiError extends Error {
  /** @param {'GEMINI_NOT_CONFIGURED'|'GEMINI_QUOTA'|'GEMINI_UNAVAILABLE'|'GEMINI_AUTH'|'GEMINI_MODEL'|'GEMINI_TIMEOUT'|'GEMINI_BLOCKED'|'GEMINI_BAD_RESPONSE'|'GEMINI_LIMIT'} code */
  constructor(code, message, { status, retryAfterSeconds } = {}) {
    super(message);
    this.name = 'GeminiError';
    this.code = code;
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

const BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

function toGeminiError(err) {
  if (err instanceof GeminiError) return err;
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return new GeminiError('GEMINI_TIMEOUT', 'Gemini took too long to answer.');
  return new GeminiError('GEMINI_UNAVAILABLE', 'Gemini could not be reached.');
}

/** Accepted values for the thinking effort of Gemini 3 and later models. */
export const THINKING_LEVELS = Object.freeze(['minimal', 'low', 'medium', 'high']);

/**
 * What a model accepts in generationConfig, judged from its id (no network call).
 *  - Gemini 3 and later ignore `temperature` and will reject it in future generations, so it is only
 *    sent to older (and unrecognised) models, exactly as before.
 *  - `thinkingLevel` is the documented thinking control from Gemini 3 on. Older and unrecognised
 *    models are left untouched. Image-generation, live, speech and robotics variants are skipped.
 *  - "minimal" is not available on Pro models, Gemini 3.8 or Gemini 4 ("low" is used instead).
 */
export function describeModel(model) {
  const id = String(model ?? '').toLowerCase();
  const match = /^gemini-(\d+)/.exec(id);
  const major = match ? Number(match[1]) : 0;
  return {
    acceptsTemperature: major < 3,
    supportsThinkingLevel: major >= 3 && !/image|live|tts|robotics/.test(id),
    supportsMinimal: !/pro|^gemini-3\.8|^gemini-4/.test(id),
  };
}

/** The thinkingLevel to send for this model, or undefined to leave the model's own default. */
export function resolveThinkingLevel(model, requested) {
  const level = String(requested ?? '').toLowerCase();
  if (!THINKING_LEVELS.includes(level)) return undefined;
  const traits = describeModel(model);
  if (!traits.supportsThinkingLevel) return undefined;
  return level === 'minimal' && !traits.supportsMinimal ? 'low' : level;
}

// A second attempt after a temporary server error is only started when at least this much of the
// time budget is left, so one request can never run past GEMINI_TIMEOUT_MS in total.
const MIN_RETRY_MS = 8000;

export function classifyHttpError(status, bodyText) {
  let reason = '';
  try {
    const parsed = JSON.parse(bodyText);
    reason = String(parsed?.error?.status ?? '');
  } catch { /* body is not JSON */ }
  if (status === 429 || reason === 'RESOURCE_EXHAUSTED') return new GeminiError('GEMINI_QUOTA', 'The Gemini free-tier quota or rate limit was reached.', { status });
  if (status === 401 || status === 403 || reason === 'PERMISSION_DENIED' || reason === 'UNAUTHENTICATED') return new GeminiError('GEMINI_AUTH', 'The Gemini API key was rejected.', { status });
  if (status === 404) return new GeminiError('GEMINI_MODEL', 'The configured Gemini model was not found.', { status });
  if (status === 400) return new GeminiError(reason === 'FAILED_PRECONDITION' ? 'GEMINI_AUTH' : 'GEMINI_BAD_RESPONSE', 'Gemini rejected the request.', { status });
  return new GeminiError('GEMINI_UNAVAILABLE', 'Gemini is temporarily unavailable.', { status });
}

/**
 * @param {{ apiKey?: string, model: string, timeoutMs?: number, fetchImpl?: typeof fetch,
 *           retryDelayMs?: number, dailyLimit?: number, now?: () => Date, logger?: object }} options
 */
export function createGeminiClient({ apiKey, model, timeoutMs = 45000, fetchImpl = globalThis.fetch, retryDelayMs = 800, dailyLimit = 0, now = () => new Date(), clock = Date.now, logger } = {}) {
  let counterDay = '';
  let counter = 0;
  // Set when a model refuses the thinking setting: later requests then go without it.
  let thinkingRejected = false;

  function countCall() {
    const day = now().toISOString().slice(0, 10);
    if (day !== counterDay) {
      counterDay = day;
      counter = 0;
    }
    if (dailyLimit > 0 && counter >= dailyLimit) {
      throw new GeminiError('GEMINI_LIMIT', 'The daily Gemini request limit set for this app was reached.');
    }
    counter += 1;
  }

  async function post(body, attemptTimeoutMs) {
    const response = await fetchImpl(`${BASE_URL}/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(attemptTimeoutMs),
    });
    const text = await response.text();
    if (!response.ok) throw classifyHttpError(response.status, text);
    return text;
  }

  return {
    isConfigured: Boolean(apiKey),
    model,
    /**
     * Sends one generateContent request and returns the parsed JSON object produced by the model.
     * `parts` = Gemini content parts (text and/or inlineData). `schema` = responseSchema.
     */
    async generateJson({ systemInstruction, parts, schema, temperature = 0, maxOutputTokens = 8192, thinkingLevel }) {
      if (!apiKey) throw new GeminiError('GEMINI_NOT_CONFIGURED', 'GEMINI_API_KEY is not set.');
      countCall();
      const startedAt = clock();
      const timeLeft = () => timeoutMs - (clock() - startedAt);
      const generationConfig = { maxOutputTokens, responseMimeType: 'application/json', responseSchema: schema };
      if (describeModel(model).acceptsTemperature) generationConfig.temperature = temperature;
      const level = thinkingRejected ? undefined : resolveThinkingLevel(model, thinkingLevel);
      if (level) generationConfig.thinkingConfig = { thinkingLevel: level };
      const body = {
        systemInstruction: { parts: [{ text: systemInstruction }] },
        contents: [{ role: 'user', parts }],
        generationConfig,
      };
      let text;
      try {
        let retriedServerError = false;
        let droppedThinking = false;
        for (;;) {
          try {
            // GEMINI_TIMEOUT_MS is the budget for the whole call, retries included.
            text = await post(body, Math.max(1000, timeLeft()));
            // Only now is it certain the thinking setting was the problem (the same request passed without it).
            if (droppedThinking) {
              thinkingRejected = true;
              logger?.warn('gemini does not accept the thinking setting for this model; sending requests without it', { model, thinkingLevel: level });
            }
            break;
          } catch (err) {
            const failure = toGeminiError(err);
            // A 400 may mean the model does not know the thinking setting: try once more without it.
            if (failure.status === 400 && generationConfig.thinkingConfig) {
              droppedThinking = true;
              delete generationConfig.thinkingConfig;
              continue;
            }
            // One retry for a temporary server error, only when enough of the time budget remains.
            if (failure.code === 'GEMINI_UNAVAILABLE' && failure.status !== undefined && !retriedServerError && timeLeft() >= MIN_RETRY_MS) {
              retriedServerError = true;
              await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
              continue;
            }
            throw failure;
          }
        }
      } catch (err) {
        const failure = toGeminiError(err);
        logger?.warn('gemini request failed', { code: failure.code, status: failure.status, ms: clock() - startedAt, thinkingLevel: level ?? null });
        throw failure;
      }

      let envelope;
      try {
        envelope = JSON.parse(text);
      } catch {
        throw new GeminiError('GEMINI_BAD_RESPONSE', 'Gemini sent a response that could not be read.');
      }
      // Numbers only (never the image or the answer): lets you see where the time and tokens go.
      const usage = envelope?.usageMetadata;
      logger?.info('gemini response', {
        model,
        ms: clock() - startedAt,
        thinkingLevel: level ?? null,
        promptTokens: usage?.promptTokenCount,
        thoughtTokens: usage?.thoughtsTokenCount,
        outputTokens: usage?.candidatesTokenCount,
      });
      if (envelope?.promptFeedback?.blockReason) throw new GeminiError('GEMINI_BLOCKED', 'Gemini declined to process this image.');
      const candidate = envelope?.candidates?.[0];
      const finish = candidate?.finishReason;
      if (finish && !['STOP', 'FINISH_REASON_UNSPECIFIED'].includes(finish)) {
        throw new GeminiError(['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'IMAGE_SAFETY', 'RECITATION'].includes(finish) ? 'GEMINI_BLOCKED' : 'GEMINI_BAD_RESPONSE', `Gemini stopped early (${finish}).`);
      }
      const output = (candidate?.content?.parts ?? []).map((part) => part.text ?? '').join('').trim();
      if (!output) throw new GeminiError('GEMINI_BAD_RESPONSE', 'Gemini returned an empty answer.');
      try {
        const parsed = JSON.parse(output.replace(/^```(?:json)?\s*|\s*```$/g, ''));
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
        return parsed;
      } catch {
        throw new GeminiError('GEMINI_BAD_RESPONSE', 'Gemini returned malformed JSON.');
      }
    },
  };
}
