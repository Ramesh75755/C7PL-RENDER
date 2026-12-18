C7PL RENDER FREE DEPLOYMENT PACK

This package preserves the original Player and Admin pages and adds Render deployment settings.

RENDER SETTINGS
- Create a Web Service from this GitHub repository, or use the included render.yaml Blueprint.
- Runtime: Node
- Build command: npm install --prefix functions
- Start command: npm start --prefix functions
- Health check path: /api/health
- Plan: Free

REQUIRED SECRET ENVIRONMENT VARIABLES
- JWT_SECRET: long random secret (do not share)
- OWNER_EMAIL: owner login email
- OWNER_PASSWORD: owner login password (prefer a strong unique password)
- FIREBASE_SERVICE_ACCOUNT_JSON: entire contents of the Firebase Admin service-account JSON file.
  Paste it only into Render's Environment dashboard. Never commit it to GitHub or share it in chat.

IMPORTANT
- Keep functions/.env and all service-account JSON files out of Git.
- Firestore document appData/main must already exist.
- Render Free services sleep after 15 minutes idle and take about a minute to wake.
- Local filesystem is ephemeral; C7PL data must remain in Firestore.
- This deployment uses the original API-based Player/Admin pages. Test login and key actions after deploy.
