# Entra ID app registrations and Microsoft Graph access

**Status: specification only. Nothing has been registered, consented, or tested against a DSV tenant from this repository.** An authorized DSV Entra administrator performs these steps.

## Principles (non-negotiable)
- **Least privilege by selected resource.** Use `Sites.Selected` (or `Lists.SelectedOperations.Selected` per list) plus an explicit grant on the one restricted site or list. Never `Sites.Read.All`, `Sites.ReadWrite.All`, or `Files.ReadWrite.All` to work around a consent problem.
- **No client secret anywhere in the desktop app.** The desktop is a *public client* that uses Authorization Code + PKCE on the system browser. The unattended worker authenticates with a **certificate** whose private key sits in the Windows certificate store (or an approved vault), never in the repo, a config file in Git, or CI.
- **Pinned tenant.** Configure the tenant GUID in `GraphConfig.tenantId`. The adapter refuses `common`, `organizations` and `consumers` for production.
- The Forms → SharePoint → Teams path runs entirely in Power Automate under the flow connection owner. This app does not read Forms, and does not use unsupported Forms APIs.

## 1. Desktop app — "DSV Security Operations (desktop)"
| Setting | Value |
|---|---|
| Supported account types | Accounts in this organizational directory only (single tenant) |
| Platform | Mobile and desktop applications, redirect URI `http://localhost` (MSAL loopback) |
| Allow public client flows | Yes (PKCE). No secret, no certificate |
| Delegated permissions | `Sites.Selected` (Microsoft Graph), plus `User.Read` for the display name |
| Assignment required | **Yes**. Assign the managers / reviewers security group (Enterprise applications → Properties) |
| App roles (optional) | `Ops.Viewer`, `Ops.Manager`, `Ops.Admin`, mapped to the desktop's viewer/manager/admin roles |

Delegated `Sites.Selected` still requires the signed-in user to have access to the site. Data access stays bounded by both the grant and the user's SharePoint permissions.

## 2. Worker app — "DSV Security Operations (worker)"
| Setting | Value |
|---|---|
| Supported account types | Single tenant |
| Credentials | **Certificate only** (upload the public `.cer`). No client secret |
| Application permissions | `Sites.Selected` (admin consent), or `Lists.SelectedOperations.Selected` for per-list grants |
| Grant | `read` on *DSV Shift Intake*; `write` on *DSV Shift Reports*, *DSV Security Exceptions*, *DSV Worker Status*, and the *DSV Security Briefings* library |

### Grant the selected resource (admin, Graph Explorer or PowerShell)
```http
POST https://graph.microsoft.com/v1.0/sites/{site-id}/permissions
{ "roles": ["write"], "grantedToIdentities": [{ "application": { "id": "<worker-client-id>", "displayName": "DSV Security Operations (worker)" } }] }
```
Prefer the narrower per-list grant (`Lists.SelectedOperations.Selected`, `POST /sites/{site-id}/lists/{list-id}/permissions`) with `read` on the Intake list and `write` on the others. Confirm with DSV IT which one tenant policy allows.

### Certificate lifecycle
1. **Create** on the managed worker host, non-exportable, in `Cert:\LocalMachine\My`. Use the worker service account's private-key ACL only:
   `New-SelfSignedCertificate -Subject "CN=DSV-SecOps-Worker" -CertStoreLocation Cert:\LocalMachine\My -KeyExportPolicy NonExportable -KeySpec Signature -KeyLength 3072 -NotAfter (Get-Date).AddMonths(12)`
   A CA-issued certificate is preferred if DSV PKI policy requires one.
2. **Export only the public part** (`.cer`) and upload it to the worker app registration.
3. **Configure** `workerCertThumbprint` in the DSV environment settings. `workerCertPrivateKeyPath` is only for hosts where policy places a PEM in OS-protected storage. On Windows, prefer the certificate store. *(The current adapter reads a PEM path. A Windows-store signer is an open item; see docs/RELEASE_STATUS.md.)*
4. **Rotate** at least 30 days before expiry. Add the new certificate alongside the old one, switch the thumbprint, verify a `health` run, then remove the old one.
5. **Revoke** on host compromise or decommission. Remove the certificate from the app registration (access stops at once), remove the site grant, and disable the scheduled task.

## 3. Verification (record evidence)
- [ ] Desktop sign-in works for an assigned manager and is refused for an unassigned user.
- [ ] A worker `health` / `sync` run reads the Intake list and cannot read any other site (expect 403).
- [ ] No secret is present in the app registration, desktop package, or worker configuration.
- [ ] The tenant GUID is pinned. A sign-in attempt from another tenant fails.


## Update (supersedes earlier PEM wording)
- Worker: certificate in the Windows certificate store (non-exportable); upload only the public .cer. PEM path is a testing fallback.
- Desktop app: define app roles `Ops.Viewer`, `Ops.Manager`, `Ops.Admin`, set Assignment required = Yes, assign groups.
- See docs/IT_SETUP_AND_VERIFICATION.md.
