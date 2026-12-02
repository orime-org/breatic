-- Copyright (c) 2026 Orime, Inc.
-- SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

-- Product database (inner#2288): remove only an issued lot's remaining credits.
ALTER TABLE credit_lots DROP CONSTRAINT credit_lots_lifecycle_check;
--> statement-breakpoint
ALTER TABLE credit_lots ADD CONSTRAINT credit_lots_lifecycle_check CHECK (
  lifecycle IN ('active', 'depleted', 'refund_pending', 'refunding', 'refunded', 'invalidated')
);
--> statement-breakpoint
ALTER TABLE credit_lots ADD CONSTRAINT credit_lots_invalidated_balance_check CHECK (
  lifecycle <> 'invalidated' OR (remaining_credits = 0 AND designated_studio_id IS NULL)
);
--> statement-breakpoint
ALTER TABLE credit_ledger DROP CONSTRAINT credit_ledger_entry_type_check;
--> statement-breakpoint
ALTER TABLE credit_ledger ADD CONSTRAINT credit_ledger_entry_type_check CHECK (
  entry_type IN ('topup', 'spend', 'refund', 'refund_rejected', 'debt_incurred',
    'debt_repayment', 'refund_reversed', 'rounding_adjustment', 'invalidation')
);
--> statement-breakpoint
CREATE TABLE credit_lot_invalidation_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL UNIQUE,
  request_hash varchar(64) NOT NULL,
  lot_id uuid NOT NULL,
  requested_by uuid NOT NULL,
  request_body jsonb NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT credit_lot_invalidation_operations_key_check CHECK (key ~* '^bo-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  CONSTRAINT credit_lot_invalidation_operations_hash_check CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT credit_lot_invalidation_operations_body_check CHECK (jsonb_typeof(request_body) = 'object'),
  CONSTRAINT credit_lot_invalidation_operations_result_check CHECK (jsonb_typeof(result) = 'object' AND result->>'status' IS NOT NULL AND result->>'status' IN ('applied', 'refused'))
);
