import { describe, expect, it } from 'vitest';
import { AuthSession, describeAuthError, resolveRoles, testAccess, type AccountLike, type AuthResultLike, type PcaLike, type SecureStore } from '../src/adapters/graph/auth';
import { validateProfile, type DeploymentProfile } from '../src/adapters/graph/profile';
import { callApi, type HostServices } from '../src/main/api';
import { applyProfile, callAuth, getProfile } from '../src/main/authApi';
import { openRuntime } from '../src/worker/runtime';
import { seedDemo } from '../src/worker/seed';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TENANT = '11111111-2222-3333-4444-555555555555';
const OTHER = '99999999-2222-3333-4444-555555555555';
const rawProfile = {
  profileVersion: 1, name: 'DSV test', tenantId: TENANT, desktopClientId: 'aaaaaaaa-2222-3333-4444-555555555555', workerClientId: 'bbbbbbbb-2222-3333-4444-555555555555',
  sharePoint: { webUrl: 'https://example.sharepoint.com/sites/secops', siteId: 'example.sharepoint.com,guid1,guid2', intakeListId: 'list-intake', workerStatusListId: 'list-worker' },
  roles: { appRoles: { viewer: 'Ops.Viewer', manager: 'Ops.Manager', admin: 'Ops.Admin' } }, offline: { maxCachedHours: 48 },
};
const profile = (): DeploymentProfile => { const r = validateProfile(rawProfile); if (!r.ok) throw new Error(r.errors.join()); return r.profile; };

function claims(over: Record<string, any> = {}) { return { tid: TENANT, preferred_username: 'Manager.One@example.test', name: 'Manager One', roles: ['Ops.Manager'], ...over }; }
function account(over: Partial<AccountLike> & { claims?: any } = {}): AccountLike { return { homeAccountId: 'h1', username: 'manager.one@example.test', tenantId: TENANT, idTokenClaims: over.claims ?? claims(), ...over }; }

class FakePca implements PcaLike {
  accounts: AccountLike[] = [];
  interactive: () => AuthResultLike | Error = () => ({ accessToken: 'tok-1', account: account(), tenantId: TENANT, idTokenClaims: claims() });
  silent: (force?: boolean) => AuthResultLike | Error = () => ({ accessToken: 'tok-2', account: account(), tenantId: TENANT, idTokenClaims: claims() });
  silentCalls = 0;
  getTokenCache() { return { getAllAccounts: async () => this.accounts, removeAccount: async (a: AccountLike) => { this.accounts = this.accounts.filter((x) => x.homeAccountId !== a.homeAccountId); }, serialize: () => JSON.stringify({ accounts: this.accounts }) }; }
  async acquireTokenSilent(r: { force?: boolean; forceRefresh?: boolean }) { this.silentCalls++; const x = this.silent(r.forceRefresh); if (x instanceof Error) throw x; return x; }
  async acquireTokenInteractive() { const x = this.interactive(); if (x instanceof Error) throw x; this.accounts = [x.account!]; return x; }
}
const memStore = (available = true): SecureStore & { data: string | null } => { const s = { data: null as string | null, available: () => available, read: () => s.data, write: (v: string) => { s.data = v; }, clear: () => { s.data = null; } }; return s; };
function mk(opts: { pca?: FakePca; store?: ReturnType<typeof memStore>; clock?: { t: number }; prof?: DeploymentProfile | null } = {}) {
  const pca = opts.pca ?? new FakePca();
  const store = opts.store ?? memStore();
  const clock = opts.clock ?? { t: Date.parse('2026-12-03T15:00:00Z') };
  const prof = opts.prof === undefined ? profile() : opts.prof;
  const session = new AuthSession({
    profile: () => prof,
    createPca: (_p, cache) => { const raw = cache.load(); if (raw) pca.accounts = JSON.parse(raw).accounts ?? pca.accounts; return pca; },
    store, openBrowser: async () => undefined, now: () => new Date(clock.t),
  });
  return { pca, store, clock, session };
}
const err = (code: string, message = code) => Object.assign(new Error(message), { errorCode: code });

