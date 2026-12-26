[Mozilla PDF.js 6.5.438](https://github.com/mozilla/pdf.js/releases/tag/v6.5.438) browser components for local PDF previews.

The upstream pdfjs-6.5.438-legacy-dist.zip has SHA-256
`55138aa33b5f1f6f68809895338b947f395f344eb6381d424b2420d6daa6a844`.
The display and worker modules in build/ were minified with esbuild 0.27.3
using `--minify --format=esm --legal-comments=inline` and a source notice.
The CMaps, standard fonts, ICC profile and WebAssembly image decoders are
from web/ in that archive. See LICENSE and the licenses in each directory.
The scripting sandbox, QuickJS and viewer application are omitted.
