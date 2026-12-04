/**
 * Benchmarks the LOCAL Ollama model on this computer against the synthetic example week.
 *   npm run bench:ollama            (Ollama must be running; model must be downloaded)
 * Reports health, latency, how often the output passes the safety validation, and the mode used.
 * Synthetic data only. Nothing leaves this computer (loopback only).
 */
import os from 'node:os';
import { DEFAULT_SITE_CONFIG } from '../src/core/config';
import { DEFAULT_AI_CONFIG, aiHealth, narrate } from '../src/core/ai/ollama';
import { openDb } from '../src/store/db';
import { ingest } from '../src/store/pipeline';
import { snapshotAndFacts } from '../src/store/snapshot';
import { syntheticExampleWeek, syntheticPriorWeek, EXAMPLE_WEEK } from '../fixtures/synthetic';

async function main() {
  const cfg = DEFAULT_SITE_CONFIG;
  const runs = Number(process.argv[2] ?? 5);
  const ai = { ...DEFAULT_AI_CONFIG, enabled: true, model: process.env.DSV_AI_MODEL ?? 'qwen3:4b', approvedModels: [process.env.DSV_AI_MODEL ?? 'qwen3:4b'] };
  const db = openDb(':memory:');
  for (const e of syntheticPriorWeek(cfg)) ingest(db, cfg, e);
  for (const e of syntheticExampleWeek(cfg).envelopes) ingest(db, cfg, e);
  const { facts, snapshot } = snapshotAndFacts(db, cfg, 'weekly', EXAMPLE_WEEK, '2026-11-30T19:00:00.000Z', 'demo');
  const health = await aiHealth(ai);
  const out: any = { machine: { platform: process.platform, arch: process.arch, cpus: os.cpus()[0]?.model, cores: os.cpus().length, memGB: Math.round(os.totalmem() / 2 ** 30) }, model: ai.model, health, runs: [] as any[] };
  if (!health.ok) { console.log(JSON.stringify(out, null, 2)); console.error(`\nOllama not ready: ${health.detail}`); process.exit(2); }
  for (let i = 0; i < runs; i++) {
    const t = Date.now();
    const n = await narrate(facts, snapshot, { ...ai, requestTimeoutMs: 180_000 });
    out.runs.push({ run: i + 1, millis: Date.now() - t, mode: n.mode, fallbackReason: n.fallbackReason ?? null });
  }
  const ms = out.runs.map((r: any) => r.millis).sort((a: number, b: number) => a - b);
  out.summary = { passedValidation: out.runs.filter((r: any) => r.mode === 'ollama').length, of: runs, minMs: ms[0], medianMs: ms[Math.floor(ms.length / 2)], maxMs: ms[ms.length - 1], modelDigest: health.modelDigest, ollamaVersion: health.version };
  console.log(JSON.stringify(out, null, 2));
}
main().catch((e) => { console.error(e); process.exit(1); });
