
require("dotenv").config();

const express = require("express");
const cors = require("cors");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const path = require("path");
const { loadDatabase, saveDatabase } = require("./firestore-store");

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.use(cors());
app.use(express.json({ limit: "1mb" }));
const seed = {
  teams: [
    { code: "GL", name: "God Like", captain: "Sutirtha Patra" },
    { code: "KBS", name: "Knight Bullet Squad", captain: "Anupam Pal" },
    { code: "LSK", name: "Lion Super King", captain: "Shatadru Ojha" },
    { code: "WK", name: "King Warrior", captain: "Subham Jana" }
  ],
  players: [],
  matches: [],
  communityPosts: [],
  audit: [],
  loginHistory: []
};

let db;

const id = () =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

const clean = v => String(v ?? "").trim();
const emailOf = v => clean(v).toLowerCase();

function asyncRoute(fn) {
  return (req, res, next) =>
    Promise.resolve(fn(req, res, next)).catch(next);
}

async function save() {
  await saveDatabase(db);
}

function log(action, detail, actor = "owner") {
  db.audit.unshift({
    id: id(),
    action,
    detail,
    actor,
    at: new Date().toISOString()
  });
  db.audit = db.audit.slice(0, 300);
}

function tokenFor(payload) {
  if (!process.env.JWT_SECRET) {
    throw new Error("JWT_SECRET is missing in .env");
  }
  return jwt.sign(payload, process.env.JWT_SECRET, {
    expiresIn: "12h"
  });
}

function auth(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const token = header.replace(/^Bearer\s+/i, "");
    req.user = jwt.verify(token, process.env.JWT_SECRET);
    next();
  } catch {
    res.status(401).json({
      error: "Session expired. Sign in again."
    });
  }
}

function ownerOnly(req, res, next) {
  if (req.user?.role !== "owner") {
    return res.status(403).json({
      error: "Owner access required."
    });
  }
  next();
}

function playerOnly(req, res, next) {
  if (req.user?.role !== "player") {
    return res.status(403).json({
      error: "Player access required."
    });
  }
  next();
}

function findPlayer(userId) {
  return db.players.find(p => p.id === userId);
}

async function recordLogin(user, req, success) {
  db.loginHistory.unshift({
    id: id(),
    userId: user?.id || null,
    email: user?.email || "",
    role: user?.role || "unknown",
    success,
    at: new Date().toISOString(),
    ip: req.ip || ""
  });

  db.loginHistory = db.loginHistory.slice(0, 300);
  await save();
}

function playerStats(p) {
  const list = p.performances || [];

  const runs = list.reduce(
    (s, x) => s + Number(x.runs || 0), 0
  );
  const wickets = list.reduce(
    (s, x) => s + Number(x.wickets || 0), 0
  );
  const balls = list.reduce(
    (s, x) => s + Number(x.ballsFaced || 0), 0
  );

  return {
    totalRuns: runs,
    totalWickets: wickets,
    ballsFaced: balls,
    strikeRate: balls
      ? Number((runs * 100 / balls).toFixed(2))
      : 0,
    matches: list.length
  };
}

function pointsTable() {
  const rows = db.teams.map(t => ({
    ...t,
    played: 0,
    won: 0,
    lost: 0,
    tied: 0,
    points: 0,
    runsFor: 0,
    ballsFor: 0,
    runsAgainst: 0,
    ballsAgainst: 0,
    runDiff: 0,
    nrr: 0
  }));

  const map = Object.fromEntries(
    rows.map(x => [x.code, x])
  );

  const pointsResetAt = db.pointsResetAt
    ? Date.parse(db.pointsResetAt) : 0;

  for (const m of db.matches.filter(match => {
    if (match.status !== "COMPLETED") return false;
    if (!pointsResetAt) return true;

    const completedTime = Date.parse(
      match.pointsCountedAt || match.completedAt || ""
    );

    return Number.isFinite(completedTime) &&
      completedTime >= pointsResetAt;
  })) {
    const a = map[m.teamA];
    const b = map[m.teamB];

    if (!a || !b) continue;

    a.played++;
    b.played++;

    if (m.result === "TIE") {
      a.tied++;
      b.tied++;
      a.points++;
      b.points++;
    } else {
      const winner = map[m.result];
      const loser = winner === a ? b : a;

      if (winner && loser) {
        winner.won++;
        winner.points += 2;
        loser.lost++;
      }
    }

    const ia = (m.innings || []).find(
      x => x.teamCode === m.teamA
    );
    const ib = (m.innings || []).find(
      x => x.teamCode === m.teamB
    );

    if (ia && ib) {
      const legalBallsA =
        ia.wickets >= 10 ? ia.maxOvers * 6 : ia.balls;
      const legalBallsB =
        ib.wickets >= 10 ? ib.maxOvers * 6 : ib.balls;

      a.runsFor += ia.runs;
      a.ballsFor += legalBallsA;
      a.runsAgainst += ib.runs;
      a.ballsAgainst += legalBallsB;

      b.runsFor += ib.runs;
      b.ballsFor += legalBallsB;
      b.runsAgainst += ia.runs;
      b.ballsAgainst += legalBallsA;
    }
  }

  for (const r of rows) {
    const runRateFor = r.ballsFor
      ? r.runsFor * 6 / r.ballsFor : 0;

    const runRateAgainst = r.ballsAgainst
      ? r.runsAgainst * 6 / r.ballsAgainst : 0;

    r.runDiff = r.runsFor - r.runsAgainst;

    // C7PL Custom NRR: sign follows Run Difference.
    const rawNrr = runRateFor - runRateAgainst;
    const nrrSign = Math.sign(r.runDiff);
    const adjustedNrr = nrrSign === 0
      ? rawNrr
      : nrrSign * Math.abs(rawNrr);

    r.nrr = Number(adjustedNrr.toFixed(3));
  }

  return rows.sort(
    (a, b) =>
      b.points - a.points ||
      b.nrr - a.nrr ||
      b.won - a.won
  );
}

