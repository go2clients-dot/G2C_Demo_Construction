-- Verified evidence is maintained by the statutory records process, independently of attendance entry.
CREATE TABLE labour_fine_clearances (
  attendance_id TEXT PRIMARY KEY NOT NULL REFERENCES project_labour_attendance(id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  evidence_reference TEXT NOT NULL CHECK (length(trim(evidence_reference)) > 0),
  statutory_wages_paise INTEGER NOT NULL CHECK (statutory_wages_paise > 0),
  other_deductions_paise INTEGER NOT NULL CHECK (other_deductions_paise >= 0),
  maximum_fine_paise INTEGER NOT NULL CHECK (maximum_fine_paise > 0),
  cleared_on TEXT NOT NULL CHECK (date(cleared_on) IS NOT NULL AND date(cleared_on) = cleared_on),
  recover_by TEXT NOT NULL CHECK (date(recover_by) IS NOT NULL AND date(recover_by) = recover_by AND recover_by >= cleared_on)
);

CREATE TABLE labour_attendance_fines (
  attendance_id TEXT PRIMARY KEY NOT NULL REFERENCES project_labour_attendance(id) ON DELETE CASCADE,
  rate INTEGER CHECK (rate IN (1, 2, 3)),
  fixed_paise INTEGER CHECK (fixed_paise > 0),
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  recorded_paise INTEGER NOT NULL CHECK (recorded_paise > 0),
  approved_paise INTEGER NOT NULL DEFAULT 0 CHECK (approved_paise IN (0, recorded_paise)),
  evidence_reference TEXT CHECK ((approved_paise = 0) = (evidence_reference IS NULL)),
  recorded_by TEXT NOT NULL REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ((rate IS NULL) <> (fixed_paise IS NULL))
);

CREATE TABLE labour_fine_history (
  id TEXT PRIMARY KEY NOT NULL,
  attendance_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  labour_id TEXT NOT NULL,
  attendance_date TEXT NOT NULL,
  actor_id TEXT NOT NULL REFERENCES users(id),
  previous_value TEXT,
  new_value TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX labour_fine_history_attendance_idx ON labour_fine_history(attendance_id);

ALTER TABLE labour_wage_settlement_allocations
  ADD COLUMN fine_deduction_paise INTEGER NOT NULL DEFAULT 0 CHECK (fine_deduction_paise >= 0);

CREATE VIEW labour_fine_eligibility AS
SELECT f.attendance_id, f.rate, f.fixed_paise, f.reason, f.recorded_paise, f.approved_paise, f.evidence_reference,
  c.evidence_reference AS clearance_reference, c.cleared_on, c.recover_by,
  CASE WHEN c.reason=f.reason AND c.cleared_on>=a.attendance_date
    AND c.recover_by<=date(a.attendance_date,'+90 days')
    AND date('now','+5 hours','+30 minutes') BETWEEN c.cleared_on AND c.recover_by
    THEN MAX(0, MIN(c.maximum_fine_paise, a.total_wage_paise-1,
      CAST(MIN(c.statutory_wages_paise, period.gross) * 3 / 100 AS INTEGER) - period.other_fines,
      CAST(MIN(c.statutory_wages_paise, period.gross) / 2 AS INTEGER) - c.other_deductions_paise - period.other_fines))
    ELSE 0 END AS maximum_paise
FROM labour_attendance_fines f
JOIN project_labour_attendance a ON a.id=f.attendance_id
LEFT JOIN labour_fine_clearances c ON c.attendance_id=f.attendance_id
JOIN (
  SELECT base.id, SUM(other.total_wage_paise) AS gross,
    SUM(CASE WHEN other.id<>base.id THEN COALESCE(fines.approved_paise,0) ELSE 0 END) AS other_fines
  FROM labour_attendance_fines recorded
  JOIN project_labour_attendance base ON base.id=recorded.attendance_id
  JOIN project_labour_attendance other ON other.labour_id=base.labour_id
    AND other.attendance_date>=date(base.attendance_date,'start of month')
    AND other.attendance_date<date(base.attendance_date,'start of month','+1 month')
  LEFT JOIN labour_attendance_fines fines ON fines.attendance_id=other.id
  GROUP BY base.id
) period ON period.id=f.attendance_id;

CREATE VIEW labour_fine_amounts AS
SELECT e.*, COALESCE(
  (SELECT MAX(s.fine_deduction_paise) FROM labour_wage_settlement_allocations s WHERE s.attendance_id=e.attendance_id),
  CASE WHEN e.evidence_reference=e.clearance_reference AND e.approved_paise<=e.maximum_paise THEN e.approved_paise ELSE 0 END
) AS applied_paise
FROM labour_fine_eligibility e;

DROP VIEW labour_attendance_wage_settlement;
CREATE VIEW labour_attendance_wage_settlement AS
SELECT a.id,a.labour_id,a.project_id,a.attendance_date,
  a.total_wage_paise-COALESCE(f.applied_paise,0) AS earnings_paise,
  COALESCE((SELECT SUM(s.cash_paise+s.advance_offset_paise) FROM labour_wage_settlement_allocations s
    WHERE s.attendance_id=a.id),0) AS settled_paise,
  EXISTS (SELECT 1 FROM labour_unallocated_wage_payments p
    WHERE p.labour_id=a.labour_id AND p.project_id=a.project_id AND p.payment_date>=a.attendance_date) AS historical_lock
FROM project_labour_attendance a LEFT JOIN labour_fine_amounts f ON f.attendance_id=a.id;

CREATE TRIGGER labour_fine_locked_insert BEFORE INSERT ON labour_attendance_fines
WHEN EXISTS (SELECT 1 FROM labour_attendance_wage_settlement s WHERE s.id=NEW.attendance_id AND (s.settled_paise>0 OR s.historical_lock=1))
BEGIN SELECT RAISE(ABORT, 'LABOUR_ATTENDANCE_WAGE_LOCKED'); END;

CREATE TRIGGER labour_fine_locked_update BEFORE UPDATE ON labour_attendance_fines
WHEN NEW.attendance_id<>OLD.attendance_id
  OR EXISTS (SELECT 1 FROM labour_attendance_wage_settlement s WHERE s.id=OLD.attendance_id AND (s.settled_paise>0 OR s.historical_lock=1))
BEGIN SELECT RAISE(ABORT, 'LABOUR_ATTENDANCE_WAGE_LOCKED'); END;

CREATE TRIGGER labour_fine_locked_delete BEFORE DELETE ON labour_attendance_fines
WHEN EXISTS (SELECT 1 FROM labour_attendance_wage_settlement s WHERE s.id=OLD.attendance_id AND (s.settled_paise>0 OR s.historical_lock=1))
BEGIN SELECT RAISE(ABORT, 'LABOUR_ATTENDANCE_WAGE_LOCKED'); END;

CREATE TRIGGER labour_fine_settlement_snapshot BEFORE INSERT ON labour_wage_settlement_allocations
WHEN NEW.fine_deduction_paise <> COALESCE((SELECT applied_paise FROM labour_fine_amounts WHERE attendance_id=NEW.attendance_id),0)
  OR (NEW.fine_deduction_paise > 0
    AND NOT EXISTS (SELECT 1 FROM labour_wage_settlement_allocations WHERE attendance_id=NEW.attendance_id)
    AND NOT EXISTS (SELECT 1 FROM labour_fine_amounts f JOIN labour_payments p ON p.id=NEW.payment_id
      WHERE f.attendance_id=NEW.attendance_id AND p.payment_date BETWEEN f.cleared_on AND f.recover_by))
BEGIN SELECT RAISE(ABORT, 'LABOUR_FINE_SETTLEMENT_CHANGED'); END;

CREATE TRIGGER labour_fine_attendance_unmark BEFORE UPDATE OF attendance_session ON project_labour_attendance
WHEN NEW.attendance_session='UNMARKED' AND EXISTS (SELECT 1 FROM labour_attendance_fines WHERE attendance_id=OLD.id)
BEGIN SELECT RAISE(ABORT, 'LABOUR_FINE_REMOVE_FIRST'); END;

CREATE TRIGGER labour_fine_attendance_delete BEFORE DELETE ON project_labour_attendance
WHEN EXISTS (SELECT 1 FROM labour_attendance_fines WHERE attendance_id=OLD.id)
BEGIN SELECT RAISE(ABORT, 'LABOUR_FINE_REMOVE_FIRST'); END;
