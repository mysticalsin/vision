# OWASP ASVS 4.0.3, Level 2 checklist

Walked in Task 26 against the code in this repository and the attack results in [attack-results.md](attack-results.md). Scope: V2 authentication, V3 session management, V4 access control, V5 validation and encoding, V7 errors and logging, V8 data protection, V9 communications, V12 files, V13 API, V14 configuration. Chapters V1, V6, V10, V11 and V16 are out of scope for this task.

Status values: **Pass** (control exists and was tested), **Fixed** (a gap found in this task, fixed with a regression test), **Accepted** (a known gap with a reason and an owner decision in the [pentest report](pentest-report.md#residual-risks-and-accepted-risks)), **N/A** (the feature does not exist).

Evidence names: `A1`, `B2.a` and so on are check ids in `scripts/security/attack-tests.ts` (results in [attack-results.md](attack-results.md)). `file.test.ts` names are vitest suites in this repository. `F-nn` are findings in the [pentest report](pentest-report.md).

Vision has no passwords. Staff and customers prove an email address with a one-time code (or with Cloudflare Access One-time PIN, which is the production setting today).

## V2 Authentication

| ASVS | Requirement (short) | Status | Evidence |
|---|---|---|---|
| 2.1.1 to 2.1.12 | Password policy, strength meters, paste, no composition rules | N/A | No passwords exist. |
| 2.2.1 | Anti-automation: limits against credential stuffing and brute force | Pass | Codes: 5 per address and 20 per network per 15 min to request, 50 per network per 15 min to check, 5 attempts per code (`packages/core/src/rate-limit.ts`, `otp.ts`). Attacks `B2.a` to `B2.k`, `B2.p` to `B2.r` (lockout, caps, races). Guessing bound: 25 guesses per address per 15 min, 0.0025 % per window. `B2.n`: a code request answers in the same time for an allowed and a refused address (F-10, fixed). |
| 2.2.2 | Weak authenticators (SMS, email) only as secondary | Accepted | Email is the only factor. Staff and customers are low-assurance by product decision (spec section 5); Entra ID OIDC is designed in `docs/entra-id.md`. Risk R-04. |
| 2.2.3 | Users notified of authentication detail changes | Accepted | No change notifications. Sign-ins are audited (`staff.signin`, F-08) and visible to admins. Risk R-12. |
| 2.3.1 to 2.3.3 | Initial credentials, renewal | N/A | None issued. The first admin comes from an operator-minted single-use link or the bootstrap address (`docs/runbook.md`). |
| 2.4.1 to 2.4.5 | Credential storage (hashing) | N/A | No stored credentials. Codes are stored only as HMAC-SHA256 under `OTP_PEPPER`. |
| 2.5.1 to 2.5.7 | Credential recovery | N/A | No recovery secrets. A lost mailbox is an administrator action (disable and re-enable). |
| 2.7.1 | No clear-text OOB over PSTN | Pass | Email only. |
| 2.7.2 | OOB codes expire after 10 minutes | Pass | `OTP_TTL_MS` = 10 min (`otp.ts`); unit tests in `otp.test.ts`. |
| 2.7.3 | OOB codes usable once | Pass | Atomic consume. Race checks `B2.p` and `B2.q`: twelve simultaneous verifications of one code give one session. |
| 2.7.4 | OOB verifier and authenticator use secure independent channels | Pass | Code by email, check over HTTPS. |
| 2.7.5 | Only a hash of the code is stored | Pass | HMAC-SHA256 with pepper; constant-time compare. |
| 2.7.6 | Code from a secure RNG with at least 20 bits | Pass | `crypto.getRandomValues`, rejection sampling, 6 digits (19.9 bits, the ASVS text calls six digits sufficient), five attempts. |
| 2.8.x | Time-based OTP devices | N/A | |
| 2.9.x | Cryptographic authenticators | N/A | |
| 2.10.1 to 2.10.4 | Service authentication: no default credentials, secrets not in source | Pass | Container authenticates with `X-Media-Secret`, constant-time compare; storage with a scoped expiring token (`B`, `E2.a` to `E2.g`). Secrets are Worker secrets. Semgrep `p/secrets` clean; no secret in git history (searched). |

## V3 Session management

| ASVS | Requirement (short) | Status | Evidence |
|---|---|---|---|
| 3.1.1 | Session tokens never in URLs | Pass | Cookies only. (Share links and playback grants are bearer credentials in a path by design; see 13.1.3.) |
| 3.2.1 | New session token on authentication | Pass | Rotation: `B3.d` (a planted cookie is replaced), `auth.test.ts`. |
| 3.2.2 | Tokens have at least 64 bits of entropy | Pass | 256-bit random id; only an HMAC of it is stored (`core/src/sessions.ts`). |
| 3.2.3 | Tokens kept in the browser only in secure cookies | Pass | `HttpOnly`, `Secure`, `SameSite=Lax` (`A7`, `A9`). |
| 3.2.4 | Tokens from approved cryptographic algorithms | Pass | CSPRNG id, HMAC-SHA256 at rest. |
| 3.3.1 | Logout invalidates the session server-side | Pass | `B3.e`: every copy of the cookie stops working. |
| 3.3.2 | Re-authentication after a period: 12 hours or 30 minutes idle (L2) | Accepted | Idle 8 hours, absolute 7 days (product spec; Global Constraints). The absolute limit is longer than the L2 guidance. Risk R-05. |
| 3.3.3 | Other sessions ended after credential change | N/A | No credentials. A disabled account loses all sessions at once (`B3.f`). |
| 3.3.4 | Users can view and end their sessions | Accepted | Not offered; an admin disables the account. Risk R-12. |
| 3.4.1 | `Secure` attribute | Pass | `A7`, `A9`. |
| 3.4.2 | `HttpOnly` attribute | Pass | `A7`, `A9`. |
| 3.4.3 | `SameSite` attribute | Pass | `Lax`, plus the CSRF header and Origin check. |
| 3.4.4 | `__Host-` prefix | Pass | `__Host-vision_session`, `__Host-vision_viewer`; no `Domain`. |
| 3.4.5 | Cookie path as restrictive as possible | Pass | `Path=/` is required by `__Host-`. |
| 3.5.1 to 3.5.3 | Token-based sessions (JWT) | Pass | The Cloudflare Access assertion is verified: RS256 only, issuer, audience, `exp` required (F-07), certs cached with timeout and negative cache. `K1.a` to `K1.f`, `access-verifier.test.ts`. |
| 3.7.1 | Re-authentication before sensitive transactions | Accepted | Admin actions need only the admin session; privacy erase needs the address typed twice. Risk R-12. |

## V4 Access control

| ASVS | Requirement (short) | Status | Evidence |
|---|---|---|---|
| 4.1.1 | Access control enforced on a trusted service layer | Pass | Server-side middleware: `requireAdmin` runs before every `/api/admin/*` handler (`app.ts`). |
| 4.1.2 | User and permission attributes cannot be changed by users | Pass | `C3.a` to `C3.d` (mass assignment, self-promotion). |
| 4.1.3 | Least privilege | Pass | Roles `admin`, `member`, external `viewer` with a session per screening (`core/src/authz.ts`). |
| 4.1.5 | Access controls fail securely | Pass | Deny by default. `C1.a`: all 46 admin routes (read from the live route table) give 401 anonymous and 403 member; `C1.b`, `C1.c` path and verb tricks. `admin-guard.test.ts`. |
| 4.2.1 | No IDOR on records or files | Pass | `C2.a` to `C2.g` (shares, links, videos, sources, versions, frames, notifications), `D1.a` to `D1.d` (cross-screening). Another member's screening is a 404, not a 403. |
| 4.2.2 | Strong anti-CSRF | Pass | `G1.a` to `G1.f`: header `X-Vision-Request: 1` plus exact same-origin `Origin` on every write, before routing. |
| 4.3.1 | Administrative interfaces use MFA | Accepted | Admins use the same email code (and Cloudflare Access in production). Risk R-04. |
| 4.3.2 | Directory browsing disabled, no metadata files served | Pass | ZAP 10033 pass; assets come only from the built SPA. |
| 4.3.3 | Step-up for high-value transactions (L3) | N/A | Not an L2 requirement. |

## V5 Validation, sanitization and encoding

| ASVS | Requirement (short) | Status | Evidence |
|---|---|---|---|
| 5.1.1 | HTTP parameter pollution defences | Pass | Zod schemas take one value per field (`H2.a` fuzzes every query parameter). |
| 5.1.2 | Mass assignment protection | Pass | Unknown body fields are dropped; `C3.a`, `C3.b`. |
| 5.1.3 | Positive input validation | Pass | Zod on every body, query and id (`idParam` for ULIDs; F-04 closed the last gap). |
| 5.1.4 | Strongly typed structured data | Pass | Zod schemas in `packages/core/src/schemas`. |
| 5.1.5 | Redirects only to trusted destinations | Pass | `safeNext` (server and SPA), fixed redirect targets. `I1.a` to `I1.c`, `I2` (eight hostile `next` values in a real browser sign-in). |
| 5.2.1 | HTML from untrusted editors sanitised | N/A | No rich text anywhere. |
| 5.2.2 | Unstructured data sanitised | Pass | `safeFilename` for object keys; `Content-Disposition` builder (`F3.c`). |
| 5.2.3 | No SMTP injection | Pass | `singleLine()` on subjects and names; `H1.d` (CR/LF in titles and names). |
| 5.2.4 | No `eval` or dynamic code | Pass | CSP has no `unsafe-eval`; Semgrep rule `vision-dynamic-code`. |
| 5.2.5 | No server-side template injection | Pass | No server templates; emails escape every value (`H1.c`, `emails.test.ts`). |
| 5.2.6 | SSRF protection | Pass | No user-supplied URL is fetched. The Worker fetches only the Access certs URL built from config. Container storage URL: R-09. |
| 5.2.7 | SVG sanitised | Pass | SVG is never accepted as a video (`F1.a`) and no uploaded file is served inline. |
| 5.3.1 | Output encoding for the context | Pass | React text rendering only; `dangerouslySetInnerHTML` banned by Semgrep rule. `H3.a`, `H3.b`: seven payloads in titles, messages, customer names rendered on 12 pages in a real browser, none executed, all shown as literal text. |
| 5.3.3 | Context-aware escaping against XSS | Pass | As above, plus emails (`H1.c`). |
| 5.3.4 | Parameterised queries or ORM | Pass | Drizzle and bound parameters; `vision-sql-raw-non-literal` and `vision-d1-prepare-interpolation` rules. `H2.a`, `H2.b`: 340 injection strings, no 5xx, no database text. FTS5 input is tokenised and quoted (`H2.c`). |
| 5.3.6 | JavaScript injection | Pass | CSP `script-src 'self'`, plus `'wasm-unsafe-eval'` only on the knowledge page and the Tesseract worker. That token compiles the self-hosted Tesseract wasm. It does not allow JavaScript eval. |
| 5.3.8 | OS command injection | Pass | The media container calls ffmpeg with argument lists, never a shell; `-protocol_whitelist file,pipe` (`F1.e`). |
| 5.3.9 | Local and remote file inclusion | Pass | Keys are built from validated ids; `E1.a`, `E2.d`: 22 segment and 13 storage traversal variants. |
| 5.4.x | Memory-safe code | Accepted | The Worker is memory-safe. The media container parses untrusted video with native ffmpeg inside a non-root container with no credentials. Risk R-08. |
| 5.5.x | Safe deserialisation | Pass | JSON only. |

## V7 Error handling and logging

| ASVS | Requirement (short) | Status | Evidence |
|---|---|---|---|
| 7.1.1 | No credentials or payment data in logs | Pass | Semgrep rule `vision-secret-in-log`; all log calls print class names or ids. |
| 7.1.2 | No other sensitive data in logs | Fixed | F-03: an unhandled database error logged Drizzle's quoted parameters (addresses, hashes). Regression: `http-errors.test.ts`. |
| 7.1.3 | Security events logged (authentication, access control failures) | Accepted | Audit log: sign-ins (`staff.signin`), viewer verification, share, admin, privacy and download actions. Failed codes and 403 answers are counted by the rate limiter, not logged. Risk R-10. |
| 7.1.4 | Enough context per event | Pass | Actor, target, action, truncated IP, time (`audit_log`). |
| 7.2.1 | All authentication decisions logged (L2) | Accepted | Successes yes, failures no. Risk R-10. |
| 7.2.2 | All access control decisions logged (L2) | Accepted | Not logged. Risk R-10. |
| 7.3.1 | Log injection encoded | Pass | Audit metadata is JSON; log lines never include request text. |
| 7.3.3 | Logs protected from unauthorised access | Pass | The audit log is admin-only; Workers logs sit behind the Cloudflare account. |
| 7.3.4 | Time sources synchronised | Pass | One server clock, UTC epoch milliseconds. |
| 7.4.1 | Generic error message for unexpected errors | Pass | `{"error":{"code":"internal"}}`; `A4.*`, `L3`. |
| 7.4.2 | Exception handling everywhere | Pass | Global `onError`; failures after the response are caught and logged by class (`after-response.test.ts`). |
| 7.4.3 | Last-resort error handler | Accepted | A configuration failure at start-up (before the app exists) answers with the platform's error page without our headers. Needs operator access to cause. Risk R-11. |

## V8 Data protection

| ASVS | Requirement (short) | Status | Evidence |
|---|---|---|---|
| 8.1.1 | Sensitive data not cached by server components | Pass | No shared cache is used. |
| 8.1.2 | Client caching of sensitive data disabled | Fixed | F-02: API answers had no `Cache-Control`. Now `no-store` unless a route sets its own (`A6.*`, `security.test.ts`). |
| 8.1.3 | Only the parameters needed are sent | Pass | Request bodies are schema-bound. |
| 8.1.4 | Abnormal request volume detected | Pass | Rate limits on codes, events (120 per minute per session, `J2.b`) and per-screening sends (200 per hour). |
| 8.1.5 | Regular backups | Pass | D1 Time Travel, 30 days (`docs/runbook.md`). |
| 8.2.1 | Anti-caching headers | Fixed | F-02. |
| 8.2.2 | No sensitive data in browser storage | Pass | `sessionStorage` holds up to 20 video ids (the reel). Tokens live only in `HttpOnly` cookies. |
| 8.2.3 | Client data cleared at session end | Pass | Sign-out clears the query cache (`signout.test.tsx`). |
| 8.3.1 | Sensitive data in body or headers, not the URL | Accepted | Share tokens and playback grants are in the path by design (they are the link). `Referrer-Policy: no-referrer` on `/s/*`, `/api/public/*`, `/assets/*` (`A2.*`); grants live 5 minutes. Risk R-06. |
| 8.3.2 | Users can get and delete their data | Pass | Privacy export and erase (admin-run DSAR, `docs/gdpr/dsar-procedure.md`). |
| 8.3.3 | Clear statement of how personal data is used | Fixed | F-06: the notice claimed a browser type that is not stored and omitted the forwarded-link record and sender notice. Regression: `viewer-components.test.tsx`. |
| 8.3.4 | Sensitive data classified and protected | Pass | `docs/gdpr/` (records, retention, processors). |
| 8.3.5 | Access to sensitive data audited | Pass | `source.download`, `share.link_view`, `privacy.export`, `privacy.erase`, `viewer.verify`, `viewer.watch_erasure` (viewer id hash, deleted counts, time). |
| 8.3.7 | Sensitive data encrypted or hashed with approved algorithms | Pass | Screening links sealed with AES-GCM (random IV); codes and session ids as HMAC-SHA256. Tokens hashed with SHA-256 for lookup. |
| 8.3.8 | Retention and purge of personal data | Fixed | F-05: viewers and invite lists outlived the 24-month promise. Daily job now anonymises and deletes them (`privacy.test.ts`, `retention.test.ts`). |

## V9 Communications

| ASVS | Requirement (short) | Status | Evidence |
|---|---|---|---|
| 9.1.1 | TLS for all client connectivity | Fixed | F-09: the workers.dev hostname answered plain http with 200. Production Worker now redirects reads to https and refuses writes (`https.test.ts`); `.dev` hosts are also HSTS-preloaded. Live retest after redeploy: `L12`. |
| 9.1.2 | Strong TLS configuration | Pass | Cloudflare-managed. `L10`: TLS 1.2 or 1.3. |
| 9.1.3 | Only current TLS versions | Pass | `L11`: TLS 1.1 refused. |
| 9.2.1 | TLS for connections to and from backends | Pass | Access certs over https; container to Worker over `APP_ORIGIN` (https in production, refused otherwise by config). D1, R2, Workers AI, Vectorize are Cloudflare-internal bindings. |
| 9.2.2 | Encrypted communications to external services | Pass | Same. |

## V12 Files and resources

| ASVS | Requirement (short) | Status | Evidence |
|---|---|---|---|
| 12.1.1 | Upload size limits | Pass | 10 GiB per file, exact part sizes (50 MiB), 100 MiB per internal object; `F1.a`, `F2.a` to `F2.d`, `E2.f`. |
| 12.1.2 | Compressed file zip bombs | N/A | Nothing is decompressed. |
| 12.1.3 | File count quotas per user | Accepted | Uploads are admin-only. Risk R-13. |
| 12.2.1 | File type matches the expected type | Pass | Allow-list of four video types, then `ffprobe` must find a video stream. `F1.e`: HTML, SVG, PHP, text, an HLS playlist pointing at a URL and an empty file all rejected by the real probe. |
| 12.3.1 | Filenames never used as paths | Pass | `safeFilename`; `F1.b`. |
| 12.3.2 | No inclusion of untrusted files | Pass | |
| 12.3.3 | No path traversal | Pass | `E1.a`, `E2.d`, `E2.g`. |
| 12.3.4 | No reflected file download | Pass | Downloads are attachments with `application/octet-stream` and `nosniff` (`F3.a`, F-04). |
| 12.3.5 | Untrusted files not executed server-side | Pass | Only transcoded by ffmpeg in the container. |
| 12.4.1 | Files stored outside the web root | Pass | R2; nothing under the static assets. `F1.c`, `F1.d`. |
| 12.4.2 | Uploaded files scanned for malware | Accepted | No antivirus. Admin-only uploads, never served raw, re-encoded before anyone sees them. Risk R-13. |
| 12.5.1 | Only required file types served | Pass | The built SPA and generated HLS only. |
| 12.5.2 | Uploaded files never rendered as active content | Pass | `F1.c`, `F3.a`. |
| 12.6.1 | SSRF allow-list | Pass | See 5.2.6. |

## V13 API and web service

| ASVS | Requirement (short) | Status | Evidence |
|---|---|---|---|
| 13.1.1 | One encoding and parser for all components | Pass | JSON everywhere. |
| 13.1.3 | API URLs do not expose secrets | Accepted | Share token (path) and playback grant (path, 5 minutes) are bearer links by design. Risk R-06. |
| 13.1.4 | Authorisation at URI and resource level | Pass | Role guard plus per-resource checks (`C2.*`, `D1.*`). |
| 13.1.5 | Unexpected content types rejected | Accepted | JSON routes parse the body whatever its `Content-Type`; a cross-site request still needs the custom header (preflight). `J1.d`: never a 5xx. Risk R-14. |
| 13.2.1 | HTTP methods valid for the action | Pass | `G1.d`, `E2.e`, `A5`. |
| 13.2.2 | Schema validation of JSON | Pass | Zod, and bodies over 64 KiB are refused with 413 before parsing (F-01; `J1.a`, `security.test.ts`). |
| 13.2.3 | CSRF protection for RESTful services | Pass | `G1.a` to `G1.f`. |
| 13.2.5 | Explicit content type on responses | Pass | Every API answer is JSON or the intended media type. |
| 13.3.x, 13.4.x | SOAP, GraphQL | N/A | |

## V14 Configuration

| ASVS | Requirement (short) | Status | Evidence |
|---|---|---|---|
| 14.1.1 | Build pipeline runs SAST, SCA and DAST | Accepted | The tools exist and pass (`npm run security:semgrep`, `npm audit`, `pip-audit`, `scripts/security/zap-baseline.sh`, `npm run security:attack`) but no CI service is configured in this repository yet. Risk R-15. |
| 14.2.1 | Components up to date, no known vulnerabilities | Pass | `npm audit --omit=dev`: 0. `pip-audit` on `uv.lock`: none. 15 moderate advisories in dev tooling only (eslint, drizzle-kit): not shipped. |
| 14.2.2 | Unneeded features and documentation removed | Pass | Container docs and OpenAPI disabled; dev routes exist only in development and e2e (`L7b.*` live). |
| 14.2.3 | No unsafe third-party hosted assets or SRI | Pass | Everything is first-party (fonts included); ZAP 10017 and 90003 pass. |
| 14.2.4 | Third-party components from trusted repositories, pinned | Pass | npm and PyPI, lock files with hashes; Python resolves only versions public for 7 days (`exclude-newer`, F-11). |
| 14.2.5 | Software bill of materials | Accepted | Not generated. `npm sbom` and `uv export` can produce one. Risk R-15. |
| 14.3.1 | No stack traces or verbose errors | Pass | `A4.*`, `L3`; ZAP 10023, 90022 pass. |
| 14.3.2 | Debug modes off in production | Pass | `ENVIRONMENT=production` refuses fake providers, `dev-outbox` and non-https origin; dev routes are not mounted. |
| 14.3.3 | No version disclosure in headers | Pass | ZAP 10036, 10037 pass; `Server` is Cloudflare's. |
| 14.4.1 | Content-Type with charset on every response | Pass | HTML `text/html; charset=utf-8`; JSON is `application/json`. ZAP 90011 passes. |
| 14.4.3 | Content Security Policy | Pass | `A1.*`: `script-src 'self'` on public pages, and `script-src 'self' 'wasm-unsafe-eval'` on the knowledge page and the Tesseract worker. `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`, `frame-ancestors 'none'`. The wasm token compiles Tesseract and does not allow JavaScript eval. Two other relaxations the UI stack needs (`style-src-attr 'unsafe-inline'`, `worker-src blob:`) are accepted: no script runs from them. |
| 14.4.4 | `X-Content-Type-Options: nosniff` | Pass | `A1.*`. |
| 14.4.5 | HSTS | Pass | Two years, `includeSubDomains`. |
| 14.4.6 | Referrer-Policy | Pass | `no-referrer` on pages that carry tokens; `strict-origin-when-cross-origin` elsewhere. |
| 14.4.7 | Framing restricted | Pass | CSP `frame-ancestors 'none'` and `X-Frame-Options: DENY`. |
| 14.5.1 | Only the HTTP methods the app uses are accepted | Pass | `A5`, `C1.c`, `E2.e`. |
| 14.5.2 | Origin header is not used for authentication | Pass | Origin is an extra CSRF check on top of the header and `SameSite`. |
| 14.5.3 | Strict CORS allow-list | Pass | No CORS at all (`A3`, `L6`). |
| 14.5.4 | Headers set by a trusted proxy are authenticated | Pass | `CF-Connecting-IP` is trusted only on Cloudflare, which overwrites it. The Node/Azure entry must pin it before launch (`docs/deploy-azure.md`). Access assertions are always verified, never trusted as headers (`K1.a` to `K1.c`). |

## Cross-Origin isolation headers (not in ASVS 4.0.3 L2)

ZAP reports `Cross-Origin-Embedder-Policy` and `Cross-Origin-Resource-Policy` as missing (Low). `Cross-Origin-Opener-Policy: same-origin` is set. All resources are first-party, so both headers are feasible; they are deferred until the player has been regression-tested with them. Risk R-07.
