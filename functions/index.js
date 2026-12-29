const { onRequest } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const { app, initialize } = require("./server-firestore");

const jwtSecret = defineSecret("JWT_SECRET");

exports.api = onRequest(
  {
    region: "asia-south1",
    secrets: [jwtSecret],
    maxInstances: 3
  },
  async (req, res) => {
    try {
      process.env.JWT_SECRET = jwtSecret.value();
      await initialize();
      return app(req, res);
    } catch (error) {
      console.error("C7PL API initialization error:", error);
      return res.status(500).json({
        error: "Backend initialization failed."
      });
    }
  }
);
