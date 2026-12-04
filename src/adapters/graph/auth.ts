/**
 * Desktop Microsoft 365 sign-in and authorisation.
 *
 * - Authorization code + PKCE in the SYSTEM browser (MSAL loopback). No client secret, no password
 *   handling in this app, tokens never reach the renderer.
 * - The MSAL cache and our verification timestamp live in ONE blob protected by OS storage
 *   (Keychain / Windows DPAPI via Electron safeStorage). If OS storage is unavailable nothing is
 *   persisted: the user simply signs in again after a restart. Never plaintext.
 * - Roles come from the verified ID-token claims (Entra app roles, or DSV groups) and are
 *   re-derived from the protected cache at every start and on every refresh. Nothing about a
 *   user's role is stored in the SQLite file.
 * - Fail closed: wrong tenant, no mapped role, group-claim overage, revoked/expired refresh,
 *   or an offline period longer than the profile's approved window all remove access.
 * Pure Node with injected dependencies, so every path is unit tested without a tenant.
 */
import { offlineHours, type DeploymentProfile, type RoleName } from './profile';

export type Role = RoleName;
export type SessionUser = { upn: string; name: string; roles: Role[]; source: 'entra' };

export type SecureStore = { available(): boolean; read(): string | null; write(s: string): void; clear(): void };

export type AccountLike = { homeAccountId: string; username: string; name?: string; tenantId?: string; idTokenClaims?: Record<string, any> };
export type AuthResultLike = { accessToken: string; account: AccountLike | null; tenantId?: string; idTokenClaims?: unknown; expiresOn?: Date | null };
export type PcaLike = {
  getTokenCache(): { getAllAccounts(): Promise<AccountLike[]>; removeAccount(a: AccountLike): Promise<void>; serialize(): string };
  acquireTokenSilent(req: { account: AccountLike; scopes: string[]; forceRefresh?: boolean }): Promise<AuthResultLike>;
  acquireTokenInteractive(req: { scopes: string[]; openBrowser: (url: string) => Promise<void>; successTemplate?: string; errorTemplate?: string; prompt?: string }): Promise<AuthResultLike>;
};

export const GRAPH_DELEGATED_SCOPES = ['https://graph.microsoft.com/Sites.Selected'];

export type AuthState = 'no_profile' | 'signed_out' | 'signed_in' | 'needs_signin' | 'denied';
export type AuthStatus = {
  state: AuthState;
  authorized: boolean;
  user: SessionUser | null;
  tenantId: string | null;
  message: string | null;
  online: boolean | null;
  lastVerifiedUtc: string | null;
  offlineUntilUtc: string | null;
  persistent: boolean; // true when the sign-in survives an app restart (OS storage available)
};

export type RoleResolution = { ok: true; roles: Role[] } | { ok: false; reason: 'no_role' | 'groups_overage' | 'unmapped'; message: string };

const IMPLIED: Record<Role, Role[]> = { viewer: ['viewer'], manager: ['viewer', 'manager'], admin: ['viewer', 'manager', 'admin'] };

export function resolveRoles(claims: Record<string, any> | undefined, profile: DeploymentProfile): RoleResolution {
  const c = claims ?? {};
  const granted = new Set<Role>();
  const have = (arr: unknown): string[] => (Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : []);
  const appRoles = have(c.roles);
  const groups = have(c.groups).map((g) => g.toLowerCase());
  for (const r of ['viewer', 'manager', 'admin'] as Role[]) {
    const ar = profile.roles.appRoles?.[r];
    if (ar && appRoles.includes(ar)) IMPLIED[r].forEach((x) => granted.add(x));
    const gr = profile.roles.groups?.[r];
    if (gr && groups.includes(gr)) IMPLIED[r].forEach((x) => granted.add(x));
  }
  if (granted.size) return { ok: true, roles: (['viewer', 'manager', 'admin'] as Role[]).filter((r) => granted.has(r)) };
  const overage = !!(c._claim_names && c._claim_names.groups) || c.hasgroups === true;
  if (overage && profile.roles.groups) return { ok: false, reason: 'groups_overage', message: 'Your account is in too many groups for Microsoft to list them in the sign-in token, so DSV group access cannot be checked. Ask IT to assign you an app role instead.' };
  return { ok: false, reason: 'no_role', message: 'Your DSV account signed in, but it has not been given a DSV Security Operations role. Ask DSV IT to assign you Viewer or Manager access.' };
}

