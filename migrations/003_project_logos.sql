-- Logo fetched from the project's site, served by /admin/projects/:slug/logo.
CREATE TABLE project_logos (
  project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  source TEXT NOT NULL, -- the address typed in project settings
  mime TEXT NOT NULL,
  body BLOB NOT NULL
);
