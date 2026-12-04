/**
 * Unattended-worker credential (distinct from a manager's desktop sign-in).
 *
 * Preferred (Windows production): a certificate whose private key is NON-EXPORTABLE in the
 * managed Windows certificate store (LocalMachine\My). The key never leaves the store: we build the
 * OAuth client-assertion JWT here and have Windows (CNG, through PowerShell's
 * RSACertificateExtensions.GetRSAPrivateKey) sign it. No PEM, no password, no secret in config.
 * Fallback (macOS testing only): a PEM private key at a path in OS-protected storage.
 *
 * VERIFIED: JWT construction/signing contract against a local RSA key (unit tests).
 * NOT VERIFIED: the PowerShell signing path on real Windows, and token issuance by Entra.
 */
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';

export type CertStore = 'LocalMachine' | 'CurrentUser';
export type Exec = (file: string, args: string[], opts: { timeout: number; input?: string }) => Promise<{ stdout: string; stderr: string }>;

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const defaultExec: Exec = (file, args, o) => new Promise((resolve, reject) => {
  const c = execFile(file, args, { timeout: o.timeout, windowsHide: true, maxBuffer: 1 << 20 }, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stderr })) : resolve({ stdout, stderr })));
  if (o.input !== undefined) c.stdin?.end(o.input); else c.stdin?.end();
});

export type CertSigner = {
  /** x5t#S256 header value (base64url SHA-256 of the DER certificate). */
  x5tS256(): Promise<string>;
  /** RSASSA-PKCS1-v1_5 / SHA-256 signature. */
  sign(data: Buffer): Promise<Buffer>;
};

/** Signs with a Windows certificate-store key by thumbprint. The data goes in over stdin; only validated values are interpolated. */
export function windowsStoreSigner(thumbprint: string, store: CertStore = 'LocalMachine', exec: Exec = defaultExec, ps = 'powershell.exe'): CertSigner {
  const tp = thumbprint.replace(/[\s:]/g, '').toUpperCase();
  if (!/^[0-9A-F]{40}$/.test(tp)) throw new Error('workerCertThumbprint must be the 40-hex-digit SHA-1 thumbprint shown by Windows (certlm.msc → Details → Thumbprint).');
  if (store !== 'LocalMachine' && store !== 'CurrentUser') throw new Error('Invalid certificate store');
  const script = (op: 'cert' | 'sign') => `
$ErrorActionPreference='Stop'
$c = Get-Item -LiteralPath 'Cert:\\${store}\\My\\${tp}' -ErrorAction Stop
if ('${op}' -eq 'cert') { [Convert]::ToBase64String($c.RawData); exit 0 }
$data = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())
$rsa = [System.Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($c)
if ($null -eq $rsa) { throw 'The certificate has no accessible private key for this account.' }
[Convert]::ToBase64String($rsa.SignData($data, [System.Security.Cryptography.HashAlgorithmName]::SHA256, [System.Security.Cryptography.RSASignaturePadding]::Pkcs1))`;
  const run = async (op: 'cert' | 'sign', input?: string) => {
    const enc = Buffer.from(script(op), 'utf16le').toString('base64');
    try { return (await exec(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc], { timeout: 30_000, input })).stdout.trim(); }
    catch (e) {
      const msg = String((e as any).stderr || (e as Error).message).replace(/\s+/g, ' ').slice(0, 300);
      if (/cannot find path|does not exist|ItemNotFound/i.test(msg)) throw new Error(`Worker certificate ${tp} was not found in ${store}\\My for this account. Install it for the task's service account (see docs/IT_SETUP_AND_VERIFICATION.md).`);
      if (/private key/i.test(msg)) throw new Error(`The worker service account cannot use the certificate's private key. Grant it read access to the key (certlm.msc → All Tasks → Manage Private Keys).`);
      throw new Error(`Windows certificate signing failed: ${msg}`);
    }
  };
  let der: Buffer | null = null;
  return {
    async x5tS256() { der ??= Buffer.from(await run('cert'), 'base64'); return b64url(createHash('sha256').update(der).digest()); },
    async sign(data) { return Buffer.from(await run('sign', data.toString('base64')), 'base64'); },
  };
}

/** Entra client assertion (RFC 7523): JWT valid for 5 minutes, audience = the tenant's token endpoint. */
export async function buildClientAssertion(o: { tenantId: string; clientId: string; signer: CertSigner; now?: () => Date }): Promise<string> {
  const t = Math.floor((o.now ?? (() => new Date()))().getTime() / 1000);
  const header = { alg: 'RS256', typ: 'JWT', 'x5t#S256': await o.signer.x5tS256() };
  const payload = { aud: `https://login.microsoftonline.com/${o.tenantId}/oauth2/v2.0/token`, iss: o.clientId, sub: o.clientId, jti: randomUUID(), nbf: t - 30, exp: t + 300 };
  const signing = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const sig = await o.signer.sign(Buffer.from(signing));
  return `${signing}.${b64url(sig)}`;
}
