C7PL TWO-SITE DEPLOYMENT
Admin: https://c7pl-admin-75d54.web.app
Player: https://c7pl-player-75d54.web.app

One shared Firebase Functions API serves both separate Hosting sites.
Before deploying, ensure Firestore appData/main exists and contains your league data.

1. Set secret once: firebase functions:secrets:set JWT_SECRET --project c7pl-private-75d54
   Enter a long random secret when prompted. Never share it.
2. npm --prefix functions install
3. firebase deploy --only functions:api,hosting:admin,hosting:player --project c7pl-private-75d54

No service-account JSON or .env file is included.
