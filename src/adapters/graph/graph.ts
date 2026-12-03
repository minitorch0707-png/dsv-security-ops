/**
 * Microsoft Graph v1.0 adapter (desktop ⇄ SharePoint).
 *
 * STATUS: implemented against documented Graph v1.0 endpoints but NOT yet exercised in a DSV
 * tenant. Required grants (selected resource permissions, admin-approved per site/list):
 *   - Worker app (certificate): Sites.Selected → read on the Intake list's site, write on the
 *     reporting / worker-status lists (or Lists.SelectedOperations.Selected per list).
 *   - Desktop public client (PKCE, delegated): Sites.Selected / Lists.SelectedOperations.Selected
 *     for signed-in managers; users additionally need SharePoint permissions on the lists.
 * Never widen scopes to work around a consent problem; never ship a client secret.
 * See m365/graph/APP_REGISTRATION.md.
 */
import fs from 'node:fs';
import type { GraphConfig } from '../../worker/runtime';
import { sharePointItemToEnvelope } from '../import/import';
import type { IntakeEnvelope } from '../../core/types';
import type { LeaseStore } from '../../store/state';

export const GRAPH = 'https://graph.microsoft.com/v1.0';
export const GRAPH_SCOPE_APP = 'https://graph.microsoft.com/.default';

export type TokenProvider = () => Promise<string>;

/** Unattended worker identity: certificate-backed confidential client, pinned tenant. */
export async function workerTokenProvider(g: GraphConfig): Promise<TokenProvider> {
  if (!g.workerClientId || !g.workerCertThumbprint || !g.workerCertPrivateKeyPath) throw new Error('Worker certificate identity is not configured');
  if (!/^[0-9a-f-]{36}$/i.test(g.tenantId)) throw new Error('Production requires a pinned tenant GUID');
  const { ConfidentialClientApplication } = await import('@azure/msal-node');
  const privateKey = fs.readFileSync(g.workerCertPrivateKeyPath, 'utf8');
  const cca = new ConfidentialClientApplication({
    auth: { clientId: g.workerClientId, authority: `https://login.microsoftonline.com/${g.tenantId}`, clientCertificate: { thumbprintSha256: g.workerCertThumbprint, privateKey } },
  });
  return async () => {
    const r = await cca.acquireTokenByClientCredential({ scopes: [GRAPH_SCOPE_APP] });
    if (!r?.accessToken) throw new Error('No token');
    return r.accessToken;
  };
}

/** Desktop pilot: system-browser authorization code + PKCE via MSAL; cache persisted by the caller with OS protection. */
export async function desktopTokenProvider(g: GraphConfig, openBrowser: (url: string) => Promise<void>, cache: { load(): string | null; save(s: string): void }): Promise<TokenProvider> {
  const { PublicClientApplication } = await import('@azure/msal-node');
  const pca = new PublicClientApplication({
    auth: { clientId: g.clientId, authority: `https://login.microsoftonline.com/${g.tenantId}` },
    cache: { cachePlugin: { beforeCacheAccess: async (ctx) => { const s = cache.load(); if (s) ctx.tokenCache.deserialize(s); }, afterCacheAccess: async (ctx) => { if (ctx.cacheHasChanged) cache.save(ctx.tokenCache.serialize()); } } },
  });
  const scopes = ['https://graph.microsoft.com/Sites.Selected'];
  return async () => {
    const accounts = await pca.getTokenCache().getAllAccounts();
    const acct = accounts.find((a) => a.tenantId === g.tenantId);
    if (acct) {
      try { const r = await pca.acquireTokenSilent({ account: acct, scopes }); if (r?.accessToken) return r.accessToken; } catch { /* fall through to interactive */ }
    }
    const r = await pca.acquireTokenInteractive({ scopes, openBrowser, successTemplate: 'Signed in. You can close this window and return to DSV Security Operations.' });
    if (r.tenantId !== g.tenantId) throw new Error('Signed in to an unexpected tenant');
    return r.accessToken;
  };
}

async function gfetch(token: TokenProvider, url: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const res = await fetch(url.startsWith('http') ? url : GRAPH + url, {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${await token()}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
    body: init.body === undefined ? undefined : typeof init.body === 'string' ? init.body : JSON.stringify(init.body),
  });
  if (res.status === 429 || res.status === 503) throw Object.assign(new Error(`Graph throttled (${res.status})`), { retryAfter: res.headers.get('retry-after') });
  if (!res.ok) throw Object.assign(new Error(`Graph ${res.status}: ${(await res.text()).slice(0, 300)}`), { status: res.status });
  return res;
}

