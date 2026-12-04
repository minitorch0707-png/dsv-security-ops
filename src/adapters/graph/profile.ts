/**
 * DSV deployment profile: a NON-SECRET JSON file DSV IT produces once per tenant (see
 * docs/IT_SETUP_AND_VERIFICATION.md) and that a manager imports from the app's Connect screen
 * (or that IT drops next to the installed app). It carries identifiers only: no passwords, tokens,
 * client secrets, certificates or private keys. Anything that looks like one is rejected.
 */
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SECRETISH = /(secret|password|passwd|token|privatekey|private_key|pfx|pem|credential|apikey|api_key|assertion)/i;

export type RoleName = 'viewer' | 'manager' | 'admin';
export type DeploymentProfile = {
  profileVersion: 1;
  name: string;
  tenantId: string;
  desktopClientId: string;
  workerClientId?: string;
  sharePoint: {
    webUrl: string; // https://<tenant>.sharepoint.com/sites/<site>
    siteId: string;
    intakeListId: string;
    reportsListId?: string;
    briefingsLibraryDriveId?: string;
    workerStatusListId?: string;
  };
  roles: {
    /** Entra app role VALUES (preferred; assigned to users/groups on the desktop app registration). */
    appRoles?: Partial<Record<RoleName, string>>;
    /** Entra security group object IDs (fallback). Not usable if the token has "groups overage". */
    groups?: Partial<Record<RoleName, string>>;
  };
  formUrl?: string;
  offline?: { maxCachedHours?: number };
};

export const DEFAULT_OFFLINE_HOURS = 72;
export const MAX_OFFLINE_HOURS = 168;

export type ProfileResult = { ok: true; profile: DeploymentProfile; warnings: string[] } | { ok: false; errors: string[] };

function scanSecrets(v: unknown, path: string, out: string[]) {
  if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (SECRETISH.test(k)) out.push(`Field "${path}${k}" looks like a secret. Profiles must not contain credentials.`);
      scanSecrets(x, `${path}${k}.`, out);
    }
  }
}

