import { createHash, createSign, createVerify, generateKeyPairSync, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildClientAssertion, windowsStoreSigner, type Exec } from '../src/adapters/graph/worker-cred';

const TP = 'AB12CD34EF56AB12CD34EF56AB12CD34EF56AB12';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const der = randomBytes(700);
const decode = (args: string[]) => Buffer.from(args[args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');

/** Stand-in for Windows: returns the "certificate" DER and signs stdin data with a local RSA key (PKCS#1 v1.5, SHA-256). */
const fakeWindows: Exec = async (_f, args, o) => {
  const script = decode(args);
  if (!script.includes(`Cert:\\LocalMachine\\My\\${TP}`)) throw Object.assign(new Error('x'), { stderr: 'Cannot find path' });
  if (/\('cert' -eq 'cert'\)/.test(script)) return { stdout: der.toString('base64') + '\r\n', stderr: '' };
  const s = createSign('RSA-SHA256'); s.update(Buffer.from(o.input!, 'base64')); return { stdout: s.sign(privateKey).toString('base64'), stderr: '' };
};
const b64u = (s: string) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');

describe('Windows certificate-store worker credential', () => {
  it('builds an Entra client assertion whose signature verifies and whose header carries the cert SHA-256', async () => {
    const jwt = await buildClientAssertion({ tenantId: 't-1', clientId: 'c-1', signer: windowsStoreSigner(TP, 'LocalMachine', fakeWindows), now: () => new Date('2026-12-03T15:00:00Z') });
    const [h, p, sig] = jwt.split('.');
    const header = JSON.parse(b64u(h).toString()); const payload = JSON.parse(b64u(p).toString());
    expect(header).toMatchObject({ alg: 'RS256', typ: 'JWT', 'x5t#S256': createHash('sha256').update(der).digest('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') });
    expect(payload).toMatchObject({ aud: 'https://login.microsoftonline.com/t-1/oauth2/v2.0/token', iss: 'c-1', sub: 'c-1' });
    expect(payload.exp - payload.nbf).toBeLessThanOrEqual(400);
    const v = createVerify('RSA-SHA256'); v.update(`${h}.${p}`);
    expect(v.verify(publicKey, b64u(sig))).toBe(true);
  });
  it('accepts a thumbprint typed with spaces/colons and rejects anything that is not 40 hex digits (no script injection)', () => {
    expect(() => windowsStoreSigner('ab 12:cd34ef56ab12cd34ef56ab12cd34ef56ab12', 'LocalMachine', fakeWindows)).not.toThrow();
    expect(() => windowsStoreSigner("'; Remove-Item C:\\ -Recurse #", 'LocalMachine', fakeWindows)).toThrow(/40-hex/);
    expect(() => windowsStoreSigner(TP, 'Everyone' as any, fakeWindows)).toThrow(/Invalid certificate store/);
  });
  it('turns Windows failures into actionable messages', async () => {
    const missing = windowsStoreSigner('0'.repeat(40), 'LocalMachine', fakeWindows);
    await expect(missing.x5tS256()).rejects.toThrow(/not found in LocalMachine\\My for this account/);
    const noKey = windowsStoreSigner(TP, 'LocalMachine', async () => { throw Object.assign(new Error('x'), { stderr: 'The certificate has no accessible private key for this account.' }); });
    await expect(noKey.sign(Buffer.from('x'))).rejects.toThrow(/cannot use the certificate's private key/);
  });
  it('never puts the signing data or thumbprint on the command line unescaped (data goes over stdin)', async () => {
    let seen: string[] = [];
    const exec: Exec = async (f, args, o) => { seen = [f, ...args]; return fakeWindows(f, args, o); };
    await windowsStoreSigner(TP, 'LocalMachine', exec).sign(Buffer.from('payload-xyz'));
    expect(seen.join(' ')).not.toContain(Buffer.from('payload-xyz').toString('base64'));
    expect(seen).toContain('-NonInteractive');
  });
});
