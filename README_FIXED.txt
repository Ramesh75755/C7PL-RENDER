C7PL ORIGINAL PLAYER + ADMIN — LOCAL API PATCH

This keeps the original player/index.html and admin/index.html.
The original pages call /api/...; local Express API is now served by functions/local-server.js.

REQUIRED BEFORE START:
1. Install Node.js 22 and Firebase CLI.
2. Place a Firebase Admin service-account JSON file outside this project.
3. Copy functions/.env.example to functions/.env and fill in:
   - JWT_SECRET (a long random value)
   - OWNER_EMAIL and OWNER_PASSWORD
   - FIREBASE_SERVICE_ACCOUNT_PATH (full path to the private JSON file)
4. Do not share the JSON file or .env with anyone.
5. Firestore must already contain appData/main and the expected collections.

START:
Run START_LOCAL.ps1 from PowerShell.
Open http://localhost:3000 (original Player Hub)
Open http://localhost:3000/admin (original Admin Panel)
Health test: http://localhost:3000/api/health

IMPORTANT:
This is a local API connection patch, not a Firebase Hosting deployment.
The original Cloud Functions API requires Firebase Blaze to deploy. Firebase official docs:
https://firebase.google.com/docs/functions/faq-and-troubleshooting
If staying on Spark, this local API can run on your PC, but it will not be a public always-on backend for the web.app URL.
