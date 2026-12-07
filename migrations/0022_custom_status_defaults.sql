UPDATE projects
SET status_options_json = '{"todo":["To do"],"in_progress":["Doing"],"done":["Finished"]}'
WHERE status_options_json = '{"todo":[],"in_progress":[],"done":[]}';