export function validateProfile(input: unknown): ProfileResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  let j: any = input;
  if (typeof input === 'string') {
    if (input.length > 50_000) return { ok: false, errors: ['File is too large to be a deployment profile.'] };
    try { j = JSON.parse(input.replace(/^﻿/, '')); } catch { return { ok: false, errors: ['The file is not valid JSON.'] }; }
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { ok: false, errors: ['The profile must be a JSON object.'] };
  scanSecrets(j, '', errors);
  if (j.profileVersion !== 1) errors.push('profileVersion must be 1.');
  const text = (v: unknown, n: string, max = 200) => { if (typeof v !== 'string' || !v.trim() || v.length > max) { errors.push(`${n} is required.`); return ''; } return v.trim(); };
  const guid = (v: unknown, n: string, optional = false) => {
    if (v === undefined && optional) return undefined;
    if (typeof v !== 'string' || !GUID.test(v)) { errors.push(`${n} must be a GUID (a real tenant ID, never "common" or "organizations").`); return ''; }
    return v.toLowerCase();
  };
  const name = text(j.name, 'name', 120);
  const tenantId = guid(j.tenantId, 'tenantId');
  const desktopClientId = guid(j.desktopClientId, 'desktopClientId');
  const workerClientId = guid(j.workerClientId, 'workerClientId', true);
  const sp = j.sharePoint ?? {};
  const webUrl = text(sp.webUrl, 'sharePoint.webUrl', 300);
  if (webUrl) {
    try { const u = new URL(webUrl); if (u.protocol !== 'https:' || !/\.sharepoint\.com$/i.test(u.hostname)) errors.push('sharePoint.webUrl must be an https://<tenant>.sharepoint.com/... address.'); } catch { errors.push('sharePoint.webUrl is not a valid URL.'); }
  }
  const siteId = text(sp.siteId, 'sharePoint.siteId', 300);
  const intakeListId = text(sp.intakeListId, 'sharePoint.intakeListId', 100);
  const opt = (v: unknown, n: string) => (v === undefined ? undefined : text(v, n, 200));
  const reportsListId = opt(sp.reportsListId, 'sharePoint.reportsListId');
  const briefingsLibraryDriveId = opt(sp.briefingsLibraryDriveId, 'sharePoint.briefingsLibraryDriveId');
  const workerStatusListId = opt(sp.workerStatusListId, 'sharePoint.workerStatusListId');
  for (const [k, v] of Object.entries({ siteId, intakeListId, reportsListId, briefingsLibraryDriveId, workerStatusListId })) if (v && /[\s'"<>]/.test(v)) errors.push(`sharePoint.${k} contains invalid characters.`);

  const roles = { appRoles: {} as Record<string, string>, groups: {} as Record<string, string> };
  for (const r of ['viewer', 'manager', 'admin'] as RoleName[]) {
    const a = j.roles?.appRoles?.[r];
    if (a !== undefined) { if (typeof a !== 'string' || !/^[A-Za-z0-9._-]{1,120}$/.test(a)) errors.push(`roles.appRoles.${r} must be an app role value such as Ops.Manager.`); else roles.appRoles[r] = a; }
    const g = j.roles?.groups?.[r];
    if (g !== undefined) { if (typeof g !== 'string' || !GUID.test(g)) errors.push(`roles.groups.${r} must be a group object ID (GUID).`); else roles.groups[r] = g.toLowerCase(); }
  }
  if (!Object.keys(roles.appRoles).length && !Object.keys(roles.groups).length) errors.push('Define roles.appRoles (preferred) or roles.groups so people can be assigned access.');
  if (!roles.appRoles.viewer && !roles.groups.viewer && !roles.appRoles.manager && !roles.groups.manager) errors.push('At least a viewer or manager role must be mapped.');
  if (Object.keys(roles.groups).length && !Object.keys(roles.appRoles).length) warnings.push('Group-based roles fail closed if a user is in too many groups (token overage). App roles are recommended.');

  let formUrl: string | undefined;
  if (j.formUrl !== undefined) {
    formUrl = text(j.formUrl, 'formUrl', 500);
    if (formUrl && !/^https:\/\/(forms\.office\.com|forms\.microsoft\.com|[a-z0-9-]+\.sharepoint\.com)\//i.test(formUrl)) errors.push('formUrl must be a Microsoft Forms responder link (https://forms.office.com/...).');
  }
  let offline: { maxCachedHours?: number } | undefined;
  if (j.offline !== undefined) {
    const h = j.offline?.maxCachedHours;
    if (h !== undefined && (!Number.isFinite(h) || h < 1 || h > MAX_OFFLINE_HOURS)) errors.push(`offline.maxCachedHours must be between 1 and ${MAX_OFFLINE_HOURS}.`);
    else offline = { maxCachedHours: h };
  }
  const known = new Set(['profileVersion', 'name', 'tenantId', 'desktopClientId', 'workerClientId', 'sharePoint', 'roles', 'formUrl', 'offline']);
  for (const k of Object.keys(j)) if (!known.has(k)) warnings.push(`Unknown field "${k}" was ignored.`);
  if (errors.length) return { ok: false, errors };
  const profile: DeploymentProfile = {
    profileVersion: 1, name, tenantId: tenantId as string, desktopClientId: desktopClientId as string, ...(workerClientId ? { workerClientId } : {}),
    sharePoint: { webUrl: webUrl.replace(/\/$/, ''), siteId, intakeListId, ...(reportsListId ? { reportsListId } : {}), ...(briefingsLibraryDriveId ? { briefingsLibraryDriveId } : {}), ...(workerStatusListId ? { workerStatusListId } : {}) },
    roles: { ...(Object.keys(roles.appRoles).length ? { appRoles: roles.appRoles } : {}), ...(Object.keys(roles.groups).length ? { groups: roles.groups } : {}) },
    ...(formUrl ? { formUrl } : {}), ...(offline ? { offline } : {}),
  };
  return { ok: true, profile, warnings };
}

export const offlineHours = (p: DeploymentProfile) => p.offline?.maxCachedHours ?? DEFAULT_OFFLINE_HOURS;

/** A short, non-sensitive description for the UI. */
export function profileSummary(p: DeploymentProfile) {
  return { name: p.name, tenantId: p.tenantId, siteUrl: p.sharePoint.webUrl, hasWorkerApp: !!p.workerClientId, roleModel: p.roles.appRoles ? 'Entra app roles' : 'Entra groups', offlineHours: offlineHours(p) };
}
