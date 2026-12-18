CREATE TABLE "Plan" (
    plan_token TEXT NOT NULL
);
--> statement-breakpoint
CREATE TRIGGER ensure_single_plan_record
BEFORE INSERT ON "Plan"
WHEN (SELECT COUNT(*) FROM "Plan") >= 1
BEGIN
    SELECT RAISE(ABORT, 'Only one plan record is allowed in the Plan table');
END;
