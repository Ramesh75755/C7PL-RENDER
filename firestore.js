const { initializeApp, cert, getApps } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const fs = require("fs");

function createFirestore() {
  let app;

  if (getApps().length) {
    app = getApps()[0];
  } else if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
    if (serviceAccount.project_id !== "c7pl-private-75d54") {
      throw new Error("Firebase project ID mismatch.");
    }
    app = initializeApp({ credential: cert(serviceAccount) });
  } else if (process.env.FIREBASE_SERVICE_ACCOUNT_PATH) {
    const serviceAccount = JSON.parse(
      fs.readFileSync(process.env.FIREBASE_SERVICE_ACCOUNT_PATH, "utf8")
    );
    if (serviceAccount.project_id !== "c7pl-private-75d54") {
      throw new Error("Firebase project ID mismatch.");
    }
    app = initializeApp({ credential: cert(serviceAccount) });
  } else {
    // Firebase Cloud Functions: use its runtime service account
    app = initializeApp({ projectId: "c7pl-private-75d54" });
  }

  return getFirestore(app);
}

module.exports = { createFirestore };
