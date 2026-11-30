# Vercel Admin API setup

The admin panel and first-admin bootstrap use the Vercel Node.js route at `/api/admin/[action]`. Firebase Authentication and Firestore remain the identity and data stores.

## Required Vercel environment variables

Set these for **Production** (and Preview if you test previews):

- `FIREBASE_SERVICE_ACCOUNT_JSON`: the complete JSON contents of a Firebase service-account key for project `rankvault-ai`. Keep it in Vercel Environment Variables only; never commit it or paste it into source code.
- `AI_CONFIG_ENCRYPTION_KEY`: optional until saving an AI provider key; exactly 64 hexadecimal characters (32 bytes).

After adding or changing environment variables, redeploy the project.

## Current scope

This route handles initial admin claim, admin settings, student listing, enabling/disabling accounts, credit grants, and encrypted AI-key storage. Other existing application features that still call Firebase Cloud Functions (including new-student provisioning and AI generation) still require their own backend migration or a Firebase Functions deployment. Do not treat the entire platform as production-complete until those routes are migrated and tested.

## First admin login

Sign in with the pre-authorized, email-verified admin account. The app calls the one-time bootstrap route, which checks the exact UID and verified email before setting the Firebase custom claim. The client then refreshes its ID token.
