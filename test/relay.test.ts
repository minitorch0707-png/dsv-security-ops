import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { startRelay } from '../relay/src/node';
import { CHECKS } from '../src/core/form-schema';

const TOKEN = 'test-feed-token-0123456789abcdef0123';
let base = '', close: () => Promise<void>;
beforeAll(async () => {
  const r = await startRelay({ port: 0, dbFile: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'relay-')), 'r.sqlite'), cfg: { feedToken: TOKEN, maxPerIpPer10Min: 8 } });
  base = r.url; close = r.close;
});
afterAll(() => close());

const good = (over: Record<string, string> = {}) => ({
  guard_name: 'Test Guard (TEST SUBMISSION)', submission_type: 'start_checklist', shift_start_date: '2026-12-01', shift_type: 'weekday_afternoon',
  ...Object.fromEntries(CHECKS.map((c) => [`check.${c.key}`, 'good'])), has_issue: 'no', attestation: 'confirmed', ...over,
});
const post = (answers: object, id = randomUUID(), extra: object = {}) => fetch(`${base}/api/submit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ submissionId: id, answers, ...extra }) });
const feed = (after = 0, token: string | null = TOKEN) => fetch(`${base}/api/feed?after=${after}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });

describe('hosted relay', () => {
  it('serves the public phone form and schema without any credential', async () => {
    const f = await fetch(`${base}/f`); const html = await f.text();
    expect(f.status).toBe(200);
    expect(html).toContain('End-of-Shift Security Checklist');
    expect(html).toMatch(/phone or radio your supervisor/i);
    expect((await fetch(`${base}/form.js`)).status).toBe(200);
    expect((await (await fetch(`${base}/schema.json`)).json()).questions.length).toBeGreaterThan(30);
  });

  it('keeps the response archive private: no feed without the exact token', async () => {
    expect((await feed(0, null)).status).toBe(401);
    expect((await feed(0, 'wrong-token-wrong-token-wrong-token')).status).toBe(401);
    expect((await feed(0, TOKEN.slice(0, -1))).status).toBe(401);
    expect((await fetch(`${base}/api/submissions`)).status).toBe(404);
  });

  it('accepts a valid submission, stamps the server time, and exposes it through the authenticated feed', async () => {
    const before = Date.now();
    const id = randomUUID();
    const r = await post(good(), id);
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.duplicate).toBe(false);
    const items = (await (await feed(0)).json()).items;
    const it = items.find((x: any) => x.id === id);
    expect(it.answers.guard_name).toMatch(/TEST SUBMISSION/);
    expect(Math.abs(Date.parse(it.receivedAt) - before)).toBeLessThan(5000);
    expect(JSON.stringify(it)).not.toMatch(/ipHash|ip_hash/);
  });

  it('is idempotent on retry (same submission id) and ignores a client-supplied timestamp', async () => {
    const id = randomUUID();
    await post(good({ guard_name: 'Retry Guard' }), id);
    const again = await (await post(good({ guard_name: 'Retry Guard' }), id)).json();
    expect(again.duplicate).toBe(true);
    const items = (await (await feed(0)).json()).items.filter((x: any) => x.id === id);
    expect(items).toHaveLength(1);
    expect((await post({ ...good(), receivedAt: '2000-01-01T00:00:00Z' })).status).toBe(422);
  });

  it('rejects invalid submissions with a reason and stores nothing', async () => {
    const n0 = (await (await feed(0)).json()).items.length;
    expect((await post(good({ shift_type: 'nope' }))).status).toBe(422);
    const { guard_name: _g, ...noName } = good();
    const miss = await post(noName);
    expect(miss.status).toBe(422);
    expect((await miss.json()).error).toMatch(/name or employee ID/);
    expect((await post(good({ has_issue: 'yes' }))).status).toBe(422); // issue branch needs the C section answers
    expect((await post(good(), 'not-a-uuid' as any)).status).toBe(400);
    expect((await (await feed(0)).json()).items.length).toBe(n0);
  });

  it('honeypot drops bots silently; rate limit stops floods from one network', async () => {
    const n0 = (await (await feed(0)).json()).items.length;
    const bot = await post(good(), randomUUID(), { website: 'http://spam' });
    expect(bot.status).toBe(200);
    expect((await (await feed(0)).json()).items.length).toBe(n0);
    let last = 200;
    for (let i = 0; i < 12 && last === 200; i++) last = (await post(good({ guard_name: `Flood ${i}` }))).status;
    expect(last).toBe(429);
  });

  it('feed pages with a cursor', async () => {
    const all = (await (await feed(0)).json());
    const mid = all.items[0].seq;
    const rest = (await (await feed(mid)).json()).items;
    expect(rest.every((x: any) => x.seq > mid)).toBe(true);
    expect(all.nextAfter).toBe(all.items[all.items.length - 1].seq);
  });
});

describe('pairing (desktop app registers its own key)', () => {
  it('a single-use code registers a key hash; the key then reads the feed; reuse, expiry and bad codes are refused', async () => {
    const { sqliteStore, startRelay } = await import('../relay/src/node');
    const { pairRelay, testRelay } = await import('../src/adapters/relay/feed');
    const { createHash } = await import('node:crypto');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pair-'));
    const store = sqliteStore(path.join(dir, 'p.sqlite'));
    const r = await startRelay({ port: 0, dbFile: '', store, cfg: { relayLabel: 'PILOT test' } });
    const h = (c: string) => createHash('sha256').update(`pair|${c}`).digest('hex');
    store.addPairCode(h('ABCDE12345'), 't', new Date(Date.now() + 60_000).toISOString());
    store.addPairCode(h('OLDOLD0000'.replace(/O/g, '0')), 't', new Date(Date.now() - 1000).toISOString());
    expect((await fetch(`${r.url}/api/feed`, { headers: { authorization: 'Bearer ' + 'x'.repeat(40) } })).status).toBe(401);
    const p = await pairRelay({ baseUrl: r.url, code: 'abcde-12345', label: 'mac' });
    expect(p.label).toBe('PILOT test');
    const t = await testRelay({ baseUrl: r.url, token: p.key });
    expect(t.ok).toBe(true); expect(t.label).toBe('PILOT test');
    await expect(pairRelay({ baseUrl: r.url, code: 'ABCDE-12345', label: 'again' })).rejects.toThrow(/already used/);
    await expect(pairRelay({ baseUrl: r.url, code: '00000-00000'.replace(/0/g, 'O'), label: 'x' })).rejects.toThrow(/expired|not valid/);
    await expect(pairRelay({ baseUrl: r.url, code: 'ZZZZZ-ZZZZZ', label: 'x' })).rejects.toThrow(/not valid/);
    expect((await fetch(`${r.url}/api/feed`, { headers: { authorization: 'Bearer ' + p.key.slice(0, -1) + (p.key.endsWith('A') ? 'B' : 'A') } })).status).toBe(401);
    void createHash; await r.close();
  });
});
