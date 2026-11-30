import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import crypto from "node:crypto";

const ADMIN_UID = "JbvB5cvhDlejO4ockaBwHqrY9V63";
const ADMIN_EMAIL = "yuvrajbajaj38@gmail.com";
const DEFAULT_SETTINGS = {
  freeSignupCredits: 50, proPriceInr: 159, proMonthlyCredits: 1000,
  boosterPriceInr: 49, boosterCredits: 300, aiProvider: "gemini",
};

function services() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error("Server setup incomplete: FIREBASE_SERVICE_ACCOUNT_JSON is missing.");
  const credentials = JSON.parse(raw);
  const app = getApps()[0] || initializeApp({ credential: cert(credentials), projectId: credentials.project_id });
  return { auth: getAuth(app), db: getFirestore(app) };
}

function send(res, status, body) { return res.status(status).json(body); }

export default async function handler(req, res) {
  if (req.method !== "POST") return send(res, 405, { error: "Method not allowed." });
  const action = String(req.query.action || "");
  try {
    const header = String(req.headers.authorization || "");
    const match = header.match(/^Bearer\s+(.+)$/i);
    if (!match) return send(res, 401, { error: "Sign in required." });
    const { auth, db } = services();
    const decoded = await auth.verifyIdToken(match[1], true);

    if (action === "claimInitialAdmin") {
      if (decoded.uid !== ADMIN_UID || String(decoded.email || "").toLowerCase() !== ADMIN_EMAIL || decoded.email_verified !== true) {
        return send(res, 403, { error: "This account is not authorized for initial admin setup." });
      }
      const user = await auth.getUser(ADMIN_UID);
      if (user.disabled || !user.emailVerified) return send(res, 412, { error: "Admin account must be enabled and email-verified." });
      await auth.setCustomUserClaims(ADMIN_UID, { ...(user.customClaims || {}), admin: true });
      return send(res, 200, { success: true });
    }

    if (decoded.admin !== true) return send(res, 403, { error: "Administrator access required." });
    const body = req.body || {};

    if (action === "adminGetSettings") {
      const snap = await db.collection("creditConfig").doc("default").get();
      return send(res, 200, { data: { ...DEFAULT_SETTINGS, ...(snap.exists ? snap.data() : {}) } });
    }
    if (action === "adminUpdateSettings") {
      const settings = {};
      for (const key of ["freeSignupCredits", "proPriceInr", "proMonthlyCredits", "boosterPriceInr", "boosterCredits"]) {
        const value = Number(body[key]);
        if (!Number.isFinite(value) || value < 0 || value > 10000000) return send(res, 400, { error: `Invalid ${key}.` });
        settings[key] = Math.floor(value);
      }
      if (!["gemini", "openai", "custom"].includes(body.aiProvider)) return send(res, 400, { error: "Unsupported AI provider." });
      settings.aiProvider = body.aiProvider;
      if (body.aiModel !== undefined) settings.aiModel = String(body.aiModel).trim().slice(0, 120);
      if (body.aiBaseUrl !== undefined) settings.aiBaseUrl = String(body.aiBaseUrl).trim().slice(0, 500);
      settings.updatedAt = FieldValue.serverTimestamp();
      settings.updatedBy = decoded.uid;
      await db.collection("creditConfig").doc("default").set(settings, { merge: true });
      return send(res, 200, { success: true });
    }
    if (action === "adminListUsers") {
      const pageSize = Math.min(Math.max(Number(body.pageSize) || 50, 1), 100);
      const result = await auth.listUsers(pageSize, body.pageToken || undefined);
      const users = await Promise.all(result.users.map(async user => {
        const snap = await db.collection("users").doc(user.uid).get();
        const profile = snap.data() || {};
        return { uid: user.uid, email: user.email || "", displayName: user.displayName || profile.name || "", disabled: user.disabled, credits: Number(profile.credits || 0), role: profile.role || "student" };
      }));
      return send(res, 200, { data: { users, nextPageToken: result.pageToken || null } });
    }
    if (action === "adminUpdateUser") {
      const uid = String(body.uid || "");
      if (!uid || !["enable", "disable"].includes(body.action)) return send(res, 400, { error: "A user ID and valid action are required." });
      await auth.updateUser(uid, { disabled: body.action === "disable" });
      await db.collection("users").doc(uid).set({ accountStatus: body.action === "disable" ? "disabled" : "active", updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      return send(res, 200, { success: true });
    }
    if (action === "adminGrantCredits") {
      const uid = String(body.uid || "").trim();
      const amount = Number(body.amount);
      if (!uid || !Number.isSafeInteger(amount) || amount < 1 || amount > 10000000) return send(res, 400, { error: "Enter credits between 1 and 10,000,000." });
      if (uid === decoded.uid) return send(res, 412, { error: "Admin already has unlimited AI credits." });
      const ref = db.collection("users").doc(uid);
      await db.runTransaction(async tx => {
        const snap = await tx.get(ref);
        if (!snap.exists) throw new Error("STUDENT_NOT_FOUND");
        tx.set(ref, { credits: Number(snap.data().credits || 0) + amount, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
        tx.set(ref.collection("creditLedger").doc(), { type: "admin_grant", amount, grantedBy: decoded.uid, createdAt: FieldValue.serverTimestamp() });
      });
      return send(res, 200, { success: true, uid, amount });
    }
    if (action === "adminSetAiKey") {
      const apiKey = String(body.apiKey || "").trim();
      const secret = process.env.AI_CONFIG_ENCRYPTION_KEY || "";
      if (apiKey.length < 12 || apiKey.length > 4096) return send(res, 400, { error: "Enter a valid AI API key." });
      if (!/^[a-f0-9]{64}$/i.test(secret)) return send(res, 412, { error: "Configure AI_CONFIG_ENCRYPTION_KEY in Vercel (64 hex characters)." });
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", Buffer.from(secret, "hex"), iv);
      const encrypted = Buffer.concat([cipher.update(apiKey, "utf8"), cipher.final()]);
      await db.collection("privateConfig").doc("ai").set({ encryptedKey: encrypted.toString("base64"), iv: iv.toString("base64"), authTag: cipher.getAuthTag().toString("base64"), keyUpdatedAt: FieldValue.serverTimestamp(), keyUpdatedBy: decoded.uid }, { merge: true });
      return send(res, 200, { success: true });
    }
    return send(res, 404, { error: "Unknown admin action." });
  } catch (error) {
    if (error.message === "STUDENT_NOT_FOUND") return send(res, 404, { error: "Student profile was not found." });
    if (error.code === "auth/id-token-expired" || error.code === "auth/argument-error") return send(res, 401, { error: "Session expired. Sign in again." });
    console.error("Admin API error:", error);
    return send(res, 500, { error: error.message || "Server error." });
  }
}
