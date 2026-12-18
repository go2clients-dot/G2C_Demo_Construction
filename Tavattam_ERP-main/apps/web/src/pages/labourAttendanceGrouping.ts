export function groupLabourAssignmentsById<T extends { id: string }>(rows: T[]) {
  const groups = new Map<string, { labour: T; assignments: T[] }>();
  for (const labour of rows) {
    const existing = groups.get(labour.id);
    if (existing) existing.assignments.push(labour);
    else groups.set(labour.id, { labour, assignments: [labour] });
  }
  return groups;
}
