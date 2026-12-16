INSERT OR IGNORE INTO labs (id, code, name, location, capacity) VALUES
  (1, 'LAB-A', 'Computing & Systems Lab A', 'Building 1 · Floor 2', 15),
  (2, 'LAB-B', 'Data & AI Workstations Lab B', 'Building 1 · Floor 3', 15);

INSERT OR IGNORE INTO workstations (id, lab_id, label, is_active) VALUES
  (101, 1, 'WS-101', 1),
  (102, 1, 'WS-102', 1),
  (103, 2, 'WS-103', 1),
  (104, 2, 'WS-104', 1);

INSERT OR IGNORE INTO courses (id, code, title, workstation_id, default_date, default_start_time, default_end_time) VALUES
  (1, 'PAR101', 'Parallel Programming Lab', 101, '2026-12-20', '09:00', '10:00'),
  (2, 'FIP201', 'FIP Lab', 102, '2026-12-20', '10:00', '11:00'),
  (3, 'CS102', 'Programming Fundamentals Lab', 103, '2026-12-21', '11:00', '12:00'),
  (4, 'DB202', 'Database Systems Lab', 104, '2026-12-21', '14:00', '15:00');