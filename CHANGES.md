# CHANGES: real-life image extraction fix

Branch: `feature/real-life-image-extraction-fix` (based on `main` at 5fb24c4).

## Modified (12)
| File | Change |
|---|---|
| `ai/gemini/geminiClient.js` | Model-aware request settings (`describeModel`, `resolveThinkingLevel`): `thinkingConfig.thinkingLevel` for Gemini 3+, `temperature` only for older/unknown models. `GEMINI_TIMEOUT_MS` is now one budget for the whole call (a retry only starts if 8 s remain). Retries without the thinking setting if a model answers 400, and remembers that only if the retry succeeds. Logs time and token counts (never content). |
| `ai/gemini/labelExtractor.js` | Prompt section "REAL-WORLD PHOTOS" (clutter, tilt/rotation, glare, panels on other sides); all accuracy rules unchanged. `extractLabel` accepts and forwards `thinkingLevel`. Response schema unchanged. |
| `server/config/env.js` | New `GEMINI_THINKING_LEVEL` (minimal/low/medium/high, default `low`). |
| `server/server.js` | Passes the thinking level to the extractor; warns at startup if `GEMINI_TIMEOUT_MS` > 90000. |
| `server/services/scanService.js` | Timeout message now says what to do next (same 504 / `GEMINI_TIMEOUT`). Logs preparation time, sent image size and whether the contrast stretch ran. |
| `server/utils/imagePrep.js` | Automatic contrast stretch only for dim/low-contrast photos (measured on a 256 px copy); result gains `enhanced`. Resize, EXIF rotation, flatten, JPEG q90 unchanged. |
| `client/src/services/apiError.js` | Proxy-level 504/408/413 and Axios timeouts get specific messages; error codes unchanged. |
| `client/src/services/apiError.test.js` | 4 new tests. |
| `client/src/pages/Scan.jsx` | After 25 s of reading, the hint explains the wait and suggests a closer photo. |
| `server/tests/env.test.js` | 3 new tests for `GEMINI_THINKING_LEVEL`. |
| `.env.example` | Documents `GEMINI_THINKING_LEVEL` and the timeout ceiling. |
| `docs/SETUP.md` | Same, plus how to run the timing script. |

## New (5)
| File | Purpose |
|---|---|
| `server/tests/geminiRealLife.test.js` | 20 tests: request body per model family, 400 fallback, time budget, logs, prompt, timeout message. |
| `server/tests/imagePrepRealLife.test.js` | 10 tests: phone-size, tilted, EXIF, aspect ratios, formats, dim vs clean images. |
| `server/scripts/timeExtraction.js` | Developer tool: times one photo at chosen thinking levels. |
| `FEATURE-REPORT.md` | Root cause, implementation, tests, deployment. |
| `CHANGES.md` | This file. |

No `package.json`, lockfile, auth, scoring, allergen, comparison, history or API-contract file was changed.
