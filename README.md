# MyPlan

MyPlan is a local-first project and coursework manager built with Hono, Cloudflare Workers, and Cloudflare D1. It includes nested folders, weighted grade tracking, task dependencies, and folder, board, list, and Gantt views.

## Highlights

- Authentication and project-specific view/edit permissions.
- Nested folders with optional grade weights and custom colors.
- Current, maximum possible, and minimum possible grade calculations.
- Folder, board, list, and Gantt views, including task reordering.
- Task import/export using MyPlan JSON backups and CSV profiles for Microsoft Planner, monday.com, and ClickUp.
- BYU Learning Suite and Canvas saved-page imports using HTML files.
- Gantt SVG export, project calendars, adjustable dates and scale, and task start/due times.
- Opt-in daily email digests with per-user delivery time, time zone, and task filters.
- Account-synced personal to-do lists and reusable shopping checklists.
- Custom fields, multiple sort keys, and a saved light/dark appearance preference.

## Local setup

Requirements: Node.js 18 or newer and npm.

1. Clone the repository and install dependencies:

   ```bash
   git clone https://github.com/UltimitWinner/ProjectManagement.git
   cd ProjectManagement
   npm install
   ```

2. Copy `.dev.vars.example` to `.dev.vars` and set a unique `APP_PEPPER` of at least 32 characters, a bootstrap username, and a password of at least 12 characters. `.dev.vars` is ignored by Git. Keep `APP_PEPPER` unchanged after account creation because password verification and encrypted Canvas tokens depend on it. `CANVAS_ALLOWED_HOSTS` is optional and only needed for a custom Canvas hostname that is not a standard Instructure or education domain.

3. Start the local development server:

   ```bash
   npm run dev
   ```

