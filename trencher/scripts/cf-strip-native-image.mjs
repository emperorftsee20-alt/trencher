/**
 * Deletes the native image codecs (`sharp` and its `@img/*` binaries) before the
 * Cloudflare worker bundle is built.
 *
 * `sharp` is installed as an optional dependency of `next` and the only thing
 * that reaches for it is `next/dist/server/image-optimizer.js`. Workers cannot
 * load native `.node` addons, and esbuild refuses to put one in a bundle at all
 * ("No loader is configured for \".node\" files"), so `opennextjs-cloudflare
 * build` fails while sharp is present.
 *
 * Nothing here renders `next/image`, and on Workers `/_next/image` is served by
 * the adapter's own handler (`.open-next/cloudflare/images.js`), which fetches the
 * image and sniffs its content type without resizing it. So sharp has no runtime
 * job on this platform — the adapter simply has no supported switch for excluding
 * it (`CloudflareOverrides` covers caches, queue and skew protection only), and
 * its `handleOptionalDependencies` stub list covers `caniuse-lite`, `critters`,
 * `jimp` and `probe-image-size` but not `sharp`.
 *
 * `npm install --omit=optional` is NOT a substitute: Next 16 lists `sharp` and
 * every `@next/swc-*` native binary in the same `optionalDependencies` block, so
 * omitting them takes the SWC compiler with it and `next build` cannot run.
 *
 * With the packages gone the `require('sharp')` inside image-optimizer becomes
 * unresolvable and esbuild leaves it as dead code that would throw if it were
 * ever reached. `npm install` puts sharp back, so this only shapes the
 * Cloudflare build and not `npm run dev` / `npm run build`.
 */

import { existsSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// `@img` holds only sharp's per-platform prebuilds, so the whole scope goes.
const targets = ['node_modules/sharp', 'node_modules/@img'];

for (const target of targets) {
  const path = join(projectRoot, target);
  if (!existsSync(path)) continue;
  rmSync(path, { recursive: true, force: true });
  console.log(`cf:build — removed ${target} (native addons cannot run on Workers)`);
}