// HEALTH
app.get("/api/health", (_, res) => {
  res.json({ ok: true, version: "3.1-firestore" });
});

// REGISTER
app.post("/api/auth/register", asyncRoute(async (req, res) => {
  const name = clean(req.body.name);
  const email = emailOf(req.body.email);
  const password = String(req.body.password || "");
  const teamCode = clean(req.body.teamCode);

  if (!process.env.JWT_SECRET) {
    return res.status(500).json({
      error: "JWT_SECRET is missing on the server."
    });
  }

  if (
    !name ||
    !email ||
    password.length < 8 ||
    !db.teams.some(t => t.code === teamCode)
  ) {
    return res.status(400).json({
      error: "Enter name, valid email, team and a password of at least 8 characters."
    });
  }

  if (db.players.some(p => p.email === email)) {
    return res.status(409).json({
      error: "An account with this email already exists."
    });
  }

  const player = {
    id: id(),
    name,
    email,
    teamCode,
    passwordHash: await bcrypt.hash(password, 10),
    status: "ACTIVE",
    role: ["Batter", "Bowler", "All-rounder"].includes(req.body.role)
      ? req.body.role : "Batter",
    performances: [],
    createdAt: new Date().toISOString(),
    photo: "",
    jersey: ""
  };

  db.players.push(player);
  log("PLAYER_SELF_REGISTERED", email, "player");

  const user = {
    role: "player",
    id: player.id,
    email: player.email,
    teamCode: player.teamCode
  };

  await recordLogin(user, req, true);

  res.status(201).json({
    ok: true,
    message: "Account created successfully. Welcome to C7PL!",
    token: tokenFor(user),
    user: {
      role: "player",
      id: player.id,
      name: player.name,
      email: player.email,
      teamCode: player.teamCode
    }
  });
}));

// LOGIN
app.post("/api/auth/login", asyncRoute(async (req, res) => {
  const email = emailOf(req.body.email);
  const password = String(req.body.password || "");

  if (!process.env.JWT_SECRET) {
    return res.status(500).json({
      error: "JWT_SECRET is missing in .env"
    });
  }

  if (
    email === emailOf(process.env.OWNER_EMAIL) &&
    process.env.OWNER_PASSWORD
  ) {
    let ok = password === process.env.OWNER_PASSWORD;

    if (process.env.OWNER_PASSWORD.startsWith("$2")) {
      ok = await bcrypt.compare(
        password,
        process.env.OWNER_PASSWORD
      );
    }

    if (ok) {
      const user = { role: "owner", email };

      await recordLogin(user, req, true);
      log("OWNER_LOGIN", email);
      await save();

      return res.json({
        token: tokenFor(user),
        user: {
          role: "owner",
          email,
          name: "League Owner"
        }
      });
    }
  }

  const player = db.players.find(p => p.email === email);

  if (
    player &&
    await bcrypt.compare(password, player.passwordHash)
  ) {
    if (player.status === "BLOCKED") {
      await recordLogin(
        { ...player, role: "player" }, req, false
      );
      return res.status(403).json({
        error: "Your account is blocked. Contact the Owner."
      });
    }

    if (player.status !== "ACTIVE") {
      await recordLogin(
        { ...player, role: "player" }, req, false
      );
      return res.status(403).json({
        error: "Your account is pending Owner approval."
      });
    }

    const user = {
      role: "player",
      id: player.id,
      email: player.email,
      teamCode: player.teamCode
    };

    await recordLogin(user, req, true);

    return res.json({
      token: tokenFor(user),
      user: {
        role: "player",
        id: player.id,
        name: player.name,
        email: player.email,
        teamCode: player.teamCode
      }
    });
  }

  await recordLogin({ email, role: "unknown" }, req, false);

  res.status(401).json({
    error: "Email or password incorrect."
  });
}));

