param(
  [string]$BaseUrl = "http://127.0.0.1:8787/api",
  [Parameter(Mandatory = $true)][string]$AdminEmail,
  [Parameter(Mandatory = $true)][string]$AdminPassword,
  [string]$AdminNewPassword = "Local-QA-Admin-Changed-2026!"
)

$ErrorActionPreference = "Stop"

function Invoke-Json {
  param([string]$Method, [string]$Path, $Body, $Auth)
  $parameters = @{ Uri = "$BaseUrl$Path"; Method = $Method; ContentType = "application/json" }
  if ($null -ne $Body) { $parameters.Body = ($Body | ConvertTo-Json -Depth 12 -Compress) }
  if ($null -ne $Auth) {
    $parameters.WebSession = $Auth.Session
    $parameters.Headers = @{ "X-CSRF-Token" = $Auth.Csrf }
  }
  Invoke-RestMethod @parameters
}

function Sign-In([string]$Email, [string]$Password) {
  $session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
  $login = Invoke-RestMethod -Uri "$BaseUrl/auth/login" -Method Post -ContentType "application/json" -Body (@{ email = $Email; password = $Password } | ConvertTo-Json -Compress) -WebSession $session
  $me = Invoke-RestMethod -Uri "$BaseUrl/auth/me" -Method Get -WebSession $session
  [pscustomobject]@{ Session = $session; Csrf = $login.csrfToken; User = $me.user; Password = $Password }
}

function Ensure-PermanentPassword($Auth, [string]$Replacement) {
  if (-not $Auth.User.mustChangePassword) { return $Auth }
  Invoke-Json -Method Post -Path "/auth/password" -Body @{ currentPassword = $Auth.Password; newPassword = $Replacement } -Auth $Auth | Out-Null
  Sign-In -Email $Auth.User.email -Password $Replacement
}

function Assert-Equal($Actual, $Expected, [string]$Message) {
  if ($Actual -ne $Expected) { throw "$Message. Expected '$Expected', got '$Actual'." }
}

$suffix = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$admin = Ensure-PermanentPassword (Sign-In $AdminEmail $AdminPassword) $AdminNewPassword

$stage = Invoke-Json Post "/admin/stage-templates" @{ name = "QA Foundation $suffix"; description = "Isolated API smoke stage"; defaultOrder = 10 } $admin
$engineerEmail = "qa-engineer-$suffix@local.test"
$supervisorEmail = "qa-supervisor-$suffix@local.test"
$clientEmail = "qa-client-$suffix@local.test"
$engineerCreated = Invoke-Json Post "/admin/employees" @{ fullName = "QA Civil Engineer $suffix"; email = $engineerEmail; contactNumber = "9000000001"; designation = "Civil Engineer"; role = "CIVIL_ENGINEER"; salaryPaise = 5000000; joiningDate = "2026-10-12" } $admin
$supervisorCreated = Invoke-Json Post "/admin/employees" @{ fullName = "QA Site Supervisor $suffix"; email = $supervisorEmail; contactNumber = "9000000002"; designation = "Site Supervisor"; role = "SITE_SUPERVISOR"; salaryPaise = 4000000; joiningDate = "2026-10-12" } $admin
$employees = Invoke-Json Get "/admin/employees" $null $admin
$engineerEmployee = $employees.items | Where-Object email -eq $engineerEmail
$supervisorEmployee = $employees.items | Where-Object email -eq $supervisorEmail

$clientTemporary = "Client-Temp-$suffix!"
$project = Invoke-Json Post "/projects" @{
  name = "QA Residence $suffix"; description = "Automated local workflow verification"; projectType = "Residential"; address = "QA Site, Kerala"
  siteInformation = "Local test record"; clientRequirements = "Verify the complete project workflow"; clientBudgetPaise = 15000000; estimatedCostPaise = 14000000; agreedValuePaise = 14500000
  expectedStartDate = "2026-10-13"; expectedCompletionDate = "2027-10-13"
  client = @{ fullName = "QA Client $suffix"; email = $clientEmail; contactNumber = "9000000003"; temporaryPassword = $clientTemporary }
  stageTemplateIds = @($stage.id)
  assignments = @(@{ employeeId = $engineerEmployee.id; role = "CIVIL_ENGINEER" }, @{ employeeId = $supervisorEmployee.id; role = "SITE_SUPERVISOR" })
} $admin

$client = Ensure-PermanentPassword (Sign-In $clientEmail $clientTemporary) "Client-Permanent-$suffix!"
Invoke-Json Post "/projects/$($project.id)/approve" @{ idempotencyKey = [guid]::NewGuid().ToString(); reason = "QA client approval" } $client | Out-Null
$payment = Invoke-Json Post "/projects/$($project.id)/payments" @{ amountPaise = 5000000; paymentDate = "2026-10-12"; paymentMode = "BANK_TRANSFER"; transactionReference = "QA-PAY-$suffix"; notes = "Local API smoke payment" } $client
$clientView = Invoke-Json Get "/projects/$($project.id)" $null $client
Assert-Equal $clientView.accounts.Count 0 "Client response exposed custody accounts"
Assert-Equal $clientView.transfers.Count 0 "Client response exposed internal transfers"
Assert-Equal $clientView.expenses.Count 0 "Client response exposed site expenses"

