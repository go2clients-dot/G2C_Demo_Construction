# API reference

All endpoints use JSON unless the document endpoint specifies multipart. Protected mutations require the session cookie plus `X-CSRF-Token` returned by login or `/api/auth/me`.

## Public

- `GET /api/health`
- `POST /api/auth/bootstrap` — available only when bootstrap secrets exist and no Admin exists.
- `POST /api/auth/login`

## Authenticated

- `GET /api/auth/me`
- `POST /api/auth/logout`
- `POST /api/auth/password` — changes the password and invalidates every session.
- `GET /api/projects`
- `GET /api/projects/:projectId`
- `POST /api/projects/:projectId/documents` — multipart fields `file`, `title`, `category`.
- `POST /api/projects/:projectId/documents/:documentId/versions` — multipart revision upload.
- `GET /api/projects/:projectId/documents/:documentId/download`
- `GET|POST /api/projects/:projectId/approvals`
- `POST /api/projects/:projectId/approvals/:approvalId/decision`

## Admin

- `GET /api/admin/dashboard`
- `GET|POST /api/admin/employees`
- `PATCH /api/admin/employees/:employeeId/status` — activates/deactivates both the employee record and ERP login.
- `GET|POST /api/admin/stage-templates`
- `PATCH /api/admin/stage-templates/:stageId/status` — activates/deactivates the reusable template without changing project snapshots.
- `GET /api/admin/company-expenses`
- `POST /api/admin/company-expenses`
- `POST /api/projects`

## Client

- `POST /api/projects/:projectId/approve`
- `POST /api/projects/:projectId/payments`

## Civil Engineer

- `POST /api/projects/:projectId/payments/:paymentId/confirm`
- `POST /api/projects/:projectId/payments/:paymentId/reject`
- `POST /api/projects/:projectId/transfers`

## Site Supervisor

- `POST /api/projects/:projectId/transfers/:transferId/confirm`
- `POST /api/projects/:projectId/transfers/:transferId/reject`
- `POST /api/projects/:projectId/expenses`
- `POST /api/projects/:projectId/stages/:stageId/complete`

Errors use `{ "error": { "code": string, "message": string } }`. Validation failures intentionally avoid echoing sensitive submitted values.
