# Hugging Face dataset and Space — 2026-12-05

- **Repositories** (account `slavazeph`): `datasets/slavazeph/brainsnn-practice-rooms` (12 authored rooms + one Genesis
  runner) and `spaces/slavazeph/brainsnn-robot-game` (static Space framing `/world/game.html?from=huggingface`).
  Sources live in `huggingface/`; details in `docs/huggingface.md`.
- **Regenerate** with `node scripts/huggingface/build-dataset.mjs`; `tests/world/huggingface.test.mjs` fails when the
  game, planner or Genesis exporter changes a row and the files were not regenerated. `DATASET_DATE` keeps the files
  byte-for-byte reproducible.
- **Uploads are manual.** The cloud container's proxy blocks huggingface.co, so files went up through the Hugging Face
  connector as inline text; check each upload's byte count against the local file.
- **Framing exception:** `/world/game.html` is the only page another site may frame (`FRAMEABLE_PAGES` in
  `src/server/securityHeaders.js`: huggingface.co and *.hf.space, no X-Frame-Options). Adding another frameable page
  is a security decision; the unit test pins the list. In a frame the game opens other pages in a new tab and tags
  events with `embed`.
- **Browser check quirk:** Chromium's Local Network Access check refuses an https page framing a loopback http
  server, so the smoke's framing check launches Chromium with `--disable-features=LocalNetworkAccessChecks`.
- **Not published:** real captures (no face/plate blur yet), models, the website itself.
