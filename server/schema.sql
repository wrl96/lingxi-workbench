-- Business keys and reference checks for the initial per-entity PostgreSQL schema.
CREATE UNIQUE INDEX IF NOT EXISTS users_name ON users (lower(data->>'username'));
CREATE INDEX IF NOT EXISTS tasks_project_due ON tasks ((data->>'projectId'), (data->>'dueDate'));
CREATE INDEX IF NOT EXISTS members_user ON project_members ((data->>'userId'));
CREATE INDEX IF NOT EXISTS notifications_user ON notifications ((data->>'userId'));
CREATE INDEX IF NOT EXISTS comments_task ON comments ((data->>'taskId'));

ALTER TABLE project_members
  ADD COLUMN IF NOT EXISTS project_id text GENERATED ALWAYS AS (data->>'projectId') STORED
    REFERENCES projects(id) DEFERRABLE INITIALLY DEFERRED,
  ADD COLUMN IF NOT EXISTS user_id text GENERATED ALWAYS AS (data->>'userId') STORED
    REFERENCES users(id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE tasks
  ADD COLUMN IF NOT EXISTS project_id text GENERATED ALWAYS AS (data->>'projectId') STORED
    REFERENCES projects(id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE comments
  ADD COLUMN IF NOT EXISTS task_id text GENERATED ALWAYS AS (data->>'taskId') STORED
    REFERENCES tasks(id) DEFERRABLE INITIALLY DEFERRED;
