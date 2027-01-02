-- Stopping a converted account's self-service renewal (inner#2537).
--
-- An applied enterprise save from pro or team opens one row, in the save's
-- transaction, beside the outbox event asking the billing service to stop the
-- account's subscriptions created up to the conversion. The billing service's
-- receipt confirms the current round; a round with no receipt by its deadline,
-- or one the billing service could not confirm, needs reconciliation and opens
-- one alert mail. A back-office retry opens the next round on the same row and
-- keeps its answer in enterprise_renewal_stop_retry_operations.
CREATE TABLE enterprise_renewal_stops (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversion_key text NOT NULL UNIQUE,
  user_id uuid NOT NULL,
  converted_at timestamptz NOT NULL,
  attempt integer NOT NULL DEFAULT 1,
  status varchar(32) NOT NULL DEFAULT 'pending',
  reason varchar(32),
  deadline_at timestamptz NOT NULL,
  receipt jsonb,
  receipt_at timestamptz,
  alert_opened_at timestamptz,
  alert_mailed_at timestamptz,
  alert_last_error varchar(500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT enterprise_renewal_stops_key_check CHECK (conversion_key ~* '^bo-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  CONSTRAINT enterprise_renewal_stops_attempt_check CHECK (attempt >= 1),
  CONSTRAINT enterprise_renewal_stops_status_check CHECK (status IN ('pending', 'confirmed', 'needs_reconciliation')),
  CONSTRAINT enterprise_renewal_stops_reason_check CHECK (
    (status = 'needs_reconciliation' AND reason IN ('no_receipt', 'billing_failed') AND alert_opened_at IS NOT NULL)
    OR (status <> 'needs_reconciliation' AND reason IS NULL)
  ),
  CONSTRAINT enterprise_renewal_stops_receipt_check CHECK (
    (receipt IS NULL) = (receipt_at IS NULL)
    AND (receipt IS NULL OR jsonb_typeof(receipt) = 'object')
    AND (status <> 'confirmed' OR receipt IS NOT NULL)
  ),
  CONSTRAINT enterprise_renewal_stops_alert_check CHECK (alert_mailed_at IS NULL OR alert_opened_at IS NOT NULL)
);
--> statement-breakpoint

-- The sweep's two reads: rounds past their deadline, and alerts not yet mailed.
CREATE INDEX enterprise_renewal_stops_pending_deadline_idx
  ON enterprise_renewal_stops (deadline_at) WHERE status = 'pending' AND deleted_at IS NULL;
--> statement-breakpoint
CREATE INDEX enterprise_renewal_stops_unmailed_idx
  ON enterprise_renewal_stops (alert_opened_at)
  WHERE status = 'needs_reconciliation' AND alert_mailed_at IS NULL AND deleted_at IS NULL;
--> statement-breakpoint

CREATE TABLE enterprise_renewal_stop_retry_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL UNIQUE,
  request_hash varchar(64) NOT NULL,
  conversion_key text NOT NULL,
  requested_by varchar(255) NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT enterprise_renewal_stop_retry_operations_key_check CHECK (key ~* '^bo-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  CONSTRAINT enterprise_renewal_stop_retry_operations_hash_check CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT enterprise_renewal_stop_retry_operations_result_check CHECK (jsonb_typeof(result) = 'object')
);