// OWNER DASHBOARD
app.get("/api/dashboard", auth, ownerOnly, (_, res) => {
  res.json({
    teams: db.teams,
    matches: db.matches,
    players: db.players.map(
      ({ passwordHash, ...p }) => p
    ),
    points: pointsTable(),
    audit: db.audit.slice(0, 30),
    loginHistory: db.loginHistory.slice(0, 100)
  });
});

// PLAYER MATCH HISTORY
app.get("/api/player/matches", auth, playerOnly, (req, res) => {
  const matches = [...db.matches].sort((a, b) =>
    String(b.date || b.createdAt || "").localeCompare(
      String(a.date || a.createdAt || "")
    )
  );
  res.json({ matches });
});
// PLAYER PROFILE
app.get("/api/player/me", auth, playerOnly, (req, res) => {
  const p = findPlayer(req.user.id);

  if (!p || p.status !== "ACTIVE") {
    return res.status(403).json({
      error: "Account unavailable."
    });
  }

  const { passwordHash, ...safe } = p;

  res.json({
    player: safe,
    stats: playerStats(p),
    performances: p.performances || [],
    matches: db.matches.filter(
      m => m.teamA === p.teamCode || m.teamB === p.teamCode
    ),
    points: pointsTable().find(
      x => x.code === p.teamCode
    )
  });
});

// PLAYER LEADERBOARD
app.get("/api/players/leaderboard", auth, playerOnly, (req, res) => {
  const players = db.players
    .filter(p => p.status === "ACTIVE")
    .map(p => {
      const performances = Array.isArray(p.performances)
        ? p.performances
        : [];

      const stats = playerStats(p);

      return {
        id: p.id,
        name: p.name,
        teamCode: p.teamCode,
        jersey: p.jersey || "",
        ...stats,
        totalFours: performances.reduce(
          (sum, x) => sum + Number(x.fours || 0), 0
        ),
        totalSixes: performances.reduce(
          (sum, x) => sum + Number(x.sixes || 0), 0
        )
      };
    });

  const runsRanking = [...players].sort(
    (a, b) => b.totalRuns - a.totalRuns
  );

  const wicketsRanking = [...players].sort(
    (a, b) => b.totalWickets - a.totalWickets
  );

  const rankedPlayers = players.map(p => ({
    ...p,
    runsRank: runsRanking.findIndex(x => x.id === p.id) + 1,
    wicketsRank: wicketsRanking.findIndex(x => x.id === p.id) + 1
  }));

  res.json({
    totalPlayers: players.length,
    totalRuns: players.reduce(
      (sum, p) => sum + p.totalRuns, 0
    ),
    totalWickets: players.reduce(
      (sum, p) => sum + p.totalWickets, 0
    ),
    runsRanking: rankedPlayers
      .slice()
      .sort((a, b) => b.totalRuns - a.totalRuns),
    wicketsRanking: rankedPlayers
      .slice()
      .sort((a, b) => b.totalWickets - a.totalWickets),
    players: rankedPlayers
  });
});

// PLAYER POINTS TABLE
app.get("/api/player/points", auth, playerOnly, (req, res) => {
  res.json({
    points: pointsTable()
  });
});


// PLAYER GROUPS AND LIVE CHAT

function canAccessGroup(player, group) {
  if (!player || !group) return false;

  if (group.type === "team") {
    return player.teamCode === group.teamCode;
  }

  if (group.type === "captains") {
    const team = db.teams.find(t => t.code === player.teamCode);
    return !!team &&
      clean(team.captain).toLowerCase() ===
      clean(player.name).toLowerCase();
  }

  return group.type === "all" || group.type === "community";
}

function findPlayerGroup(groupId) {
  return (db.groups || []).find(g => g.id === groupId);
}

app.get("/api/player/groups", auth, playerOnly, (req, res) => {
  const player = findPlayer(req.user.id);

  if (!player || player.status !== "ACTIVE") {
    return res.status(403).json({ error: "Account unavailable." });
  }

  const groups = (db.groups || []).map(group => ({
    id: group.id,
    name: group.name,
    isMember: canAccessGroup(player, group) ||
      (group.memberIds || []).includes(player.id),
    open: group.open !== false
  }));

  res.json({ groups });
});

app.post("/api/player/groups/:id/join", auth, playerOnly,
asyncRoute(async (req, res) => {
  const player = findPlayer(req.user.id);
  const group = findPlayerGroup(req.params.id);

  if (!player || player.status !== "ACTIVE") {
    return res.status(403).json({ error: "Account unavailable." });
  }

  if (!group) {
    return res.status(404).json({ error: "Group not found." });
  }

  if (!canAccessGroup(player, group) &&
      !(group.memberIds || []).includes(player.id)) {
    return res.status(403).json({
      error: "You do not have access to this group."
    });
  }

  if (group.open === false) {
    const password = String(req.body.password || "");

    if (!group.passwordHash || !password ||
        !(await bcrypt.compare(password, group.passwordHash))) {
      return res.status(403).json({
        error: "Incorrect group password."
      });
    }
  }

  group.memberIds = Array.isArray(group.memberIds)
    ? group.memberIds : [];

  group.messages = Array.isArray(group.messages)
    ? group.messages : [];

  if (!group.memberIds.includes(player.id)) {
    group.memberIds.push(player.id);
  }

  await save();

  res.json({
    ok: true,
    group: { id: group.id, name: group.name }
  });
}));

