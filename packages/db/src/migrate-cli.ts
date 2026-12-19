import { loadConfig } from '@emailbucket/core';
import { runMigrations } from './client.js';

const config = loadConfig();
await runMigrations(config.databaseUrl);
console.warn('Migrations applied.');