describe('deployment profile', () => {
  it('accepts a complete non-secret profile', () => { expect(validateProfile(rawProfile).ok).toBe(true); });
  it('rejects secrets, wrong tenants, non-SharePoint hosts and missing roles', () => {
    const bad = (o: any) => { const r = validateProfile({ ...rawProfile, ...o }); return r.ok ? [] : r.errors.join(' | '); };
    expect(bad({ clientSecret: 'x' })).toMatch(/looks like a secret/);
    expect(bad({ sharePoint: { ...rawProfile.sharePoint, accessToken: 'x' } })).toMatch(/looks like a secret/);
    expect(bad({ tenantId: 'common' })).toMatch(/tenantId must be a GUID/);
    expect(bad({ tenantId: 'organizations' })).toMatch(/tenantId/);
    expect(bad({ sharePoint: { ...rawProfile.sharePoint, webUrl: 'https://evil.example.com/x' } })).toMatch(/sharepoint\.com/);
    expect(bad({ sharePoint: { ...rawProfile.sharePoint, webUrl: 'http://example.sharepoint.com/x' } })).toMatch(/sharepoint\.com/);
    expect(bad({ roles: {} })).toMatch(/roles/);
    expect(bad({ formUrl: 'https://evil.example.com/f' })).toMatch(/formUrl/);
    expect(bad({ offline: { maxCachedHours: 9999 } })).toMatch(/offline/);
    expect(validateProfile('not json').ok).toBe(false);
    expect(validateProfile('[]').ok).toBe(false);
  });
});

describe('role resolution', () => {
  it('maps app roles and implies lower roles', () => {
    expect(resolveRoles({ roles: ['Ops.Admin'] }, profile())).toEqual({ ok: true, roles: ['viewer', 'manager', 'admin'] });
    expect(resolveRoles({ roles: ['Ops.Viewer'] }, profile())).toEqual({ ok: true, roles: ['viewer'] });
  });
  it('maps DSV groups and fails closed on overage or no role', () => {
    const gp = { ...profile(), roles: { groups: { manager: 'cccccccc-2222-3333-4444-555555555555' } } };
    expect(resolveRoles({ groups: ['CCCCCCCC-2222-3333-4444-555555555555'] }, gp)).toMatchObject({ ok: true, roles: ['viewer', 'manager'] });
    expect(resolveRoles({ _claim_names: { groups: 'src1' } }, gp)).toMatchObject({ ok: false, reason: 'groups_overage' });
    expect(resolveRoles({ roles: ['Something.Else'] }, profile())).toMatchObject({ ok: false, reason: 'no_role' });
    expect(resolveRoles(undefined, profile())).toMatchObject({ ok: false });
  });
});

