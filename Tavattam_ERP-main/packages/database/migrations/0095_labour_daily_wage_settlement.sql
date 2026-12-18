CREATE TABLE labour_wage_settlement_allocations (
  payment_id TEXT NOT NULL REFERENCES labour_payments(id),
  attendance_id TEXT NOT NULL REFERENCES project_labour_attendance(id),
  attendance_date TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id),
  earnings_paise INTEGER NOT NULL CONSTRAINT labour_wage_allocation_positive_earnings CHECK (earnings_paise > 0),
  cash_paise INTEGER NOT NULL CONSTRAINT labour_wage_allocation_nonnegative_cash CHECK (cash_paise >= 0),
  advance_offset_paise INTEGER NOT NULL CONSTRAINT labour_wage_allocation_nonnegative_offset CHECK (advance_offset_paise >= 0),
  PRIMARY KEY (payment_id, attendance_id),
  CONSTRAINT labour_wage_allocation_valid_total CHECK (cash_paise + advance_offset_paise BETWEEN 1 AND earnings_paise)
);
CREATE INDEX labour_wage_allocation_attendance_idx ON labour_wage_settlement_allocations(attendance_id);

-- A single known payment can be attributed where eligible wage inputs have
-- remained unchanged since posting and the historic cash/offset totals reconcile.
WITH candidates AS (
  SELECT p.id AS payment_id,a.id AS attendance_id,a.attendance_date,a.project_id,a.total_wage_paise AS earnings,
    p.wage_settlement_paise AS amount,p.advance_recovered_paise AS offset,
    SUM(a.total_wage_paise) OVER (PARTITION BY p.id ORDER BY a.attendance_date,a.id ROWS UNBOUNDED PRECEDING)
      - a.total_wage_paise AS preceding,
    SUM(a.total_wage_paise) OVER (PARTITION BY p.id) AS available
  FROM labour_payments p JOIN project_labour_attendance a ON a.labour_id=p.labour_id AND a.project_id=p.project_id
    AND a.attendance_date<=p.payment_date AND a.total_wage_paise>0
  WHERE p.wage_settlement_paise>0 AND date(p.payment_date)=p.payment_date AND p.advance_recovered_paise BETWEEN 0 AND p.wage_settlement_paise
    AND julianday(p.created_at) IS NOT NULL
    AND p.amount_paise-p.advance_paise=p.wage_settlement_paise-p.advance_recovered_paise
    AND p.advance_recovered_paise=COALESCE((SELECT SUM(r.amount_paise) FROM labour_advance_recoveries r
      WHERE r.payment_id=p.id),0)
    AND (SELECT COUNT(*) FROM labour_payments other WHERE other.labour_id=p.labour_id AND other.project_id=p.project_id
      AND other.wage_settlement_paise>0)=1
    AND NOT EXISTS (SELECT 1 FROM project_labour_attendance changed WHERE changed.labour_id=p.labour_id
      AND changed.project_id=p.project_id AND changed.attendance_date<=p.payment_date
      AND (julianday(changed.updated_at) IS NULL OR julianday(changed.created_at) IS NULL
        OR julianday(changed.updated_at)>=julianday(p.created_at) OR julianday(changed.created_at)>=julianday(p.created_at)))
    AND NOT EXISTS (SELECT 1 FROM project_labour_attendance future WHERE future.labour_id=p.labour_id
      AND future.project_id=p.project_id AND future.attendance_date>p.payment_date AND future.total_wage_paise>0
      AND julianday(future.created_at)<julianday(p.created_at))
), allocations AS (
  SELECT *, MIN(earnings,amount-preceding) AS settled, MIN(earnings,MAX(0,offset-preceding)) AS recovered
  FROM candidates WHERE available>=amount AND amount>preceding
)
INSERT INTO labour_wage_settlement_allocations
SELECT payment_id,attendance_id,attendance_date,project_id,earnings,settled-recovered,recovered FROM allocations;

CREATE VIEW labour_unallocated_wage_payments AS
SELECT p.* FROM labour_payments p WHERE p.wage_settlement_paise>0
  AND NOT EXISTS (SELECT 1 FROM labour_wage_settlement_allocations a WHERE a.payment_id=p.id);

CREATE VIEW labour_attendance_wage_settlement AS
SELECT a.id,a.labour_id,a.project_id,a.attendance_date,a.total_wage_paise AS earnings_paise,
  COALESCE((SELECT SUM(s.cash_paise+s.advance_offset_paise) FROM labour_wage_settlement_allocations s
    WHERE s.attendance_id=a.id),0) AS settled_paise,
  EXISTS (SELECT 1 FROM labour_unallocated_wage_payments p
    WHERE p.labour_id=a.labour_id AND p.project_id=a.project_id AND p.payment_date>=a.attendance_date) AS historical_lock
FROM project_labour_attendance a;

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
BEGIN
  SELECT RAISE(ABORT, 'LABOUR_ATTENDANCE_WAGE_LOCKED');
END;

CREATE TRIGGER labour_attendance_lock_wage_delete BEFORE DELETE ON project_labour_attendance
WHEN EXISTS (SELECT 1 FROM labour_attendance_wage_settlement a WHERE a.id=OLD.id AND (a.settled_paise>0 OR a.historical_lock=1))
BEGIN
  SELECT RAISE(ABORT, 'LABOUR_ATTENDANCE_WAGE_LOCKED');
END;
