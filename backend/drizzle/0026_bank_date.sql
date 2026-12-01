ALTER TABLE "transactions" ADD COLUMN "bank_date" date;--> statement-breakpoint
UPDATE "transactions" SET "bank_date" = "date" WHERE "plaid_transaction_id" IS NOT NULL;
