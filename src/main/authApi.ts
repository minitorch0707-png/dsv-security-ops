/**
 * Authentication API: handled in the main process, outside the role-gated reporting API, because
 * an unsigned user must be able to see the Connect screen. Everything here returns only
 * non-secret data; tokens never cross to the renderer.
 */
import fs from 'node:fs';
import { runCycle } from '../worker/jobs';
import { getJson, setJson } from '../store/state';
import type { Runtime } from '../worker/runtime';
import { AuthSession, testAccess, type AccessCheck } from '../adapters/graph/auth';
import { profileSummary, validateProfile, type DeploymentProfile } from '../adapters/graph/profile';
import type { HostServices } from './api';

export const AUTH_METHODS = ['auth.status', 'auth.chooseMode', 'auth.importProfile', 'auth.connect', 'auth.disconnect', 'auth.test', 'auth.syncNow'] as const;
export const isAuthMethod = (m: unknown): m is (typeof AUTH_METHODS)[number] => typeof m === 'string' && (AUTH_METHODS as readonly string[]).includes(m);

export const getProfile = (rt: Runtime): DeploymentProfile | null => getJson<DeploymentProfile | null>(rt.db, 'settings', 'deployment_profile', null);

export type AuthCtx = {
  rt: Runtime;
  session: AuthSession;
  host: Pick<HostServices, 'pickFile' | 'relaunch'>;
  firstRun: boolean;
  /** Text of a profile placed by DSV IT beside the install (resources/ or ProgramData), if any. */
  providedProfileText(): string | null;
  fetchFn?: Parameters<typeof testAccess>[0]['fetchFn'];
};

/** Writes the profile and the Graph settings derived from it. Never touches secrets. */
export function applyProfile(rt: Runtime, p: DeploymentProfile, actor: string) {
  setJson(rt.db, 'settings', 'deployment_profile', p);
  const a = structuredClone(rt.app);
  a.sync = {
    ...a.sync, source: 'graph',
    graph: {
      tenantId: p.tenantId, clientId: p.desktopClientId, workerClientId: p.workerClientId, siteId: p.sharePoint.siteId, intakeListId: p.sharePoint.intakeListId,
      reportsListId: p.sharePoint.reportsListId, briefingsLibraryDriveId: p.sharePoint.briefingsLibraryDriveId, workerStatusListId: p.sharePoint.workerStatusListId, sharePointWebUrl: p.sharePoint.webUrl,
      workerCertThumbprint: a.sync.graph?.workerCertThumbprint, workerCertStore: a.sync.graph?.workerCertStore, workerCertPrivateKeyPath: a.sync.graph?.workerCertPrivateKeyPath,
    },
  };
  if (p.formUrl) a.intake.formUrl = p.formUrl;
  a.notifications = { ...a.notifications, channel: 'none' }; // urgent alerts are sent by the Microsoft 365 flow, not by this app
  rt.saveApp(a, actor);
  rt.db.prepare('INSERT INTO audit_events (at_utc, actor, action, entity_type, entity_id, details_json) VALUES (?,?,?,?,?,?)').run(new Date().toISOString(), actor, 'deployment_profile_imported', 'settings', 'deployment_profile', JSON.stringify({ name: p.name, tenantId: p.tenantId, site: p.sharePoint.webUrl }));
}

const MAX_PROFILE_BYTES = 50_000;

export async function callAuth(ctx: AuthCtx, method: string, params: any): Promise<unknown> {
  const { rt, session } = ctx;
  const profile = rt.env === 'dsv' ? getProfile(rt) : null;
  const user = session.user();
  switch (method) {
    case 'auth.status': {
      const provided = rt.env === 'dsv' && !profile ? ctx.providedProfileText() : null;
      const pv = provided ? validateProfile(provided) : null;
      return {
        environment: rt.env, firstRun: ctx.firstRun,
        status: rt.env === 'demo' ? { state: 'signed_in', authorized: true, user: null, message: null, tenantId: null, online: null, lastVerifiedUtc: null, offlineUntilUtc: null, persistent: false } : session.status(),
        profile: profile ? profileSummary(profile) : null,
        providedProfile: pv?.ok ? profileSummary(pv.profile) : null,
        providedProfileError: pv && !pv.ok ? pv.errors[0] : null,
      };
    }
    case 'auth.chooseMode': {
      const mode = params?.mode;
      if (mode !== 'demo' && mode !== 'dsv') throw new Error('Invalid choice');
      ctx.host.relaunch(mode);
      return { ok: true };
    }
    case 'auth.importProfile': {
      if (rt.env !== 'dsv') throw new Error('Profiles are imported in the DSV environment only.');
      if (profile && !(user && user.roles.includes('admin'))) throw new Error('A deployment profile is already installed. Only a signed-in administrator can replace it.');
      let text: string | null;
      if (params?.source === 'provided') text = ctx.providedProfileText();
      else {
        const f = await ctx.host.pickFile([{ name: 'DSV deployment profile', extensions: ['json'] }]);
        if (!f) return { cancelled: true };
        if (fs.statSync(f).size > MAX_PROFILE_BYTES) throw new Error('That file is too large to be a deployment profile.');
        text = fs.readFileSync(f, 'utf8');
      }
      if (!text) throw new Error('No profile available.');
      const v = validateProfile(text);
      if (!v.ok) return { ok: false, errors: v.errors };
      if (profile && profile.tenantId !== v.profile.tenantId) await session.disconnect();
      applyProfile(rt, v.profile, user?.upn ?? 'first-run');
      await session.restore();
      return { ok: true, warnings: v.warnings, profile: profileSummary(v.profile) };
    }
    case 'auth.connect': {
      if (rt.env !== 'dsv') throw new Error('Connect is available in the DSV environment.');
      return session.connect();
    }
    case 'auth.disconnect': return session.disconnect();
    case 'auth.test': {
      if (!profile) throw new Error('Import the deployment profile first.');
      const checks: AccessCheck[] = await testAccess({ profile, status: session.status(), token: () => session.token(), fetchFn: ctx.fetchFn });
      return { checks, at: new Date().toISOString() };
    }
    case 'auth.syncNow': {
      if (!user || !user.roles.includes('manager')) throw new Error('Sync now needs the Manager role.');
      const r = await runCycle(rt, { trigger: 'manual', role: 'desktop', holder: `desktop:${process.pid}` });
      return { sync: r.sync, publications: r.publications };
    }
    default: throw new Error('Unknown method');
  }
}