4. Open [http://127.0.0.1:8787](http://127.0.0.1:8787).

### Local documents beta

Start the isolated local beta with:

```bash
npm run beta
```

Open [http://127.0.0.1:8787/documents.html](http://127.0.0.1:8787/documents.html). The beta starts a loopback-only signaling relay at `ws://127.0.0.1:4444` for local browser-to-browser tests. The document owner stores encrypted document bodies, titles, and version history in this browser's IndexedDB; content is not written to D1 or the Worker. A collaborator opening an invite can join as a temporary guest without making a vault or choosing a passphrase. The guest copy stays in memory for that tab/session and is discarded when they leave; the owner keeps the saved copy. Use **Download encrypted backup** regularly to save the vault's encrypted document records and version history in a JSON file under Downloads. **Restore encrypted backup** accepts that file in another browser; the vault passphrase is required. The passphrase is not in the backup and cannot be recovered by MyPlan. Markdown export remains available for individual documents. The editor and math packages load when a document is opened; collaboration networking and invite cryptography load only when sharing is used.

For collaboration, create one invite link per person. Each person opens their link and sends back a reply code; pasting and approving that code authorizes that invite's connection. The ML-KEM-768 reply handshake derives the room password, Yjs encrypts signaling messages, and browser WebRTC protects the peer data channel. The local beta uses its loopback relay; deployed versions use a same-origin Cloudflare Durable Object only for ephemeral signaling. It forwards room-encrypted WebRTC setup messages and does not store document content or relay document traffic. WebRTC attempts direct browser-to-browser connections and does not use a TURN service, so a network that blocks peer traffic may still prevent the final connection. Cloudflare currently lists Durable Objects on its Free plan with daily usage limits; check the account plan and usage before deployment. Offline-copy approval is signed by the host's invite key and verified by the guest, but remains a consent workflow, not copy protection: collaborators already receive document contents to edit.

Connected collaborators also establish a signed direct peer mesh for resumable file pieces and group audio/video. File pieces are AES-GCM encrypted before local IndexedDB storage, verified by per-piece SHA-256 digests, and transferred directly over DTLS-protected WebRTC channels. Completed pieces remain available to other collaborators, so interrupted downloads can resume from any connected peer holding the missing pieces. There is no app-level total file-size cap; usable size depends on browser storage, available disk space, and browser capabilities. Browsers without streaming save-file support may need enough memory to assemble the downloaded file.

Documents support multiple chapter tabs, with each chapter kept as a separate collaborative text. Markdown export combines the chapters; encrypted `.myplan` export preserves the chapter tabs and page settings. Page layout packs blocks and long paragraphs onto editable paper-sized pages, with estimated page and word counts for the current chapter and whole book. Print setup supports Letter, A4, Legal, and A5 paper, portrait or landscape, per-edge margins, body font size, line spacing, running header/footer text, page numbers, and printing any selected set of chapters. Browser print pagination can differ slightly from the on-screen estimate because of font and graphics rendering. Custom chat messages can be encrypted with a separately shared passphrase; without it, recipients see ciphertext. Both formats use PBKDF2-SHA-256 and AES-GCM, and the passphrase is not included in the file or chat message. Use a long memorable phrase and send it through a separate trusted channel.

Invite links can also be copied, placed in a native share sheet or email draft, or displayed as QR codes generated locally in the browser. If the local vault password is lost, **Start a new vault and discard this one** deletes the encrypted records and lets the browser create a fresh vault. This is irreversible; a previously downloaded encrypted backup is the only way to recover the old records.

Version history supports checkpoints, branches, compare, restore, and conflict-marked merges. Merge resolution remains a manual editing step when the same lines changed on both branches.

## Tests

Run the unit tests with `npm test`. The suite uses Node's built-in test runner.

## Data storage

Project and task data are stored in Cloudflare D1. Schema changes are in `migrations/` and should be applied in order. MyPlan JSON exports preserve the app's folder structure, task data, custom field definitions, and dependencies. CSV profiles support spreadsheet transfer; they do not directly connect to external services.

Personal to-do and shopping lists are private to the signed-in account and sync through D1. Updates use a revision check so changes from another device are reported instead of silently overwriting the current list.

## Cloudflare deployment

1. Log in with Wrangler: `npx wrangler login`.
2. Create a D1 database: `npx wrangler d1 create pm_db`.
3. Put the returned database ID in `wrangler.toml` and configure `APP_PEPPER`, `BOOTSTRAP_USERNAME`, `BOOTSTRAP_PASSWORD`, and `BOOTSTRAP_NAME` as Worker secrets or variables.
4. Apply migrations and deploy:

   ```bash
   npx wrangler d1 migrations apply pm_db --remote
   npm run deploy
   ```

Do not use `.dev.vars` for production secrets.

### Public beta deployment

The beta environment deploys as a separate Worker (`projectmanagement-beta`), uses a separate D1 database, and has no Cron Trigger. Do not point it at the production database.

1. Create a separate database with `npx wrangler d1 create pm_db_beta` and replace `REPLACE_WITH_BETA_DATABASE_ID` under `[env.beta.d1_databases]` in `wrangler.toml` with its ID.
2. Configure beta-only secrets, including a unique `APP_PEPPER` (at least 32 characters) and separate `BOOTSTRAP_USERNAME`, `BOOTSTRAP_PASSWORD`, and `BOOTSTRAP_NAME` values. For example: `npx wrangler secret put APP_PEPPER --env beta`.
3. Apply migrations and deploy the beta:

   ```bash
   npx wrangler d1 migrations apply pm_db_beta --remote --env beta
   npm run deploy:beta
   ```

`npm run deploy:beta` builds the minified, code-split documents app before uploading static assets. Confirm the beta URL and run the release checks below before sharing it. This prepares a public beta deployment but does not publish it automatically.

For deployments that upload the repository's `public/` directory directly, include the generated `documents.bundle.js`, `documents-math.css`, `chunks/`, and `fonts/` assets. These files register the vault controls and provide the lazy-loaded editor; committing only `documents.html` and its styles leaves the buttons without their handlers. `npm run deploy:beta` regenerates them before deploying.

Before sharing the beta URL, confirm that `/documents.html`, its entry bundle, and its lazy-loaded chunks return successfully; try a host and guest on separate networks; verify that a guest cannot continue the shared editor after the host disconnects unless an approved offline copy was saved; and download then restore a backup in a fresh browser profile. Check the Worker response's Content Security Policy allows its same-origin `/signal` WebSocket. Test at least one iOS Safari and one Android Chrome device if mobile use is expected.

## Browser push alerts

Timesheet return alerts use Web Push. Set `VAPID_PUBLIC_KEY` to the base64url P-256 public key and `VAPID_PRIVATE_KEY` to its matching base64url 32-byte private scalar; keep the private key in Worker secrets, never in source control. `VAPID_SUBJECT` can optionally identify a contact such as a `mailto:` address. Users must enable push notifications on each browser/device that should receive alerts.

## Email digests

Daily digests use a Cloudflare Cron Trigger and Gmail SMTP over STARTTLS. For local development, put `GMAIL_ADDRESS`, `GMAIL_APP_PASSWORD`, and `APP_URL` in `.dev.vars`. The Gmail App Password is used only by the Worker and should not be committed or shared.

For production, set `GMAIL_ADDRESS` and `GMAIL_APP_PASSWORD` as Worker secrets (for example, `npx wrangler secret put GMAIL_ADDRESS` and `npx wrangler secret put GMAIL_APP_PASSWORD`) and set `APP_URL` as a Worker variable or secret. The App Password is sensitive and must never be stored in `wrangler.toml` or source control. Gmail SMTP connects to `smtp.gmail.com` on port 587 and upgrades the connection with STARTTLS. The scheduled handler is configured in `wrangler.toml`; deploy the Worker after changing its Cron Trigger. Users can opt in and set their own address, local send time, time zone, overdue and undated-task filters, a 0–30 day due-date window, and weekend/project-holiday delivery rules in **Email Preferences**. Weekend and holiday rules are evaluated separately for each project using that project's non-working weekdays and holiday calendar; they only suppress that project's entries. On those project-specific days, delivery can include all matching entries, skip them, require a task due that day, or require any digest content (including a task due tomorrow). Repeating tasks show their next non-overdue, non-holiday occurrence when it falls within the selected digest rules. The schedule records delivery status so a digest is not sent twice on the same local day.

Gmail personal accounts have sending quotas and may pause sending if usage looks unusual. This setup uses Gmail's own sender account; keep the daily digest volume within Google's current limits.

Digest preferences can override the general due-date window, overdue and undated-task inclusion, and weekend or holiday delivery for each accessible project. Projects can also be excluded from a user's digest.

## Project access

Any signed-in user can create a project, including users who currently have only viewer or no access to other projects. A new project grants creator access only to its creator; everyone else starts with no access. Creators can add existing users and manage viewer or editor access. Only system administrators can change creator access.

## Canvas LMS import

Canvas API token imports are temporarily disabled because the current Canvas instance denied access to the current-user API with HTTP 403. No Canvas developer key or token configuration is needed for HTML imports.

To import a saved Canvas page, open **Import tasks**, choose **Auto-detect** or **Canvas saved Assignments page (HTML)**, save a course's Assignments page using your browser's Save Page command, and select the saved `.html` or `.htm` file. In Auto-detect mode, MyPlan checks the page structure and selects the Canvas or Learning Suite parser. It parses the static table locally without executing page scripts or uploading the file. It imports assignment names, any visible groups/categories, due dates, points, and scores if the page includes a score column. Static pages do not provide hidden scores, category weights, or drop rules. For more course detail, API access will need to be enabled by the Canvas administrator before token imports can be re-enabled.

MyPlan also supports downloaded BYU Learning Suite Assignments pages as HTML.

## License

ISC
# Passkey sign-in

Passkeys can be added from the account password dialog after confirming the current password. Sign-in still asks for the account username, then lets the browser authenticate with a registered passkey; password login remains available as a fallback. Registration challenges are short-lived and single-use, and the server verifies the challenge, origin, relying-party ID, user verification, signature, and authenticator counter. A passkey can be removed after password confirmation.

Passkeys are tied to the site hostname (relying-party ID), so they do not transfer between unrelated hostnames. Keep account password access and recovery options available in case a passkey device is lost.
