# Tavattam ERP — Expo Employee GPS Tracking Client

## Overview

A lightweight React Native application built with **Expo SDK 52** and **TypeScript** for continuous background GPS tracking of field staff.

This client replaces the local Android Studio build requirement with cloud-native compilation via **EAS Build**, allowing developers to generate installable Android APKs directly from VS Code / CLI.

---

## Key Features

- **Standard Employee Sign In**: Reuses existing Tavattam ERP credentials (`POST /api/auth/login`) with secure session cookie and CSRF token persistence via `expo-secure-store`.
- **Shift & Attendance Integration**:
  - Automatically checks `GET /api/employee-attendance/me`.
  - Provides a 1-tap **Mark Attendance IN** action (`POST /api/employee-attendance/self`) capturing starting GPS coordinates.
  - Automatically syncs with Attendance IN marked on the ERP web dashboard.
- **Continuous Background Tracking**:
  - Registered via `TaskManager.defineTask` at module scope.
  - Runs in the background and when screen is locked via `Location.startLocationUpdatesAsync` with Android foreground-service ongoing status notification:
    *“Tavattam ERP — Tracking Active. Recording authorized movement until 10:00 PM.”*
- **Adaptive Movement Sampling & Street Turns**:
  - Detects street cornering and road turns ($\ge 25^\circ$ heading delta over $\ge 8\text{m}$).
  - Adaptive movement tags: `WALKING_TRACK` ($\ge 15\text{m}$), `DRIVING_TRACK` ($\ge 25\text{m}$), `TURN_DETECTED`, and `STATIONARY_KEEPALIVE` (sent once every reporting interval).
  - Velocity jump anomaly filter (> 45 m/s / 162 km/h over > 150m).
- **Shift Cutoff Enforcement**: Automatically terminates background tracking when the configured cutoff time (default: **10:00 PM Asia/Kolkata**) is reached.
- **Interruption Warning**: Displays prominent banner with immediate link to device settings if location services or permissions are disabled:
  > *"Location tracking is interrupted. Your device is not currently sending GPS updates to Tavattam ERP. Your daily movement route may be incomplete. Please enable location access to resume tracking during working hours."*

---

## Directory Layout

```
apps/employee-expo/
├── app.json                       # Expo configuration (permissions, plugins, icons)
├── eas.json                       # EAS Build profile (configured for installable APK)
├── package.json                   # Dependencies (Expo 52, React Native, Location, Tasks)
├── tsconfig.json                  # TypeScript config (extends expo/tsconfig.base)
├── index.js                       # Root entrypoint calling registerRootComponent
├── App.tsx                        # Main auth state controller & router
└── src/
    ├── api/
    │   ├── client.ts              # Fetch wrapper with cookie & CSRF injector
    │   └── endpoints.ts           # 6 ERP endpoints typed
    ├── components/
    │   └── InterruptionBanner.tsx # Standard interruption alert with settings shortcut
    ├── screens/
    │   ├── LoginScreen.tsx        # Employee authentication UI
    │   └── DashboardScreen.tsx    # Live tracking metrics, attendance, & controls
    ├── storage/
    │   └── secureStore.ts         # expo-secure-store encrypted session manager
    ├── tracking/
    │   ├── movementFilter.ts      # Haversine distance, turn detection, & anomaly filter
    │   └── trackingTask.ts        # Module-scope TaskManager definition & location service
    ├── types/
    │   └── api.ts                 # Full TypeScript API schemas
    └── utils/
        └── dateUtils.ts           # Asia/Kolkata timezone & cutoff validators
```

---

## How to Build the Android APK (EAS Build)

Developers do **not** need Android Studio or a local JDK installed to build the APK.

### 1. Install EAS CLI (if not already installed)
```bash
npm install -g eas-cli
```

### 2. Log in to your Expo account
```bash
eas login
```

### 3. Build Installable Development APK
Run the following command inside `apps/employee-expo/`:
```bash
cd apps/employee-expo
eas build --platform android --profile development
```
*(Or use `--profile preview` to generate a standalone standalone test APK without development client).*

EAS will build the APK in the cloud and return a direct download link (and QR code) to install the `.apk` on any Android device.

---

## How to Run Locally with Expo Go / Dev Client

```bash
cd apps/employee-expo
npm start
```
- Press `a` for Android Emulator.
- Note: Background GPS tracking requires a native development build (EAS build or `npx expo run:android`) because Expo Go does not support background location task execution.

---

## Verification & Testing Guide

1. **TypeScript Typecheck**:
   ```bash
   npm --prefix apps/employee-expo run typecheck
   ```
2. **Config Validation**:
   ```bash
   cd apps/employee-expo
   npx expo config --type public
   ```
3. **Physical-Device Checklist**:
   - Install the generated APK on an Android test phone.
   - Sign in with employee account (`tony@example.com`).
   - Mark Attendance IN or verify web-marked attendance is recognized.
   - Grant foreground and background location permissions.
   - Lock screen or switch to other apps; walk 50-100m.
   - Verify coordinates appear on the web ERP map at `/my-tracking` or `/employees/:employeeId/tracking`.
   - Toggle off location in system settings; verify interruption banner appears.
