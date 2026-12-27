-- Phase 08 (part 1): Commit new HumanTakeoverStatus enum values before altering column defaults
ALTER TYPE "HumanTakeoverStatus" ADD VALUE IF NOT EXISTS 'REQUESTED';
ALTER TYPE "HumanTakeoverStatus" ADD VALUE IF NOT EXISTS 'ASSIGNED';
ALTER TYPE "HumanTakeoverStatus" ADD VALUE IF NOT EXISTS 'IN_PROGRESS';
ALTER TYPE "HumanTakeoverStatus" ADD VALUE IF NOT EXISTS 'CLOSED';