app.get("/api/player/groups/:id/messages", auth, playerOnly,
(req, res) => {
  const player = findPlayer(req.user.id);
  const group = findPlayerGroup(req.params.id);

  if (!player || player.status !== "ACTIVE") {
    return res.status(403).json({ error: "Account unavailable." });
  }

  if (!group) {
    return res.status(404).json({ error: "Group not found." });
  }

  if (!(group.memberIds || []).includes(player.id)) {
    return res.status(403).json({
      error: "Join this group before opening its chat."
    });
  }

  res.json({
    messages: (group.messages || []).slice(-500)
  });
});

app.post("/api/player/groups/:id/messages", auth, playerOnly,
asyncRoute(async (req, res) => {
  const player = findPlayer(req.user.id);
  const group = findPlayerGroup(req.params.id);
  const message = clean(req.body.message);

  if (!player || player.status !== "ACTIVE") {
    return res.status(403).json({ error: "Account unavailable." });
  }

  if (!group) {
    return res.status(404).json({ error: "Group not found." });
  }

  if (!(group.memberIds || []).includes(player.id)) {
    return res.status(403).json({
      error: "Join this group before sending messages."
    });
  }

  if (!message || message.length > 1000) {
    return res.status(400).json({
      error: "Message must contain 1 to 1000 characters."
    });
  }

  group.messages = Array.isArray(group.messages)
    ? group.messages : [];

  const record = {
    id: id(),
    playerId: player.id,
    authorName: player.name,
    message,
    createdAt: new Date().toISOString()
  };

  group.messages.push(record);

  if (group.messages.length > 500) {
    group.messages = group.messages.slice(-500);
  }

  await save();

  res.status(201).json({
    ok: true,
    message: record
  });
}));
// CREATE PLAYER
app.post("/api/players", auth, ownerOnly,
asyncRoute(async (req, res) => {
  const name = clean(req.body.name);
  const email = emailOf(req.body.email);
  const password = String(req.body.password || "");
  const teamCode = clean(req.body.teamCode);

  if (
    !name ||
    !email ||
    password.length < 8 ||
    !db.teams.some(t => t.code === teamCode)
  ) {
    return res.status(400).json({
      error: "Name, email, team and password (8+ characters) are required."
    });
  }

  if (db.players.some(p => p.email === email)) {
    return res.status(409).json({
      error: "Email already exists."
    });
  }

  const p = {
    id: id(),
    name,
    email,
    teamCode,
    passwordHash: await bcrypt.hash(password, 10),
    status: "ACTIVE",
    role: ["Batter", "Bowler", "All-rounder"].includes(req.body.role)
      ? req.body.role : "Batter",
    performances: [],
    createdAt: new Date().toISOString(),
    photo: "",
    jersey: clean(req.body.jersey)
  };

  db.players.push(p);
  log("PLAYER_CREATED_BY_OWNER", email);
  await save();

  res.status(201).json({
    player: {
      id: p.id,
      name,
      email,
      teamCode,
      status: p.status,
      jersey: p.jersey
    }
  });
}));

// UPDATE PLAYER
app.patch("/api/players/:id", auth, ownerOnly,
asyncRoute(async (req, res) => {
  const p = findPlayer(req.params.id);

  if (!p) {
    return res.status(404).json({
      error: "Player not found."
    });
  }

  if (req.body.name !== undefined) {
    p.name = clean(req.body.name);
  }

  if (req.body.email !== undefined) {
    const email = emailOf(req.body.email);

    if (db.players.some(
      x => x.id !== p.id && x.email === email
    )) {
      return res.status(409).json({
        error: "Email already used."
      });
    }

    p.email = email;
  }

  if (
    req.body.teamCode !== undefined &&
    db.teams.some(t => t.code === req.body.teamCode)
  ) {
    p.teamCode = req.body.teamCode;
  }

  if (req.body.jersey !== undefined) {
    p.jersey = clean(req.body.jersey);
  }

  if (
    req.body.role !== undefined &&
    ["Batter", "Bowler", "All-rounder"].includes(req.body.role)
  ) {
    p.role = req.body.role;
  }

  if (
    req.body.status &&
    ["PENDING", "ACTIVE", "BLOCKED"].includes(req.body.status)
  ) {
    p.status = req.body.status;
  }

  log("PLAYER_UPDATED", p.email);
  await save();

  const { passwordHash, ...safe } = p;
  res.json({ player: safe });
}));

