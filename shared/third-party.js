// Third-party software and data that ship with Kept, with the licence terms the notices screen
// must show. The ffmpeg build script reads its version and configure line from here, so what is
// built and what is declared cannot drift apart.

export const FFMPEG_VERSION = '7.1.5'
export const FFMPEG_SOURCE_URL = `https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz`
export const FFMPEG_SOURCE_SHA256 = 'de668509caf9e35e3cd162473441fdb29538c6d96ed080292b3cf9e6fc5d558f'

// Audio decoding only, under the LGPL v2.1 or later: no GPL or non-free part, no external library,
// no network, no video, no encoder other than raw PCM for the pipe to the analyser.
export const FFMPEG_CONFIGURE = Object.freeze([
  '--disable-gpl',
  '--disable-nonfree',
  '--disable-version3',
  '--disable-everything',
  '--disable-autodetect',
  '--disable-network',
  '--disable-doc',
  '--disable-debug',
  '--disable-shared',
  '--enable-static',
  '--disable-ffplay',
  '--disable-ffprobe',
  '--disable-avdevice',
  '--disable-swscale',
  '--enable-protocol=file,pipe',
  '--enable-demuxer=mp3,flac,mov,ogg,wav,aiff,aac',
  '--enable-parser=mpegaudio,flac,aac,vorbis,opus',
  '--enable-decoder=mp3,mp3float,flac,aac,alac,vorbis,opus,pcm_u8,pcm_s8,pcm_s16le,pcm_s16be,pcm_s24le,pcm_s24be,pcm_s32le,pcm_s32be,pcm_f32le,pcm_f32be,pcm_f64le,pcm_f64be',
  '--enable-filter=aresample,aformat,anull,atrim',
  '--enable-encoder=pcm_f32le',
  '--enable-muxer=pcm_f32le',
])

export const NAVIDROME_VERSION = '0.64.2'

// Kept's own key at AcoustID, registered at https://acoustid.org/new-application for non-commercial use. It names the
// application and is not a secret. Without it songs are not recognised by their sound and fpcalc is not shipped.
export const ACOUSTID_APPLICATION_KEY = '0sqEcYRRFd'
// The programs the Chromaprint project publishes, with the checksums of its release page.
export const FPCALC_VERSION = '1.6.2'
export const FPCALC_DOWNLOAD = `https://github.com/acoustid/chromaprint/releases/download/v${FPCALC_VERSION}`
export const FPCALC_ARCHIVES = Object.freeze(
  Object.fromEntries(
    [
      ['darwin-arm64', 'macos-arm64.tar.gz', 'f3bc56cb42d89a01237bb3f3629329e4ec75f7c1b0217acf6e9bf952ac47979b'],
      ['darwin-x64', 'macos-x86_64.tar.gz', '5f7b21964163e9e1719ca76d89e71873e2bdba87e9c01d1bcb06da67132da2bb'],
      ['linux-arm64', 'linux-arm64.tar.gz', '3aa1498126ed272d805bc9d081c77965c9e1e1a0891bb112c13b56ef2ad47bad'],
      ['linux-x64', 'linux-x86_64.tar.gz', 'c968ad4a0821592a79b158fb2e1f46cbe0a22a0a1dbc0743c67d68e75d15d2bb'],
    ].map(([platform, file, sha256]) => [
      platform,
      Object.freeze({ name: `chromaprint-fpcalc-${FPCALC_VERSION}-${file}`, sha256 }),
    ]),
  ),
)
export const ONNXRUNTIME_WEB_VERSION = '1.20.1'
export const ELECTRON_VERSION = '44.4.5'

