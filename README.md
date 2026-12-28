# Rejectionism CampaignOS

The operational headquarters for **REJECTIONISM**, the satirical art movement built around rejection.

> **SECURITY**: `/admin` and the MCP endpoints require authentication with a single shared credential (see [ADR 0003](docs/adr/0003-single-password-boundary-authentication.md)). Configure `CAMPAIGNOS_PASSWORD` (32–256 chars) for admin login and MCP Bearer access; missing or invalid configuration fails closed.

---

## Documentation

- [Documentation Index](docs/00-index.md)
- [Current Project Status](docs/STATUS.md)
- [Project Architecture & Context](docs/PROJECT-CONTEXT.md)
- [MCP Tools Contract (59 Tools)](docs/contracts/mcp-tools.md)
- [Assets and Uploads Contract](docs/contracts/assets-and-uploads.md)
- [Asset Storage & Blob Runbook](docs/runbooks/asset-storage.md)
- [Backup and Disaster Recovery Runbook](docs/runbooks/backup-restore.md)
- [Local Development Runbook](docs/runbooks/local-development.md)
- [Manual Acceptance Scenarios](docs/runbooks/manual-acceptance.md)
- [Vercel Deployment Runbook](docs/runbooks/vercel-deployment.md)
- [How Kommissar remembers (MCP memory usage)](docs/runbooks/mcp-usage.md)
- [Architecture Decision Records (ADRs)](docs/adr/README.md)

---

## Architecture Overview

CampaignOS exposes two primary interfaces powered by the same shared server-only domain service layer (`lib/campaign/`) and PostgreSQL database:

1. **Admin Web Interface (`/admin`)**:
   - Operations Command Dashboard (Now, Next, Blocked, Missing Assets, Websites, Decisions, Activity feed).
   - Filterable Visual Asset Library (`/admin/assets`) with raster previews, format placeholders, and storage badges.
   - Asset Revisions & Representations management (`/admin/assets/[id]`) with primary representation switcher, external URL appends, revision-targeted "Add format or size", and an optional vector-master designation independent of primary.
   - Single-use capability Upload Links management (`/admin/upload-links`) with one-time raw link display and regeneration.
   - Admin Bulk Ingestion (`/admin/assets/upload`) with grouping mode selection and direct multi-row Blob uploads.
   - Global Search (`/admin/search`) across all 8 registers and polymorphic tag associations.
   - Archive / Restore lifecycle on the six ordinary registers (Current / Archived / All views with counts), explicit cross-page selection with atomic bulk archive/restore, and a separate human-only permanent-deletion danger section on archived records (server-derived review, five-minute single-use confirmation, private-file deletion blocked pending identity verification). See [ADR 0008](docs/adr/0008-human-only-permanent-deletion.md).
   - Management screens for Work Items, Canon, Decisions, Websites, Content Pieces, Contacts, and CampaignMemory (`/admin/memory`).

2. **Remote MCP Server (`/api/mcp` and legacy `/mcp`)**:
   - Stateless Model Context Protocol endpoint exposing 59 tools (57 campaign plus 2 diagnostics) across all registers, diagnostics, uploads, relationships, tags, search, asset format selection/vector masters, archive/restore, and the durable cross-tool `CampaignMemory` (remember / update / supersede / archive / restore / get / list / recall / get-context). Permanent deletion is deliberately **not** available over MCP.

3. **Public Upload Portal (`/upload/[token]`)**:
   - Capability-authorized, unauthenticated contributor submission page with real-time Blob uploads, server-side format/dimension verification, and atomic finalization.

---

## Environment Configuration

Configure the following five environment variables:

```env
# PostgreSQL connection string for Prisma pg adapter
MCP_PRISMA_DATABASE_URL=postgresql://user:password@localhost:5432/campaignos

# Disposable PostgreSQL database URL for integration tests (must differ from operational URL)
# The integration guard proves target identity with an application marker in the
# test database (see the local development runbook and ADR 0009).
TEST_MCP_PRISMA_DATABASE_URL=postgresql://user:password@localhost:5432/campaignos_test

# Shared credential: admin login password and MCP Bearer token (32-256 characters)
CAMPAIGNOS_PASSWORD=generate-a-long-random-credential

# Private Vercel Blob store. The server uses the token and the CLI can use the ID.
REJECTIONISM_BLOB_STORE_ID=store_example
REJECTIONISM_BLOB_READ_WRITE_TOKEN=vercel_blob_rw_xxxxxxxxxxxx
# Existing installs may use BLOB_READ_WRITE_TOKEN as a fallback.

# Application origin used for auth and capability URL construction (HTTPS in production)
CAMPAIGNOS_BASE_URL=http://localhost:3000
```

### Environment File Loading Policy

`.env.local` is the canonical local source for development, the Prisma CLI and standalone scripts. All scripts load environment files through one shared policy (`scripts/lib/env-policy.mjs`):

1. explicit `--env-file <path>` / `--env-file=<path>`
2. `CAMPAIGNOS_TEST_ENV_FILE` (test runners only)
3. `DOTENV_CONFIG_PATH`
4. development/test default: `.env.local`, then `.env`
5. production (`NODE_ENV=production`): no default files — only inherited process environment variables and an explicit file are used

Inherited environment variables always win, and `.env.local` beats `.env`. Next.js development may additionally load its own `.env.development.local`; the CLI and standalone scripts never read that file. Do not duplicate secrets across files, commit `.env*` files, or print secret values. `TEST_MCP_PRISMA_DATABASE_URL` and `CAMPAIGNOS_TEST_*` variables are separate from operational variables (`MCP_PRISMA_DATABASE_URL`, `CAMPAIGNOS_*`).

---

## Local Development Quick Start

```bash
# 1. Install dependencies
pnpm install

# 2. Generate Prisma client
pnpm db:generate

# 3. Apply migrations to your database
pnpm db:deploy

# 4. Backfill legacy asset representations (idempotent)
pnpm db:backfill-assets

# 5. Seed canonical Rejectionism data
pnpm db:seed

# 6. Start development server
pnpm dev
```

Visit:

- **Admin Dashboard**: `http://localhost:3000/admin`
- **Global Search**: `http://localhost:3000/admin/search`
- **Asset Library**: `http://localhost:3000/admin/assets`
- **Upload Links**: `http://localhost:3000/admin/upload-links`
- **CampaignMemory**: `http://localhost:3000/admin/memory`
- **Health Diagnostic**: `http://localhost:3000/api/health`
- **MCP Endpoint**: `http://localhost:3000/api/mcp`

---

## Connecting AI Clients (OpenAI Codex, Claude Desktop, Cursor)

MCP requests require `Authorization: Bearer <CAMPAIGNOS_PASSWORD>`.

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

### Running Test and Verification Suites:

```bash
# Run unit tests
pnpm test

# Run MCP protocol suite
pnpm test:mcp --origin=http://localhost:3000

# Run functional release verification gate
pnpm verify:functional --origin=http://localhost:3000

# Run smoke client
pnpm test:client -- http://localhost:3000
```
