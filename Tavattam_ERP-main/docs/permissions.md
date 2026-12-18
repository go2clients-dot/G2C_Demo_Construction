# Permissions

| Capability | Admin | Civil Engineer | Client | Site Supervisor |
|---|---:|---:|---:|---:|
| Company-wide dashboard | Yes | No | No | No |
| Manage employees and master stages | Yes | No | No | No |
| Create projects | Yes | No | No | No |
| Read a project | All | Assigned | Associated | Assigned |
| Submit client payment | No | No | Associated project | No |
| Confirm client collection | No | Assigned project | No | No |
| Initiate supervisor transfer | No | Assigned project | No | No |
| Confirm transfer receipt | No | No | No | Assigned recipient only |
| Record site expense | No | No | No | Assigned project, own fund account |
| Complete active stage | No | No | No | Assigned project |
| View internal custody/transfers/site spend | Yes | Assigned project | No | Assigned project |
| Request/decide document approvals | Oversight | Assigned | Associated | Read only |

Project access failures return not-found semantics to avoid revealing whether an unrelated project exists. Employee salary remains restricted to Admin endpoints.
