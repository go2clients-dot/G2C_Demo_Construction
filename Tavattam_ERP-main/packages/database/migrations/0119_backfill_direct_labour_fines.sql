-- Existing direct fines that were recorded before the clearance removal must
-- be re-evaluated once under the direct wage-limit rule. No clearance record is
-- created and over-wage fines remain unapplied. Settled or historically locked
-- attendance is immutable and is intentionally excluded from this backfill.
UPDATE labour_attendance_fines
SET approved_paise=recorded_paise,
    evidence_reference=NULL,
    updated_at=CURRENT_TIMESTAMP
WHERE approved_paise=0
  AND recorded_paise < (SELECT total_wage_paise FROM project_labour_attendance
                        WHERE id=labour_attendance_fines.attendance_id)
  AND EXISTS (
    SELECT 1 FROM labour_attendance_wage_settlement s
    WHERE s.id=labour_attendance_fines.attendance_id
      AND s.settled_paise=0
      AND s.historical_lock=0
  );
