-- 填写页 D1 两张单行表（系统设计 5.2）。
CREATE TABLE page (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  page_id TEXT NOT NULL,
  content TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE submission (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  submit_id TEXT NOT NULL,
  page_id TEXT NOT NULL,
  content TEXT,
  submitted_at INTEGER NOT NULL,
  taken_at INTEGER
);
