/**
 * Removes EmailBucket's sign-in (password, authenticator app, recovery codes,
 * passkeys and sessions), for when you can't sign in at all. Your accounts and
 * mail are kept. On the next start the server prints a new setup code.
 *
 *   npm run reset-login                                  (from the repo)
 *   docker compose exec server node server/reset-login.js --yes  (in Docker)
 */
import { loadConfig } from '@emailbucket/core';
import { createDb } from '@emailbucket/db';
import { createProviderRegistry } from '@emailbucket/providers';
import { createServices, silentLogger } from '@emailbucket/services';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const say = (line: string) => process.stdout.write(`${line}\n`);
const config = loadConfig(process.env, dirname(fileURLToPath(import.meta.url)));
const { db, close } = createDb(config.databaseUrl);
const services = createServices({
  db,
  registry: createProviderRegistry(),
  masterKey: Buffer.alloc(32), // not used: nothing is decrypted here
  logger: silentLogger,
  publicUrl: config.publicUrl,
});

try {
  if (!process.argv.includes('--yes')) {
    say('This removes the sign-in password, authenticator app, recovery codes and passkeys.');
    say('Your email accounts and messages are kept. Run again with --yes to do it.');
    process.exitCode = 1;
  } else {
    await services.auth.resetAll();
    say('Sign-in was reset. Restart the server; it prints a new setup code.');
  }
} finally {
  await close();
}