/** Incremental read of the Intake list via listItem delta. The deltaLink is the sync watermark. */
export async function readIntakeDelta(token: TokenProvider, g: GraphConfig, deltaLink: string | null, environment: 'dsv'): Promise<{ envelopes: IntakeEnvelope[]; errors: string[]; deltaLink: string }> {
  let url = deltaLink ?? `/sites/${g.siteId}/lists/${g.intakeListId}/items/delta?$expand=fields`;
  const envelopes: IntakeEnvelope[] = [];
  const errors: string[] = [];
  for (let page = 0; page < 500; page++) {
    const j = (await (await gfetch(token, url)).json()) as any;
    for (const it of j.value ?? []) {
      if (it.deleted) { errors.push(`Intake item ${it.id} was deleted in SharePoint — investigate (records are append-only)`); continue; }
      try { envelopes.push(sharePointItemToEnvelope(it.fields, environment)); } catch (e) { errors.push(`Item ${it.id}: ${(e as Error).message}`); }
    }
    if (j['@odata.nextLink']) { url = j['@odata.nextLink']; continue; }
    if (j['@odata.deltaLink']) return { envelopes, errors, deltaLink: j['@odata.deltaLink'] };
    break;
  }
  throw new Error('Delta query did not return a deltaLink');
}

/** Publish a briefing file (HTML) to the reports library; idempotent by file name = summaryId + revision. */
export async function uploadBriefing(token: TokenProvider, g: GraphConfig, fileName: string, html: string): Promise<string> {
  if (!g.briefingsLibraryDriveId) throw new Error('Briefings library not configured');
  const res = await gfetch(token, `/drives/${g.briefingsLibraryDriveId}/root:/${encodeURIComponent(fileName)}:/content?@microsoft.graph.conflictBehavior=fail`, { method: 'PUT', body: html, headers: { 'content-type': 'text/html' } }).catch((e) => {
    if (e.status === 409) return null; // already published (another host won) — idempotent
    throw e;
  });
  return res ? ((await res.json()) as any).webUrl : 'exists';
}

/** Worker heartbeat item, so the Microsoft 365 owner can monitor the local worker (Power Automate recurrence checks its age). */
export async function writeHeartbeat(token: TokenProvider, g: GraphConfig, itemId: string, fields: Record<string, string>) {
  if (!g.workerStatusListId) throw new Error('Worker status list not configured');
  await gfetch(token, `/sites/${g.siteId}/lists/${g.workerStatusListId}/items/${itemId}/fields`, { method: 'PATCH', body: fields });
}

/**
 * Lease over a SharePoint list item using ETag / If-Match optimistic concurrency, for
 * deployments with more than one worker host. Async variant of LeaseStore.
 */
export class SharePointLease {
  constructor(private token: TokenProvider, private g: GraphConfig, private itemIdFor: (name: string) => string) {}
  async acquire(name: string, holder: string, ttlSeconds: number, nowUtc: string): Promise<boolean> {
    const id = this.itemIdFor(name);
    const res = await gfetch(this.token, `/sites/${this.g.siteId}/lists/${this.g.workerStatusListId}/items/${id}`);
    const etag = res.headers.get('etag') ?? '';
    const f = ((await res.json()) as any).fields ?? {};
    if (f.LeaseHolder && f.LeaseHolder !== holder && f.LeaseExpiresUtc > nowUtc) return false;
    try {
      await gfetch(this.token, `/sites/${this.g.siteId}/lists/${this.g.workerStatusListId}/items/${id}/fields`, { method: 'PATCH', headers: { 'if-match': etag }, body: { LeaseHolder: holder, LeaseExpiresUtc: new Date(Date.parse(nowUtc) + ttlSeconds * 1000).toISOString() } });
      return true;
    } catch (e) {
      if ((e as any).status === 412) return false; // someone else updated first
      throw e;
    }
  }
  async release(name: string, holder: string): Promise<void> {
    await gfetch(this.token, `/sites/${this.g.siteId}/lists/${this.g.workerStatusListId}/items/${this.itemIdFor(name)}/fields`, { method: 'PATCH', body: { LeaseHolder: '', LeaseExpiresUtc: '' } }).catch(() => undefined);
    void holder;
  }
}

export type { LeaseStore };
