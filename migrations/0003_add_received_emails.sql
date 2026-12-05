-- Migration number: 0003 	 2026-12-05T18:56:45.000Z

CREATE TABLE received_emails (
    message_id TEXT PRIMARY KEY,
    date_created DATETIME DEFAULT CURRENT_TIMESTAMP
);
