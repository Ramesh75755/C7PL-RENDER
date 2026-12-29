const { createFirestore } = require("./firestore");

const firestore = createFirestore();
const document = firestore.doc("appData/main");

let writeQueue = Promise.resolve();

async function loadDatabase(seed) {
  const snapshot = await document.get();

  if (!snapshot.exists) {
    throw new Error("Firestore document appData/main was not found.");
  }

  const data = snapshot.data();

  for (const key of Object.keys(seed)) {
    if (!Array.isArray(data[key])) data[key] = seed[key];
  }

  data.teams = seed.teams.map(team => ({
    ...team,
    ...(data.teams || []).find(item => item.code === team.code)
  }));

  data.players = data.players.map(player => ({
    role: "Batter",
    performances: [],
    ...player
  }));

  return data;
}

function saveDatabase(db) {
  const snapshot = JSON.parse(JSON.stringify(db));

  writeQueue = writeQueue.then(() =>
    document.set({
      ...snapshot,
      updatedAt: new Date().toISOString(),
      migrationVersion: 1
    })
  );

  return writeQueue;
}

module.exports = { loadDatabase, saveDatabase };
