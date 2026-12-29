require("dotenv").config();
const express = require("express");
const cors = require("cors");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const fs = require("fs");
const path = require("path");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const DB = path.join(__dirname, "data", "db.json");
app.use(cors());
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

const seed = {
  teams: [
    { code: "GL", name: "God Like", captain: "Sutirtha Patra" },
    { code: "KBS", name: "Knight Bullet Squad", captain: "Anupam Pal" },
    { code: "LSK", name: "Lion Super King", captain: "Shatadru Ojha" },
    { code: "WK", name: "King Warrior", captain: "Subham Jana" }
  ],
  players: [], matches: [], audit: [], loginHistory: []
};
function load() {
  try {
    if (!fs.existsSync(DB)) {
      fs.mkdirSync(path.dirname(DB), { recursive: true });
      fs.writeFileSync(DB, JSON.stringify(seed, null, 2));
    }
    const d = JSON.parse(fs.readFileSync(DB, "utf8"));
    for (const k of Object.keys(seed)) if (!Array.isArray(d[k])) d[k] = seed[k];
    d.teams = seed.teams.map(t => ({ ...t, ...(d.teams || []).find(x => x.code === t.code) }));
    d.players = d.players.map(p => ({ role: "Batter", performances: [], ...p }));
    return d;
  } catch (e) {
    console.error("Database read error:", e.message);
    return JSON.parse(JSON.stringify(seed));
  }
}
let db = load();
function save() {
  fs.mkdirSync(path.dirname(DB), { recursive: true });
  const tmp = DB + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB);
}
const id = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const clean = v => String(v ?? "").trim();
const emailOf = v => clean(v).toLowerCase();
function log(action, detail, actor = "owner") {
  db.audit.unshift({ id: id(), action, detail, actor, at: new Date().toISOString() });
  db.audit = db.audit.slice(0, 300);
}
function tokenFor(payload) {
  if (!process.env.JWT_SECRET) throw new Error("JWT_SECRET is missing in .env");
  return jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: "12h" });
}
function auth(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const token = header.replace(/^Bearer\s+/i, "");
    req.user = jwt.verify(token, process.env.JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: "Session expired. Sign in again." });
  }
}
function ownerOnly(req, res, next) {
  if (req.user?.role !== "owner") return res.status(403).json({ error: "Owner access required." });
  next();
}
function playerOnly(req, res, next) {
  if (req.user?.role !== "player") return res.status(403).json({ error: "Player access required." });
  next();
}
function findPlayer(userId) {
  return db.players.find(p => p.id === userId);
}
function recordLogin(user, req, success) {
  db.loginHistory.unshift({
    id: id(), userId: user?.id || null, email: user?.email || "",
    role: user?.role || "unknown", success, at: new Date().toISOString(),
    ip: req.ip || ""
  });
  db.loginHistory = db.loginHistory.slice(0, 300);
  save();
}
function pointsTable() {
  const rows = db.teams.map(t => ({
    ...t, played: 0, won: 0, lost: 0, tied: 0, points: 0,
    runsFor: 0, ballsFor: 0, runsAgainst: 0, ballsAgainst: 0, runDiff: 0, nrr: 0
  }));
  const map = Object.fromEntries(rows.map(x => [x.code, x]));
  for (const m of db.matches.filter(x => x.status === "COMPLETED")) {
    const a = map[m.teamA], b = map[m.teamB];
    if (!a || !b) continue;
    a.played++; b.played++;
    if (m.result === "TIE") { a.tied++; b.tied++; a.points++; b.points++; }
    else {
      const winner = map[m.result], loser = winner === a ? b : a;
      if (winner && loser) { winner.won++; winner.points += 2; loser.lost++; }
    }
    const ia = (m.innings || []).find(x => x.teamCode === m.teamA);
    const ib = (m.innings || []).find(x => x.teamCode === m.teamB);
    if (ia && ib) {
      const legalBallsA = ia.wickets >= 10 ? ia.maxOvers * 6 : ia.balls;
      const legalBallsB = ib.wickets >= 10 ? ib.maxOvers * 6 : ib.balls;
      a.runsFor += ia.runs; a.ballsFor += legalBallsA;
      a.runsAgainst += ib.runs; a.ballsAgainst += legalBallsB;
      b.runsFor += ib.runs; b.ballsFor += legalBallsB;
      b.runsAgainst += ia.runs; b.ballsAgainst += legalBallsA;
    }
  }
  for (const r of rows) {
    const runRateFor = r.ballsFor ? r.runsFor * 6 / r.ballsFor : 0;
    const runRateAgainst = r.ballsAgainst ? r.runsAgainst * 6 / r.ballsAgainst : 0;
    r.runDiff = r.runsFor - r.runsAgainst;
    r.nrr = Number((runRateFor - runRateAgainst).toFixed(3));
  }
  return rows.sort((a, b) => b.points - a.points || b.nrr - a.nrr || b.won - a.won);
}

