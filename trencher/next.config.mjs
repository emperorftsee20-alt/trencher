/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // The scanner talks to external HTTP APIs from server code only. Keeping
  // `serverExternalPackages` explicit avoids the bundler trying to trace the
  // postgres driver into the edge runtime.
  serverExternalPackages: ['postgres'],
  // No `eslint` key: Next 16 dropped built-in lint config and warns on it at
  // every boot. Type errors still fail the build, which is the gate that matters.
  typescript: { ignoreBuildErrors: false },
  // Nothing in this app renders `next/image`. `unoptimized` keeps any future
  // `<Image>` from routing its request through `/_next/image`, which on Workers is
  // served by the adapter's own handler (`.open-next/cloudflare/images.js`) — a
  // pass-through fetch with no resizing, so `sharp` is never used at runtime. It
  // still has to be removed before bundling: see scripts/cf-strip-native-image.mjs.
  images: { unoptimized: true },
};

export default nextConfig;
