# Third-party notices

Tavi includes interface and screen-relay code adapted from Bot HQ. Copyright (c) 2026 Nick Vasilescu. It uses the MIT licence below. Original Bot HQ artwork is not included. Lucide and Feather attribution is retained below. Source files also keep their attribution comments.

## Bot HQ licence

MIT License

Copyright (c) 2026 Nick Vasilescu

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Lucide

Lucide icons are used through lucide-react, under ISC. Some icons come from Feather under MIT.

ISC License

Copyright (c) 2026 Lucide Icons and Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.


Some Lucide icons are derived from [Feather](https://feathericons.com). Those are under the MIT License:


Copyright (c) 2013-present Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.




## Components installed separately

The package lock files record the exact versions and licence labels. Packages are installed by each user; their original licence files and notices must remain with them. A built installer must also carry its bundled dependency notices. This list does not relicense third-party code as Tavi code.

| Component | Licence or terms |
|---|---|
| Hermes Agent, pinned by box/install-hermes.sh | Separate upstream program; retain its upstream licence and notices with its installation. It is not copied into this source release. |
| yt-dlp, pinned by box/install-lookups.sh | The Unlicense. Fetched from its own release page at setup and checked against a fixed sum. It is not copied into this source release. |
| Deno, pinned by box/install-lookups.sh | MIT. Fetched from its own release page at setup and checked against a fixed sum. It is not copied into this source release. |
| Node.js v22.24.0 (with its npm), pinned by box/install-node.sh | MIT for Node.js; its build carries its own LICENSE file listing the licences of the parts it includes, kept with it in /opt/lh/node. Fetched from nodejs.org at setup and checked against a fixed sum. It is not copied into this source release. |
| Document tools on the bots' computers, installed by box/setup.sh: python3-pip, python3-venv, python3-fitz (PyMuPDF), python3-pypdf, python3-reportlab, python3-pil (Pillow), python3-docx, python3-openpyxl, qpdf and poppler-utils | Installed from Ubuntu's own package archive at setup; none is copied into this source release. python3-fitz (PyMuPDF) is AGPL-3.0: review its terms before distributing a copy that includes it. qpdf is Apache-2.0; poppler-utils is GPL-2.0-or-later; pypdf and reportlab are BSD; the rest are under the licences shipped with their Ubuntu packages. |
| last30days research engine (mvanhorn/last30days-skill), one fixed commit, pinned by box/install-lookups.sh | MIT, Copyright (c) 2026 Matt Van Horn. Only its scripts folder is fetched at setup, with its LICENSE file kept beside it. It is not copied into this source release. It includes a vendored search client under MIT, Copyright (c) 2025 Peter Steinberger, which Tavi does not use. |
| Claude Agent SDK | Provider terms; lock file says SEE LICENSE IN README.md. Not covered by the Tavi MIT licence. |
| Playwright and its MCP server | Apache-2.0 |
| TypeScript | Apache-2.0 |
| dotenv | BSD-2-Clause |
| web-push and noVNC | MPL-2.0; preserve file notices and make covered source available when distributing built copies. |
| ws, Zod and tsx | MIT |
| React, React DOM, React Markdown, remark-gfm, Zustand and three.js | MIT |
| barcode-detector 3.2.4 and zxing-wasm 3.1.7 (the phone's barcode reading) | MIT, Copyright (c) 2023 Ze-Zheng Wu; the reader's .wasm is built from ZXing-C++ and its bindings under Apache-2.0. See Barcode reading below. |
| type-fest 5.10.0, tagged-tag 1.0.0 and @types/emscripten 1.41.6 | MIT (type-fest: MIT OR CC0-1.0); TypeScript types only, not part of the built app. |
| Vite and its React plugin | MIT |
| Electron and electron-builder | MIT; Electron also includes Chromium and other component notices. |
| Geist and Geist Mono | SIL Open Font License 1.1; see ui/src/shared/fonts/LICENSES.md and retain the font packages’ licence files when bundling. |
| Lucide React | ISC, with some Feather-derived icons under MIT, reproduced above. |
| MediaPipe Tasks Vision (@mediapipe/tasks-vision 1.2.3) | Apache-2.0. Its WebAssembly is copied into the built phone app by the build, from the installed package. |
| three-gpu-pathtracer 0.0.27 and three-mesh-bvh 0.9.18 | MIT, Copyright (c) 2021 and 2018 Garrett Johnson. Installed by npm at exact versions; the licence text is the LICENSE file installed with each. |
| dxf-parser 1.1.2, with loglevel 1.9.2 installed with it | MIT, Copyright (c) 2015 GDS Storefront Estimating; loglevel MIT, Copyright (c) 2013 Tim Perry. Installed by npm at exact versions; the licence text is the file installed with each. |
| Replicad 1.2.1 (the CAD engine's library) | MIT. It depends on opentype.js 2.0.0 (MIT), flatbush 4.9.0 (ISC) and @types/opentype.js 1.3.10 (MIT), installed with it. See The CAD engine below. |
| replicad-opencascadejs 1.2.1 (Open CASCADE Technology built as WebAssembly) | LGPL-2.1-only, with the Open CASCADE exception. Installed by npm as a separate, unmodified library and loaded from its own files at run time, on the PC only. See The CAD engine below. |

Python requirements include PyMuPDF, python-docx, openpyxl, Pillow, pillow-heif, lxml, et_xmlfile and typing_extensions. PyMuPDF is available under AGPL or commercial terms; installing or distributing it requires reviewing those terms for the intended use. These separately installed programs are not covered by the Tavi licence. Blender, Ubuntu, Chrome for Testing, Xvnc, Openbox and optional desktop applications retain their own licences; installers must keep their original notices. No browser binaries, Python packages, Linux image, books or model-provider credentials are copied by this source exporter.

## Health at a glance

Every outside piece the Health area uses, its licence, and whether it is in this copy or fetched onto the user's PC.
Each has its own notice below. The joined-up lines, the export's zip writer and every figure are Tavi's own code.

| Piece | Licence | In this copy, or fetched |
|---|---|---|
| Exercise list (free-exercise-db: names, muscles, equipment, instructions), in src/training/library.json | Unlicense (public domain) | In this copy; its own pictures are not used |
| Exercise pictures (Open Exercise Illustrations), 137 exercises in ui/public/training/ | CC0 1.0 | In this copy, unchanged |
| MediaPipe Tasks Vision 1.2.3 (the face tracker's code and WebAssembly) | Apache-2.0 | Installed with the app's packages; served from the app's own files |
| MediaPipe Face Landmarker model, ui/src/shared/checks/face_landmarker.task | Apache-2.0 | In this copy, with the licence beside it |
| barcode-detector 3.2.4 and zxing-wasm 3.1.7 (Scan) | MIT; the reader's WebAssembly Apache-2.0 | Installed with the app's packages; served from the app's own files |
| OpenWeight 0.13.0 converters (ported) and schema files in tests/fixtures/openweight/ | Apache-2.0 | Ported code in src/training/transfer.ts; schema files and licence in this copy |
| ppg-js (ideas, parameters, two recordings in tests/fixtures/body/) | MIT | Two recordings (frame times and mean colours only) in this copy |
| Australian food data (AFCD Release 3, AUSNUT 2023, FSANZ) | FSANZ data user licence (CC BY-SA 3.0 AU based) | Never included: fetched onto the PC by scripts/eating/fetch-food-data.mjs |
| Open Food Facts product figures | Open Database Licence | Never included: looked up one barcode at a time and kept on the PC |
| LZFSE reference decoder (ported, for Record3D recordings' depth frames), src/body/scan/lzfse.ts; its block writer ported for the tests, tests/unit/lzfse-encode.ts | BSD-3-Clause (Apple Inc.) | Ported code in this copy, the notice at the top of each file |

## The exercise library

The gym's exercise library (src/training/library.json, built by scripts/training/make-library.mjs) takes its names, muscles, equipment, levels and instructions from free-exercise-db, released into the public domain under the Unlicense: "This is free and unencumbered software released into the public domain. Anyone is free to copy, modify, publish, use, compile, sell, or distribute this software, either in source code form or as a compiled binary, for any purpose, commercial or non-commercial, and by any means." Its own pictures are not used. The spoken short names (aliases) and the matching of pictures are Tavi's.

The exercise pictures in ui/public/training/ are from Open Exercise Illustrations, dedicated to the public domain under CC0 1.0 Universal. Its makers say they were drawn with AI image models and checked by eye, not by a coach; only pictures that clearly match an exercise are included, unchanged.

## Barcode reading

The phone's Scan page reads barcodes with barcode-detector (https://github.com/Sec-ant/barcode-detector) and its engine zxing-wasm (https://github.com/Sec-ant/zxing-wasm), both Copyright (c) 2023 Ze-Zheng Wu, MIT. The engine's zxing_reader.wasm is served from the app's own files; it is built from ZXing-C++ (https://github.com/zxing-cpp/zxing-cpp) and zxing-wasm's C++ bindings, both under the Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0). The packages' type definitions depend on type-fest and tagged-tag, Copyright (c) Sindre Sorhus, MIT (type-fest also CC0-1.0), and @types/emscripten, Copyright (c) Microsoft Corporation, MIT. The MIT licence of each:

> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Food data (fetched, not included)

The food log's figures come from the Australian Food Composition Database (AFCD) Release 3 and AUSNUT 2023, © Food Standards Australia New Zealand, under FSANZ's data user licence (https://www.foodstandards.gov.au/science-data/monitoringnutrients/afcd/datauserlicenceagreement), a licence based on Creative Commons Attribution-ShareAlike 3.0 Australia. They are not distributed with Tavi: scripts/eating/fetch-food-data.mjs fetches them onto the user's PC and converts them there. The app shows "Based on Australian food composition data, FSANZ", the titles, the licence address, that the data was converted and portions worked out by the app, FSANZ's limitation of data statement and that the data is Australian; FSANZ does not endorse Tavi. Product figures come from Open Food Facts (https://world.openfoodfacts.org), under the Open Database Licence: looked up one barcode at a time and kept on the user's PC, never included.

## OpenWeight

The gym's import and export (src/training/transfer.ts) port parts of the OpenWeight converters (openweight 0.13.0, github.com/radupana/openweight, tools/converters): Strong's and Hevy's CSV column names and aliases, how the two are told apart, their set-type markers, the date and duration formats they read, Hevy's kg and lb columns, how rows are grouped into workouts, and the table of common app exercise names (exercise-mappings.json). Tavi changed them: a time with no zone is read as the owner's local time, decimal commas and semicolon-separated files are read, Strong's W, D and F set markers are read, and each common name points at an exercise in Tavi's library. The OpenWeight schema files (workout-log, workout-template and program) are copied unchanged into tests/fixtures/openweight/ to check Tavi's exports, with a full copy of the licence beside them in tests/fixtures/openweight/LICENSE. OpenWeight is under the Apache License, Version 2.0: you may not use those files except in compliance with the License; a copy is at http://www.apache.org/licenses/LICENSE-2.0 and in that folder. They are distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.

## LZFSE

The body scan reads a Record3D recording's depth frames, which are LZFSE-compressed. src/body/scan/lzfse.ts is a TypeScript port of the decoder in Apple's reference implementation (https://github.com/lzfse/lzfse: lzfse_decode_base.c, lzfse_fse.c and .h, lzvn_decode_base.c, lzfse_internal.h), decoder only; tests/unit/lzfse-encode.ts ports the reference encoder's block writer, for the tests only. Record3D's own reader was read to learn the recording's layout (it is LGPL); none of its code is used. The LZFSE licence:

Copyright (c) 2015-2016, Apple Inc. All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.

3. Neither the name of the copyright holder(s) nor the names of any contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

## Published numerical sources

The calculators retain source addresses and the attribution required by the data they use. In src/shared/calc/ncc.ts the retained line is: © Commonwealth of Australia and the States and Territories 2022, published by the Australian Building Codes Board (CC BY-ND 4.0). Only numerical facts and clause identifiers are used there. No Standards Australia document is supplied. User-supplied books and documents remain the user’s responsibility and are excluded from this edition.

## ppg-js

The morning check's working-out (src/body/pulse.ts) adapts ideas and parameters from ppg-js: the filter band, the beat-shape check (each beat correlated with the mean of the others, after Orphanidou et al. 2015, with its 0.6 threshold) and the 5% clipped-pixel rule. Two of its real iPhone recordings are kept, as frame times and mean colours only, in tests/fixtures/body/ppg-js-iphone-200s.json and tests/fixtures/body/ppg-js-iphone-195s-slow-breathing.json, for the tests. ppg-js uses the MIT licence below.

MIT License

Copyright (c) 2021 Marko Lalovic

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## MediaPipe Face Landmarker model

The eye check, the face check and the vision test run Google's MediaPipe Face Landmarker in the phone's browser. Its model file, ui/src/shared/checks/face_landmarker.task (float16, version 1: a face detector, the face mesh with irises and the blendshapes model; 3,758,596 bytes, sha256 64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff), is copied unchanged into this source release. Google publishes it under the Apache License 2.0 (on the model's card; the file itself carries no licence words). A copy of that licence is kept beside it in ui/src/shared/checks/face_landmarker.LICENSE.txt. Copyright Google LLC and the MediaPipe Authors. The app serves the model and the package's WebAssembly from its own files; the package's own usage counts are refused inside the page and never sent.

## Roof straight skeleton

The roof maker's hip roofs on outlines whose corners are not all right angles, and on walls at different pitches, are worked out with the weighted straight skeleton from roof-simulator by xdze2 (https://github.com/xdze2/roof-simulator, src/geometry/skeleton.ts at commit d4a598f). It is copied unchanged into src/workshop/vendor/xdze2-straight-skeleton.ts, with this notice at its top; Tavi's own src/workshop/roof-angled.ts reads its output. It uses the MIT licence below.

MIT License

Copyright (c) 2026 xdze2

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## The CAD engine (Replicad and Open CASCADE Technology)

Tavi uses Open CASCADE Technology through the replicad-opencascadejs package, and Replicad (https://github.com/sgenoud/replicad) on top of it, to work out joints, rounded and chamfered edges, holes and curved outlines as exact solids. Tavi makes use of facilities provided by the Open CASCADE Technology software (https://dev.opencascade.org).

- Both are installed by npm as separate, unmodified packages: replicad 1.2.1 and replicad-opencascadejs 1.2.1, recorded at exact versions in package.json and package-lock.json. No Open CASCADE Technology or Replicad source code is copied into this source release; Tavi's own code (src/cad) only calls them. They run on the PC, in a worker loaded on first use from the installed package's own files, and are never sent to the phone or the browser.
- replicad-opencascadejs is under the GNU Lesser General Public License, version 2.1 (LGPL-2.1-only); the licence text is the LICENSE file installed with the package. Open CASCADE Technology itself is distributed under LGPL 2.1 with the Open CASCADE exception (version 1.0), which the package's LICENSE file does not repeat. The exception asks for a prominent notice in supporting documentation that a work "makes use of or is based on facilities provided by the Open CASCADE Technology software"; this section is that notice.
- Anyone who hands out a built copy with the packages included (an installer, or a folder with node_modules) must keep the package's LICENSE file with it, give this notice, keep the WebAssembly a separate, replaceable file that is loaded at run time (as Tavi does), and offer the corresponding source: Open CASCADE Technology's source for the version it was built from, and replicad-opencascadejs at its git commit 5e4ad9bb5a35bb9ae0571e91c25fa1897ba0570c (the package's own record of its source; its build scripts name the opencascade.js 3.1.0 build images).
- Replicad, Copyright 2023 QuaroTech Sàrl, is under the MIT licence (the LICENSE file installed with it, the same terms as the MIT licence quoted under Barcode reading above). Its library bundle includes code from opentype.js, Copyright (c) 2020 Frederik De Bleser (MIT), and flatbush, Copyright (c) 2022 Vladimir Agafonkin (ISC, the same terms as the Lucide licence above), whose own packages and licence files are installed beside it.

## Release review

These notices are taken from the working third-party file, source attribution comments and package lock metadata, without contacting outside services. Review the licence files of dependencies when assembling a binary distribution; this source notice is not a substitute for those files.