export function describeAuthError(e: unknown): { code: string; message: string; interactionRequired: boolean; network: boolean; cancelled: boolean } {
  const err = e as { errorCode?: string; errorMessage?: string; message?: string; name?: string; code?: string; cause?: any };
  const code = String(err?.errorCode ?? err?.code ?? err?.name ?? 'error');
  const text = `${err?.errorMessage ?? ''} ${err?.message ?? ''}`;
  const lc = `${code} ${text}`.toLowerCase();
  const cancelled = /user_cancel|access_denied|authentication_canceled|window_closed|user cancelled|aadsts50196|cancel/.test(lc) && !/aadsts65001/.test(lc);
  const consent = /aadsts65001|aadsts65004|aadsts90094|aadsts650057|consent_required|admin.?consent/.test(lc);
  const interactionRequired = /interaction_required|invalid_grant|login_required|consent_required|aadsts70043|aadsts700082|aadsts50173|aadsts50076|aadsts50078|aadsts50079|aadsts5000224|aadsts70008|aadsts500011|revoked|token.*expired|refresh token/.test(lc);
  const network = /enotfound|econnrefused|econnreset|etimedout|eai_again|network|fetch failed|socket|offline|no_network_connectivity|timed out/.test(lc);
  let message = text.trim().replace(/\s+/g, ' ').slice(0, 300) || code;
  if (consent) message = 'Microsoft needs a DSV administrator to approve this app for your organisation before anyone can sign in. Ask DSV IT to grant admin consent for "DSV Security Operations (desktop)". Do not ask to widen its permissions.';
  else if (cancelled) message = 'Sign-in was cancelled or declined in the browser. Nothing was changed.';
  else if (/aadsts50020|aadsts700016|aadsts90072|aadsts50034/.test(lc)) message = 'This account is not in the DSV organisation this app is pinned to. Sign in with your DSV work account.';
  else if (/aadsts53003|conditional.?access|aadsts53000/.test(lc)) message = 'A DSV access policy blocked this sign-in (for example a managed device or location requirement). Contact DSV IT.';
  return { code, message, interactionRequired: interactionRequired || consent, network: network && !interactionRequired, cancelled };
}

type Blob = { msal: string; verifiedAtUtc: string | null };

export type AuthDeps = {
  profile: () => DeploymentProfile | null;
  createPca: (profile: DeploymentProfile, cachePlugin: { load(): string | null; save(s: string): void }) => PcaLike;
  store: SecureStore;
  openBrowser: (url: string) => Promise<void>;
  now?: () => Date;
  onChange?: (s: AuthStatus) => void;
};

export class AuthSession {
  private pca: PcaLike | null = null;
  private pcaTenant: string | null = null;
  private msal: string | null = null;
  private verified: { user: SessionUser; tenantId: string; atUtc: string; accountId: string } | null = null;
  private state: AuthState = 'signed_out';
  private message: string | null = null;
  private online: boolean | null = null;
  private memoryOnly = false;
  constructor(private d: AuthDeps) {}
  private now() { return (this.d.now ?? (() => new Date()))(); }

  private blob(): Blob {
    if (!this.d.store.available()) return { msal: this.msal ?? '', verifiedAtUtc: null };
    try { const s = this.d.store.read(); if (s) return JSON.parse(s) as Blob; } catch { /* corrupt → treat as empty */ }
    return { msal: '', verifiedAtUtc: null };
  }
  private save(msal: string | null, verifiedAtUtc: string | null) {
    if (msal !== null) this.msal = msal;
    if (!this.d.store.available()) { this.memoryOnly = true; return; }
    this.d.store.write(JSON.stringify({ msal: this.msal ?? '', verifiedAtUtc } satisfies Blob));
  }
  private getPca(p: DeploymentProfile): PcaLike {
    if (this.pca && this.pcaTenant === p.tenantId + p.desktopClientId) return this.pca;
    this.msal = this.blob().msal || null;
    this.pca = this.d.createPca(p, {
      load: () => this.msal,
      save: (s) => { this.msal = s; this.save(s, this.verified?.atUtc ?? this.blob().verifiedAtUtc); },
    });
    this.pcaTenant = p.tenantId + p.desktopClientId;
    return this.pca;
  }
  private emit() { this.d.onChange?.(this.status()); }

