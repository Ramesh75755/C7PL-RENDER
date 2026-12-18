
const { initializeApp, cert, getApps } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const fs = require("fs");

const PROJECT_ID = "c7pl-private-75d54";

function loadServiceAccount() {
  // Option 1: JSON stored in Render Environment Variables
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    let raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON.trim();

    // Handle JSON stored with surrounding quotes
    if (
      (raw.startsWith('"') && raw.endsWith('"')) ||
      (raw.startsWith("'") && raw.endsWith("'"))
    ) {
      raw = raw.slice(1, -1);
    }

    let serviceAccount;

    try {
      serviceAccount = JSON.parse(raw);
    } catch (error) {
      throw new Error(
        "FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON. " +
        "Paste the complete Firebase service-account JSON."
      );
    }

    return serviceAccount;
  }

  // Option 2: JSON file path
  if (process.env.FIREBASE_SERVICE_ACCOUNT_PATH) {
    const filePath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH;

    if (!fs.existsSync(filePath)) {
      throw new Error("Firebase service account file not found.");
    }

    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  }

  return null;
}

function createFirestore() {
  let app;

  const existingApps = getApps();

  if (existingApps.length > 0) {
    app = existingApps[0];
  } else {
    const serviceAccount = loadServiceAccount();

    if (serviceAccount) {
      if (serviceAccount.project_id !== PROJECT_ID) {
        throw new Error("Firebase project ID mismatch.");
      }

      if (
        !serviceAccount.client_email ||
        !serviceAccount.private_key
      ) {
        throw new Error(
          "Firebase service account is missing required credentials."
        );
      }

      app = initializeApp({
        credential: cert(serviceAccount),
        projectId: PROJECT_ID
      });
    } else {
      // For Google-managed Firebase runtime environments
      app = initializeApp({
        projectId: PROJECT_ID
      });
    }
  }

  return getFirestore(app);
}

module.exports = { createFirestore };