app.get("/api/health", (_, res) => res.json({ ok: true, version: "3.0" }));

app.post("/api/auth/register", async (req, res) => {
  try {
    const name = clean(req.body.name), email = emailOf(req.body.email);
    const password = String(req.body.password || ""), teamCode = clean(req.body.teamCode);
    if (!name || !email || password.length < 8 || !db.teams.some(t => t.code === teamCode))
      return res.status(400).json({ error: "Enter name, valid email, team and a password of at least 8 characters." });
    if (db.players.some(p => p.email === email))
      return res.status(409).json({ error: "An account with this email already exists." });
    const player = {
      id: id(), name, email, teamCode, passwordHash: await bcrypt.hash(password, 10),
      status: "PENDING", role: ["Batter","Bowler","All-rounder"].includes(req.body.role) ? req.body.role : "Batter", performances: [], createdAt: new Date().toISOString(), photo: "", jersey: ""
    };
    db.players.push(player);
    log("PLAYER_SELF_REGISTERED", email, "player");
    save();
    res.status(201).json({ ok: true, message: "Registration submitted. Wait for Owner approval." });
  } catch (e) { res.status(500).json({ error: "Registration failed." }); }
});

app.post("/api/auth/login", async (req, res) => {
  const email = emailOf(req.body.email), password = String(req.body.password || "");
  if (!process.env.JWT_SECRET) return res.status(500).json({ error: "JWT_SECRET is missing in .env" });
  if (email === emailOf(process.env.OWNER_EMAIL) && process.env.OWNER_PASSWORD) {
    let ok = password === process.env.OWNER_PASSWORD;
    if (process.env.OWNER_PASSWORD.startsWith("$2")) ok = await bcrypt.compare(password, process.env.OWNER_PASSWORD);
    if (ok) {
      const user = { role: "owner", email };
      recordLogin(user, req, true);
      log("OWNER_LOGIN", email);
      return res.json({ token: tokenFor(user), user: { role: "owner", email, name: "League Owner" } });
    }
  }
  const player = db.players.find(p => p.email === email);
  if (player && await bcrypt.compare(password, player.passwordHash)) {
    if (player.status === "BLOCKED") { recordLogin({ ...player, role: "player" }, req, false); return res.status(403).json({ error: "Your account is blocked. Contact the Owner." }); }
    if (player.status !== "ACTIVE") { recordLogin({ ...player, role: "player" }, req, false); return res.status(403).json({ error: "Your account is pending Owner approval." }); }
    const user = { role: "player", id: player.id, email: player.email, teamCode: player.teamCode };
    recordLogin(user, req, true);
    return res.json({ token: tokenFor(user), user: { role: "player", id: player.id, name: player.name, email: player.email, teamCode: player.teamCode } });
  }
  recordLogin({ email, role: "unknown" }, req, false);
  res.status(401).json({ error: "Email or password incorrect." });
});

