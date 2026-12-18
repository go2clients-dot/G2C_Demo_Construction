# Phase P5 — Physical Android Background Tracking Test Plan

Run only with an isolated test employee, attendance session, and authorized test account. Do not use operational records. Export the local diagnostics after each case before starting the next case, then clear the test session.

Record for every case: device model/Android version, app version code, battery level and policy, permission state, device-location state, provider callback count, accepted count, rejected counts by reason, adaptive skips, queued count, sync attempts/successes/failures, API status, server point count, interruption state, route continuity, and battery impact.

| Case | Procedure | Expected evidence |
|---|---|---|
| Baseline | Start an authorized attendance session outdoors; remain moving and stationary for 15+ minutes. | Native task remains registered; provider callbacks and accepted points are present; server points have original timestamps; no duplicate points. |
| Screen lock | Lock the screen for 15+ minutes, then unlock. | Android foreground-service notification remains; callbacks continue or a diagnosable interruption is recorded; queued points synchronize after reconnect. |
| Other app | Open and use another app for 15+ minutes. | Tracking continues independently of the WebView/React screen; no unexplained active-only state. |
| Walking and vehicle | Walk a route, then travel in a vehicle; include a turn and a stop. | Adaptive events show travel/vehicle evidence where applicable; route remains ordered; no implausible jumps are accepted. |
| Stationary | Remain stationary for at least 5 minutes. | Provider callbacks may be frequent, but accepted/uploaded stationary evidence remains bounded by existing sampling rules. |
| Offline | Disable network for 10+ minutes while moving, then reconnect. | Points queue with original timestamps, queue remains bounded, no repeated successful uploads occur, and queued points synchronize once. |
| Reopen/reload | Background the app, reopen it, and reload the WebView while the session is active. | Stored consent/session is reconciled; the native task is not duplicated; no points cross sessions or employees. |
| Battery restrictions | Repeat locked-screen case with normal and restricted battery policy, recording both settings. | Any delivery gap is attributable to provider/OS diagnostics and device policy rather than assumed to be an application filter. |
| Permission revoke | Revoke foreground/background location or disable device location during tracking. | Task stops or reports the exact permission/location interruption; no bypass occurs; retry works only after permission/service restoration. |
| Checkout/cutoff | Complete checkout, then allow a queued batch to flush. | Provider stops, server closes the authorized session, remaining permitted points are handled once, and the UI is Stopped rather than Active. |

Do not mark the release physically verified until all cases have actual device observations and server-side point counts. Explicit Android force-stop should be recorded separately; the app must not claim to defeat OS force-stop semantics.