// APPROVE PLAYER
app.post("/api/players/:id/approve", auth, ownerOnly,
asyncRoute(async (req, res) => {
  const p = findPlayer(req.params.id);
  if (!p) return res.status(404).json({ error: "Player not found." });

  p.status = "ACTIVE";
  log("PLAYER_APPROVED", p.email);
  await save();

  res.json({ ok: true });
}));

// BLOCK PLAYER
app.post("/api/players/:id/block", auth, ownerOnly,
asyncRoute(async (req, res) => {
  const p = findPlayer(req.params.id);
  if (!p) return res.status(404).json({ error: "Player not found." });

  p.status = "BLOCKED";
  log("PLAYER_BLOCKED", p.email);
  await save();

  res.json({ ok: true });
}));

// UNBLOCK PLAYER
app.post("/api/players/:id/unblock", auth, ownerOnly,
asyncRoute(async (req, res) => {
  const p = findPlayer(req.params.id);
  if (!p) return res.status(404).json({ error: "Player not found." });

  p.status = "ACTIVE";
  log("PLAYER_UNBLOCKED", p.email);
  await save();

  res.json({ ok: true });
}));

// RESET PASSWORD
app.post("/api/players/:id/reset-password", auth, ownerOnly,
asyncRoute(async (req, res) => {
  const p = findPlayer(req.params.id);
  const password = String(req.body.password || "");

  if (!p) return res.status(404).json({ error: "Player not found." });

  if (password.length < 8) {
    return res.status(400).json({
      error: "Password must be at least 8 characters."
    });
  }

  p.passwordHash = await bcrypt.hash(password, 10);
  log("PLAYER_PASSWORD_RESET", p.email);
  await save();

  res.json({ ok: true });
}));

// DELETE PLAYER
app.delete("/api/players/:id", auth, ownerOnly,
asyncRoute(async (req, res) => {
  const i = db.players.findIndex(
    p => p.id === req.params.id
  );

  if (i < 0) {
    return res.status(404).json({
      error: "Player not found."
    });
  }

  const [p] = db.players.splice(i, 1);
  log("PLAYER_DELETED", p.email);
  await save();

  res.json({ ok: true });
}));

// CREATE MATCH
app.post("/api/matches", auth, ownerOnly,
asyncRoute(async (req, res) => {
  const { teamA, teamB } = req.body;
  const winner = req.body.winner || null;

  if (
    teamA === teamB ||
    !db.teams.some(t => t.code === teamA) ||
    !db.teams.some(t => t.code === teamB) ||
    (winner && winner !== teamA && winner !== teamB)
  ) {
    return res.status(400).json({
      error: "Select two different teams."
    });
  }

  const maxOvers = Math.max(
    1,
    Math.min(50, Number(req.body.maxOvers) || 6)
  );

  const sessionNumber = Math.max(
    1,
    Math.min(20, Number(req.body.session) || 1)
  );

  const m = {
    id: id(),
    date: req.body.date ||
      new Date().toISOString().slice(0, 10),
    teamA,
    teamB,
    maxOvers,
    session: sessionNumber,
    sessionLabel: `${sessionNumber}${sessionNumber === 1 ? "st" : sessionNumber === 2 ? "nd" : sessionNumber === 3 ? "rd" : "th"} Session`,
    matchType: req.body.matchType === "TEST" ? "TEST" : "NORMAL",
    stage: ["LEAGUE", "SEMI_FINAL", "FINAL"].includes(req.body.stage) ? req.body.stage : "LEAGUE",
    status: winner ? "COMPLETED" : "UPCOMING",
    innings: [],
    result: winner,
    completedAt: winner ? new Date().toISOString() : null,
    pointsCountedAt: winner ? new Date().toISOString() : null,
    activeInnings: 0
  };

  db.matches.unshift(m);
  log("MATCH_CREATED", m.id);
  await save();

  res.status(201).json(m);
}));

// START MATCH
app.post("/api/matches/:id/start", auth, ownerOnly,
asyncRoute(async (req, res) => {
  const m = db.matches.find(x => x.id === req.params.id);

  if (!m) {
    return res.status(404).json({
      error: "Match not found."
    });
  }

  if (!m.innings.length) {
    m.innings = [
      {
        teamCode: m.teamA,
        runs: 0,
        wickets: 0,
        balls: 0,
        maxOvers: m.maxOvers,
        events: []
      },
      {
        teamCode: m.teamB,
        runs: 0,
        wickets: 0,
        balls: 0,
        maxOvers: m.maxOvers,
        events: []
      }
    ];
  }

  m.status = "LIVE";
  m.activeInnings = 0;

  await save();
  res.json(m);
}));

// CHANGE INNINGS
app.post("/api/matches/:id/innings", auth, ownerOnly,
asyncRoute(async (req, res) => {
  const m = db.matches.find(x => x.id === req.params.id);
  const ix = Number(req.body.inningsIndex);

  if (!m || m.status !== "LIVE" || !m.innings[ix]) {
    return res.status(400).json({
      error: "Match or innings unavailable."
    });
  }

  m.activeInnings = ix;
  await save();

  res.json(m);
}));