  /** Tenant pin: the account's tenant must equal the profile's tenant. */
  private verify(p: DeploymentProfile, r: AuthResultLike): { ok: true; user: SessionUser; tenantId: string } | { ok: false; state: AuthState; message: string } {
    const claims = (r.idTokenClaims ?? r.account?.idTokenClaims ?? {}) as Record<string, any>;
    const tid = String(claims.tid ?? r.tenantId ?? r.account?.tenantId ?? '').toLowerCase();
    if (tid !== p.tenantId) return { ok: false, state: 'denied', message: `This account belongs to a different organisation${tid ? ` (${tid})` : ''}. Sign in with your DSV work account.` };
    const rr = resolveRoles(claims, p);
    if (!rr.ok) return { ok: false, state: 'denied', message: rr.message };
    const upn = String(claims.preferred_username ?? claims.upn ?? r.account?.username ?? '').toLowerCase();
    if (!upn) return { ok: false, state: 'denied', message: 'The sign-in did not include an account name.' };
    return { ok: true, tenantId: tid, user: { upn, name: String(claims.name ?? r.account?.name ?? upn), roles: rr.roles, source: 'entra' } };
  }

  /** At app start: re-establish identity from the protected cache; never prompts. */
  async restore(): Promise<AuthStatus> {
    const p = this.d.profile();
    if (!p) { this.state = 'no_profile'; return this.status(); }
    const b = this.blob();
    if (!b.msal) { this.state = 'signed_out'; return this.status(); }
    const pca = this.getPca(p);
    const acct = (await pca.getTokenCache().getAllAccounts()).find((a) => (a.tenantId ?? '').toLowerCase() === p.tenantId);
    if (!acct) { this.state = 'signed_out'; return this.status(); }
    await this.refresh(false, acct, b.verifiedAtUtc);
    return this.status();
  }

  /** Silent re-verification. `force` asks Entra now (detects revocation). Offline falls back to the cached claims inside the approved window. */
  async refresh(force = true, known?: AccountLike, priorVerifiedAtUtc?: string | null): Promise<AuthStatus> {
    const p = this.d.profile();
    if (!p) { this.state = 'no_profile'; return this.status(); }
    const pca = this.getPca(p);
    const acct = known ?? (await pca.getTokenCache().getAllAccounts()).find((a) => (a.tenantId ?? '').toLowerCase() === p.tenantId);
    if (!acct) { this.verified = null; this.state = 'signed_out'; this.emit(); return this.status(); }
    try {
      const r = await pca.acquireTokenSilent({ account: acct, scopes: GRAPH_DELEGATED_SCOPES, forceRefresh: force });
      const v = this.verify(p, { ...r, account: r.account ?? acct });
      if (!v.ok) { await this.drop(pca, acct); this.verified = null; this.state = v.state; this.message = v.message; this.online = true; this.emit(); return this.status(); }
      const at = this.now().toISOString();
      this.verified = { user: v.user, tenantId: v.tenantId, atUtc: at, accountId: acct.homeAccountId };
      this.save(null, at);
      this.state = 'signed_in'; this.message = null; this.online = true;
    } catch (e) {
      const d = describeAuthError(e);
      if (d.interactionRequired) {
        // Expired, revoked, password changed, consent withdrawn: access ends immediately.
        this.verified = null; this.save(null, null);
        this.state = 'needs_signin'; this.message = 'Your sign-in has expired or was revoked. Sign in again to continue.'; this.online = true;
      } else {
        // Offline / transient: keep the cached identity only inside the approved offline window.
        this.online = false;
        const prior = priorVerifiedAtUtc ?? this.verified?.atUtc ?? this.blob().verifiedAtUtc;
        const cachedClaims = acct.idTokenClaims;
        const v = cachedClaims ? this.verify(p, { accessToken: '', account: acct, idTokenClaims: cachedClaims }) : null;
        if (v && v.ok && prior) {
          this.verified = { user: v.user, tenantId: v.tenantId, atUtc: prior, accountId: acct.homeAccountId };
          this.state = 'signed_in'; this.message = 'Working offline from cached records. Reconnect to refresh your access.';
        } else {
          this.verified = null; this.state = 'needs_signin'; this.message = 'Could not reach Microsoft 365 and there is no usable cached sign-in. Connect to the network and sign in.';
        }
      }
    }
    this.emit();
    return this.status();
  }

