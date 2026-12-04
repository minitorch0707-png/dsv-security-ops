// Fails if forbidden material is tracked in Git: real data, secrets, certificates, models, databases, operational output.
import { execFileSync } from 'node:child_process';
const files = execFileSync('git', ['ls-files'], { encoding: 'utf8' }).split('\n').filter(Boolean);
const banned = [
  [/\.(sqlite|sqlite3|db)(-wal|-shm)?$/i, 'database file'],
  [/\.(pfx|p12|pem|key|cer|crt)$/i, 'certificate or key'],
  [/(^|\/)\.env(\..*)?$/i, 'environment secrets'],
  [/\.(gguf|safetensors|bin)$/i, 'model weights / binary blob'],
  [/(^|\/)(real-scans|reports-out|data)\//i, 'operational data folder'],
  [/\.(pdf|xlsx|xls|docx)$/i, 'document export (only samples/ synthetic PDFs are allowed)'],
];
const allowPdf = (f) => /^samples\/.*(DEMO|EXAMPLE).*\.pdf$/.test(f) || f === 'samples/forms-export-SAMPLE.xlsx';
const problems = [];
for (const f of files) for (const [re, why] of banned) if (re.test(f) && !(why.startsWith('document') && allowPdf(f))) problems.push(`${f}: ${why}`);
// Fixtures must use reserved example domains only.
const fx = execFileSync('git', ['grep', '-nIE', '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}', '--', 'fixtures', 'test', 'samples'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean)
  .filter((l) => !/@(example\.(test|com|org|net)|corp\.example)\b/.test(l.replace(/[^@]*@/, '@')) && !/@(vitejs|types|azure)\//.test(l));
problems.push(...fx.map((l) => `non-example email in fixtures/tests: ${l.slice(0, 160)}`));
if (problems.length) { console.error('Data guard FAILED:\n' + problems.join('\n')); process.exit(1); }
console.log(`Data guard OK (${files.length} tracked files checked)`);