// ADD BALL / SCORE
app.post("/api/matches/:id/ball", auth, ownerOnly,
asyncRoute(async (req, res) => {
  const m = db.matches.find(x => x.id === req.params.id);

  if (!m || m.status !== "LIVE") {
    return res.status(400).json({
      error: "Match is not live."
    });
  }

  const ix = Number(
    req.body.inningsIndex ?? m.activeInnings ?? 0
  );
  const inn = m.innings[ix];

  if (!inn) {
    return res.status(400).json({
      error: "Innings not found."
    });
  }

  if (
    inn.wickets >= 10 ||
    inn.balls >= inn.maxOvers * 6
  ) {
    return res.status(400).json({
      error: "This innings is finished."
    });
  }

  const runs = Math.max(
    0, Math.min(6, Number(req.body.runs) || 0)
  );
  const extra = Math.max(
    0, Number(req.body.extra) || 0
  );

  const wicket = !!req.body.wicket;
  const legal = req.body.legal !== false;

  inn.runs += runs + extra;

  if (wicket) {
    inn.wickets = Math.min(10, inn.wickets + 1);
  }

  if (legal) inn.balls++;

  inn.events.push({
    runs,
    extra,
    wicket,
    legal,
    at: new Date().toISOString()
  });

  m.activeInnings = ix;
  await save();

  res.json({
    match: m,
    inningsDone:
      inn.wickets >= 10 ||
      inn.balls >= inn.maxOvers * 6,
    points: pointsTable()
  });
}));

// COMPLETE MATCH
app.post("/api/matches/:id/complete", auth, ownerOnly,
asyncRoute(async (req, res) => {
  const m = db.matches.find(x => x.id === req.params.id);

  if (!m) {
    return res.status(404).json({
      error: "Match not found."
    });
  }

  const a = m.innings.find(
    x => x.teamCode === m.teamA
  );
  const b = m.innings.find(
    x => x.teamCode === m.teamB
  );

  if (!a || !b || !a.events.length || !b.events.length) {
    return res.status(400).json({
      error: "Score both innings before completing."
    });
  }

  m.result = a.runs === b.runs
    ? "TIE"
    : a.runs > b.runs ? m.teamA : m.teamB;

  m.status = "COMPLETED";



  m.completedAt = new Date().toISOString();

  m.pointsCountedAt = m.completedAt;
  log("MATCH_COMPLETED", m.id);
  await save();

  res.json({
    match: m,
    points: pointsTable()
  });
}));

// DELETE MATCH
app.delete("/api/matches/:id", auth, ownerOnly,
asyncRoute(async (req, res) => {
  const i = db.matches.findIndex(
    x => x.id === req.params.id
  );

  if (i < 0) {
    return res.status(404).json({
      error: "Match not found."
    });
  }

  db.matches.splice(i, 1);
  log("MATCH_DELETED", req.params.id);
  await save();

  res.json({ ok: true });
}));

// CREATE TEAM
app.post("/api/teams", auth, ownerOnly,
asyncRoute(async (req, res) => {
  const code = clean(req.body.code).toUpperCase();
  const name = clean(req.body.name);
  const captain = clean(req.body.captain);

  if (!/^[A-Z0-9]{2,6}$/.test(code)) {
    return res.status(400).json({
      error: "Team code must contain 2-6 letters or numbers."
    });
  }

  if (!name || name.length > 40) {
    return res.status(400).json({
      error: "Enter a team name (maximum 40 characters)."
    });
  }

  if (db.teams.some(t => String(t.code).toUpperCase() === code)) {
    return res.status(409).json({
      error: "This team code already exists."
    });
  }

  if (db.teams.some(
    t => clean(t.name).toLowerCase() === name.toLowerCase()
  )) {
    return res.status(409).json({
      error: "This team name already exists."
    });
  }

  const team = { code, name, captain };
  db.teams.push(team);

  log("TEAM_CREATED", `${code}: ${name}`);
  await save();

  res.status(201).json({ team });
}));