// Each notice: what it is, how Kept uses it, its licence and where its source is.
// `terms` are shown as a list; `configure` and `attribution` are shown verbatim.
export const THIRD_PARTY_NOTICES = Object.freeze([
  {
    id: 'navidrome',
    name: 'Navidrome',
    version: NAVIDROME_VERSION,
    licence: 'GPL-3.0',
    use: 'The music server that scans and streams your library. It runs as a separate program next to Kept.',
    source: `https://github.com/navidrome/navidrome/tree/v${NAVIDROME_VERSION}`,
    terms: [
      'Shipped unmodified, as the binary published by the Navidrome project.',
      'Its complete source code is available at the address above, under the GNU General Public License version 3.',
    ],
  },
  {
    id: 'ffmpeg',
    name: 'FFmpeg',
    version: FFMPEG_VERSION,
    licence: 'LGPL-2.1-or-later',
    use: 'Decodes audio for By sound and mood analysis. It runs as a separate program and nothing in Kept is linked with it.',
    source: FFMPEG_SOURCE_URL,
    terms: [
      'The bundled decoder analyses MP3, FLAC, raw AAC, MP4/M4A (AAC or ALAC), Ogg (Vorbis or Opus), and PCM WAV and AIFF.',
      'This software uses code of FFmpeg (https://ffmpeg.org) licensed under the LGPL version 2.1 or later (https://www.gnu.org/licenses/old-licenses/lgpl-2.1.html).',
      'Shipped unmodified. It is built from the source archive above with the configure line below, by desktop/scripts/build-ffmpeg.mjs in the Kept repository.',
      'Built without the GPL and non-free parts (--disable-gpl --disable-nonfree) and without any external library.',
      'You may replace it: Kept runs the ffmpeg file in its resources folder, and any ffmpeg with the same decoders works in its place.',
      'Source offer: the exact source is the archive above. If it is no longer available there, the Kept project provides a copy on request for three years after each release.',
    ],
    configure: `./configure ${FFMPEG_CONFIGURE.join(' ')}`,
  },
  ...(ACOUSTID_APPLICATION_KEY
    ? [
        {
          id: 'chromaprint',
          name: 'Chromaprint',
          version: FPCALC_VERSION,
          licence: 'LGPL-2.1-or-later',
          use: 'Makes the fingerprint that AcoustID recognises a song by. It runs as a separate program and nothing in Kept is linked with it.',
          source: `https://github.com/acoustid/chromaprint/tree/v${FPCALC_VERSION}`,
          terms: [
            'Shipped unmodified, as the fpcalc program published by the Chromaprint project. It contains code of FFmpeg under the LGPL version 2.1 or later.',
            'You may replace it: Kept runs the fpcalc file in its resources folder.',
          ],
        },
      ]
    : []),
  {
    id: 'clap',
    name: 'LAION CLAP HTSAT unfused',
    version: '8fa0f1c6d0433df6e97c127f64b2a1d6c0dcda8a',
    licence: 'Apache-2.0',
    use: 'Maps recordings and descriptions to local By sound results.',
    source: 'https://huggingface.co/laion/clap-htsat-unfused/tree/8fa0f1c6d0433df6e97c127f64b2a1d6c0dcda8a',
    terms: [
      'Kept converts the encoders to ONNX and computes saved phrase vectors. See sound/model-notice.txt and sound/CLAP.md in the app resources.',
    ],
  },
  {
    id: 'onnxruntime-native',
    name: 'ONNX Runtime',
    version: '1.26.0',
    licence: 'MIT',
    use: 'Runs the By sound encoders locally on the CPU.',
    source: 'https://github.com/microsoft/onnxruntime/tree/v1.26.0',
    terms: [
      'Copyright (c) Microsoft Corporation. See sound/ORT-LICENSE and sound/ORT-ThirdPartyNotices.txt in the app resources.',
    ],
  },
  {
    id: 'onnxruntime-web',
    name: 'ONNX Runtime Web',
    version: ONNXRUNTIME_WEB_VERSION,
    licence: 'MIT',
    use: 'Runs the sound model on this computer, in WebAssembly. Nothing is sent anywhere.',
    source: `https://github.com/microsoft/onnxruntime/tree/v${ONNXRUNTIME_WEB_VERSION}`,
    terms: ['Copyright (c) Microsoft Corporation. Licensed under the MIT License.'],
  },
  {
    id: 'openl3',
    name: 'OpenL3',
    version: 'music, 512 dimensions',
    licence: 'MIT (code), CC BY 4.0 (model weights)',
    use: 'The sound model: it turns a second of audio into numbers that are close for music that sounds alike.',
    source: 'https://github.com/marl/openl3',
    terms: [
      'Model weights licensed under the Creative Commons Attribution 4.0 International licence (https://creativecommons.org/licenses/by/4.0/).',
      'Changes: the weights were taken from the PyTorch port at https://github.com/torchopenl3/torchopenl3-models (Apache-2.0) and converted to the ONNX format. The spectrogram step is reimplemented in Kept.',
      'The OpenL3 authors do not endorse Kept.',
    ],
    attribution:
      'Look, Listen and Learn More: Design Choices for Deep Audio Embeddings. Aurora Cramer, Ho-Hsiang Wu, Justin Salamon and Juan Pablo Bello. IEEE ICASSP 2019, pages 3852–3856.',
  },
  {
    id: 'electron',
    name: 'Electron',
    version: ELECTRON_VERSION,
    licence: 'MIT',
    use: 'The application shell. It contains Chromium and Node.js, whose own licences are in the LICENSES.chromium.html file inside the application.',
    source: `https://github.com/electron/electron/tree/v${ELECTRON_VERSION}`,
    terms: ['Copyright (c) Electron contributors, Copyright (c) 2013-2020 GitHub Inc. Licensed under the MIT License.'],
  },
  {
    id: 'butterchurn',
    name: 'Butterchurn and its presets',
    version: '3.0.0-beta.5',
    licence: 'MIT',
    use: 'The music visualizer.',
    source: 'https://github.com/jberg/butterchurn',
    terms: [
      'Copyright (c) Jordan Berg. Licensed under the MIT License. The presets come from the MilkDrop community collection packaged as butterchurn-presets.',
    ],
  },
  {
    id: 'interface',
    name: 'Interface libraries',
    version: '',
    licence: 'MIT, ISC and OFL-1.1',
    use: 'Svelte, Bits UI, subsonic-api, qrcode and clsx build the window. The Inter typeface is used under the SIL Open Font License 1.1.',
    source: 'https://github.com/snaha/kept',
    terms: [
      'Each is used unmodified under its own licence. The exact versions are listed in frontend/pnpm-lock.yaml in the Kept repository.',
    ],
  },
])
