export const WAYS_SCHEMA = `
  ALTER TABLE conversation_log ADD COLUMN bot_id TEXT;
  ALTER TABLE conversation_log ADD COLUMN conversation_key TEXT;
  CREATE INDEX conversation_bot ON conversation_log(bot_id, id);
  CREATE INDEX conversation_context ON conversation_log(conversation_key, id);
  UPDATE conversation_log SET bot_id = substr(job_id, 4, length(job_id) - 40)
  WHERE job_id LIKE 'lh-%' AND length(job_id) BETWEEN 41 AND 65
    AND substr(job_id, 4, length(job_id) - 40) NOT GLOB '*[^a-z0-9-]*'
    AND substr(job_id, 4, 1) GLOB '[a-z0-9]'
    AND substr(job_id, -37, 1) = '-'
    AND length(replace(substr(job_id, -36), '-', '')) = 32
    AND replace(substr(job_id, -36), '-', '') NOT GLOB '*[^a-f0-9]*'
    AND substr(job_id, -28, 1) = '-' AND substr(job_id, -23, 1) = '-'
    AND substr(job_id, -18, 1) = '-' AND substr(job_id, -13, 1) = '-';
  CREATE TABLE bot_lessons (
    id TEXT PRIMARY KEY, bot TEXT NOT NULL REFERENCES bots(id), rule TEXT NOT NULL,
    rule_key TEXT NOT NULL, prompted TEXT NOT NULL, kept_at TEXT NOT NULL,
    UNIQUE(bot, rule_key)
  );
`;
