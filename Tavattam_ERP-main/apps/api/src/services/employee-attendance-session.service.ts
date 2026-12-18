// SQL fragments for an attendance record (ear) and its legacy shift fallback (s).
export const openAttendancePunch = `ear.check_in_time IS NOT NULL
  AND ear.check_out_time IS NULL AND ear.checkout_expired_at IS NULL
  AND ear.status <> 'MISSING_CHECKOUT'`;
export const shiftSnapshot = "CASE WHEN json_valid(ear.shift_snapshot) THEN ear.shift_snapshot END";
const shiftEndTime = `COALESCE(json_extract(${shiftSnapshot}, '$.endTime'), s.end_time, '18:00')`;
export const overnightShift = `(
  COALESCE(json_extract(${shiftSnapshot}, '$.isOvernight'), s.is_overnight, 0) = 1
  OR ${shiftEndTime} < COALESCE(json_extract(${shiftSnapshot}, '$.startTime'), s.start_time, '09:00')
)`;

// Old manual punches retain their scheduled cutoff. Automated punches use the existing
// attendance-date window, so the scheduled end is available to calculate overtime.
const attendanceWindowEnd = `date(ear.attendance_date, CASE WHEN ${overnightShift} THEN '+2 days' ELSE '+1 day' END) || 'T00:00:00+05:30'`;
export const attendanceTrackingDeadline = `strftime('%Y-%m-%dT%H:%M:%fZ', ${attendanceWindowEnd})`;
export const attendanceCheckoutDeadline = `CASE
  WHEN COALESCE(ear.check_in_mode, CASE WHEN ear.status = 'ON_WORKING' THEN 'AUTOMATED' END) = 'AUTOMATED'
    THEN unixepoch(${attendanceWindowEnd})
  ELSE unixepoch(date(ear.attendance_date, '+1 day') || 'T' ||
    CASE WHEN ${overnightShift} THEN ${shiftEndTime} ELSE '00:00' END || ':00+05:30')
END`;
