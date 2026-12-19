# Display style costs

At `bef5a08`, keep all four styles, Inter and Bits UI. Simplify Button and
Slider class construction in a separate change. A plain Svelte prototype
saved **22,108 gzip bytes** in the common entry script. These are size
measurements only. They do not establish a frame rate or startup improvement.

## Production build comparison

On macOS arm64 with Node 22.21.0 and pnpm 11.1.3, use the frozen frontend
lockfile and run `pnpm --dir frontend build --outDir ../.audit-results/baseline`.
Repeat with a fresh output directory for each temporary variant below.
Measure the emitted assets/index-*.js and assets/index-*.css separately,
using file lengths and Python `len(gzip.compress(data, compresslevel=9, mtime=0))`.
Vite embeds the build machine's LAN address or localhost. Keep that value
stable across variants. Absolute byte counts may vary slightly by machine.
Exclude workers, deferred visualizer chunks and external stubs. These gzip
estimates allow comparisons across builds. Desktop local files need no HTTP gzip.

| Variant | JS bytes | JS gzip | CSS bytes | CSS gzip |
| --- | ---: | ---: | ---: | ---: |
| Baseline | 704289 | 228279 | 156636 | 27131 |
| Baseline without Inter import in main.ts | 704289 | 228280 | 154690 | 26547 |
| Direct Button classes | 663177 | 214865 | 156636 | 27131 |
| Direct plus clsx only | 635455 | 206303 | 156636 | 27131 |
| Plain arrays | 635089 | 206171 | 156636 | 27131 |

Starting again from baseline with Inter, make these cumulative edits in
`frontend/src/lib/ui/` for the last three rows.

1. Replace Button's tailwind-variants factory and inferred types with literal
   unions and a function returning `cn-button cn-button-variant-${variant} cn-button-size-${size}`.
   Keep prop defaults, anchor and button behavior, refs and caller classes.
2. In utils.ts return `clsx(inputs)` directly from cn, bypassing tailwind-merge.
3. Return the input array for Svelte class handling with only a type import
   from clsx. Remove Slider utility strings while retaining cn-slider names,
   data slots and Bits UI. This last step saved just 132 gzip bytes.

The deltas include changed strings, shared code and minification. They are
not independent package sizes. All four styles share the entry script.

## What affects rendering

The compiled CSS and [component rules](../frontend/src/components.css)
use cn-button, the six variant hooks and xs, sm and lg size classes across
the combined stylesheets. Only Coss defines secondary, destructive and lg
rules. Default and icon sizes have no dedicated size selector.
Slider styling targets data slots, including focus-visible on the thumb.
The emitted CSS has no matching Tailwind rules for the wrappers' layout,
selection, disabled or orientation utilities such as inline-flex, shrink-0,
touch-none and data-vertical:flex-col. The variant factory also assembles
real hooks. Preserve those hooks. The merge step handles utility conflicts
that the current stylesheets do not need.

[Bits UI](../frontend/src/lib/ui/library-select.svelte) supplies combobox
interaction and the [slider primitive](../frontend/src/lib/ui/slider.svelte)
owns keyboard and pointer behavior. Both remained in every build. No
savings are attributed to replacing those interactions.

## Font requests

Seven WOFF2 subsets total **218,512 bytes** on disk. In a fresh Chromium
session against the production synthetic fixture, Studio, Classic and Neon
loaded zero Inter faces. Switching to Coss loaded one Latin subset,
**48,256 encoded bytes** and **48,556 transfer bytes** in Resource Timing.
The synthetic text exercises only part of the available Unicode ranges.

Follow the [frontend, desktop and browser setup](testing.md) first.
To repeat, serve the baseline directory with MUSIC_AUDIT_ROOT set to its
absolute path using `node frontend/tests/agent/server.mjs`. Open the loopback
URL in an isolated agent-browser session. After the first tile appears,
clear resource timings and increase the buffer to 5000 to avoid losing requests
among cover loads. Set document.documentElement.dataset.components to studio,
classic, neon and coss in that order. Read the computed .browse font family,
wait two frames and await document.fonts.ready after each switch. Count
loaded faces and inspect WOFF2 resource entries for transferSize and
encodedBodySize. Only [Coss](../frontend/src/coss.css) selected Inter.
This measures switching in one session, with Coss last, not four cold loads.

No prototype changes ship here. If removing tailwind-variants later, update
optimizeDeps.include in frontend/vitest.config.ts too. Keep the [saved style key](../frontend/src/lib/ui-style.svelte.ts)
and Studio default. Before adopting simpler wrappers, compare button and link
variants, disabled states, visible keyboard focus, selector navigation and
slider input in each style at 1920×1080, 1440×900, 1024×768 and 390×844.
Check saved selection after reload and inspect the screenshots for layout drift.
