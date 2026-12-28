# Solarithm Universe — Firestore RBAC Deployment & Backup Operations

## 1. Secrets & Client Configuration Audit

- **Client-side (`NEXT_PUBLIC_*`)**: Only public Firebase Web SDK configuration values (`apiKey`, `authDomain`, `projectId`, `storageBucket`, `messagingSenderId`, `appId`, `NEXT_PUBLIC_FIREBASE_FUNCTIONS_REGION`, `NEXT_PUBLIC_SSO_FUNCTION_URL`) are referenced in browser code.
- **Server-only secrets**: `GEMINI_API_KEY` is declared strictly as a non-`NEXT_PUBLIC_` server variable in `.env.example`. Neither `GEMINI_API_KEY` nor any `firebase-admin` service account private keys exist in `src/`, `app/`, or any `NEXT_PUBLIC_*` variable.

---

## 2. Deploy Firestore Security Rules (`firestore.rules`)

Server-side RBAC is defined in `/firestore.rules` at the project root. Deploy updated rules to the active Firebase project (`solarithm-master`) whenever `/firestore.rules` changes:

```bash
# 1. Authenticate with Firebase CLI (one-time)
firebase login

# 2. Confirm active project
firebase use solarithm-master

# 3. Deploy Firestore Security Rules only
firebase deploy --only firestore:rules
```

Before deploying broadly, review the rules in the Firebase Console **Firestore Database → Rules** playground using both an Owner account and a non-owner `@solarithmdesign.com` employee account.

---

## 3. Enable Daily Scheduled Firestore Backups (Blaze Plan)

Firestore scheduled backups require the Firebase project to be on the **Blaze (pay-as-you-go)** billing plan.

### Option A — Google Cloud Console UI
1. Open [Google Cloud Console → Firestore → Backups](https://console.cloud.google.com/firestore/backups?project=solarithm-master).
2. Select the `(default)` database and click **Create Backup Schedule**.
3. Configure the schedule:
   - **Recurrence**: **Daily**
   - **Retention**: **7 days** (or **14–30 days** for financial compliance)
4. Click **Create** to activate automated daily snapshots.

### Option B — Google Cloud CLI (`gcloud`)
```bash
gcloud firestore backups schedules create \
  --project=solarithm-master \
  --database='(default)' \
  --recurrence=daily \
  --retention=14d
```

To verify existing schedules and completed backups:
```bash
gcloud firestore backups schedules list --project=solarithm-master --database='(default)'
gcloud firestore backups list --project=solarithm-master
```
