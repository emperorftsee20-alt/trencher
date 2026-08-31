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
};

export default nextConfig;