describe('sign-in lifecycle', () => {
  it('connect verifies tenant and roles, and exposes the verified user only', async () => {
    const { session } = mk();
    const st = await session.connect();
    expect(st).toMatchObject({ state: 'signed_in', authorized: true, tenantId: TENANT });
    expect(st.user).toEqual({ upn: 'manager.one@example.test', name: 'Manager One', roles: ['viewer', 'manager'], source: 'entra' });
    expect(JSON.stringify(st)).not.toMatch(/tok-/); // no token ever appears in status
  });
  it('rejects a different tenant and removes the account', async () => {
    const pca = new FakePca();
    pca.interactive = () => ({ accessToken: 't', account: account({ tenantId: OTHER }), tenantId: OTHER, idTokenClaims: claims({ tid: OTHER }) });
    const { session } = mk({ pca });
    const st = await session.connect();
    expect(st.state).toBe('denied'); expect(st.authorized).toBe(false); expect(st.message).toMatch(/different organisation/);
    expect(pca.accounts).toHaveLength(0);
  });
  it('rejects an account without a DSV role', async () => {
    const pca = new FakePca();
    pca.interactive = () => ({ accessToken: 't', account: account(), tenantId: TENANT, idTokenClaims: claims({ roles: [] }) });
    const st = await mk({ pca }).session.connect();
    expect(st.state).toBe('denied'); expect(st.message).toMatch(/not been given a DSV Security Operations role/); expect(pca.accounts).toHaveLength(0);
  });
  it('explains denied consent and a cancelled sign-in without granting access', async () => {
    const pca = new FakePca();
    pca.interactive = () => err('consent_required', 'AADSTS65001: The user or administrator has not consented');
    const a = await mk({ pca }).session.connect();
    expect(a.authorized).toBe(false); expect(a.message).toMatch(/administrator to approve/); expect(a.message).toMatch(/Do not ask to widen/);
    pca.interactive = () => err('user_cancelled', 'User cancelled the flow');
    const b = await mk({ pca }).session.connect();
    expect(b.state).toBe('signed_out'); expect(b.message).toMatch(/cancelled/);
  });
  it('revocation or expiry on refresh removes access immediately', async () => {
    const { session, pca } = mk();
    await session.connect();
    pca.silent = () => err('invalid_grant', 'AADSTS50173: The provided grant has expired due to it being revoked');
    const st = await session.refresh(true);
    expect(st.state).toBe('needs_signin'); expect(st.authorized).toBe(false); expect(session.user()).toBeNull();
    await expect(session.token()).rejects.toThrow(/Not signed in/);
  });
  it('a role removed in Entra takes effect at the next refresh', async () => {
    const { session, pca } = mk();
    await session.connect();
    pca.silent = () => ({ accessToken: 't', account: account(), tenantId: TENANT, idTokenClaims: claims({ roles: ['Ops.Viewer'] }) });
    await session.refresh(true);
    expect(session.user()!.roles).toEqual(['viewer']);
    pca.silent = () => ({ accessToken: 't', account: account(), tenantId: TENANT, idTokenClaims: claims({ roles: [] }) });
    expect((await session.refresh(true)).authorized).toBe(false);
  });
  it('offline: cached records stay readable only inside the approved window', async () => {
    const { session, pca, clock } = mk();
    await session.connect();
    pca.silent = () => err('ENOTFOUND', 'getaddrinfo ENOTFOUND login.microsoftonline.com');
    clock.t += 10 * 3_600_000;
    let st = await session.refresh(true);
    expect(st).toMatchObject({ authorized: true, online: false }); expect(st.message).toMatch(/offline/i);
    clock.t += 39 * 3_600_000; // 49 h since last verification, limit 48 h
    st = await session.refresh(true);
    expect(st.authorized).toBe(false); expect(st.state).toBe('needs_signin');
    expect(session.user()).toBeNull();
  });
  it('restart: identity is re-derived from the protected cache; a lapsed offline window stays locked', async () => {
    const store = memStore(); const clock = { t: Date.parse('2026-12-03T15:00:00Z') }; const pca = new FakePca();
    const first = mk({ store, clock, pca });
    await first.session.connect();
    expect(store.data).toBeTruthy();
    const second = mk({ store, clock, pca: new FakePca() }); // new process, no network
    second.pca.silent = () => err('ENETDOWN', 'network down');
    second.pca.accounts = [account()];
    const st = await second.session.restore();
    expect(st).toMatchObject({ authorized: true, online: false });
    // restart after the window
    clock.t += 49 * 3_600_000;
    const third = mk({ store, clock, pca: new FakePca() });
    third.pca.silent = () => err('ENETDOWN', 'network down');
    third.pca.accounts = [account()];
    expect((await third.session.restore()).authorized).toBe(false);
  });
  it('without OS secure storage nothing is persisted', async () => {
    const store = memStore(false);
    const { session } = mk({ store });
    const st = await session.connect();
    expect(store.data).toBeNull(); expect(st.persistent).toBe(false); expect(st.authorized).toBe(true);
  });
  it('disconnect clears the cache and access', async () => {
    const { session, store, pca } = mk();
    await session.connect();
    const st = await session.disconnect();
    expect(st).toMatchObject({ state: 'signed_out', authorized: false }); expect(store.data).toBeNull(); expect(pca.accounts).toHaveLength(0);
    expect(session.user()).toBeNull();
  });
  it('maps common failures to actionable text', () => {
    expect(describeAuthError(err('x', 'AADSTS50020: User account from identity provider does not exist in tenant')).message).toMatch(/not in the DSV organisation/);
    expect(describeAuthError(err('x', 'AADSTS53003: blocked by Conditional Access')).message).toMatch(/access policy/);
  });
});