$engineer = Ensure-PermanentPassword (Sign-In $engineerEmail $engineerCreated.temporaryPassword) "Engineer-Permanent-$suffix!"
$engineerView = Invoke-Json Get "/projects/$($project.id)" $null $engineer
$engineerAccount = $engineerView.accounts | Where-Object holderEmployeeId -eq $engineerEmployee.id
Invoke-Json Post "/projects/$($project.id)/payments/$($payment.id)/confirm" @{ idempotencyKey = [guid]::NewGuid().ToString(); receivingAccountId = $engineerAccount.id; reason = "Verified QA receipt" } $engineer | Out-Null
$transfer = Invoke-Json Post "/projects/$($project.id)/transfers" @{ recipientEmployeeId = $supervisorEmployee.id; amountPaise = 3000000; transferDate = "2026-10-12"; paymentMode = "BANK_TRANSFER"; reference = "QA-XFER-$suffix"; notes = "Local API smoke transfer"; idempotencyKey = [guid]::NewGuid().ToString() } $engineer

$supervisor = Ensure-PermanentPassword (Sign-In $supervisorEmail $supervisorCreated.temporaryPassword) "Supervisor-Permanent-$suffix!"
Invoke-Json Post "/projects/$($project.id)/transfers/$($transfer.id)/confirm" @{ idempotencyKey = [guid]::NewGuid().ToString(); reason = "QA funds received" } $supervisor | Out-Null
$supervisorView = Invoke-Json Get "/projects/$($project.id)" $null $supervisor
$supervisorAccount = $supervisorView.accounts | Where-Object holderEmployeeId -eq $supervisorEmployee.id
$activeStage = $supervisorView.stages | Where-Object status -eq "ACTIVE"
Invoke-Json Post "/projects/$($project.id)/expenses" @{ projectStageId = $activeStage.id; accountId = $supervisorAccount.id; category = "MATERIAL"; description = "QA cement purchase"; amountPaise = 1000000; paymentStatus = "PAID"; expenseDate = "2026-10-12"; payeeName = "QA Supplier"; reference = "QA-EXP-$suffix"; idempotencyKey = [guid]::NewGuid().ToString() } $supervisor | Out-Null
Invoke-Json Post "/projects/$($project.id)/stages/$($activeStage.id)/complete" @{ completionDate = "2026-10-12"; notes = "QA stage completion"; idempotencyKey = [guid]::NewGuid().ToString() } $supervisor | Out-Null

$final = Invoke-Json Get "/projects/$($project.id)" $null $admin
Assert-Equal $final.project.status "COMPLETED" "Single-stage project did not complete"
$finalEngineer = $final.accounts | Where-Object holderEmployeeId -eq $engineerEmployee.id
$finalSupervisor = $final.accounts | Where-Object holderEmployeeId -eq $supervisorEmployee.id
Assert-Equal $finalEngineer.availablePaise 2000000 "Engineer available balance is incorrect"
Assert-Equal $finalEngineer.reservedPaise 0 "Engineer reserved balance was not released"
Assert-Equal $finalSupervisor.availablePaise 2000000 "Supervisor available balance is incorrect"

$duplicateStatus = 0
try { Invoke-Json Post "/projects/$($project.id)/transfers/$($transfer.id)/confirm" @{ idempotencyKey = [guid]::NewGuid().ToString(); reason = "Duplicate QA confirmation" } $supervisor | Out-Null }
catch { $duplicateStatus = [int]$_.Exception.Response.StatusCode }
Assert-Equal $duplicateStatus 409 "Duplicate transfer confirmation was not rejected"

$unauthorizedStatus = 0
try { Invoke-Json Get "/admin/employees" $null $client | Out-Null }
catch { $unauthorizedStatus = [int]$_.Exception.Response.StatusCode }
Assert-Equal $unauthorizedStatus 403 "Client accessed the Admin employee endpoint"

$employeeStatus = Invoke-Json Patch "/admin/employees/$($supervisorEmployee.id)/status" @{ employmentStatus = "INACTIVE" } $admin
Assert-Equal $employeeStatus.employmentStatus "INACTIVE" "Employee was not deactivated"
$inactiveSessionStatus = 0
try { Invoke-Json Get "/projects/$($project.id)" $null $supervisor | Out-Null }
catch { $inactiveSessionStatus = [int]$_.Exception.Response.StatusCode }
Assert-Equal $inactiveSessionStatus 401 "Deactivated employee retained API access"
Invoke-Json Patch "/admin/employees/$($supervisorEmployee.id)/status" @{ employmentStatus = "ACTIVE" } $admin | Out-Null

$stageStatus = Invoke-Json Patch "/admin/stage-templates/$($stage.id)/status" @{ isActive = $false } $admin
Assert-Equal $stageStatus.isActive $false "Stage template was not deactivated"
Invoke-Json Patch "/admin/stage-templates/$($stage.id)/status" @{ isActive = $true } $admin | Out-Null

[pscustomobject]@{
  validation = "passed"; projectId = $project.id; projectStatus = $final.project.status
  engineerAvailablePaise = $finalEngineer.availablePaise; supervisorAvailablePaise = $finalSupervisor.availablePaise
  duplicateConfirmationStatus = $duplicateStatus; unauthorizedAdminStatus = $unauthorizedStatus
  inactiveEmployeeSessionStatus = $inactiveSessionStatus; lifecycleControls = "passed"
} | ConvertTo-Json -Compress
