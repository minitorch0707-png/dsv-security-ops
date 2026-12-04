# Go-live decisions and verification checklist (brief §13)

Development continues on synthetic data and configurable defaults until each item is confirmed. Record **who confirmed, when, and the evidence**.

## Roster and timing
| # | Decision / input | Current default (synthetic) | Where configured | Confirmed |
|---|---|---|---|---|
| R1 | Five shift definitions and local start/end times | 07:00 / 15:00 / 23:00 weekday (8 h); weekend day 11:00 (12 h); weekend overnight 23:00 (12 h). **EXAMPLE**, so DSV publication is refused | Site config → roster version | ☐ |
| R2 | Sunday-night and Friday-night cutovers and attribution | Overnights belong to the service date they end on | `serviceDateOffsetDays` | ☐ |
| R3 | Holiday / regular rules | No automatic holiday closure; overrides per date | Roster overrides | ☐ |
| R4 | Start-report grace windows | On time from 60 min before to 60 min after start; review if >72 h late or >12 h early | `grace` | ☐ |
| R5 | Weekly cutoff and run time | Mon–Sun week; run Monday 13:00 site time | `schedule` | ☐ |
| R6 | End-of-shift attestation required? | Not required (start-of-shift checklist + optional updates) | Form schema | ☐ |
| R7 | Coverage go-live date | First week with any intake | `coverageStartDate` | ☐ |

## Form content
| # | Item | Default | Confirmed |
|---|---|---|---|
| F1 | Final question list and wording | 11 checks + Sections A–E (schema 1.0.0) | ☐ |
| F2 | Which checks allow N/A | Loaded trailers, truck security, unloaded/unattended trailers | ☐ |
| F3 | Official gate/location labels | "Gate 1 (example label)", "Gate 2 (example label)" | ☐ |
| F4 | Required discrepancy details | Affected checks, details, urgency, action taken, action state, management notified | ☐ |
| F5 | Does authenticated attestation satisfy the paper signature requirement? | Attestation ATT-1 + Forms identity | ☐ |

## Tenant, identity and hosting
| # | Item | Confirmed |
|---|---|---|
| T1 | Owning Microsoft 365 group and ≥2 designated owners | ☐ |
| T2 | Contracted / weekend guards can sign in (accounts, MFA, phones) | ☐ |
| T3 | Approved phone/network access at the posts | ☐ |
| T4 | Restricted SharePoint site URL and who may view raw records | ☐ |
| T5 | Flow connection owner, DLP policy, Power Automate licensing | ☐ |
| T6 | App consent for desktop and worker (`Sites.Selected` grants) | ☐ |
| T7 | Production worker identity and certificate custody | ☐ |
| T8 | Always-on managed Windows host; approved install and signing path | ☐ |

## Alerts and reporting
| # | Item | Default | Confirmed |
|---|---|---|---|
| A1 | Alert policy: what is urgent | Issue found on exterior lighting or CCTV; guard urgency urgent/outage; any outage category | ☐ |
| A2 | Immediate channel, recipients, backups | Teams standard channel (membership-restricted) | ☐ |
| A3 | Escalation and acknowledgement reminder | Reminder after 60 min unacknowledged | ☐ |
| A4 | Weekly push cadence/channel | In-app + SharePoint library only; **no routine email** | ☐ |
| A5 | Retention; access to raw records and historic exports; where original PDFs are kept | Not set | ☐ |

## Brand, release and devices
| # | Item | Confirmed |
|---|---|---|
| B1 | Approved DSV logo/palette (provisional navy palette and wordmark text in use) | ☐ |
| B2 | Final site display name ("DSV Road — Brampton, ON (pilot)") | ☐ |
| B3 | Final form link → regenerate signage (`npm run signage`) | ☐ |
| B4 | Repository owner/visibility and release access policy | ☐ |
| B5 | Exact device OS/architecture and memory: user's Mac and DSV Windows host | ☐ |

## Pre-rollout acceptance (brief §12, tenant evidence required)
- [ ] Production QR printed at full size and scanned on a real phone; sign-in; all branches; two shifts by the same guard.
- [ ] Unauthorised account refused; responder and timestamp correct in SharePoint and the app.
- [ ] Urgent alert delivered with the desktop and Ollama closed; replay sends no second alert; a failure is visible.
- [ ] Worker on the Windows host via Task Scheduler; interrupted-and-recovered catch-up shown.
- [ ] Windows installer: install, launch, upgrade keeping data, uninstall (on real Windows or an approved VM).
- [ ] Second manager reaches the briefing library from Microsoft 365.
- [ ] Guard escalation fallback validated separately.


## Additions
- B1: DSV approves the app icon/brand treatment (white mark on navy is a pilot) and confirms palette/typography in the Brand Portal.
- Fill `m365/graph/deployment-profile.example.json` (no secrets) and validate with `import-profile --dry-run`.
- Run the acceptance table in IT_SETUP_AND_VERIFICATION.md and record in LIVE_VERIFICATION_LOG.md.