describe('access checks', () => {
  const resp = (status: number, body: any = {}) => ({ ok: status < 300, status, json: async () => body });
  async function run(route: (u: string) => any, authorized = true) {
    const { session } = mk(); if (authorized) await session.connect();
    return testAccess({ profile: profile(), status: session.status(), token: async () => 'tok', fetchFn: async (u) => route(u), now: () => new Date('2026-12-03T16:00:00Z') });
  }
  it('reports four separate checks, all ok on a healthy tenant', async () => {
    const checks = await run((u) => u.includes('list-worker') ? resp(200, { fields: { HeartbeatUtc: '2026-12-03T15:50:00Z', Host: 'WORKER01', LastRunOk: 'true' } }) : u.includes('/items?') ? resp(200, { value: [{ fields: { ReceivedAtUtc: '2026-12-03T14:00:00Z' } }] }) : resp(200, { displayName: 'DSV Shift Intake' }));
    expect(checks.map((c) => [c.id, c.state])).toEqual([['account', 'ok'], ['sharepoint', 'ok'], ['intake', 'ok'], ['worker', 'ok']]);
  });
  it('403 on SharePoint blocks the dependent checks and tells the user what to ask IT', async () => {
    const checks = await run(() => resp(403));
    expect(checks.find((c) => c.id === 'sharepoint')).toMatchObject({ state: 'fail' });
    expect(checks.find((c) => c.id === 'sharepoint')!.fix).toMatch(/Sites\.Selected/);
    expect(checks.find((c) => c.id === 'intake')!.state).toBe('unknown');
  });
  it('empty intake and a silent worker are surfaced', async () => {
    const checks = await run((u) => u.includes('list-worker') ? resp(200, { fields: { HeartbeatUtc: '2026-12-03T10:00:00Z' } }) : u.includes('/items?') ? resp(200, { value: [] }) : resp(200, { displayName: 'x' }));
    expect(checks.find((c) => c.id === 'intake')).toMatchObject({ state: 'warn' });
    expect(checks.find((c) => c.id === 'worker')).toMatchObject({ state: 'fail' });
  });
  it('not signed in → account fails and the rest are unknown', async () => {
    const checks = await run(() => resp(200), false);
    expect(checks.map((c) => c.state)).toEqual(['fail', 'unknown', 'unknown', 'unknown']);
  });
});

