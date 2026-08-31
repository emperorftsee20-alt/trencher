/** CLI wrapper: `npm run db:retention`. Intended for a cron / scheduled job. */

import { runRetention } from './retention';

runRetention()
  .then((result) => {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exit(result.ran ? 0 : 1);
  })
  .catch((e: unknown) => {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(1);
  });