app.get("/api/dashboard", auth, ownerOnly, (_, res) => res.json({
  teams: db.teams, matches: db.matches,
  players: db.players.map(({ passwordHash, ...p }) => p),
  points: pointsTable(), audit: db.audit.slice(0, 30),
  loginHistory: db.loginHistory.slice(0, 100)
}));
app.get("/api/player/me", auth, playerOnly, (req, res) => {
  const p = findPlayer(req.user.id);
  if (!p || p.status !== "ACTIVE") return res.status(403).json({ error: "Account unavailable." });
  const { passwordHash, ...safe } = p;
  res.json({ player: safe, stats: playerStats(p), performances: p.performances || [], matches: db.matches.filter(m => m.teamA === p.teamCode || m.teamB === p.teamCode), points: pointsTable().find(x => x.code === p.teamCode) });
});

app.post("/api/players", auth, ownerOnly, async (req, res) => {
  const name = clean(req.body.name), email = emailOf(req.body.email), password = String(req.body.password || ""), teamCode = clean(req.body.teamCode);
  if (!name || !email || password.length < 8 || !db.teams.some(t => t.code === teamCode))
    return res.status(400).json({ error: "Name, email, team and password (8+ characters) are required." });
  if (db.players.some(p => p.email === email)) return res.status(409).json({ error: "Email already exists." });
  const p = { id: id(), name, email, teamCode, passwordHash: await bcrypt.hash(password, 10), status: "ACTIVE", role: ["Batter","Bowler","All-rounder"].includes(req.body.role) ? req.body.role : "Batter", performances: [], createdAt: new Date().toISOString(), photo: "", jersey: clean(req.body.jersey) };
  db.players.push(p); log("PLAYER_CREATED_BY_OWNER", email); save();
  res.status(201).json({ player: { id: p.id, name, email, teamCode, status: p.status, jersey: p.jersey } });
});
app.patch("/api/players/:id", auth, ownerOnly, (req, res) => {
  const p = findPlayer(req.params.id);
  if (!p) return res.status(404).json({ error: "Player not found." });
  if (req.body.name !== undefined) p.name = clean(req.body.name);
  if (req.body.email !== undefined) {
    const email = emailOf(req.body.email);
    if (db.players.some(x => x.id !== p.id && x.email === email)) return res.status(409).json({ error: "Email already used." });
    p.email = email;
  }
  if (req.body.teamCode !== undefined && db.teams.some(t => t.code === req.body.teamCode)) p.teamCode = req.body.teamCode;
  if (req.body.jersey !== undefined) p.jersey = clean(req.body.jersey);
  if (req.body.role !== undefined && ["Batter","Bowler","All-rounder"].includes(req.body.role)) p.role = req.body.role;
  if (req.body.status && ["PENDING", "ACTIVE", "BLOCKED"].includes(req.body.status)) p.status = req.body.status;
  log("PLAYER_UPDATED", p.email); save();
  const { passwordHash, ...safe } = p; res.json({ player: safe });
});
app.post("/api/players/:id/approve", auth, ownerOnly, (req, res) => {
  const p = findPlayer(req.params.id); if (!p) return res.status(404).json({ error: "Player not found." });
  p.status = "ACTIVE"; log("PLAYER_APPROVED", p.email); save(); res.json({ ok: true });
});
app.post("/api/players/:id/block", auth, ownerOnly, (req, res) => {
  const p = findPlayer(req.params.id); if (!p) return res.status(404).json({ error: "Player not found." });
  p.status = "BLOCKED"; log("PLAYER_BLOCKED", p.email); save(); res.json({ ok: true });
});
app.post("/api/players/:id/unblock", auth, ownerOnly, (req, res) => {
  const p = findPlayer(req.params.id); if (!p) return res.status(404).json({ error: "Player not found." });
  p.status = "ACTIVE"; log("PLAYER_UNBLOCKED", p.email); save(); res.json({ ok: true });
});
app.post("/api/players/:id/reset-password", auth, ownerOnly, async (req, res) => {
  const p = findPlayer(req.params.id), password = String(req.body.password || "");
  if (!p) return res.status(404).json({ error: "Player not found." });
  if (password.length < 8) return res.status(400).json({ error: "Password must be at least 8 characters." });
  p.passwordHash = await bcrypt.hash(password, 10); log("PLAYER_PASSWORD_RESET", p.email); save(); res.json({ ok: true });
});
app.delete("/api/players/:id", auth, ownerOnly, (req, res) => {
  const i = db.players.findIndex(p => p.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: "Player not found." });
  const [p] = db.players.splice(i, 1); log("PLAYER_DELETED", p.email); save(); res.json({ ok: true });
});

