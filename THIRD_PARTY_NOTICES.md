# Third-party notices

## neuttsjs (native binding, runtime, voices, licenses)

This plugin uses [neuttsjs](https://github.com/querycatai/neuttsjs) 1.0.0 by lion
(querycatai), the Node-API binding for **NeuTTS Mini 1**.

- Binding source code and JavaScript wrapper: **MIT** (see `vendor/neuttsjs/LICENSE`).
- Embedded native runtime `libneutts` 2.0.1 (upstream
  <https://github.com/neuphonic/neutts>, pinned at tag `v2.0.1`, commit
  `508ae30ef672c0c523365d1671fbbd29851ada4d`), bundled voices and runtime data:
  **NeuTTS Open License v1.1** (full text at
  `vendor/neuttsjs/licenses/NeuTTS-Open-License-1.1.txt`).
- The runtime contains third-party components (ggml, ICU, OpenJTalk, sentencepiece,
  pypinyin, jieba and others); their notices ship in `vendor/neuttsjs/licenses/runtime/`.

### License summary (not legal advice)

- Commercial use of the runtime, derivative works and **generated audio outputs** is
  limited to legal entities whose annual revenue does not exceed **USD 1,000,000**.
  Above that threshold a separate license from Neuphonic is required.
- Audio watermarking is **not implemented**: `watermarked` is always `false`.
- No endorsement by Neuphonic is implied.

### What the plugin copies into `build/vendor/neuttsjs/`

`npm run build` copies a trimmed copy of the `neuttsjs@1.0.0` npm package (downloaded
from the npm registry):

| Entry | Contents |
| --- | --- |
| `index.js`, `package.json`, `lib/` | JavaScript wrapper (MIT) |
| `addon/neuttsjs.node` | Prebuilt native addon from the `neuttsjs` 1.0.0 GitHub Release for the current platform/arch (verified against the SHA-256 below) |
| `data/neutts-data/` | Runtime text-front-end data, including `zh_g2p.bin` (14.4 MB) |
| `voices/` | 22 built-in `.mtv` voices, `voices.json` and `VOICES.md` with dataset provenance (FLEURS CC BY 4.0, Mozilla Common Voice CC0) |
| `licenses/` | NeuTTS Open License v1.1 and third-party runtime notices |

Pinned addon SHA-256 values (`addon/neuttsjs.node`, release `1.0.0`):

| Platform | SHA-256 |
| --- | --- |
| `win32-x64` | `f67f27b92e7991abed77ef65e28632dceb7dba713e5069a88a36c6fb1e9943da` |
| `win32-arm64` | `46e71fec6967914c7b7e413209e5e05042f423643fcc721300897681407ed733` |
| `win32-ia32` | `460b2c116ba47f0c3b5030b9f046d42f8610f5e6d944e25b0630b6b0102bd1cc` |
| `darwin-x64` | `d657e9c69b7b5db65c9185f29f148068340f00dc8f736f2784a72cf7c5102174` |
| `darwin-arm64` | `387fc6b429f574d126aa78db4acaeef0885074c61a3979beb30b494ed4498e67` |
| `linux-x64` | `d153a65f44fc5fee6eafe16efb2176146e0f49114056e73226ff99a5f5dedc78` |
| `linux-arm64` | `dcde180184f92a73201ed8adee1d91b8c8ee31f9d02b14788f61ab7d5c438fcb` |
| `linux-arm` | `bcc88d1228bd2c4131ba12554fd8be81d322b2a466611c66c7ecbf8c3e3b40ea` |

## NeuTTS Mini 1 model weights (NOT bundled)

The GGUF model files are **not** included in this repository or in `build/`. They are
gated on Hugging Face and downloaded by the user after accepting the NeuTTS Open
License v1.1 (`npm run fetch-models -- --accept-license`).

- Repository: `neuphonic/neutts-mini-1`
- Pinned revision: `0d00c58515ae2063ef41a9781a64005a0bab6ed0`
- Files downloaded by default (CPU-only, no voice cloning):
  - `neutts-backbone-q8_0.gguf` — 54,083,840 bytes — SHA-256 `03385d49ed39ff33cb560cb996b4d687c2bd504d9f9cc4bc1e829ee6deb7c119`
  - `neutts-decoder-q8_0.gguf` — 24,452,704 bytes — SHA-256 `3d08dd4dc9ba827b15aa14dc6e3f84bf5fee78d72f4e70ceb204090025bdc72d`
- Optional Japanese dictionary (`--japanese`): files under `japanese/` from the same
  pinned revision (about 107 MB; `japanese/sys.dic` is 103,073,776 bytes).
- Not used by this plugin: `neutts-voice-encoder-q8_0.gguf` (voice cloning).

The manifest with sizes and SHA-256 values comes from `vendor/neuttsjs/lib/models.json`.

## Time stretching

`src/time-stretch.ts` is an original implementation of classic WSOLA (Waveform
Similarity Overlap-Add) written for this plugin. It does not include third-party
code. It is used because neither neuttsjs nor the official NeuTTS runtime
(`runtime/include/neutts.h`: `n_threads`, `data_dir`, `neural_engine`, `telemetry`,
`reserved`) exposes a speed or pitch parameter.

## Adapted code

- `src/planner.ts`'s duration estimate mirrors `estimateDuration` from
  `neuttsjs/lib/text.js` (MIT) so sentence planning stays a pure, testable function
  without loading the native addon. The long-sentence splitting logic is a local
  adaptation of the same module's clause/unit/character splitting.
- The Obsidian integration (`src/main.ts`, `src/controller.ts`, `src/markdown.ts`,
  `src/buffer-policy.ts`, `src/ui.ts`, `src/settings.ts`, build and install scripts)
  is adapted from the author's own `obsidian-mili-tts` plugin (MIT). The WebAssembly
  worker from that plugin is not used here; synthesis runs in the neuttsjs native
  addon instead.
