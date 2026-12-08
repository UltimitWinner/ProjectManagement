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

## Tests

Run the unit tests with `npm test`. The suite uses Node's built-in test runner.

## Data storage

Project and task data are stored in Cloudflare D1. Schema changes are in `migrations/` and should be applied in order. MyPlan JSON exports preserve the app's folder structure, task data, custom field definitions, and dependencies. CSV profiles support spreadsheet transfer; they do not directly connect to external services.

## Cloudflare deployment

1. Log in with Wrangler: `npx wrangler login`.
2. Create a D1 database: `npx wrangler d1 create pm_db`.
3. Put the returned database ID in `wrangler.toml` and configure `APP_PEPPER`, `BOOTSTRAP_USERNAME`, `BOOTSTRAP_PASSWORD`, and `BOOTSTRAP_NAME` as Worker secrets or variables.
4. Apply migrations and deploy:

   ```bash
   npx wrangler d1 migrations apply pm_db --remote
   npx wrangler deploy
   ```

Do not use `.dev.vars` for production secrets.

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