app.post("/api/matches", auth, ownerOnly, (req, res) => {
  const { teamA, teamB } = req.body;
  if (teamA === teamB || !db.teams.some(t => t.code === teamA) || !db.teams.some(t => t.code === teamB))
    return res.status(400).json({ error: "Select two different teams." });
  const maxOvers = Math.max(1, Math.min(50, Number(req.body.maxOvers) || 6));
  const m = { id: id(), date: req.body.date || new Date().toISOString().slice(0, 10), teamA, teamB, maxOvers, status: "UPCOMING", innings: [], result: null, activeInnings: 0 };
  db.matches.unshift(m); log("MATCH_CREATED", m.id); save(); res.status(201).json(m);
});
app.post("/api/matches/:id/start", auth, ownerOnly, (req, res) => {
  const m = db.matches.find(x => x.id === req.params.id);
  if (!m) return res.status(404).json({ error: "Match not found." });
  if (!m.innings.length) m.innings = [
    { teamCode: m.teamA, runs: 0, wickets: 0, balls: 0, maxOvers: m.maxOvers, events: [] },
    { teamCode: m.teamB, runs: 0, wickets: 0, balls: 0, maxOvers: m.maxOvers, events: [] }
  ];
  m.status = "LIVE"; m.activeInnings = 0; save(); res.json(m);
});
app.post("/api/matches/:id/innings", auth, ownerOnly, (req, res) => {
  const m = db.matches.find(x => x.id === req.params.id);
  const ix = Number(req.body.inningsIndex);
  if (!m || m.status !== "LIVE" || !m.innings[ix]) return res.status(400).json({ error: "Match or innings unavailable." });
  m.activeInnings = ix; save(); res.json(m);
});
app.post("/api/matches/:id/ball", auth, ownerOnly, (req, res) => {
  const m = db.matches.find(x => x.id === req.params.id);
  if (!m || m.status !== "LIVE") return res.status(400).json({ error: "Match is not live." });
  const ix = Number(req.body.inningsIndex ?? m.activeInnings ?? 0), inn = m.innings[ix];
  if (!inn) return res.status(400).json({ error: "Innings not found." });
  if (inn.wickets >= 10 || inn.balls >= inn.maxOvers * 6) return res.status(400).json({ error: "This innings is finished." });
  const runs = Math.max(0, Math.min(6, Number(req.body.runs) || 0));
  const extra = Math.max(0, Number(req.body.extra) || 0);
  const wicket = !!req.body.wicket, legal = req.body.legal !== false;
  inn.runs += runs + extra; if (wicket) inn.wickets = Math.min(10, inn.wickets + 1);
  if (legal) inn.balls++;
  inn.events.push({ runs, extra, wicket, legal, at: new Date().toISOString() });
  m.activeInnings = ix; save();
  res.json({ match: m, inningsDone: inn.wickets >= 10 || inn.balls >= inn.maxOvers * 6, points: pointsTable() });
});
app.post("/api/matches/:id/complete", auth, ownerOnly, (req, res) => {
  const m = db.matches.find(x => x.id === req.params.id);
  if (!m) return res.status(404).json({ error: "Match not found." });
  const a = m.innings.find(x => x.teamCode === m.teamA), b = m.innings.find(x => x.teamCode === m.teamB);
  if (!a || !b || !a.events.length || !b.events.length) return res.status(400).json({ error: "Score both innings before completing." });
  m.result = a.runs === b.runs ? "TIE" : a.runs > b.runs ? m.teamA : m.teamB;
  m.status = "COMPLETED"; log("MATCH_COMPLETED", m.id); save(); res.json({ match: m, points: pointsTable() });
});
app.delete("/api/matches/:id", auth, ownerOnly, (req, res) => {
  const i = db.matches.findIndex(x => x.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: "Match not found." });
  db.matches.splice(i, 1); log("MATCH_DELETED", req.params.id); save(); res.json({ ok: true });
});
// Team captain management
app.patch("/api/teams/:code", auth, ownerOnly, (req, res) => {
  const t = db.teams.find(x => x.code === req.params.code);
  const captain = clean(req.body.captain);
  if (!t) return res.status(404).json({ error: "Team not found." });
  if (!captain) return res.status(400).json({ error: "Captain name is required." });
  t.captain = captain; log("CAPTAIN_UPDATED", `${t.code}: ${captain}`); save(); res.json({ team: t });
});
// Add or update one player's match performance. One record per player per match.
app.post("/api/players/:id/performance", auth, ownerOnly, (req, res) => {
  const p = findPlayer(req.params.id);
  if (!p) return res.status(404).json({ error: "Player not found." });
  const matchId = clean(req.body.matchId), date = clean(req.body.date);
  const runs = Number(req.body.runs), wickets = Number(req.body.wickets), ballsFaced = Number(req.body.ballsFaced);
  if (!matchId || !date || ![runs,wickets,ballsFaced].every(Number.isInteger) || runs < 0 || wickets < 0 || ballsFaced < 0)
    return res.status(400).json({ error: "Enter match, date, runs, wickets and balls faced using valid non-negative whole numbers." });
  const match = db.matches.find(m => m.id === matchId);
  if (!match) return res.status(404).json({ error: "Match not found." });
  if (match.teamA !== p.teamCode && match.teamB !== p.teamCode) return res.status(400).json({ error: "Player's team did not play this match." });
  p.performances = Array.isArray(p.performances) ? p.performances : [];
  const rec = { matchId, matchLabel: `${match.teamA} vs ${match.teamB}`, date, runs, wickets, ballsFaced, updatedAt: new Date().toISOString() };
  const old = p.performances.findIndex(x => x.matchId === matchId);
  if (old >= 0) p.performances[old] = rec; else p.performances.unshift(rec);
  log("PLAYER_PERFORMANCE_SAVED", `${p.name}: ${matchId}`); save();
  res.json({ performance: rec, stats: playerStats(p) });
});
app.delete("/api/players/:id/performance/:matchId", auth, ownerOnly, (req, res) => {
  const p = findPlayer(req.params.id); if (!p) return res.status(404).json({ error: "Player not found." });
  p.performances = (p.performances || []).filter(x => x.matchId !== req.params.matchId); save(); res.json({ ok: true });
});
function playerStats(p) {
  const list = p.performances || [];
  const runs = list.reduce((s,x)=>s+Number(x.runs||0),0), wickets = list.reduce((s,x)=>s+Number(x.wickets||0),0), balls = list.reduce((s,x)=>s+Number(x.ballsFaced||0),0);
  return { totalRuns:runs, totalWickets:wickets, ballsFaced:balls, strikeRate: balls ? Number((runs*100/balls).toFixed(2)) : 0, matches:list.length };
}
app.get("/api/points", auth, ownerOnly, (_, res) => res.json(pointsTable()));
app.use((req, res) => req.path.startsWith("/api/") ? res.status(404).json({ error: "API not found." }) : res.sendFile(path.join(__dirname, "public", "index.html")));
app.listen(PORT, () => console.log(`C7PL 3.0 running: http://localhost:${PORT}`));
