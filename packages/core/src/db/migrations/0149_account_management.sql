ALTER TABLE users
  ADD COLUMN frozen_at timestamptz,
  ADD COLUMN freeze_reason text,
  ADD COLUMN access_version integer NOT NULL DEFAULT 0,
  ADD COLUMN account_revision integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT users_account_versions_check CHECK (access_version >= 0 AND account_revision >= 0),
  ADD CONSTRAINT users_freeze_check CHECK (
    (frozen_at IS NULL AND freeze_reason IS NULL) OR
    (frozen_at IS NOT NULL AND isfinite(frozen_at) AND freeze_reason IS NOT NULL
      AND char_length(btrim(freeze_reason)) BETWEEN 1 AND 500 AND freeze_reason = btrim(freeze_reason))
  );
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN admitted_access_version integer NOT NULL DEFAULT 0
  CHECK (admitted_access_version >= 0);
--> statement-breakpoint
ALTER TABLE timeline_executions ADD COLUMN admitted_access_version integer NOT NULL DEFAULT 0
  CHECK (admitted_access_version >= 0);
--> statement-breakpoint
CREATE TABLE ordinary_membership_grants (
  user_id uuid PRIMARY KEY,
  tier varchar(16) NOT NULL CHECK (tier IN ('pro', 'team')),
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at)),
  entry_timezone varchar(64) NOT NULL CHECK (char_length(entry_timezone) > 0),
  revision integer NOT NULL CHECK (revision > 0),
  granted_at timestamptz NOT NULL,
  revoked_at timestamptz,
  last_operation_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT ordinary_membership_grants_not_deleted CHECK (deleted_at IS NULL),
  CONSTRAINT ordinary_membership_grants_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE TABLE account_management_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL UNIQUE CHECK (key ~* '^bo-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  target_user_id uuid NOT NULL,
  requested_by varchar(255) NOT NULL,
  request_hash varchar(64) NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  request_body jsonb NOT NULL CHECK (jsonb_typeof(request_body) = 'object'),
  decision jsonb NOT NULL CHECK (jsonb_typeof(decision) = 'object' AND decision->>'status' IN ('applied', 'refused')),
  cutoff_version integer CHECK (cutoff_version > 0),
  effects varchar(16) NOT NULL CHECK (effects IN ('pending', 'completed', 'not_required')),
  effect_progress jsonb NOT NULL DEFAULT '{"sessions":false,"tasks":false,"agent":false,"connections":false}'::jsonb
    CHECK (jsonb_typeof(effect_progress) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
--> statement-breakpoint
CREATE INDEX account_management_operations_history_idx ON account_management_operations(target_user_id, created_at DESC, key DESC);
--> statement-breakpoint
CREATE TABLE text_tool_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id uuid NOT NULL,
  project_id uuid NOT NULL,
  space_id uuid NOT NULL,
  admitted_access_version integer NOT NULL CHECK (admitted_access_version >= 0),
  tool text NOT NULL,
  options jsonb NOT NULL CHECK (jsonb_typeof(options) = 'object'),
  status varchar(16) NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'failed', 'aborted')),
  result text NOT NULL DEFAULT '',
  known_usage jsonb,
  output_stop_reason varchar(32) CHECK (output_stop_reason IN ('freeze', 'client_left_or_stop')),
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT text_tool_runs_terminal_check CHECK ((status = 'running') = (finished_at IS NULL)),
  CONSTRAINT text_tool_runs_actor_fk FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT text_tool_runs_project_fk FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX text_tool_runs_actor_project_page_idx ON text_tool_runs(actor_user_id, project_id, created_at DESC, id DESC);
