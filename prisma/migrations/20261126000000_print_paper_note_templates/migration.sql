-- Print paper choice, invoice notes and reusable note templates.
--
-- Additive only: existing shops default to THERMAL_80MM so printing is unchanged.

CREATE TYPE "PrintPaper" AS ENUM ('THERMAL_80MM', 'A4');

CREATE TYPE "NoteTemplateScope" AS ENUM ('QUOTATION', 'INVOICE', 'BOTH');

ALTER TABLE "ShopSettings" ADD COLUMN "invoicePaper" "PrintPaper" NOT NULL DEFAULT 'THERMAL_80MM';
ALTER TABLE "ShopSettings" ADD COLUMN "quotationPaper" "PrintPaper" NOT NULL DEFAULT 'THERMAL_80MM';

ALTER TABLE "Invoice" ADD COLUMN "notes" TEXT;

CREATE TABLE "NoteTemplate" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "scope" "NoteTemplateScope" NOT NULL DEFAULT 'QUOTATION',
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NoteTemplate_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "NoteTemplate_shopId_idx" ON "NoteTemplate"("shopId");

ALTER TABLE "NoteTemplate"
    ADD CONSTRAINT "NoteTemplate_shopId_fkey"
    FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Every table carries RLS on with no policies; Prisma connects as `postgres` (bypassrls).
ALTER TABLE "NoteTemplate" ENABLE ROW LEVEL SECURITY;
