-- Direct labour fine deductions may use the affected attendance wage as the
-- maximum deduction, while retaining a one-paise minimum payable wage.
DROP VIEW labour_attendance_wage_settlement;
DROP VIEW labour_fine_amounts;
DROP VIEW labour_fine_eligibility;
DROP TRIGGER labour_wage_allocation_validate;
DROP TRIGGER labour_attendance_lock_wage_update;
DROP TRIGGER labour_attendance_lock_wage_delete;
DROP TRIGGER labour_fine_locked_insert;
DROP TRIGGER labour_fine_locked_update;
DROP TRIGGER labour_fine_locked_delete;
DROP TRIGGER labour_fine_settlement_snapshot;
DROP TRIGGER labour_fine_attendance_unmark;
DROP TRIGGER labour_fine_attendance_delete;

CREATE VIEW labour_fine_eligibility AS
SELECT f.attendance_id, f.rate, f.fixed_paise, f.reason, f.recorded_paise, f.approved_paise, f.evidence_reference,
  c.evidence_reference AS clearance_reference, c.cleared_on, c.recover_by,
  CASE WHEN f.approved_paise > 0 THEN MAX(0, MIN(a.total_wage_paise - 1,
    COALESCE(c.maximum_fine_paise, a.total_wage_paise - 1))) ELSE 0 END AS maximum_paise
FROM labour_attendance_fines f
JOIN project_labour_attendance a ON a.id=f.attendance_id
LEFT JOIN labour_fine_clearances c ON c.attendance_id=f.attendance_id;

CREATE VIEW labour_fine_amounts AS
SELECT e.*,
  COALESCE((SELECT MAX(s.fine_deduction_paise)
    FROM labour_wage_settlement_allocations s WHERE s.attendance_id=e.attendance_id),
    CASE WHEN e.approved_paise>0 AND e.approved_paise<=e.maximum_paise THEN e.approved_paise ELSE 0 END
  ) AS applied_paise
FROM labour_fine_eligibility e;

CREATE VIEW labour_attendance_wage_settlement AS
SELECT a.id,a.labour_id,a.project_id,a.attendance_date,
  MAX(0, a.total_wage_paise-COALESCE(f.applied_paise,0)) AS earnings_paise,
  COALESCE((SELECT SUM(s.cash_paise+s.advance_offset_paise) FROM labour_wage_settlement_allocations s
    WHERE s.attendance_id=a.id),0) AS settled_paise,
  EXISTS (SELECT 1 FROM labour_unallocated_wage_payments p
    WHERE p.labour_id=a.labour_id AND p.project_id=a.project_id AND p.payment_date>=a.attendance_date) AS historical_lock
FROM project_labour_attendance a LEFT JOIN labour_fine_amounts f ON f.attendance_id=a.id;

CREATE TRIGGER labour_wage_allocation_validate BEFORE INSERT ON labour_wage_settlement_allocations
BEGIN
  SELECT RAISE(ABORT, 'LABOUR_WAGE_ALLOCATION_INVALID') WHERE NOT EXISTS (
    SELECT 1 FROM labour_payments p JOIN labour_attendance_wage_settlement a ON a.id=NEW.attendance_id
    WHERE p.id=NEW.payment_id AND p.labour_id=a.labour_id AND p.project_id=a.project_id AND a.project_id=NEW.project_id
      AND a.attendance_date=NEW.attendance_date AND a.attendance_date<=p.payment_date AND a.earnings_paise=NEW.earnings_paise
      AND a.settled_paise+NEW.cash_paise+NEW.advance_offset_paise<=a.earnings_paise
      AND NEW.cash_paise+COALESCE((SELECT SUM(s.cash_paise) FROM labour_wage_settlement_allocations s WHERE s.payment_id=p.id),0)
        <=p.wage_settlement_paise-p.advance_recovered_paise
      AND NEW.advance_offset_paise+COALESCE((SELECT SUM(s.advance_offset_paise) FROM labour_wage_settlement_allocations s WHERE s.payment_id=p.id),0)
        <=p.advance_recovered_paise
  );
END;
CREATE TRIGGER labour_attendance_lock_wage_update BEFORE UPDATE ON project_labour_attendance
WHEN EXISTS (SELECT 1 FROM labour_attendance_wage_settlement a WHERE a.id=OLD.id AND (a.settled_paise>0 OR a.historical_lock=1))
BEGIN SELECT RAISE(ABORT, 'LABOUR_ATTENDANCE_WAGE_LOCKED'); END;
CREATE TRIGGER labour_attendance_lock_wage_delete BEFORE DELETE ON project_labour_attendance
WHEN EXISTS (SELECT 1 FROM labour_attendance_wage_settlement a WHERE a.id=OLD.id AND (a.settled_paise>0 OR a.historical_lock=1))
BEGIN SELECT RAISE(ABORT, 'LABOUR_ATTENDANCE_WAGE_LOCKED'); END;
CREATE TRIGGER labour_fine_locked_insert BEFORE INSERT ON labour_attendance_fines
WHEN EXISTS (SELECT 1 FROM labour_attendance_wage_settlement s WHERE s.id=NEW.attendance_id AND (s.settled_paise>0 OR s.historical_lock=1))
BEGIN SELECT RAISE(ABORT, 'LABOUR_ATTENDANCE_WAGE_LOCKED'); END;
CREATE TRIGGER labour_fine_locked_update BEFORE UPDATE ON labour_attendance_fines
WHEN NEW.attendance_id<>OLD.attendance_id OR EXISTS (SELECT 1 FROM labour_attendance_wage_settlement s WHERE s.id=OLD.attendance_id AND (s.settled_paise>0 OR s.historical_lock=1))
BEGIN SELECT RAISE(ABORT, 'LABOUR_ATTENDANCE_WAGE_LOCKED'); END;
CREATE TRIGGER labour_fine_locked_delete BEFORE DELETE ON labour_attendance_fines
WHEN EXISTS (SELECT 1 FROM labour_attendance_wage_settlement s WHERE s.id=OLD.attendance_id AND (s.settled_paise>0 OR s.historical_lock=1))
BEGIN SELECT RAISE(ABORT, 'LABOUR_ATTENDANCE_WAGE_LOCKED'); END;
CREATE TRIGGER labour_fine_settlement_snapshot BEFORE INSERT ON labour_wage_settlement_allocations
WHEN NEW.fine_deduction_paise <> COALESCE((SELECT applied_paise FROM labour_fine_amounts WHERE attendance_id=NEW.attendance_id),0)
BEGIN SELECT RAISE(ABORT, 'LABOUR_FINE_SETTLEMENT_CHANGED'); END;
CREATE TRIGGER labour_fine_attendance_unmark BEFORE UPDATE OF attendance_session ON project_labour_attendance
WHEN NEW.attendance_session='UNMARKED' AND EXISTS (SELECT 1 FROM labour_attendance_fines WHERE attendance_id=OLD.id)
BEGIN SELECT RAISE(ABORT, 'LABOUR_FINE_REMOVE_FIRST'); END;
CREATE TRIGGER labour_fine_attendance_delete BEFORE DELETE ON project_labour_attendance
WHEN EXISTS (SELECT 1 FROM labour_attendance_fines WHERE attendance_id=OLD.id)
BEGIN SELECT RAISE(ABORT, 'LABOUR_FINE_REMOVE_FIRST'); END;
