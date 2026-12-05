-- Copyright (c) 2026 Orime, Inc.
-- SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

-- Product database (inner#2312): only fal's key check read whether a key could see its actual costs, and fal is no
-- longer an upstream.
ALTER TABLE account_provider_keys DROP COLUMN last_costs_readable;