// UPDATE TEAM NAME OR CAPTAIN
app.patch("/api/teams/:code", auth, ownerOnly,
asyncRoute(async (req, res) => {
  const code = clean(req.params.code).toUpperCase();

  const team = db.teams.find(
    t => String(t.code).toUpperCase() === code
  );

  if (!team) {
    return res.status(404).json({
      error: "Team not found."
    });
  }

  const body = req.body || {};
  const hasName = Object.prototype.hasOwnProperty.call(body, "name");
  const hasCaptain = Object.prototype.hasOwnProperty.call(body, "captain");

  if (!hasName && !hasCaptain) {
    return res.status(400).json({
      error: "No team information was provided."
    });
  }

  if (hasName) {
    const name = clean(body.name);

    if (!name || name.length > 40) {
      return res.status(400).json({
        error: "Enter a valid team name."
      });
    }

    if (db.teams.some(
      t => t.code !== team.code &&
      clean(t.name).toLowerCase() === name.toLowerCase()
    )) {
      return res.status(409).json({
        error: "This team name is already being used."
      });
    }

    team.name = name;
  }

  if (hasCaptain) {
    const captain = clean(body.captain);

    if (!captain || captain.length > 50) {
      return res.status(400).json({
        error: "Enter a valid captain name."
      });
    }

    team.captain = captain;
  }

  log("TEAM_UPDATED", `${team.code}: ${team.name}`);
  await save();

  res.json({ team });
}));

// SAVE PLAYER PERFORMANCE
app.post("/api/players/:id/performance", auth, ownerOnly,
asyncRoute(async (req, res) => {
  const p = findPlayer(req.params.id);

  if (!p) {
    return res.status(404).json({
      error: "Player not found."
    });
  }

  const matchId = clean(req.body.matchId);
  const date = clean(req.body.date);

  const runs = Number(req.body.runs);
  const wickets = Number(req.body.wickets);
  const ballsFaced = Number(req.body.ballsFaced);

  if (
    !matchId ||
    !date ||
    ![runs, wickets, ballsFaced].every(Number.isInteger) ||
    runs < 0 ||
    wickets < 0 ||
    ballsFaced < 0
  ) {
    return res.status(400).json({
      error: "Enter match, date, runs, wickets and balls faced using valid non-negative whole numbers."
    });
  }

  const match = db.matches.find(
    m => m.id === matchId
  );

  if (!match) {
    return res.status(404).json({
      error: "Match not found."
    });
  }

  if (
    match.teamA !== p.teamCode &&
    match.teamB !== p.teamCode
  ) {
    return res.status(400).json({
      error: "Player's team did not play this match."
    });
  }

  p.performances = Array.isArray(p.performances)
    ? p.performances : [];

  const rec = {
    matchId,
    matchLabel: `${match.teamA} vs ${match.teamB}`,
    date,
    runs,
    wickets,
    ballsFaced,
    updatedAt: new Date().toISOString()
  };

  const old = p.performances.findIndex(
    x => x.matchId === matchId
  );

  if (old >= 0) {
    p.performances[old] = rec;
  } else {
    p.performances.unshift(rec);
  }

  log("PLAYER_PERFORMANCE_SAVED", `${p.name}: ${matchId}`);
  await save();

  res.json({
    performance: rec,
    stats: playerStats(p)
  });
}));

// DELETE PLAYER PERFORMANCE
app.delete(
  "/api/players/:id/performance/:matchId",
  auth,
  ownerOnly,
  asyncRoute(async (req, res) => {
    const p = findPlayer(req.params.id);

    if (!p) {
      return res.status(404).json({
        error: "Player not found."
      });
    }

    p.performances = (p.performances || []).filter(
      x => x.matchId !== req.params.matchId
    );

    await save();
    res.json({ ok: true });
  })
);

// POINTS TABLE
app.get("/api/points", auth, ownerOnly, (_, res) => {
  res.json(pointsTable());
});

app.post("/api/points/reset", auth, ownerOnly, asyncRoute(async (req, res) => {
  if (req.body.confirmation !== "RESET") {
    return res.status(400).json({ error: "Type RESET to confirm." });
  }

  db.pointsResetAt = new Date().toISOString();

  log("POINTS_TABLE_RESET", db.pointsResetAt);
  await save();

  res.json({
    ok: true,
    message: "New Points Table started. Match History, Scores and Results are preserved.",
    points: pointsTable()
  });
}));



// ADMIN GROUP MANAGEMENT

app.get("/api/groups", auth, ownerOnly, (req, res) => {
  const activePlayers = db.players.filter(
    player => player.status === "ACTIVE"
  );

  const groups = (db.groups || []).map(group => {
    const explicitIds = new Set(group.memberIds || []);

    const members = activePlayers.filter(player => {
      const team = db.teams.find(
        t => t.code === player.teamCode
      );

      const automaticMember =
        group.type === "all" ||
        group.type === "community" ||
        (group.type === "team" &&
          player.teamCode === group.teamCode) ||
        (group.type === "captains" &&
          team &&
          clean(team.captain).toLowerCase() ===
          clean(player.name).toLowerCase());

      return automaticMember || explicitIds.has(player.id);
    }).map(player => ({
      id: player.id,
      name: player.name,
      teamCode: player.teamCode
    }));

    const { passwordHash, ...safeGroup } = group;

    return {
      ...safeGroup,
      memberIds: Array.isArray(group.memberIds)
        ? group.memberIds : [],
      members
    };
  });

  res.json({ groups });
});

