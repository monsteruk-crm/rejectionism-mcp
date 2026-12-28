# Vercel Deployment and Client Integration

Set `MCP_PRISMA_DATABASE_URL` separately in Vercel’s **Production**, **Preview**, and **Development** scopes as applicable. Use the production URL only in Production. Give Preview and Development their own non-production URLs. Remove the legacy `TEST_MCP_PRISMA_DATABASE_URL` entry. Integration tests use a separately provisioned disposable database. Redeploy to pick up new Vercel values.

This runbook describes production deployment of Rejectionism CampaignOS on Vercel and connecting remote AI clients.

## Vercel Deployment

### Requirements

- Node.js runtime: **20.19+**, **22.12+**, or **24+** (configured in project settings or `.npmrc`).
- Hosted PostgreSQL database (e.g. Neon, Supabase, AWS RDS, Prisma Postgres).

### Environment Variables

Configure these variables in Vercel Project Settings > Environment Variables:

| Variable                             | Description                                                                                                                                          | Example                                                   |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `MCP_PRISMA_DATABASE_URL`            | Direct PostgreSQL connection string for the `pg` driver adapter. Named `MCP_PRISMA_DATABASE_URL` because Vercel reserves `DATABASE_URL`.             | `postgresql://user:pass@host:5432/dbname?sslmode=require` |
| `CAMPAIGNOS_PASSWORD`                | Required shared credential (32–256 chars: letters, digits, `-`, `_`). Admin login password and MCP Bearer token. Missing/invalid value fails closed. | (generated secret)                                        |
| `REJECTIONISM_BLOB_READ_WRITE_TOKEN` | Server-only private Vercel Blob store token for uploaded file storage.                                                                               | `vercel_blob_rw_xxxxxxxxxxxx`                             |
| `CAMPAIGNOS_BASE_URL`                | Required application origin (HTTPS in production; no path, query, fragment, or credentials). Trusted-origin source for auth checks.                  | `https://your-domain.example`                             |

> **Security Warning**: `/admin` and MCP require authentication (single shared credential, ADR 0003). Rotating `CAMPAIGNOS_PASSWORD` invalidates all admin sessions and MCP credentials at once. Do not commit or leak the credential.

Environment loading in production: Vercel provides variables through the process environment and sets `NODE_ENV=production`. The shared loader (`scripts/lib/env-policy.mjs`) loads no default `.env*` files in production, so local `.env.local`/`.env` files are never read by CLI or standalone scripts there; inherited process variables win. Never upload or commit `.env.local` to the deployment. See ADR 0009 for the shared policy and the pending Prisma 8 contract-emission prebuild workflow.

### Runtime error logs

In Vercel Runtime Logs, filter to error-level entries and search for `service_error`, `database_check_failed`, or `request_error`. Admin and MCP calls can return a failure inside a successful HTTP response. For “The database is currently unreachable”, look for `service_error` with `code=DATABASE_UNAVAILABLE` or check `database_check_failed` from the readiness endpoint. The logs can include an allowlisted Prisma or network error code and omit credentials, raw driver messages, and request data.

### Build and Install Configuration

- **Build Command**: `pnpm build` (automatically executes `prisma generate --config prisma7.config.ts && next build`)
- **Install Command**: `pnpm install`
- **Output Directory**: Default Next.js (`.next`)

### Database Migrations on Vercel

Do not run migrations or seed inside every automated build. Run migrations explicitly against the target database:

```bash
# Apply pending migrations to production
pnpm db:deploy

# Legacy asset reference backfill: separately authorized cutover step for
# databases that already contain Assets (see local development runbook)
pnpm db:backfill-assets

# Populate initial canonical seed data
pnpm db:seed
```

**Ordering.** Migration `20261227090000_asset_representation_vector_master` adds
`AssetRepresentation.isVectorMaster`, which the deployed Prisma client selects on
every asset read. Apply it (`pnpm db:deploy`) to the target **before** the
deployment that contains the new client starts serving traffic, and verify it on
a disposable database first. The migration is additive, backfills nothing, and
does not designate any existing SVG as a vector master.

---

## Connecting AI Clients to `/api/mcp`

The canonical MCP server endpoint is:

```
https://<your-deployment-domain>/api/mcp
```

(Local endpoint: `http://localhost:3000/api/mcp`)

### 1. OpenAI Codex / Claude Desktop / Cursor / Windsurf

In your client's MCP configuration file (e.g. `claude_desktop_config.json` or `.codex/config.toml`):

#### Streamable HTTP (Native):

MCP requests require the Bearer credential: set the client's `headers` so `Authorization` is `Bearer <CAMPAIGNOS_PASSWORD>`.

```json
{
  "mcpServers": {
    "rejectionism-campaign-os": {
      "url": "http://localhost:3000/api/mcp",
      "headers": {
        "Authorization": "Bearer <CAMPAIGNOS_PASSWORD>"
      }
    }
  }
}
```

#### Via `mcp-remote` bridge (for stdio-only clients):

```json
{
  "mcpServers": {
    "rejectionism-campaign-os": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://localhost:3000/api/mcp"]
    }
  }
}
```

### 2. ChatGPT Developer Mode (Custom Connector)

Where Streamable HTTP connectors are supported without OAuth in developer mode:

1. Open ChatGPT Developer / Custom Actions settings.
2. Add connector URL: `https://<your-domain>/api/mcp`.
3. Set Authentication: Bearer token, using `CAMPAIGNOS_PASSWORD` as the token.
4. Save and verify tool discovery.

### 3. MCP Inspector (Debugging)

To inspect tools, run schema checks, and execute calls interactively:

```bash
# Start MCP Inspector pointing at the local server
npx @modelcontextprotocol/inspector http://localhost:3000/api/mcp
```

1. Open the inspector URL in your browser.
2. Verify discovery lists all 59 tools (`echo`, `check_database`, plus 57 `campaign_*` tools including the 8 memory tools, the 3 lifecycle tools and `campaign_set_asset_vector_master`). Listing tools is discovery only; invocation happens when you supply arguments.
3. Execute `campaign_get_status` with `{}` to verify the live operational state.
