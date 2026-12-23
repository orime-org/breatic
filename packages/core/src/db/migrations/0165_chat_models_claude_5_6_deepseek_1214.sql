-- inner#2461, inner#2464: the chat models moved to Claude 5.6 and DeepSeek V4.1
-- Flash 1214. A saved pick of a model the picker no longer offers would fall
-- back to another one, so each becomes a pick of the model that replaced it.
UPDATE "conversations" SET "agent_model" = CASE "agent_model"
  WHEN 'deepseek/deepseek-v4.1-flash-1017' THEN 'deepseek/deepseek-v4.1-flash-1214'
  WHEN 'anthropic/claude-opus-5.5' THEN 'anthropic/claude-opus-5.6'
  ELSE 'anthropic/claude-sonnet-5.6'
END
WHERE "agent_model" IN ('deepseek/deepseek-v4.1-flash-1017', 'anthropic/claude-opus-5.5', 'anthropic/claude-sonnet-5.5');
--> statement-breakpoint
UPDATE "users" SET "agent_model" = CASE "agent_model"
  WHEN 'deepseek/deepseek-v4.1-flash-1017' THEN 'deepseek/deepseek-v4.1-flash-1214'
  WHEN 'anthropic/claude-opus-5.5' THEN 'anthropic/claude-opus-5.6'
  ELSE 'anthropic/claude-sonnet-5.6'
END
WHERE "agent_model" IN ('deepseek/deepseek-v4.1-flash-1017', 'anthropic/claude-opus-5.5', 'anthropic/claude-sonnet-5.5');
