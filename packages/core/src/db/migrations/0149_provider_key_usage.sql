-- What an account's own key has spent, and what the upstream itself charged for a call (inner#2160).
--
-- account_provider_keys keeps what the key's last check read of its spending, in USD: in all and in the current UTC
-- month. Only OpenRouter states it (GET /api/v1/key, `usage` and `usage_monthly`); the columns stay null for every
-- other upstream and for keys checked before this migration.
ALTER TABLE account_provider_keys ADD COLUMN last_usage_total numeric;
--> statement-breakpoint
ALTER TABLE account_provider_keys ADD COLUMN last_usage_month numeric;
--> statement-breakpoint

-- agent_usage_records keeps what the upstream charged before our top-up fee raised cost_usd (OpenRouter on our keys);
-- a row no fee raised holds the same amount as cost_usd. Rows written before this migration stay null.
ALTER TABLE agent_usage_records ADD COLUMN upstream_cost_usd numeric(20, 8);