app.put("/api/groups/:id", auth, ownerOnly,
asyncRoute(async (req, res) => {
  const group = findPlayerGroup(req.params.id);

  if (!group) {
    return res.status(404).json({
      error: "Group not found."
    });
  }

  const activeIds = new Set(
    db.players
      .filter(p => p.status === "ACTIVE")
      .map(p => p.id)
  );

  if (Array.isArray(req.body.memberIds)) {
    group.memberIds = [
      ...new Set(
        req.body.memberIds
          .map(String)
          .filter(playerId => activeIds.has(playerId))
      )
    ];
  }

  if (req.body.password !== undefined) {
    const password = String(req.body.password || "");

    if (password.length > 0) {
      if (password.length < 6) {
        return res.status(400).json({
          error: "Group password must contain at least 6 characters."
        });
      }

      group.passwordHash = await bcrypt.hash(password, 10);
      group.open = false;
    }
  }

  if (req.body.open === true) {
    group.open = true;
    delete group.passwordHash;
  }

  await save();

  const { passwordHash, ...safeGroup } = group;

  res.json({
    ok: true,
    message: "Group updated successfully.",
    group: safeGroup
  });
}));

// COMMUNITY POSTS

app.get("/api/community/posts", auth, (req, res) => {
  const allPosts = (db.communityPosts || [])
    .slice(0, 100)
    .map(post => {
      const author = findPlayer(post.playerId || post.authorId);

      return {
        ...post,
        authorId: post.authorId || post.playerId || "",
        teamCode: post.teamCode || author?.teamCode || ""
      };
    });

  if (req.user?.role === "owner") {
    return res.json({ posts: allPosts });
  }

  if (req.user?.role !== "player") {
    return res.status(403).json({
      error: "Account access required."
    });
  }

  const player = findPlayer(req.user.id);

  if (!player || player.status !== "ACTIVE") {
    return res.status(403).json({
      error: "Account unavailable."
    });
  }

  res.json({ posts: allPosts });
});
app.post("/api/community/posts", auth, playerOnly,
asyncRoute(async (req, res) => {
  const player = findPlayer(req.user.id);

  if (!player || player.status !== "ACTIVE") {
    return res.status(403).json({
      error: "Account unavailable."
    });
  }

  const text = clean(req.body.text);
  const link = clean(req.body.link);
  const image = String(req.body.image || "");

  if (text.length > 1200 || link.length > 2000) {
    return res.status(400).json({
      error: "Post text or link is too long."
    });
  }

  if (!text && !link && !image) {
    return res.status(400).json({
      error: "Write something before publishing."
    });
  }

  if (link) {
    try {
      const parsed = new URL(link);

      if (!["http:", "https:"].includes(parsed.protocol)) {
        throw new Error("Invalid link");
      }
    } catch {
      return res.status(400).json({
        error: "Enter a valid website URL."
      });
    }
  }

  // Images need separate file storage.
  // The current database stores all data in one Firestore document.
  if (image) {
    return res.status(400).json({
      error: "Image uploads are not enabled yet. Publish text or a website link."
    });
  }

  db.communityPosts = Array.isArray(db.communityPosts)
    ? db.communityPosts : [];

  const post = {
    id: id(),
    playerId: player.id,
    authorName: player.name,
    text,
    link,
    image: "",
    createdAt: new Date().toISOString()
  };

  db.communityPosts.unshift(post);
  db.communityPosts = db.communityPosts.slice(0, 200);

  log("COMMUNITY_POST_CREATED", post.id, player.name);

  await save();

  res.status(201).json({
    ok: true,
    post
  });
}));

app.delete("/api/community/posts/:id", auth, ownerOnly,
asyncRoute(async (req, res) => {
  db.communityPosts = Array.isArray(db.communityPosts)
    ? db.communityPosts : [];

  const index = db.communityPosts.findIndex(
    post => post.id === req.params.id
  );

  if (index < 0) {
    return res.status(404).json({
      error: "Community post not found."
    });
  }

  const [deletedPost] = db.communityPosts.splice(index, 1);

  log("COMMUNITY_POST_DELETED", deletedPost.id, "owner");

  await save();

  res.json({
    ok: true,
    message: "Community post deleted successfully."
  });
}));

// API 404
app.use((req, res) => {
  res.status(404).json({ error: "API not found." });
});

// ERROR HANDLER
app.use((err, req, res, next) => {
  console.error("Server error:", err.message);

  if (res.headersSent) return next(err);

  res.status(500).json({
    error: "Server error. Please try again."
  });
});

// Initialize database once per running function instance
let initializationPromise;

async function initialize() {
  if (!initializationPromise) {
    initializationPromise = loadDatabase(seed).then((data) => {
      db = data;
      console.log("Firestore database loaded.");
      console.log("Teams:", db.teams.length);
      console.log("Players:", db.players.length);
      console.log("Matches:", db.matches.length);
    }).catch((error) => {
      initializationPromise = null;
      throw error;
    });
  }

  return initializationPromise;
}

module.exports = { app, initialize };