  async connect(): Promise<AuthStatus> {
    const p = this.d.profile();
    if (!p) throw new Error('Import the DSV deployment profile first.');
    const pca = this.getPca(p);
    try {
      const r = await pca.acquireTokenInteractive({
        scopes: GRAPH_DELEGATED_SCOPES, openBrowser: this.d.openBrowser, prompt: 'select_account',
        successTemplate: 'Signed in. You can close this tab and return to DSV Security Operations.',
        errorTemplate: 'Sign-in did not complete. You can close this tab and return to DSV Security Operations.',
      });
      const v = this.verify(p, r);
      if (!v.ok) { if (r.account) await this.drop(pca, r.account); this.verified = null; this.state = v.state; this.message = v.message; this.emit(); return this.status(); }
      const at = this.now().toISOString();
      this.verified = { user: v.user, tenantId: v.tenantId, atUtc: at, accountId: r.account?.homeAccountId ?? '' };
      this.save(pca.getTokenCache().serialize(), at);
      this.state = 'signed_in'; this.message = null; this.online = true;
    } catch (e) {
      const d = describeAuthError(e);
      this.verified = null; this.state = d.cancelled ? 'signed_out' : 'denied'; this.message = d.message;
    }
    this.emit();
    return this.status();
  }

  async disconnect(): Promise<AuthStatus> {
    const p = this.d.profile();
    if (p) { const pca = this.getPca(p); for (const a of await pca.getTokenCache().getAllAccounts()) await pca.getTokenCache().removeAccount(a).catch(() => undefined); }
    this.verified = null; this.msal = null; this.d.store.clear(); this.pca = null;
    this.state = p ? 'signed_out' : 'no_profile'; this.message = null; this.online = null;
    this.emit();
    return this.status();
  }

  private async drop(pca: PcaLike, a: AccountLike) { await pca.getTokenCache().removeAccount(a).catch(() => undefined); this.save(pca.getTokenCache().serialize(), null); }

  /** Current verified user, or null. Applies the approved offline window on every call. */
  user(): SessionUser | null {
    const p = this.d.profile();
    if (!p || !this.verified) return null;
    if (this.now().getTime() - Date.parse(this.verified.atUtc) > offlineHours(p) * 3_600_000) {
      return null;
    }
    return this.verified.user;
  }

  /** Delegated Graph token for the signed-in user. Throws if not signed in (never prompts in the background). */
  async token(): Promise<string> {
    const p = this.d.profile();
    if (!p || !this.user()) throw new Error('Not signed in to Microsoft 365.');
    const pca = this.getPca(p);
    const acct = (await pca.getTokenCache().getAllAccounts()).find((a) => a.homeAccountId === this.verified!.accountId) ?? (await pca.getTokenCache().getAllAccounts())[0];
    if (!acct) throw new Error('Not signed in to Microsoft 365.');
    try {
      const r = await pca.acquireTokenSilent({ account: acct, scopes: GRAPH_DELEGATED_SCOPES });
      this.online = true;
      return r.accessToken;
    } catch (e) {
      const d = describeAuthError(e);
      if (d.interactionRequired) { await this.refresh(true, acct); }
      throw new Error(d.interactionRequired ? 'Your sign-in expired. Sign in again.' : `Could not get a Microsoft 365 token: ${d.message}`);
    }
  }