describe('main-process enforcement for the DSV environment', () => {
  const host: HostServices = { saveFile: async () => '/x', pdfFromHtml: async () => Buffer.from(''), pickFile: async () => null, openExternal: async () => undefined, relaunch: () => undefined, demoIntakeUrl: () => null };
  const mkRt = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsv-auth-')); process.env.DSV_OPS_DATA_DIR = dir; return { dir, rt: openRuntime('dsv') }; };
  const unsigned = { upn: 'unsigned', name: 'Not signed in', roles: [] as any, source: 'unsigned' as const };

  it('an unsigned user cannot read cached DSV records, export, or change settings', async () => {
    const { rt, dir } = mkRt();
    for (const m of ['overview', 'publications', 'search', 'record', 'exceptions', 'outbox', 'audit', 'export', 'saveSettings', 'runCycle', 'exceptionAction', 'setup', 'whoami']) {
      await expect(callApi(rt, unsigned, host, m, {})).rejects.toThrow(/does not allow/);
    }
    rt.close(); fs.rmSync(dir, { recursive: true, force: true });
  });
  it('a viewer can read but not export, change settings or act; a manager can act but not change settings', async () => {
    const { rt, dir } = mkRt();
    const viewer = { upn: 'v@example.test', name: 'V', roles: ['viewer'] as any, source: 'entra' as const };
    const manager = { upn: 'm@example.test', name: 'M', roles: ['viewer', 'manager'] as any, source: 'entra' as const };
    await expect(callApi(rt, viewer, host, 'publications', {})).resolves.toBeDefined();
    await expect(callApi(rt, viewer, host, 'export', { kind: 'exceptions' })).rejects.toThrow(/does not allow/);
    await expect(callApi(rt, viewer, host, 'exceptionAction', {})).rejects.toThrow(/does not allow/);
    await expect(callApi(rt, manager, host, 'saveSettings', {})).rejects.toThrow(/does not allow/);
    await expect(callApi(rt, manager, host, 'export', { kind: 'exceptions' })).resolves.toBeDefined();
    rt.close(); fs.rmSync(dir, { recursive: true, force: true });
  });
  it('profile import writes Graph settings, is audited, and cannot be replaced by a non-admin', async () => {
    const { rt, dir } = mkRt();
    const pca = new FakePca();
    const session = new AuthSession({ profile: () => getProfile(rt), createPca: () => pca, store: memStore(), openBrowser: async () => undefined });
    const file = path.join(dir, 'profile.json'); fs.writeFileSync(file, JSON.stringify(rawProfile));
    const ctx = { rt, session, host: { ...host, pickFile: async () => file }, firstRun: false, providedProfileText: () => null };
    const r: any = await callAuth(ctx, 'auth.importProfile', {});
    expect(r.ok).toBe(true);
    expect(rt.app.sync).toMatchObject({ source: 'graph', graph: { tenantId: TENANT, intakeListId: 'list-intake' } });
    expect(rt.app.notifications.channel).toBe('none');
    expect((rt.db.prepare("SELECT COUNT(*) c FROM audit_events WHERE action='deployment_profile_imported'").get() as any).c).toBe(1);
    await expect(callAuth(ctx, 'auth.importProfile', {})).rejects.toThrow(/Only a signed-in administrator/);
    // a profile with a secret is refused with a readable error and nothing changes
    const bad = path.join(dir, 'bad.json'); fs.writeFileSync(bad, JSON.stringify({ ...rawProfile, clientSecret: 'x' }));
    const ctx2 = { ...ctx, host: { ...host, pickFile: async () => bad } };
    const s2 = new AuthSession({ profile: () => null, createPca: () => pca, store: memStore(), openBrowser: async () => undefined });
    const rt2 = openRuntime('dsv', { dbFile: ':memory:' });
    const r2: any = await callAuth({ ...ctx2, rt: rt2, session: s2 }, 'auth.importProfile', {});
    expect(r2.ok).toBe(false); expect(r2.errors[0]).toMatch(/secret/); expect(getProfile(rt2)).toBeNull();
    rt.close(); rt2.close(); fs.rmSync(dir, { recursive: true, force: true });
  });
  it('Sync now requires a signed-in manager', async () => {
    const { rt, dir } = mkRt();
    const session = new AuthSession({ profile: () => null, createPca: () => new FakePca(), store: memStore(), openBrowser: async () => undefined });
    await expect(callAuth({ rt, session, host, firstRun: false, providedProfileText: () => null }, 'auth.syncNow', {})).rejects.toThrow(/Manager role/);
    rt.close(); fs.rmSync(dir, { recursive: true, force: true });
    void seedDemo;
  });
});
