#!/usr/bin/env node
// Creates a single-use pairing code (valid 30 minutes) for connecting a desktop app to the relay.
// Usage (from relay/):  node scripts/pair-code.mjs [--config wrangler.toml] [--minutes 30] [--label "Manager PC"]
//        revoke all paired computers:  node scripts/pair-code.mjs --revoke-all
// The code is printed to YOUR terminal only. Only its hash is stored in D1. It stops working once used.
import { createHash, randomInt } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const config = arg('--config', 'wrangler.toml');
const db = /database_name\s*=\s*"([^"]+)"/.exec(fs.readFileSync(config, 'utf8'))?.[1];
if (!db) throw new Error(`No database_name in ${config}`);
const run = (sql) => execFileSync('npx', ['-y', 'wrangler@4', 'd1', 'execute', db, '--remote', '--config', config, '--command', sql], { stdio: ['ignore', 'pipe', 'inherit'] });

if (process.argv.includes('--revoke-all')) { run('UPDATE app_keys SET revoked = 1'); console.log('All paired computers revoked. Pair again with a new code.'); process.exit(0); }

const A = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const code = Array.from({ length: 10 }, () => A[randomInt(32)]).join('');
const hash = createHash('sha256').update(`pair|${code}`).digest('hex');
const minutes = Math.min(24 * 60, Math.max(5, Number(arg('--minutes', '30'))));
const expires = new Date(Date.now() + minutes * 60_000).toISOString();
const label = String(arg('--label', 'desktop')).replace(/'/g, '').slice(0, 60);
run(`INSERT INTO pair_codes (code_hash, label, expires_at) VALUES ('${hash}', '${label}', '${expires}')`);
console.log(`\nPairing code: ${code.slice(0, 5)}-${code.slice(5)}   (single use, expires ${expires})\nEnter it in the app: Setup → "Connect the guard form" → Pairing code → Pair this computer.\n`);
