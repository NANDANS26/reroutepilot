# ReRoutePilot — Demo Customer Collision Fix

## Root Cause

In `apps/backend/src/modules/chat/chat.demo.ts`, `seedPrismaDemoScenario` previously generated `shortTag = randomUUID().slice(0, 6).toUpperCase()` and hashed `9999${shortTag}` for `prisma.customer.upsert({ where: { brandId_phoneHash } })`. Under concurrent or repeated demo session creation, short 24-bit tags and Prisma's non-atomic `SELECT -> INSERT` upsert race in PostgreSQL could trigger `P2002: Unique constraint failed on the fields: (brand_id, phone_hash)`.

## Implemented Fix

- **Collision-Resistant Identity**: `phoneHash` now hashes `demo-session:${brand.id}:${randomUUID()}` using keyed HMAC-SHA256 (`computePhoneHash`), avoiding predictable phone patterns while preserving phone-hash privacy and brand isolation.
- **Bounded `P2002` Recovery (`upsertDemoCustomerSafely`)**: Catches only `Prisma.PrismaClientKnownRequestError` with `code === "P2002"` (up to `maxAttempts = 3`), looks up and reuses the winning customer via `findUnique({ where: { brandId_phoneHash } })`, and immediately rethrows any non-recoverable database error (e.g. `P2003` or connection errors).
- **Atomic Scenario Seeding**: Customer, shipment (`RP-DEMO-${12-char tag}`), NDR event, and timeline creation execute inside `prisma.$transaction`, preventing partial records.
- **Database Integrity Preserved**: `@@unique([brandId, phoneHash])` and `@@unique([id, brandId])` on `Customer` remain intact.
