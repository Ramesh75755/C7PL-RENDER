require("dotenv").config();
const { app, initialize } = require("./server-firestore");
const port = Number(process.env.PORT || 3000);
initialize().then(() => {
  app.listen(port, "127.0.0.1", () => console.log(`C7PL local server: http://localhost:${port}`));
}).catch(error => {
  console.error("C7PL startup failed:", error.message);
  process.exit(1);
});
