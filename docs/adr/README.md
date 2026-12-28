# Architecture Decision Records (ADRs)

This directory stores Architecture Decision Records for Rejectionism CampaignOS.

## Index

| ADR                                                      | Title                                                                  | Status                                                                | Date       |
| -------------------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------- | ---------- |
| [0001](0001-unauthenticated-test-mode.md)                | Temporary Unauthenticated Fail-Closed Test Mode                        | Superseded by [0003](0003-single-password-boundary-authentication.md) | 2026-09-05 |
| [0002](0002-shared-services-and-transactional-audit.md)  | Shared Domain Services with Transactional Audit and Concurrency        | Accepted                                                              | 2026-09-05 |
| [0003](0003-single-password-boundary-authentication.md)  | Single-Password Boundary Authentication with Stateless Signed Sessions | Accepted                                                              | 2026-09-06 |
| [0004](0004-asset-storage-revisions-and-upload-links.md) | Private Blob Storage, Asset Revisions, and Capability Upload Links     | Accepted                                                              | 2026-09-06 |
| [0005](0005-polymorphic-entity-tags-and-relations.md)    | Polymorphic Entity Tags and Directed Relationships                     | Accepted                                                              | 2026-09-06 |
| [0006](0006-internal-upload-sessions-and-recovery.md)    | Internal Upload Sessions, Purpose Separation, and Shared Recovery      | Accepted                                                              | 2026-09-07 |
| [0007](0007-campaignos-persistent-cross-tool-memory.md)  | CampaignOS Persistent Cross-Tool Memory                                | Accepted                                                              | 2026-09-10 |
| [0008](0008-human-only-permanent-deletion.md)            | Human-Only Permanent Deletion with a Shared Archive Lifecycle          | Accepted                                                              | 2026-12-27 |
| [0009](0009-prisma-8-contract-adoption.md)               | Prisma 8 Contract-First Adoption                                       | Accepted (runtime cutover pending)                                    | 2026-12-28 |
