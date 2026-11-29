# Feature report: real-life image extraction fix (504 on phone photos)

## 1. Root cause
What is **verified from the code and your screenshots**:
- The message "Reading the label took too long..." exists in exactly one place: `GEMINI_TIMEOUT` in `server/services/scanService.js`. The browser shows the JSON `message` of the API, so the 504 was produced **by your Express server**, not by Vercel or Render.
- That error is raised when the server's own call to Gemini exceeds `GEMINI_TIMEOUT_MS` (45 s default).
- Hosting limits are far above it, so they were not the cutoff: Vercel proxied requests allow up to 120 s (vercel.com/docs/limits), Render allows long requests (documented as 100 minutes), the browser waits 100 s.
- Image size is not what makes Gemini slow: on Gemini 3 an image costs a fixed token budget (1,120 by default) whatever its pixel size (ai.google.dev media-resolution). Your prep already caps images at 2048 px.
- The request set no thinking level. Gemini 3.x thinks by default at `medium` (documented), and `max_output_tokens` includes thinking tokens. It also forced `temperature: 0`, which Gemini 3.x ignores and future models reject.
- `gemini-3.5-flash` (your `.env`) is deprecated and automatically routed to `gemini-3.6-flash`.

What is **probable but not measured** (I cannot call Gemini from here): cluttered, tilted photos make the model reason much longer under the default effort, pushing some reads past 45 s; clean cropped labels need little reasoning, which matches "works for downloaded images". To confirm on your own photo and key:
`node server/scripts/timeExtraction.js photo.jpg minimal low medium high` (prints preparation time, sent size, total time and thinking tokens per level). The new server log line `gemini response` gives the same numbers in production.

## 2. What changed (see CHANGES.md for per-file detail)
- **Thinking effort** is set to `low` by default (`GEMINI_THINKING_LEVEL`), model-aware: Gemini 3+ only; "minimal" falls back to "low" where unsupported; older/unknown models are requested exactly as before; if a model refuses the setting, the request is retried without it.
- **One time budget**: `GEMINI_TIMEOUT_MS` now covers the whole call. Previously a timeout-free 5xx retry could add a second full window.
- **Prompt** now teaches the model about cluttered frames, tilt/rotation, glare, and panels on other sides, without loosening the "never guess" rules.
- **Dim photos** get an automatic contrast stretch; clean and well-lit images are untouched.
- **Errors/UX**: actionable timeout message (same 504 contract), clear messages for proxy timeouts, and a "taking longer than usual" hint after 25 s.

## 3. How real-life photos are handled
- Background clutter, tilt, rotation, curved packs: handled by the model through the prompt. No deskew or crop is done server-side, and none was added (no new dependency; picture left as shot).
- Aspect ratios and EXIF rotation: already handled by existing prep, now covered by tests.
- Poor light: contrast stretch (heuristic threshold 35, tuned on synthetic images only).

## 4. Environment / deployment
- Optional new variable `GEMINI_THINKING_LEVEL` (default `low`). Set on Render if you want a different value.
- Keep `GEMINI_TIMEOUT_MS` <= 90000 on Render (a startup warning fires above it).
- `GEMINI_MODEL`: `gemini-3.5-flash` still works (auto-routed). I did not change it. Before moving to a newer model, check in AI Studio that it has a free tier for your key; I could not confirm that for 3.6/3.8 (the pricing page I could read predates them).
- `vercel.json`, Render settings, CORS, cookies: unchanged.

## 5. Tests actually run (Linux sandbox)
| Check | Result |
|---|---|
| Backend `node --test` baseline (before changes) | 433 / 433 pass |
| Backend after changes | **466 / 466 pass** (33 new) |
| Client `node --test` baseline | 110 / 110 |
| Client after changes | **114 / 114 pass** (4 new) |
| Mutation check of the new Gemini tests | 3 deliberate bugs, each caught |
| Client compile check (esbuild bundle of `src/main.jsx`) | succeeds |
| Synthetic image checks (clean, 4000x3000 cluttered/tilted, dim, EXIF 6) | as designed: 3.4 MB -> 803 KB at 2048x1536; dim photo stretched and visibly clearer; clean untouched |

Caveats about the sandbox: the ZIP's `node_modules` held Windows-only binaries, so I temporarily added a Linux Sharp to my scratch `node_modules` (not shipped). Without it, `imagePrep.test.js` cannot load on Linux, which was the only baseline failure. **`vite build` could not run** here (Windows-only Rollup), so the esbuild bundle is a substitute, not the production build. No lint script exists in the project.

## 6. Not tested / remaining limitations
- No live Gemini call, so the real latency gain and the exact REST casing of `thinkingLevel` are unverified. The 400-fallback protects against a rejected setting.
- Not tested with real phone photos, in a browser, or on Render.
- Extreme cases (very small label in a wide shot, heavy glare) may still need a closer retake. A client-side downscale or a crop-then-reread pass were considered and not added to keep the change minimal.
- Photos above 5 MB are still rejected by the existing limit (`MAX_UPLOAD_MB`, max 10).
- Render's free tier has 0.1 CPU, so image preparation is slower there than in my sandbox.