  status(): AuthStatus {
    const p = this.d.profile();
    const u = this.user();
    const v = this.verified;
    let state = this.state;
    let message = this.message;
    if (!p) state = 'no_profile';
    else if (v && !u) { state = 'needs_signin'; message = 'Cached DSV records are locked: you have been offline longer than the approved window. Connect and sign in to continue.'; }
    return {
      state, authorized: !!u, user: u, tenantId: v?.tenantId ?? p?.tenantId ?? null, message, online: this.online,
      lastVerifiedUtc: v?.atUtc ?? null,
      offlineUntilUtc: v && p ? new Date(Date.parse(v.atUtc) + offlineHours(p) * 3_600_000).toISOString() : null,
      persistent: this.d.store.available() && !this.memoryOnly,
    };
  }
}

// ---------------------------------------------------------------- real MSAL + connectivity checks

export function msalPcaFactory(msal: { PublicClientApplication: new (c: any) => any }) {
  return (p: DeploymentProfile, cache: { load(): string | null; save(s: string): void }): PcaLike => new msal.PublicClientApplication({
    auth: { clientId: p.desktopClientId, authority: `https://login.microsoftonline.com/${p.tenantId}`, knownAuthorities: ['login.microsoftonline.com'] },
    cache: { cachePlugin: { beforeCacheAccess: async (ctx: any) => { const s = cache.load(); if (s) ctx.tokenCache.deserialize(s); }, afterCacheAccess: async (ctx: any) => { if (ctx.cacheHasChanged) cache.save(ctx.tokenCache.serialize()); } } },
  });
}

export type CheckState = 'ok' | 'warn' | 'fail' | 'unknown';
export type AccessCheck = { id: 'account' | 'sharepoint' | 'intake' | 'worker'; label: string; state: CheckState; detail: string; fix?: string };
type FetchFn = (url: string, init?: { headers?: Record<string, string> }) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>;

