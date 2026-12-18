
require("dotenv").config();

const express = require("express");
const cors = require("cors");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const path = require("path");
const { loadDatabase, saveDatabase, listCommunityPosts, createCommunityPost, deleteCommunityPost, listGroupMessages, createGroupMessage } = require("./firestore-store");

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.use(cors());
app.use(express.json({ limit: "1mb" }));
// Serve the original C7PL pages locally; keep the same /api routes.
app.use("/admin", express.static(path.join(__dirname, "..", "admin")));
app.use(express.static(path.join(__dirname, "..", "player")));
app.get("/", (req, res) => res.sendFile(path.join(__dirname, "..", "player", "index.html")));
app.get("/admin", (req, res) => res.sendFile(path.join(__dirname, "..", "admin", "index.html")));
app.get("/player", (req, res) => res.sendFile(path.join(__dirname, "public", "player.html")));

const seed = {
  teams: [
    { code: "GL", name: "God Like", captain: "Sutirtha Patra" },
    { code: "KBS", name: "Knight Bullet Squad", captain: "Anupam Pal" },
    { code: "LSK", name: "Lion Super King", captain: "Shatadru Ojha" },
    { code: "WK", name: "King Warrior", captain: "Subham Jana" }
  ],
  players: [],
  matches: [],
  audit: [],
  loginHistory: [],
  groups: [
    { id: "team-GL", name: "GL Team Group", type: "team", teamCode: "GL", passwordHash: "", memberIds: [], open: false },
    { id: "team-KBS", name: "KBS Team Group", type: "team", teamCode: "KBS", passwordHash: "", memberIds: [], open: false },
    { id: "team-LSK", name: "LSK Team Group", type: "team", teamCode: "LSK", passwordHash: "", memberIds: [], open: false },
    { id: "team-WK", name: "WK Team Group", type: "team", teamCode: "WK", passwordHash: "", memberIds: [], open: false },
    { id: "all-captains", name: "All Captains Group", type: "captains", passwordHash: "", memberIds: [], open: false },
    { id: "all-players", name: "All Players + Owner", type: "all", passwordHash: "", memberIds: [], open: true },
    { id: "community", name: "Player Community", type: "community", passwordHash: "", memberIds: [], open: true }
  ]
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
    expiresIn: "30d"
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
  const fours = list.reduce((s, x) => s + Number(x.fours || 0), 0);
  const sixes = list.reduce((s, x) => s + Number(x.sixes || 0), 0);

  return {
    totalRuns: runs,
    totalWickets: wickets,
    totalFours: fours,
    totalSixes: sixes,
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

  for (const m of db.matches.filter(
    x => x.status === "COMPLETED"
  )) {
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
    r.nrr = Number(
      (runRateFor - runRateAgainst).toFixed(3)
    );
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
    jersey: "",
    rank: 0
  };

  db.players.push(player);
  log("PLAYER_SELF_REGISTERED", email, "player");
  await save();

  res.status(201).json({
    ok: true,
    message: "Registration successful! You can sign in now."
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
      player.status = "ACTIVE";
      await save();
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

// GROUP MANAGEMENT — Owner controls group passwords and membership.
function defaultGroups() {
  return seed.groups.map(group => ({ ...group }));
}

function groupMembers(group) {
  const active = db.players.filter(p => p.status === "ACTIVE");
  let automatic = [];
  if (group.type === "team") automatic = active.filter(p => p.teamCode === group.teamCode);
  else if (group.type === "captains") {
    const captainNames = db.teams.map(t => clean(t.captain).toLowerCase());
    automatic = active.filter(p => captainNames.includes(clean(p.name).toLowerCase()));
  } else if (group.type === "all" || group.type === "community") automatic = active;
  const extra = active.filter(p => (group.memberIds || []).includes(p.id));
  return [...new Map([...automatic, ...extra].map(p => [p.id, p])).values()];
}

app.get("/api/groups", auth, ownerOnly, (req, res) => {
  if (!Array.isArray(db.groups)) db.groups = defaultGroups();
  res.json({ groups: db.groups.map(g => ({
    id: g.id, name: g.name, type: g.type, teamCode: g.teamCode || "",
    open: !!g.open, memberIds: g.memberIds || [],
    members: groupMembers(g).map(p => ({ id: p.id, name: p.name, teamCode: p.teamCode }))
  })) });
});

app.put("/api/groups/:id", auth, ownerOnly, asyncRoute(async (req, res) => {
  if (!Array.isArray(db.groups)) db.groups = defaultGroups();
  const group = db.groups.find(g => g.id === req.params.id);
  if (!group) return res.status(404).json({ error: "Group not found." });
  const memberIds = Array.isArray(req.body.memberIds) ? req.body.memberIds.map(String) : (group.memberIds || []);
  const validIds = new Set(db.players.filter(p => p.status === "ACTIVE").map(p => p.id));
  group.memberIds = memberIds.filter(id => validIds.has(id));
  if (group.type === "team" || group.type === "captains" || group.type === "all" || group.type === "community") {
    // Core membership is derived from team/captain/all-player rules; explicit additions are retained for extra access.
  }
  if (typeof req.body.password === "string" && req.body.password.length) {
    if (group.open) return res.status(400).json({ error: "This group does not use a password." });
    if (req.body.password.length < 6) return res.status(400).json({ error: "Group password must be at least 6 characters." });
    group.passwordHash = await bcrypt.hash(req.body.password, 10);
  }
  log("GROUP_UPDATED", group.name);
  await save();
  res.json({ ok: true, message: "Group settings saved." });
}));

// Player-visible read-only league information.
app.get("/api/player/points", auth, playerOnly, (_, res) => {
  res.json({ points: pointsTable() });
});
app.get("/api/player/matches", auth, playerOnly, (_, res) => {
  res.json({ matches: db.matches });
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

// PLAYER PERFORMANCE ENTRY. A player can submit their own match figures.
app.post("/api/player/performance", auth, playerOnly, asyncRoute(async (req, res) => {
  const p = findPlayer(req.user.id);
  if (!p || p.status !== "ACTIVE") return res.status(403).json({ error: "Account unavailable." });
  const n = key => Number(req.body[key] || 0);
  const runs = n("runs"), wickets = n("wickets"), fours = n("fours"), sixes = n("sixes"), ballsFaced = n("ballsFaced");
  const values = { runs, wickets, fours, sixes, ballsFaced };
  if (Object.values(values).some(v => !Number.isInteger(v) || v < 0)) return res.status(400).json({ error: "Stats must be non-negative whole numbers." });
  if (runs > 500 || wickets > 10 || fours > 50 || sixes > 50 || ballsFaced > 500) return res.status(400).json({ error: "One or more values are too high." });
  if (fours * 4 + sixes * 6 > runs) return res.status(400).json({ error: "Runs cannot be less than runs scored from fours and sixes." });
  if (fours + sixes > ballsFaced) return res.status(400).json({ error: "Fours and sixes cannot exceed balls faced." });
  const entry = { id: id(), date: new Date().toISOString(), matchLabel: clean(req.body.matchLabel).slice(0,80) || "Practice / Match", runs, wickets, fours, sixes, ballsFaced };
  p.performances = Array.isArray(p.performances) ? p.performances : [];
  p.performances.push(entry);
  await save();
  res.status(201).json({ message: "Performance added.", entry, stats: playerStats(p) });
}));

// PLAYER SELF PROFILE UPDATE (players may edit only their display name and jersey)
app.patch("/api/player/me", auth, playerOnly, asyncRoute(async (req, res) => {
  const p = findPlayer(req.user.id);
  if (!p || p.status !== "ACTIVE") return res.status(403).json({ error: "Account unavailable." });
  if (req.body.name !== undefined) {
    const name = clean(req.body.name);
    if (name.length < 2 || name.length > 60) return res.status(400).json({ error: "Name must be 2–60 characters." });
    p.name = name;
  }
  if (req.body.jersey !== undefined) {
    const jersey = clean(req.body.jersey);
    if (jersey && !/^\d{1,3}$/.test(jersey)) return res.status(400).json({ error: "Jersey number must be 1–3 digits." });
    p.jersey = jersey;
  }
  await save();
  const { passwordHash, ...safe } = p;
  res.json({ player: safe });
}));

// Public to signed-in players: league-wide player directory and batting/bowling rankings.
app.get("/api/players/leaderboard", auth, asyncRoute(async (req, res) => {
  if (req.user.role === "player") {
    const me = findPlayer(req.user.id);
    if (!me || me.status !== "ACTIVE") return res.status(403).json({ error: "Active player access required." });
  } else if (req.user.role !== "owner") return res.status(403).json({ error: "Access denied." });
  const players = db.players.filter(p => p.status === "ACTIVE").map(p => {
    const stats = playerStats(p);
    return { id:p.id, name:p.name, teamCode:p.teamCode, role:p.role, jersey:p.jersey || "", rank:Number(p.rank || 0), ...stats };
  });
  const byRuns = [...players].sort((a,b)=>b.totalRuns-a.totalRuns || b.strikeRate-a.strikeRate);
  const byWickets = [...players].sort((a,b)=>b.totalWickets-a.totalWickets || b.matches-a.matches);
  players.forEach(p => { p.runsRank = byRuns.findIndex(x => x.id === p.id) + 1; p.wicketsRank = byWickets.findIndex(x => x.id === p.id) + 1; });
  const me = players.find(p => p.id === req.user.id);
  res.json({ players, myRunsRank: me?.runsRank || null, myWicketsRank: me?.wicketsRank || null, totalPlayers: players.length, totalRuns: players.reduce((n,p)=>n+p.totalRuns,0), totalWickets: players.reduce((n,p)=>n+p.totalWickets,0), runsRanking: byRuns, wicketsRanking: byWickets });
}));

// Player group access: team membership is automatic; other protected groups require owner-granted membership + password.
app.get("/api/player/groups", auth, playerOnly, (req,res) => {
  const p=findPlayer(req.user.id);
  if(!p || p.status!=="ACTIVE") return res.status(403).json({error:"Active player access required."});
  if(!Array.isArray(db.groups)) db.groups=defaultGroups();
  const groups=db.groups.map(g=>{
    const isMember=groupMembers(g).some(x=>x.id===p.id);
    return {id:g.id,name:g.name,type:g.type,open:!!g.open,isMember,requiresPassword:!g.open};
  });
  res.json({groups});
});

app.post("/api/player/groups/:id/join", auth, playerOnly, asyncRoute(async(req,res)=>{
  const p=findPlayer(req.user.id);
  if(!p || p.status!=="ACTIVE") return res.status(403).json({error:"Active player access required."});
  if(!Array.isArray(db.groups)) db.groups=defaultGroups();
  const g=db.groups.find(x=>x.id===req.params.id);
  if(!g) return res.status(404).json({error:"Group not found."});
  const automatic=(g.type==="team" && p.teamCode===g.teamCode) || (g.type==="captains" && db.teams.some(t=>t.captain.toLowerCase()===p.name.toLowerCase())) || g.type==="all" || g.type==="community";
  const granted=(g.memberIds||[]).includes(p.id);
  if(!automatic && !granted) return res.status(403).json({error:"Owner has not granted access to this group."});
  if(!g.open && !(await bcrypt.compare(String(req.body.password||""),g.passwordHash||""))) return res.status(401).json({error:"Group password is incorrect."});
  res.json({ok:true,group:{id:g.id,name:g.name}});
}));

// PLAYER GROUP CHAT — Firestore-backed, refreshed every 2 seconds by the client.
function playerCanAccessGroup(player, group) {
  if (!player || !group) return false;
  const automatic = (group.type === "team" && player.teamCode === group.teamCode) ||
    (group.type === "captains" && db.teams.some(t => String(t.captain || "").toLowerCase() === String(player.name || "").toLowerCase())) ||
    group.type === "all" || group.type === "community";
  return automatic || (group.memberIds || []).includes(player.id);
}

app.get("/api/player/groups/:id/messages", auth, playerOnly, asyncRoute(async (req, res) => {
  const player = findPlayer(req.user.id);
  if (!player || player.status !== "ACTIVE") return res.status(403).json({ error: "Active player access required." });
  const group = (db.groups || defaultGroups()).find(g => g.id === req.params.id);
  if (!group || !playerCanAccessGroup(player, group)) return res.status(403).json({ error: "You do not have access to this group." });
  const messages = await listGroupMessages(group.id, 100);
  res.json({ messages });
}));

app.post("/api/player/groups/:id/messages", auth, playerOnly, asyncRoute(async (req, res) => {
  const player = findPlayer(req.user.id);
  if (!player || player.status !== "ACTIVE") return res.status(403).json({ error: "Active player access required." });
  const group = (db.groups || defaultGroups()).find(g => g.id === req.params.id);
  if (!group || !playerCanAccessGroup(player, group)) return res.status(403).json({ error: "You do not have access to this group." });
  const messageText = clean(req.body.message).slice(0, 1000);
  if (!messageText) return res.status(400).json({ error: "Message cannot be empty." });
  const message = { id: id(), groupId: group.id, playerId: player.id, authorName: player.name, teamCode: player.teamCode, message: messageText, createdAt: new Date().toISOString() };
  await createGroupMessage(group.id, message);
  res.status(201).json({ ok: true, message });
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
    jersey: clean(req.body.jersey),
    rank: 0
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

  if (req.body.rank !== undefined) {
    const rank = Number(req.body.rank);
    if (!Number.isInteger(rank) || rank < 0) {
      return res.status(400).json({ error: "Rank must be a non-negative whole number." });
    }
    p.rank = rank;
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

  if (
    teamA === teamB ||
    !db.teams.some(t => t.code === teamA) ||
    !db.teams.some(t => t.code === teamB)
  ) {
    return res.status(400).json({
      error: "Select two different teams."
    });
  }

  const maxOvers = Math.max(
    1,
    Math.min(50, Number(req.body.maxOvers) || 6)
  );

  const m = {
    id: id(),
    date: req.body.date ||
      new Date().toISOString().slice(0, 10),
    teamA,
    teamB,
    maxOvers,
    status: "UPCOMING",
    innings: [],
    result: null,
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

// UPDATE TEAM CAPTAIN
app.patch("/api/teams/:code", auth, ownerOnly,
asyncRoute(async (req, res) => {
  const t = db.teams.find(
    x => x.code === req.params.code
  );
  const captain = clean(req.body.captain);

  if (!t) {
    return res.status(404).json({
      error: "Team not found."
    });
  }

  if (!captain) {
    return res.status(400).json({
      error: "Captain name is required."
    });
  }

  t.captain = captain;
  log("CAPTAIN_UPDATED", `${t.code}: ${captain}`);
  await save();

  res.json({ team: t });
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

// COMMUNITY GROUP: all active players and the owner can view posts.
app.get("/api/community/posts", auth, asyncRoute(async (req, res) => {
  if (req.user.role === "player") {
    const player = findPlayer(req.user.id);
    if (!player || player.status !== "ACTIVE") {
      return res.status(403).json({ error: "Active player access required." });
    }
  } else if (req.user.role !== "owner") {
    return res.status(403).json({ error: "Community access denied." });
  }
  const posts = await listCommunityPosts(60);
  res.json({ posts });
}));

app.post("/api/community/posts", auth, playerOnly, asyncRoute(async (req, res) => {
  const player = findPlayer(req.user.id);
  if (!player || player.status !== "ACTIVE") {
    return res.status(403).json({ error: "Active player access required." });
  }
  const text = clean(req.body.text).slice(0, 1200);
  let link = clean(req.body.link).slice(0, 500);
  const image = typeof req.body.image === "string" ? req.body.image : "";
  if (link && !/^https?:\/\//i.test(link)) {
    return res.status(400).json({ error: "Link must start with http:// or https://" });
  }
  if (image && (!/^data:image\/(png|jpeg|jpg|webp);base64,/i.test(image) || image.length > 700000)) {
    return res.status(400).json({ error: "Image must be JPG, PNG or WebP and under 500 KB after compression." });
  }
  if (!text && !link && !image) {
    return res.status(400).json({ error: "Write a post, add a link, or select an image." });
  }
  const post = {
    id: id(),
    authorId: player.id,
    authorName: player.name,
    teamCode: player.teamCode,
    text,
    link,
    image,
    createdAt: new Date().toISOString()
  };
  await createCommunityPost(post);
  log("COMMUNITY_POST_CREATED", `${player.name} (${player.teamCode})`, "player");
  await save();
  res.status(201).json({ post });
}));

app.delete("/api/community/posts/:id", auth, asyncRoute(async (req, res) => {
  const post = (await listCommunityPosts(100)).find(item => item.id === req.params.id);
  if (!post) return res.status(404).json({ error: "Post not found." });
  if (req.user.role !== "owner" && !(req.user.role === "player" && req.user.id === post.authorId)) {
    return res.status(403).json({ error: "You cannot delete this post." });
  }
  await deleteCommunityPost(req.params.id);
  if (req.user.role === "owner") log("COMMUNITY_POST_DELETED", req.params.id);
  await save();
  res.json({ ok: true });
}));

// API 404 / WEBSITE FALLBACK
app.use((req, res) =>
  req.path.startsWith("/api/")
    ? res.status(404).json({ error: "API not found." })
    : res.sendFile(
        path.join(__dirname, "..", "player", "index.html")
      )
);

// ERROR HANDLER
app.use((err, req, res, next) => {
  console.error("Server error:", err.message);

  if (res.headersSent) return next(err);

  res.status(500).json({
    error: "Server error. Please try again."
  });
});

// Firebase Functions entry: initialize Firestore once, then serve Express.
let initializationPromise;
async function initialize() {
  if (!process.env.JWT_SECRET) throw new Error("JWT_SECRET secret is missing.");
  if (!initializationPromise) {
    initializationPromise = loadDatabase(seed).then(data => { db = data; console.log("C7PL Firestore initialized", { teams: db.teams.length, players: db.players.length, matches: db.matches.length }); }).catch(error => { initializationPromise = null; throw error; });
  }
  return initializationPromise;
}
module.exports = { app, initialize };
