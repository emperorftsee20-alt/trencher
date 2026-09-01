/**
 * OpenNext adapter config for Cloudflare Workers.
 *
 * No `incrementalCache` override on purpose: every page and route in this app
 * sets `dynamic = 'force-dynamic'` (the store changes on every scanner tick, so
 * a cached response is always a lie). With nothing to cache there is no reason
 * to provision an R2 bucket, which the default template would require.
 */

import { defineCloudflareConfig } from '@opennextjs/cloudflare/config';

export default defineCloudflareConfig({});