/** Four separate checks, each independent of the others' success where possible. */
export async function testAccess(opts: { profile: DeploymentProfile; status: AuthStatus; token: () => Promise<string>; fetchFn?: FetchFn; now?: () => Date }): Promise<AccessCheck[]> {
  const { profile: p, status } = opts;
  const f: FetchFn = opts.fetchFn ?? ((u, i) => fetch(u, i) as any);
  const now = (opts.now ?? (() => new Date()))();
  const checks: AccessCheck[] = [];
  checks.push(status.authorized
    ? { id: 'account', label: 'Account sign-in', state: 'ok', detail: `${status.user!.upn} · ${status.user!.roles.join(', ')} · tenant ${status.tenantId}` }
    : { id: 'account', label: 'Account sign-in', state: 'fail', detail: status.message ?? 'Not signed in', fix: 'Choose Connect and sign in with your DSV work account.' });
  if (!status.authorized) {
    for (const [id, label] of [['sharepoint', 'SharePoint access'], ['intake', 'Guard intake flow'], ['worker', 'Worker availability']] as const) checks.push({ id, label, state: 'unknown', detail: 'Sign in first.' });
    return checks;
  }
  const get = async (path: string) => {
    const t = await opts.token();
    return f(`https://graph.microsoft.com/v1.0${path}`, { headers: { authorization: `Bearer ${t}` } });
  };
  let spOk = false;
  try {
    const r = await get(`/sites/${p.sharePoint.siteId}/lists/${p.sharePoint.intakeListId}?$select=id,displayName`);
    if (r.ok) { spOk = true; checks.push({ id: 'sharepoint', label: 'SharePoint access', state: 'ok', detail: `Can read "${(await r.json()).displayName ?? 'Intake list'}".` }); }
    else if (r.status === 401 || r.status === 403) checks.push({ id: 'sharepoint', label: 'SharePoint access', state: 'fail', detail: `SharePoint refused access (${r.status}).`, fix: 'Ask DSV IT to (1) add you to the restricted site and (2) confirm the desktop app has its Sites.Selected grant on the site.' });
    else if (r.status === 404) checks.push({ id: 'sharepoint', label: 'SharePoint access', state: 'fail', detail: 'The site or list in the deployment profile was not found.', fix: 'Ask DSV IT to re-export the deployment profile (siteId / intakeListId).' });
    else checks.push({ id: 'sharepoint', label: 'SharePoint access', state: 'fail', detail: `Unexpected SharePoint response (${r.status}).`, fix: 'Try again; if it persists contact DSV IT.' });
  } catch (e) { checks.push({ id: 'sharepoint', label: 'SharePoint access', state: 'fail', detail: `Could not reach Microsoft 365: ${describeAuthError(e).message}`, fix: 'Check the network connection.' }); }

  if (!spOk) {
    checks.push({ id: 'intake', label: 'Guard intake flow', state: 'unknown', detail: 'Blocked until SharePoint access works.' });
    checks.push({ id: 'worker', label: 'Worker availability', state: 'unknown', detail: 'Blocked until SharePoint access works.' });
    return checks;
  }
  try {
    const r = await get(`/sites/${p.sharePoint.siteId}/lists/${p.sharePoint.intakeListId}/items?$top=1&$orderby=createdDateTime desc&$expand=fields($select=ReceivedAtUtc,ResponseId)`);
    if (!r.ok) checks.push({ id: 'intake', label: 'Guard intake flow', state: 'fail', detail: `Could not read intake items (${r.status}).`, fix: 'Ask DSV IT to check list permissions.' });
    else {
      const item = (await r.json()).value?.[0];
      if (!item) checks.push({ id: 'intake', label: 'Guard intake flow', state: 'warn', detail: 'The intake list is empty: no real guard submission has arrived yet.', fix: 'Scan the printed QR code with a phone, submit a test checklist, then test again.' });
      else {
        const at = item.fields?.ReceivedAtUtc ?? item.createdDateTime;
        const ageH = Math.round((now.getTime() - Date.parse(at)) / 3_600_000);
        checks.push({ id: 'intake', label: 'Guard intake flow', state: ageH > 36 ? 'warn' : 'ok', detail: `Latest submission received ${at} (${ageH} h ago).`, fix: ageH > 36 ? 'No submissions for over 36 hours. Check the flow run history and that guards are using the QR code.' : undefined });
      }
    }
  } catch (e) { checks.push({ id: 'intake', label: 'Guard intake flow', state: 'fail', detail: describeAuthError(e).message }); }

  if (!p.sharePoint.workerStatusListId) checks.push({ id: 'worker', label: 'Worker availability', state: 'unknown', detail: 'No worker status list in the profile.', fix: 'Ask DSV IT to add workerStatusListId when the worker is installed.' });
  else {
    try {
      const r = await get(`/sites/${p.sharePoint.siteId}/lists/${p.sharePoint.workerStatusListId}/items/1?$expand=fields($select=HeartbeatUtc,Host,LastRunOk)`);
      if (!r.ok) checks.push({ id: 'worker', label: 'Worker availability', state: 'fail', detail: `Could not read the worker status (${r.status}).`, fix: 'Ask DSV IT to check list permissions.' });
      else {
        const fl = (await r.json()).fields ?? {};
        if (!fl.HeartbeatUtc) checks.push({ id: 'worker', label: 'Worker availability', state: 'warn', detail: 'The worker has never reported.', fix: 'Ask DSV IT to install the scheduled worker (docs/WORKER.md).' });
        else {
          const ageMin = Math.round((now.getTime() - Date.parse(fl.HeartbeatUtc)) / 60_000);
          checks.push({ id: 'worker', label: 'Worker availability', state: ageMin > 60 ? 'fail' : fl.LastRunOk === 'false' ? 'warn' : 'ok', detail: `Last heartbeat ${ageMin} min ago from ${fl.Host ?? 'unknown host'}${fl.LastRunOk === 'false' ? ' (last run reported a failure)' : ''}.`, fix: ageMin > 60 ? 'The worker has been silent for over an hour. Ask DSV IT to check the host and the scheduled task.' : undefined });
        }
      }
    } catch (e) { checks.push({ id: 'worker', label: 'Worker availability', state: 'fail', detail: describeAuthError(e).message }); }
  }
  return checks;
}
