-- A saved key is shown by its last four characters only (inner#2244). Keys
-- saved before that kept their first six in the hint as well; those hints are
-- cut to the ellipsis and the last four.
UPDATE account_provider_keys
SET display_hint = '…' || right(display_hint, 4)
WHERE display_hint NOT LIKE '…%';
