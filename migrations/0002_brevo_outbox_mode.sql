-- Allow 'brevo' in email_outbox_log.delivery_mode CHECK constraint
PRAGMA foreign_keys = OFF;

CREATE TABLE email_outbox_log_new (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id),
  recipient_email TEXT NOT NULL,
  email_type TEXT NOT NULL CHECK (email_type IN ('magic_link', 'daily_digest', 'initial_alert', 'simulated_alert')),
  subject TEXT NOT NULL,
  html_body TEXT NOT NULL,
  text_body TEXT NOT NULL,
  headers_json TEXT NOT NULL DEFAULT '{}',
  match_count INTEGER NOT NULL DEFAULT 0,
  held_back_count INTEGER NOT NULL DEFAULT 0,
  delivery_mode TEXT NOT NULL CHECK (delivery_mode IN ('outbox_only', 'resend', 'brevo', 'cloudflare')),
  delivery_status TEXT NOT NULL CHECK (delivery_status IN ('logged_only', 'sent', 'failed')),
  provider_message_id TEXT,
  error_msg TEXT,
  created_at TEXT NOT NULL
);

INSERT INTO email_outbox_log_new (
  id, user_id, recipient_email, email_type, subject,
  html_body, text_body, headers_json, match_count, held_back_count,
  delivery_mode, delivery_status, provider_message_id, error_msg, created_at
)
SELECT
  id, user_id, recipient_email, email_type, subject,
  html_body, text_body, headers_json, match_count, held_back_count,
  delivery_mode, delivery_status, provider_message_id, error_msg, created_at
FROM email_outbox_log;

DROP TABLE email_outbox_log;
ALTER TABLE email_outbox_log_new RENAME TO email_outbox_log;
CREATE INDEX IF NOT EXISTS idx_outbox_user_created ON email_outbox_log(user_id, created_at DESC);

PRAGMA foreign_keys = ON;

