import "dotenv/config";
import express from "express";
import compression from "compression";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { createServer } from "http";
import { Server } from "socket.io";
import { WebSocketServer } from "ws";
import {
  OUTCOMES, bucketForRuns, pointsForPrediction, isBlockedText,
  formatCommentary, formatOvers,
} from "./domain.js";

const {
  MONGO_URI, JWT_SECRET, ADMIN_USERNAME = "admin", ADMIN_PASSWORD,
  SCORE_API: SCORE_API_RAW = "http://localhost:8000", PORT = 5000,
  FRONTEND_ORIGIN = "", NODE_ENV = "development",
  GROQ_API_KEY, GROQ_MODEL = "llama-3.3-70b-versatile", REDIS_URL,
  VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT = "mailto:admin@krikbuzz.local",
} = process.env;
const SCORE_API = /^https?:\/\//i.test(SCORE_API_RAW) ? SCORE_API_RAW.replace(/\/+$/, "") : `http://${SCORE_API_RAW.replace(/\/+$/, "")}`;
if (!MONGO_URI || !JWT_SECRET) throw new Error("Set MONGO_URI and JWT_SECRET in server/.env or Render Environment.");

const userSchema = new mongoose.Schema({
  username: { type: String, unique: true, lowercase: true, trim: true },
  email: { type: String, unique: true, sparse: true, lowercase: true, trim: true },
  name: { type: String, trim: true },
  avatar: { type: String, default: "" },
  hash: { type: String, required: true },
  role: { type: String, enum: ["fan", "admin"], default: "fan" },
}, { timestamps: true });
const deliverySchema = new mongoose.Schema({
  matchId: { type: String, index: true }, seq: Number, innings: Number, over: Number,
  ball: Number, label: String, runs: Number, batterRuns: Number, wickets: Number,
  legal: Boolean, extra: String, wicket: Boolean, batter: String, bowler: String,
  commentary: String, commentarySource: String,
}, { timestamps: true });
deliverySchema.index({ matchId: 1, seq: 1 }, { unique: true });
const predictionSchema = new mongoose.Schema({
  matchId: String, userId: mongoose.Schema.Types.ObjectId, username: String,
  innings: Number, over: Number, bucket: { type: String, enum: ["0-5", "6-10", "11+"] },
  actualRuns: Number, points: { type: Number, default: 0 }, settled: { type: Boolean, default: false },
}, { timestamps: true });
predictionSchema.index({ matchId: 1, userId: 1, innings: 1, over: 1 }, { unique: true });
const pushSchema = new mongoose.Schema({ userId: mongoose.Schema.Types.ObjectId, subscription: mongoose.Schema.Types.Mixed }, { timestamps: true });
const chatSchema = new mongoose.Schema({
  matchId: { type: String, index: true }, userId: mongoose.Schema.Types.ObjectId,
  username: String, text: String,
  replyTo: { username: String, text: String },
}, { timestamps: true });

const User = mongoose.models.User || mongoose.model("User", userSchema, "users");
const Delivery = mongoose.models.Delivery || mongoose.model("Delivery", deliverySchema);
const Prediction = mongoose.models.Prediction || mongoose.model("Prediction", predictionSchema);
const ChatMessage = mongoose.models.Message || mongoose.model("Message", chatSchema, "messages");
const PushSubscription = mongoose.models.PushSubscription || mongoose.model("PushSubscription", pushSchema);

const app = express();
app.set("trust proxy", 1);
app.use(compression());
app.use(express.json({ limit: "6mb" }));

// CORS is an allow-list: same-origin Render hosting plus explicitly configured Vercel/local origins.
const allowedOrigins = new Set([
  "http://localhost:5000", "http://127.0.0.1:5000",
  "http://localhost:5173", "http://127.0.0.1:5173",
  String(process.env.RENDER_EXTERNAL_URL || "").replace(/\/+$/, ""),
  ...FRONTEND_ORIGIN.split(",").map((value) => value.trim().replace(/\/+$/, "")).filter(Boolean),
].filter(Boolean));
const originAllowed = (origin) => !origin || allowedOrigins.has(origin);
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && !originAllowed(origin)) return res.status(403).json({ error: "This website origin is not allowed." });
  if (origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
  }
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(self), microphone=(self), geolocation=()");
  res.setHeader("Content-Security-Policy", "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data: blob: https:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; script-src 'self'; connect-src 'self' https: wss:; media-src 'self' blob:");
  if (NODE_ENV === "production") res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

// Basic per-IP request throttles for public APIs and authentication endpoints.
const requestWindows = new Map();
function requestRateLimit({ windowMs, max, name }) {
  return (req, res, next) => {
    const key = `${name}:${req.ip || req.socket.remoteAddress || "unknown"}`;
    const now = Date.now();
    const current = requestWindows.get(key) || { startedAt: now, count: 0 };
    if (now - current.startedAt >= windowMs) { current.startedAt = now; current.count = 0; }
    current.count += 1;
    requestWindows.set(key, current);
    if (requestWindows.size > 12000) {
      for (const [entry, state] of requestWindows) if (now - state.startedAt > windowMs * 2) requestWindows.delete(entry);
    }
    if (current.count > max) {
      res.setHeader("Retry-After", String(Math.ceil((windowMs - (now - current.startedAt)) / 1000)));
      return res.status(429).json({ error: "Too many requests. Please try again shortly." });
    }
    next();
  };
}
app.use("/api", requestRateLimit({ windowMs: 60_000, max: 240, name: "api" }));
app.use("/api/auth", requestRateLimit({ windowMs: 15 * 60_000, max: 20, name: "auth" }));

const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: { origin: (origin, callback) => callback(null, originAllowed(origin)), credentials: true, methods: ["GET", "POST"] },
});
const wss = new WebSocketServer({ noServer: true });
const wsClients = new Map();
const cache = new Map();
const rateWindows = new Map();

function publicUser(user) {
  return { id: String(user._id), username: user.username, name: user.name || user.username, email: user.email || "", role: user.role, avatar: user.avatar || "" };
}
function createToken(user) {
  return jwt.sign({ sub: String(user._id), username: user.username, role: user.role }, JWT_SECRET, { expiresIn: "7d" });
}
async function auth(req, res, next) {
  const token = req.headers.authorization?.replace(/^Bearer\s+/i, "");
  if (!token) return res.status(401).json({ error: "Sign in to continue." });
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    // Older Krikbuzz builds signed username/role only. Resolve that token to the
    // existing MongoDB user so the upgraded chat and prediction APIs still work.
    if (!decoded.sub && decoded.username) {
      const legacyUser = await User.findOne({ username: String(decoded.username).toLowerCase() }).select("_id username role").lean();
      if (!legacyUser) return res.status(401).json({ error: "This account session has expired. Please sign in again." });
      decoded.sub = String(legacyUser._id);
      decoded.username = legacyUser.username;
      decoded.role = legacyUser.role;
    }
    req.user = decoded;
    next();
  } catch { return res.status(401).json({ error: "Your session expired. Please sign in again." }); }
}
function adminOnly(req, res, next) {
  if (req.user?.role !== "admin") return res.status(403).json({ error: "Admin access required." });
  next();
}

async function groq(prompt, maxTokens = 100) {
  if (!GROQ_API_KEY) return null;
  const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST", headers: { Authorization: `Bearer ${GROQ_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: GROQ_MODEL, temperature: 0.2, max_tokens: maxTokens, messages: [
      { role: "system", content: "Use only the supplied cricket data. Never invent players, scores, events or statistics. If the data does not answer the question, say so." },
      { role: "user", content: prompt },
    ] }), signal: AbortSignal.timeout(4500),
  });
  if (!response.ok) throw new Error(`AI provider returned ${response.status}`);
  const data = await response.json();
  return data.choices?.[0]?.message?.content?.trim() || null;
}

async function aiModeration(text) {
  if (isBlockedText(text)) return true;
  if (!GROQ_API_KEY) return false;
  try {
    const result = await groq(`Classify this fan chat message. Return only BLOCK or ALLOW. BLOCK targeted abuse, threats, hate or harassment. Message: ${JSON.stringify(text)}`, 8);
    return /^block\b/i.test(result || "");
  } catch { return false; }
}
function allowChat(userId) {
  const now = Date.now();
  const key = String(userId);
  const recent = (rateWindows.get(key) || []).filter((t) => now - t < 10_000);
  if (recent.length >= 5) return false;
  recent.push(now); rateWindows.set(key, recent); return true;
}
function sendWs(matchId, message) {
  const clients = wsClients.get(matchId);
  if (!clients) return;
  const data = JSON.stringify(message);
  for (const client of clients) {
    if (client.readyState !== 1) continue;
    if (client.replaying) client.pendingLive.push(message);
    else client.send(data);
  }
}

let demoState = {
  matchId: "demo", title: "Krikbuzz Demo Match", innings: 1, seq: 0, runs: 0,
  wickets: 0, legalBalls: 0, target: null, partnership: 0, currentRunRate: "0.00",
  battingTeam: "India", bowlingTeam: "Australia", status: "Live demo - ball simulator",
  recentBalls: [], batters: {},
};
async function restoreDemoState() {
  const balls = await Delivery.find({ matchId: "demo", innings: 1 }).sort({ seq: 1 }).lean();
  demoState.seq = balls.at(-1)?.seq || 0;
  demoState.runs = 0; demoState.wickets = 0; demoState.legalBalls = 0;
  demoState.partnership = 0; demoState.recentBalls = []; demoState.batters = {};
  for (const b of balls) {
    demoState.runs += b.runs || 0;
    demoState.wickets += b.wicket ? 1 : 0;
    if (b.legal) demoState.legalBalls += 1;
    demoState.partnership = b.wicket ? 0 : demoState.partnership + (b.runs || 0);
    demoState.batters[b.batter] = (demoState.batters[b.batter] || 0) + (b.batterRuns || 0);
    demoState.recentBalls.push(b.label);
  }
  demoState.recentBalls = demoState.recentBalls.slice(-12);
  demoState.currentRunRate = demoState.legalBalls ? (demoState.runs / (demoState.legalBalls / 6)).toFixed(2) : "0.00";
}
function statePayload() {
  return { ...demoState, overs: formatOvers(demoState.legalBalls), batters: Object.entries(demoState.batters).map(([name, runs]) => ({ name, runs })).sort((a, b) => b.runs - a.runs) };
}
async function settleOver(over) {
  const deliveries = await Delivery.find({ matchId: "demo", innings: 1, over }).lean();
  const actualRuns = deliveries.reduce((sum, b) => sum + (b.runs || 0), 0);
  const actual = bucketForRuns(actualRuns);
  const pending = await Prediction.find({ matchId: "demo", innings: 1, over, settled: false });
  for (const prediction of pending) {
    prediction.actualRuns = actualRuns;
    prediction.points = pointsForPrediction(prediction.bucket, actual);
    prediction.settled = true;
    await prediction.save();
  }
  io.to("match:demo").emit("leaderboard:updated", await leaderboard("demo"));
}
async function notifyWicket(ball) {
  if (!webPush || !ball.wicket) return;
  const subscriptions = await PushSubscription.find().lean();
  await Promise.all(subscriptions.map(async (entry) => {
    try { await webPush.sendNotification(entry.subscription, JSON.stringify({ title: "Wicket on Krikbuzz!", body: `${ball.batter} is out in the demo match.`, url: "/" })); }
    catch (error) { if (error.statusCode === 404 || error.statusCode === 410) await PushSubscription.deleteOne({ _id: entry._id }); }
  }));
}

async function makeBall() {
  const pick = OUTCOMES[Math.floor(Math.random() * OUTCOMES.length)];
  const preLegal = demoState.legalBalls;
  const over = Math.floor(preLegal / 6) + 1;
  const ball = (preLegal % 6) + 1;
  const batter = (ball % 2 === 0) ? "Virat Kohli" : "Rohit Sharma";
  const bowler = "Mitchell Starc";
  const payload = {
    type: "ball", matchId: "demo", seq: demoState.seq + 1, innings: 1, over, ball,
    label: pick.label, runs: pick.totalRuns, batterRuns: pick.batterRuns,
    wickets: pick.wicket ? 1 : 0, legal: pick.legal, extra: pick.extra || "",
    wicket: Boolean(pick.wicket), batter, bowler, commentary: "", commentarySource: "pending",
  };
  demoState.seq = payload.seq;
  demoState.runs += payload.runs;
  if (payload.wicket) demoState.wickets += 1;
  if (payload.legal) demoState.legalBalls += 1;
  demoState.partnership = payload.wicket ? 0 : demoState.partnership + payload.runs;
  demoState.batters[batter] = (demoState.batters[batter] || 0) + payload.batterRuns;
  demoState.recentBalls.push(payload.label);
  demoState.recentBalls = demoState.recentBalls.slice(-12);
  demoState.currentRunRate = demoState.legalBalls ? (demoState.runs / (demoState.legalBalls / 6)).toFixed(2) : "0.00";
  payload.commentary = formatCommentary(payload);
  payload.commentarySource = "rule-based fallback";
  await Delivery.create({ ...payload });
  sendWs("demo", payload);
  io.to("match:demo").emit("ball", payload);
  io.to("match:demo").emit("score:update", statePayload());
  if (payload.wicket) notifyWicket(payload).catch(() => {});

  // LLM commentary runs after the ball is persisted and broadcast, never delaying the live feed.
  if (GROQ_API_KEY) {
    groq(`Write one short cricket commentary line for this delivery. Data: ${JSON.stringify(payload)}. Do not add facts not in the data.`, 45)
      .then(async (commentary) => {
        if (!commentary) return;
        await Delivery.updateOne({ matchId: "demo", seq: payload.seq }, { commentary, commentarySource: "Groq" });
        const update = { type: "commentary", matchId: "demo", seq: payload.seq, commentary, commentarySource: "Groq" };
        sendWs("demo", update); io.to("match:demo").emit("commentary", update);
      }).catch(() => {});
  }
  if (payload.legal && demoState.legalBalls > 0 && demoState.legalBalls % 6 === 0) await settleOver(over);
}

// Protected CRM-style administrator overview. All metrics are derived from stored records.
app.get("/api/admin/overview", auth, adminOnly, async (_req, res) => {
  try {
    const displayText = (value, fallback = "—") => {
      if (value == null || value === "") return fallback;
      if (typeof value === "string" || typeof value === "number") return String(value);
      if (Array.isArray(value)) return value.map((item) => displayText(item, "")).filter(Boolean).join(" · ") || fallback;
      if (typeof value === "object") {
        const preferred = value.ground ?? value.name ?? value.city ?? value.label ?? value.title ?? value.shortName ?? value.short_name;
        return preferred == null ? fallback : displayText(preferred, fallback);
      }
      return fallback;
    };
    const now = new Date();
    const today = new Date(now); today.setHours(0, 0, 0, 0);
    const sevenDaysAgo = new Date(today); sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);
    const dayKeys = Array.from({ length: 7 }, (_, index) => {
      const date = new Date(sevenDaysAgo); date.setDate(date.getDate() + index);
      return date.toISOString().slice(0, 10);
    });
    const [
      totalUsers, fanUsers, adminUsers, totalMessages, todayMessages,
      totalPredictions, settledPredictions, totalDeliveries,
      recentUsers, recentMessages, recentPredictions,
      signupActivity, chatActivity, scraperPayload, upcomingScraperPayload,
    ] = await Promise.all([
      User.countDocuments(),
      User.countDocuments({ role: "fan" }),
      User.countDocuments({ role: "admin" }),
      ChatMessage.countDocuments(),
      ChatMessage.countDocuments({ createdAt: { $gte: today } }),
      Prediction.countDocuments(),
      Prediction.countDocuments({ settled: true }),
      Delivery.countDocuments(),
      User.find().select("username name email role avatar createdAt").sort({ createdAt: -1 }).limit(8).lean(),
      ChatMessage.find().select("username text matchId createdAt").sort({ createdAt: -1 }).limit(8).lean(),
      Prediction.find().select("username bucket points settled matchId innings over createdAt").sort({ createdAt: -1 }).limit(8).lean(),
      User.aggregate([
        { $match: { createdAt: { $gte: sevenDaysAgo } } },
        { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } },
      ]),
      ChatMessage.aggregate([
        { $match: { createdAt: { $gte: sevenDaysAgo } } },
        { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } },
      ]),
      fetch(`${SCORE_API}/matches/live`, { signal: AbortSignal.timeout(5000) })
        .then(async (response) => response.ok ? response.json() : null)
        .catch(() => null),
      fetch(`${SCORE_API}/matches/upcoming`, { signal: AbortSignal.timeout(5000) })
        .then(async (response) => response.ok ? response.json() : null)
        .catch(() => null),
    ]);

    const signupMap = new Map(signupActivity.map((row) => [row._id, row.count]));
    const chatMap = new Map(chatActivity.map((row) => [row._id, row.count]));
    const activity = dayKeys.map((key) => ({
      date: key,
      label: new Date(`${key}T00:00:00`).toLocaleDateString("en-IN", { weekday: "short" }),
      signups: signupMap.get(key) || 0,
      messages: chatMap.get(key) || 0,
    }));

    const readGroups = (payload) => Array.isArray(payload)
      ? payload
      : (payload?.groups || payload?.data?.groups || payload?.typeMatches || []);
    const matchRows = [];
    let liveMatchCount = 0;
    let recentMatchCount = 0;
    const collectFeed = (payload, feedType) => {
      for (const group of readGroups(payload)) {
        const seriesRows = group?.series || group?.seriesMatches || [];
        const seriesEntries = Array.isArray(seriesRows) && seriesRows.length
          ? seriesRows.map((row) => ({ series: row?.seriesAdWrapper || row, fallbackName: row?.seriesAdWrapper?.name || row?.seriesName }))
          : [{ series: group, fallbackName: group?.name || group?.seriesName }];
        for (const entry of seriesEntries) {
          const series = entry.series || {};
          for (const raw of series.matches || []) {
            const match = raw?.matchInfo ? { ...raw.matchInfo, ...raw.matchScore } : raw;
            const id = String(match?.matchId ?? match?.id ?? "");
            if (!id) continue;
            const statusText = `${match?.status_category || match?.statusCategory || ""} ${match?.state || ""} ${match?.status || ""}`.trim();
            const isLive = /live|in progress|progress|innings break|stumps|day [1-5]/i.test(statusText) && !/complete|won by|drawn|result|abandoned/i.test(statusText);
            if (feedType === "live" && isLive) liveMatchCount += 1;
            else if (feedType === "live") recentMatchCount += 1;
            const team1 = match?.team1 || {};
            const team2 = match?.team2 || {};
            const inningsScore = (team) => team?.innings?.at?.(-1) || team?.score || null;
            const t1 = inningsScore(team1);
            const t2 = inningsScore(team2);
            const scoreFrom = (score) => score && (score.runs != null ? `${score.runs}/${score.wickets ?? 0}${score.overs != null ? ` (${score.overs})` : ""}` : "");
            const rawTeam1Score = match?.team1Score?.inngs1;
            const rawTeam2Score = match?.team2Score?.inngs1;
            const team1Score = scoreFrom(t1) || (rawTeam1Score?.runs != null ? `${rawTeam1Score.runs}/${rawTeam1Score.wickets ?? 0}` : "");
            const team2Score = scoreFrom(t2) || (rawTeam2Score?.runs != null ? `${rawTeam2Score.runs}/${rawTeam2Score.wickets ?? 0}` : "");
            const venueSource = match?.venueInfo?.ground
              ?? match?.venueInfo?.name
              ?? match?.venueInfo?.city
              ?? match?.venue
              ?? match?.venueInfo;
            matchRows.push({
              id,
              feedType,
              description: displayText(match?.description || match?.matchDesc, `${displayText(match?.matchFormat, "Cricket")} match`),
              seriesName: displayText(entry.fallbackName || match?.seriesName || match?.series?.name, "Cricket"),
              team1: { name: displayText(team1?.name || match?.team1Name || team1?.shortName, "Team 1") },
              team2: { name: displayText(team2?.name || match?.team2Name || team2?.shortName, "Team 2") },
              score: [team1Score, team2Score].filter(Boolean).join(" · "),
              format: displayText(match?.matchFormat || match?.format || match?.matchType, "—"),
              status: displayText(match?.status || match?.state || (feedType === "upcoming" ? "Upcoming" : match?.status_category || "Listed"), "Listed"),
              statusTone: isLive ? "live" : /complete|won by|drawn|result/i.test(statusText) ? "result" : "upcoming",
              venue: displayText(venueSource, "Venue unavailable"),
              startTime: match?.startDate || match?.start_time || match?.startTime || null,
            });
          }
        }
      }
    };
    collectFeed(scraperPayload, "live");
    collectFeed(upcomingScraperPayload, "upcoming");
    const matchMap = new Map();
    for (const row of matchRows) {
      const previous = matchMap.get(row.id);
      if (!previous || row.feedType === "live") matchMap.set(row.id, row);
    }
    const uniqueMatchRows = [...matchMap.values()].slice(0, 100);

    res.json({
      generatedAt: now.toISOString(),
      stats: {
        totalUsers, fanUsers, adminUsers, totalMessages, todayMessages,
        totalPredictions, settledPredictions, pendingPredictions: Math.max(0, totalPredictions - settledPredictions),
        totalDeliveries, liveMatchCount, recentMatchCount,
      },
      activity,
      userDistribution: [
        { label: "Fans", value: fanUsers },
        { label: "Admins", value: adminUsers },
      ],
      predictionDistribution: [
        { label: "Settled", value: settledPredictions },
        { label: "Pending", value: Math.max(0, totalPredictions - settledPredictions) },
      ],
      recentUsers,
      recentMessages,
      recentPredictions,
      matches: uniqueMatchRows,
      scraperConnected: scraperPayload !== null || upcomingScraperPayload !== null,
    });
  } catch (error) {
    console.error("Admin overview failed:", error.message);
    res.status(500).json({ error: "Could not load administrator overview." });
  }
});

// API contract and health.
app.get("/api/health", (_req, res) => res.json({ status: "ok" }));
app.post("/api/auth/signup", async (req, res) => {
  try {
    const name = String(req.body.name || "").trim().slice(0, 60);
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");
    if (!name || !/^\S+@\S+\.\S+$/.test(email) || password.length < 8)
      return res.status(400).json({ error: "Enter your name, a valid email and a password of at least 8 characters." });
    if (await User.findOne({ email })) return res.status(409).json({ error: "An account with that email already exists." });
    const base = (email.split("@")[0].replace(/[^a-z0-9_]/g, "").slice(0, 16) || "fan");
    let username = base;
    while (await User.findOne({ username })) username = `${base}${Math.floor(1000 + Math.random() * 9000)}`;
    const user = await User.create({ name, email, username, hash: await bcrypt.hash(password, 12), role: "fan" });
    res.status(201).json({ token: createToken(user), user: publicUser(user) });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ error: "That account already exists." });
    res.status(500).json({ error: "Could not create your account." });
  }
});
app.post("/api/auth/login", async (req, res) => {
  try {
    const identifier = String(req.body.email || req.body.username || "").trim().toLowerCase();
    const password = String(req.body.password || "");
    const user = await User.findOne({ $or: [{ email: identifier }, { username: identifier }] });
    if (!user || !(await bcrypt.compare(password, user.hash))) return res.status(401).json({ error: "Email/username or password is incorrect." });
    const requestedRole = String(req.body.role || "").toLowerCase();
    if (requestedRole && requestedRole !== user.role) return res.status(403).json({ error: requestedRole === "admin" ? "This account does not have admin access." : "Use the Admin sign-in tab for this account." });
    res.json({ token: createToken(user), user: publicUser(user) });
  } catch { res.status(500).json({ error: "Could not sign in. Try again." }); }
});
// Compatibility with the earlier tester page's username-based register route.
app.post("/api/auth/register", async (req, res) => {
  try {
    const username = String(req.body.username || "").trim().toLowerCase();
    const password = String(req.body.password || "");
    if (!/^[a-z0-9_]{3,20}$/.test(username) || password.length < 6) return res.status(400).json({ error: "Username must be 3-20 letters, numbers or underscores; password must be at least 6 characters." });
    if (await User.findOne({ username })) return res.status(409).json({ error: "That username is taken." });
    const user = await User.create({ username, email: `${username}@local.krikbuzz`, name: req.body.name || username, hash: await bcrypt.hash(password, 12), role: "fan" });
    res.status(201).json({ token: createToken(user), user: publicUser(user), username: user.username, role: user.role });
  } catch { res.status(500).json({ error: "Could not create your account." }); }
});
app.get("/api/auth/me", auth, async (req, res) => {
  const user = req.user.sub ? await User.findById(req.user.sub) : await User.findOne({ username: req.user.username });
  if (!user) return res.sendStatus(401);
  res.json({ user: publicUser(user) });
});
app.patch("/api/profile", auth, async (req, res) => {
  try {
    const user = await User.findById(req.user.sub);
    if (!user) return res.sendStatus(401);
    if (req.body?.name !== undefined) {
      const name = String(req.body.name || "").trim().slice(0, 60);
      if (!name) return res.status(400).json({ error: "Display name cannot be empty." });
      user.name = name;
    }
    if (req.body?.avatar !== undefined) {
      const avatar = String(req.body.avatar || "");
      if (avatar && (!/^data:image\/(jpeg|png|webp);base64,/i.test(avatar) || avatar.length > 850000)) {
        return res.status(400).json({ error: "Profile photo must be a compressed JPG, PNG or WebP image under 600 KB." });
      }
      user.avatar = avatar;
    }
    await user.save();
    res.json({ user: publicUser(user) });
  } catch (error) {
    res.status(500).json({ error: "Could not update your profile." });
  }
});
app.post("/api/auth/change-password", auth, async (req, res) => {
  try {
    const currentPassword = String(req.body?.currentPassword || "");
    const newPassword = String(req.body?.newPassword || "");
    if (newPassword.length < 8) return res.status(400).json({ error: "New password must contain at least 8 characters." });
    const user = await User.findById(req.user.sub);
    if (!user) return res.sendStatus(401);
    if (!(await bcrypt.compare(currentPassword, user.hash))) return res.status(401).json({ error: "Current password is incorrect." });
    user.hash = await bcrypt.hash(newPassword, 12);
    await user.save();
    res.json({ status: "password_changed" });
  } catch {
    res.status(500).json({ error: "Could not change your password." });
  }
});

let webPush = null;
if (VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY) {
  try {
    const imported = await import("web-push");
    webPush = imported.default || imported;
    webPush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
  } catch (error) { console.warn("Web Push is not enabled:", error.message); }
}
app.get("/api/push/key", (_req, res) => res.json({ publicKey: VAPID_PUBLIC_KEY || null, enabled: Boolean(webPush) }));
app.post("/api/push/subscribe", auth, async (req, res) => {
  if (!webPush) return res.status(503).json({ error: "Web Push is not configured on this server." });
  if (!req.body?.endpoint || !req.body?.keys?.p256dh || !req.body?.keys?.auth) return res.status(400).json({ error: "Invalid push subscription." });
  await PushSubscription.findOneAndUpdate({ userId: req.user.sub, "subscription.endpoint": req.body.endpoint }, { userId: req.user.sub, subscription: req.body }, { upsert: true, new: true });
  res.status(201).json({ status: "subscribed" });
});
app.post("/api/push/unsubscribe", auth, async (req, res) => {
  const endpoint = String(req.body?.endpoint || "");
  if (!endpoint) return res.status(400).json({ error: "Push endpoint is required." });
  await PushSubscription.deleteOne({ userId: req.user.sub, "subscription.endpoint": endpoint });
  res.json({ status: "unsubscribed" });
});

const scoreCache = new Map();
app.get("/api/debug/database", async (_req, res) => {
  if (NODE_ENV === "production") return res.sendStatus(404);
  try {
    res.json({
      connected: mongoose.connection.readyState === 1,
      database: mongoose.connection.name || null,
      usersCollection: User.collection.name,
      usersCount: await User.countDocuments(),
      messagesCollection: ChatMessage.collection.name,
      messagesCount: await ChatMessage.countDocuments(),
    });
  } catch (error) {
    res.status(500).json({ connected: false, error: error.message });
  }
});
app.get("/api/debug/scraper", async (_req, res) => {
  if (NODE_ENV === "production") return res.sendStatus(404);
  const result = { baseUrl: SCORE_API, reachable: false, liveCount: 0, groups: 0, sampleMatches: [], checkedAt: new Date().toISOString() };
  try {
    const health = await fetch(`${SCORE_API}/health`, { signal: AbortSignal.timeout(5000) });
    result.reachable = health.ok;
    const upstream = await fetch(`${SCORE_API}/matches/live`, { signal: AbortSignal.timeout(15000) });
    result.liveHttpStatus = upstream.status;
    if (!upstream.ok) throw new Error(`HTTP ${upstream.status}`);
    const data = await upstream.json();
    result.groups = Array.isArray(data.groups) ? data.groups.length : 0;
    for (const group of data.groups || []) for (const series of group.series || []) for (const match of series.matches || []) {
      result.liveCount += 1;
      if (result.sampleMatches.length < 5) result.sampleMatches.push({ id: match.id, description: match.description, state: match.state, status: match.status });
    }
    result.reportedMatchCount = data.match_count ?? result.liveCount;
  } catch (error) {
    result.error = error.message;
  }
  res.json(result);
});
app.get("/api/scores/:kind", async (req, res) => {
  const kind = req.params.kind;
  if (!["live", "upcoming", "live-score", "scorecard", "highlights", "full-commentary"].includes(kind)) return res.sendStatus(404);
  const match = Number(req.query.match) || 0;
  const params = new URLSearchParams();
  if (["live-score", "scorecard", "highlights", "full-commentary"].includes(kind)) params.set("match", String(match));
  if (["highlights", "full-commentary"].includes(kind)) params.set("innings", String(Math.max(1, Number(req.query.innings) || 1)));
  const url = `${SCORE_API}/matches/${kind}${params.size ? `?${params.toString()}` : ""}`;
  const hit = scoreCache.get(url);
  if (hit && Date.now() - hit.at < 4000) return res.json(hit.data);
  try {
    const reply = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!reply.ok) throw new Error(`Score API HTTP ${reply.status}`);
    const data = await reply.json(); scoreCache.set(url, { at: Date.now(), data }); res.json(data);
  } catch (error) {
    console.warn(`Score feed ${kind} failed:`, error.message);
    res.status(502).json({ error: `Score service is not reachable (${error.message}). Check the Python scraper on port 8000.` });
  }
});

app.get("/api/matches", async (_req, res) => {
  const available = [{ id: "demo", title: "Krikbuzz Demo Match", status: "live", format: "T20", team1: "India", team2: "Australia", demo: true, state: statePayload() }];
  try {
    const upstream = await fetch(`${SCORE_API}/matches/live`, { signal: AbortSignal.timeout(7000) });
    if (upstream.ok) {
      const data = await upstream.json();
      for (const group of data.groups || []) for (const series of group.series || []) for (const match of series.matches || []) {
        available.push({ ...match, group: group.type, seriesName: series.name, external: true });
      }
    }
  } catch {}
  res.json(available);
});
app.get("/api/matches/:id", async (req, res) => {
  if (req.params.id !== "demo") return res.status(404).json({ error: "Match not found in the challenge simulator." });
  res.json(statePayload());
});
app.get("/api/matches/:id/balls", async (req, res) => {
  const since = Math.max(0, Number(req.query.since) || 0);
  const balls = await Delivery.find({ matchId: req.params.id, seq: { $gt: since } }).sort({ seq: 1 }).limit(500).lean();
  res.json({ balls });
});
function feedContainsMatch(feed, targetId) {
  const groups = Array.isArray(feed)
    ? feed
    : (feed?.groups || feed?.data?.groups || feed?.typeMatches || []);
  for (const group of groups) {
    const seriesRows = group.series || group.seriesMatches || [];
    for (const row of seriesRows) {
      const series = row.seriesAdWrapper || row;
      for (const raw of series.matches || []) {
        const info = raw.matchInfo ? { ...raw.matchInfo, ...raw.matchScore } : raw;
        if (String(info.matchId ?? info.id ?? "") === String(targetId)) return true;
      }
    }
    for (const raw of group.matches || []) {
      const info = raw.matchInfo ? { ...raw.matchInfo, ...raw.matchScore } : raw;
      if (String(info.matchId ?? info.id ?? "") === String(targetId)) return true;
    }
  }
  return false;
}

async function isUpcomingFixture(matchId) {
  try {
    const response = await fetch(`${SCORE_API}/matches/upcoming`, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return null;
    return feedContainsMatch(await response.json(), matchId);
  } catch {
    return null;
  }
}

app.post("/api/matches/:id/predictions", auth, async (req, res) => {
  try {
    const matchId = String(req.params.id).slice(0, 80);
    const { innings = 1, over, bucket } = req.body;
    if (!["0-5", "6-10", "11+"].includes(bucket)) return res.status(400).json({ error: "Choose 0-5, 6-10 or 11+ runs." });
    let expectedOver;
    const inningsNumber = Math.max(1, Number(innings) || 1);
    if (matchId === "demo") {
      expectedOver = Math.floor(demoState.legalBalls / 6) + 1;
      if (demoState.legalBalls % 6 !== 0) return res.status(409).json({ error: "Predictions lock when an over starts. Try before the next over." });
    } else {
      if (!/^\d+$/.test(matchId)) return res.status(400).json({ error: "Invalid live match ID." });
      let snapshot = null;
      try {
        const response = await fetch(`${SCORE_API}/matches/live-score?match=${encodeURIComponent(matchId)}`, { signal: AbortSignal.timeout(8000) });
        if (response.ok) snapshot = await response.json();
      } catch { /* An upcoming fixture may not have a live-score response yet. */ }
      const live = snapshot?.live || {};
      if (live.overs !== undefined && live.overs !== null) {
        if (live.innings_id && inningsNumber !== Number(live.innings_id)) return res.status(409).json({ error: `Predictions are open for innings ${live.innings_id}.` });
        const status = `${snapshot?.match?.state || ""} ${snapshot?.match?.status || ""} ${live.status || ""}`;
        if (/complete|won by|drawn|abandoned|no result/i.test(status)) return res.status(409).json({ error: "This match has finished. Predictions are closed." });
        const overProgress = Number(live.overs);
        const completedOvers = Math.floor(overProgress);
        const ballsIntoCurrentOver = Math.round((overProgress - completedOvers) * 10);
        expectedOver = completedOvers + (ballsIntoCurrentOver > 0 ? 2 : 1);
      } else {
        const upcoming = await isUpcomingFixture(matchId);
        if (upcoming === null) return res.status(502).json({ error: "Could not verify this fixture. Check the Python cricket scraper." });
        if (!upcoming) return res.status(409).json({ error: "Predictions are available only for an upcoming or in-progress match." });
        if (inningsNumber !== 1) return res.status(409).json({ error: "Before the match starts, predictions are open for innings 1 only." });
        expectedOver = 1;
      }
    }
    if (Number(over) !== expectedOver) return res.status(409).json({ error: `Predictions are currently open for over ${expectedOver}.` });
    const prediction = await Prediction.create({ matchId, userId: req.user.sub, username: req.user.username, innings: inningsNumber, over: Number(over), bucket });
    io.to(`match:${matchId}`).emit("predictions:updated", { matchId, over: Number(over) });
    io.to(`match:${matchId}`).emit("leaderboard:updated", await leaderboard(matchId));
    res.status(201).json({ prediction });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ error: "You already predicted this over." });
    res.status(500).json({ error: "Could not save prediction." });
  }
});

app.get("/api/matches/:id/predictions", async (req, res) => {
  const filter = { matchId: String(req.params.id) };
  if (req.query.innings !== undefined) filter.innings = Math.max(1, Number(req.query.innings) || 1);
  if (req.query.over !== undefined) filter.over = Math.max(1, Number(req.query.over) || 1);
  const picks = await Prediction.find(filter)
    .select("username bucket points settled over innings createdAt")
    .sort({ innings: 1, over: 1, createdAt: 1 }).limit(300).lean();
  res.json({ picks });
});
async function settleExternalPredictions(matchId) {
  const pending = await Prediction.find({ matchId, settled: false }).select("_id innings over bucket").lean();
  if (!pending.length || matchId === "demo") return;
  try {
    const liveResponse = await fetch(`${SCORE_API}/matches/live-score?match=${encodeURIComponent(matchId)}`, { signal: AbortSignal.timeout(7000) });
    if (!liveResponse.ok) return;
    const liveData = await liveResponse.json();
    const live = liveData.live || {};
    const currentInnings = Number(live.innings_id) || 1;
    const inningsIds = [...new Set(pending.map((item) => Number(item.innings) || 1))];
    const overResults = await Promise.all(inningsIds.map(async (inningsId) => {
      const response = await fetch(`${SCORE_API}/matches/overs?match=${encodeURIComponent(matchId)}&innings=${inningsId}`, { signal: AbortSignal.timeout(7000) });
      if (!response.ok) return [inningsId, new Map()];
      const data = await response.json();
      return [inningsId, new Map((data.overs || []).map((row) => [Number(row.over), Number(row.runs)]))];
    }));
    const summaryByInnings = new Map(overResults);
    const completedCurrentOvers = Math.floor(Number(live.overs) || 0);
    let changed = false;
    for (const prediction of pending) {
      const inningsId = Number(prediction.innings) || 1;
      const summaries = summaryByInnings.get(inningsId) || new Map();
      const inningsHasFinished = inningsId < currentInnings;
      const overIsComplete = inningsHasFinished || (inningsId === currentInnings && prediction.over <= completedCurrentOvers);
      if (!overIsComplete || !summaries.has(prediction.over)) continue;
      const actualRuns = summaries.get(prediction.over);
      if (!Number.isFinite(actualRuns)) continue;
      await Prediction.updateOne(
        { _id: prediction._id, settled: false },
        { $set: { actualRuns, points: pointsForPrediction(prediction.bucket, bucketForRuns(actualRuns)), settled: true } },
      );
      changed = true;
    }
    if (changed) io.to(`match:${matchId}`).emit("leaderboard:updated", await leaderboard(matchId));
  } catch (error) {
    console.warn("External prediction settlement skipped:", error.message);
  }
}

async function leaderboard(matchId) {
  return Prediction.aggregate([
    { $match: { matchId } },
    { $group: { _id: "$username", points: { $sum: "$points" }, predictions: { $sum: 1 }, correct: { $sum: { $cond: [{ $eq: ["$points", 10] }, 1, 0] } } } },
    { $sort: { points: -1, correct: -1, _id: 1 } }, { $limit: 20 },
  ]);
}
app.get("/api/matches/:id/leaderboard", async (req, res) => {
  const matchId = String(req.params.id);
  if (matchId !== "demo") await settleExternalPredictions(matchId);
  res.json({ leaderboard: await leaderboard(matchId) });
});

async function enrichChatMessages(messages) {
  if (!messages?.length) return [];
  const userIds = [...new Set(messages.map((message) => String(message.userId || "")).filter((id) => mongoose.isValidObjectId(id)))];
  const usernames = [...new Set(messages.map((message) => String(message.username || message.user || "").trim().toLowerCase()).filter(Boolean))];
  const clauses = [];
  if (userIds.length) clauses.push({ _id: { $in: userIds } });
  if (usernames.length) clauses.push({ username: { $in: usernames } });
  const profiles = clauses.length
    ? await User.find({ $or: clauses }).select("_id username name avatar").lean()
    : [];
  const profileById = new Map(profiles.map((profile) => [String(profile._id), profile]));
  const profileByUsername = new Map(profiles.map((profile) => [String(profile.username).toLowerCase(), profile]));
  return messages.map((message) => {
    const username = message.username || message.user || "Fan";
    const profile = profileById.get(String(message.userId || "")) || profileByUsername.get(String(username).toLowerCase());
    return {
      ...message,
      username: profile?.username || username,
      displayName: message.displayName || profile?.name || profile?.username || username,
      avatar: message.avatar || profile?.avatar || "",
      replyTo: message.replyTo?.username
        ? message.replyTo
        : (message.replyTo?.user ? { username: message.replyTo.user, text: message.replyTo.text } : message.replyTo),
    };
  });
}

async function createChatMessage(matchId, user, text, replyTo) {
  if (!text || text.length > 300) return { error: "Message must be between 1 and 300 characters.", status: 400 };
  if (!allowChat(user.sub)) return { error: "Chat limit reached. Please wait a few seconds.", status: 429 };
  if (await aiModeration(text)) return { error: "This message was blocked by chat moderation.", status: 422 };
  let reply = undefined;
  if (replyTo && mongoose.isValidObjectId(replyTo)) {
    const old = await ChatMessage.findById(replyTo);
    if (old) reply = { username: old.username || old.user || "Fan", text: String(old.text || "").slice(0, 100) };
  }
  const created = await ChatMessage.create({ matchId, userId: user.sub, username: user.username, text, replyTo });
  const message = (await enrichChatMessages([created.toObject()]))[0];
  io.to(`match:${matchId}`).emit("chat:message", message);
  return { message };
}
app.post("/api/matches/:id/chat", auth, async (req, res) => {
  try {
    const result = await createChatMessage(req.params.id, req.user, String(req.body.text || "").trim(), req.body.replyTo);
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.status(201).json({ message: result.message });
  } catch { res.status(500).json({ error: "Could not send chat message." }); }
});
app.get("/api/matches/:id/chat", auth, async (req, res) => {
  const filter = req.params.id === "community" ? {} : { matchId: req.params.id };
  const messages = await ChatMessage.find(filter).sort({ createdAt: -1 }).limit(100).lean();
  res.json({ messages: await enrichChatMessages(messages.reverse()) });
});
app.delete("/api/matches/:id/chat/:messageId", auth, adminOnly, async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.messageId)) return res.sendStatus(404);
  const deleteFilter = req.params.id === "community"
    ? { _id: req.params.messageId }
    : { _id: req.params.messageId, matchId: req.params.id };
  await ChatMessage.findOneAndDelete(deleteFilter);
  io.to(`match:${req.params.id}`).emit("chat:deleted", req.params.messageId);
  res.json({ status: "deleted" });
});

async function matchFacts(matchId) {
  if (matchId === "demo") {
    const current = statePayload();
    const top = current.batters[0];
    return { match: current.title, battingTeam: current.battingTeam, bowlingTeam: current.bowlingTeam, score: `${current.runs}/${current.wickets}`, overs: current.overs, runRate: current.currentRunRate, partnership: current.partnership, recentBalls: current.recentBalls, topScorer: top ? `${top.name} (${top.runs})` : null, currentBatters: [], deliveriesRecorded: current.seq };
  }
  try {
    const id = encodeURIComponent(matchId);
    const response = await fetch(`${SCORE_API}/matches/live-score?match=${id}`, { signal: AbortSignal.timeout(7000) });
    if (!response.ok) return null;
    const data = await response.json();
    const live = data.live || {};
    const teams = [data.match?.team1, data.match?.team2].filter(Boolean);
    const batting = teams.find((team) => String(team.id) === String(live.batting_team?.id));
    let currentBatters = [live.striker, live.non_striker].filter((player) => player?.name).map((player) => `${player.name} ${player.runs ?? 0} (${player.balls ?? 0} balls)`);
    let topScorer = null;
    // Use the official scorecard for the innings top scorer, and as a fallback for missing live batter names.
    let scorecardInnings = null;
    {
      try {
        const scorecardResponse = await fetch(`${SCORE_API}/matches/scorecard?match=${id}`, { signal: AbortSignal.timeout(7000) });
        if (scorecardResponse.ok) {
          const scorecard = await scorecardResponse.json();
          scorecardInnings = (scorecard.innings || []).find((innings) => String(innings.batting_team?.id) === String(live.batting_team?.id)) || scorecard.innings?.at(-1);
          const batters = scorecardInnings?.batting || [];
          if (batters.length) {
            const top = batters.slice().sort((a, b) => (b.runs || 0) - (a.runs || 0))[0];
            topScorer = top?.player?.name ? `${top.player.name} (${top.runs} runs, ${top.balls} balls)` : null;
          }
          if (!currentBatters.length) {
            currentBatters = batters.filter((batter) => !batter.dismissal && batter.player?.name).slice(-2)
              .map((batter) => `${batter.player.name} ${batter.runs ?? 0} (${batter.balls ?? 0} balls)`);
          }
        }
      } catch {}
    }
    const partnership = live.partnership?.runs;
    return {
      match: data.match?.description || data.match?.series?.name || `Live match ${matchId}`,
      battingTeam: batting?.name || "Batting team",
      score: live.batting_team ? `${live.batting_team.runs}/${live.batting_team.wickets}` : null,
      overs: live.overs, runRate: live.current_run_rate, requiredRunRate: live.required_run_rate,
      target: live.target, partnership, currentBatters, topScorer,
      bowler: live.bowler?.name ? `${live.bowler.name} ${live.bowler.wickets ?? 0}/${live.bowler.runs ?? 0}` : null,
      status: data.match?.status || live.status,
      recentCommentary: (data.recent_balls || []).filter((item) => item.text).slice(0, 3).map((item) => item.text),
      source: "live Cricbuzz scraper data",
    };
  } catch { return null; }
}
app.post("/api/voice/transcribe", auth, async (req, res) => {
  if (!GROQ_API_KEY) return res.status(503).json({ error: "Cross-browser voice transcription needs GROQ_API_KEY in server/.env. Native browser voice may still work without it." });
  const encoded = String(req.body?.audio || "");
  if (!encoded || encoded.length > 5_500_000) return res.status(400).json({ error: "Voice recording is empty or too large. Please record a shorter question." });
  try {
    const bytes = Buffer.from(encoded, "base64");
    if (!bytes.length || bytes.length > 4 * 1024 * 1024) return res.status(400).json({ error: "Voice recording must be smaller than 4 MB." });
    const mimeType = String(req.body?.mimeType || "audio/webm").split(";")[0];
    const extension = mimeType.includes("ogg") ? "ogg" : mimeType.includes("mp4") ? "mp4" : "webm";
    const form = new FormData();
    form.append("file", new Blob([bytes], { type: mimeType }), `krikbuzz-voice.${extension}`);
    form.append("model", "whisper-large-v3-turbo");
    form.append("response_format", "json");
    const upstream = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
      method: "POST", headers: { Authorization: `Bearer ${GROQ_API_KEY}` }, body: form, signal: AbortSignal.timeout(20000),
    });
    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok) return res.status(502).json({ error: data.error?.message || `Voice transcription service returned ${upstream.status}.` });
    const text = String(data.text || "").trim();
    if (!text) return res.status(422).json({ error: "No speech was detected. Please try again." });
    res.json({ text });
  } catch (error) {
    res.status(502).json({ error: `Voice transcription failed: ${error.message}` });
  }
});

app.post("/api/matches/:id/ask", async (req, res) => {
  const question = String(req.body.question || "").trim().slice(0, 300);
  if (!question) return res.status(400).json({ error: "Enter a question." });
  const facts = await matchFacts(req.params.id);
  if (!facts) return res.status(404).json({ error: "Match data is not available." });
  if (GROQ_API_KEY) {
    try {
      const answer = await groq(`Answer the fan question using ONLY this JSON match data. If unavailable, say "That information is not available in the current match data." Data: ${JSON.stringify(facts)}\nQuestion: ${question}`, 120);
      if (answer) return res.json({ answer, groundedIn: facts });
    } catch {}
  }
  const q = question.toLowerCase();
  let answer = "That information is not available in the current match data.";
  if (q.includes("score") || q.includes("run") || q.includes("wicket")) answer = facts.score ? `${facts.battingTeam} are ${facts.score} in ${facts.overs} overs. Current run rate: ${facts.runRate ?? "not available"}.` : answer;
  else if (q.includes("over")) answer = `The innings has completed ${facts.overs} overs.`;
  else if (q.includes("top scorer") || q.includes("highest score")) answer = facts.topScorer ? `The top scorer in the available live scorecard is ${facts.topScorer}.` : answer;
  else if (/bats?man|batter|striker|at the crease|who is batting|batting now|current bat/i.test(q)) answer = facts.currentBatters?.length ? `Current batters at the crease for ${facts.battingTeam}: ${facts.currentBatters.join("; ")}.` : answer;
  else if (q.includes("bowler")) answer = facts.bowler ? `Current bowler: ${facts.bowler}.` : answer;
  else if (q.includes("target")) answer = facts.target ? `The target is ${facts.target} runs.` : answer;
  else if (q.includes("required rate")) answer = facts.requiredRunRate ? `The required run rate is ${facts.requiredRunRate}.` : answer;
  else if (q.includes("partnership")) answer = facts.partnership !== undefined && facts.partnership !== null ? `The current partnership is ${facts.partnership} runs.` : answer;
  res.json({ answer, groundedIn: facts });
});
app.post("/api/matches/:id/simulate", auth, adminOnly, async (_req, res) => {
  if (demoTimer) { await makeBall(); return res.json({ status: "simulated", score: statePayload() }); }
  return res.status(503).json({ error: "Simulator is not ready." });
});
app.get("/api/matches/:id/innings-summary", async (req, res) => {
  const balls = await Delivery.find({ matchId: req.params.id, innings: 1 }).sort({ seq: 1 }).lean();
  if (!balls.length) return res.json({ summary: "No deliveries have been recorded yet.", highlights: [] });
  const fours = balls.filter((b) => b.label === "4").length;
  const sixes = balls.filter((b) => b.label === "6").length;
  const wickets = balls.filter((b) => b.wicket).length;
  const runs = balls.reduce((sum, b) => sum + b.runs, 0);
  const highlights = [`${runs} total runs from ${balls.length} recorded deliveries`, `${fours} fours and ${sixes} sixes`, `${wickets} wickets recorded`];
  res.json({ summary: `The demo innings has ${runs} runs and ${wickets} wickets after ${formatOvers(balls.filter((b) => b.legal).length)} overs.`, highlights });
});

io.use(async (socket, next) => {
  try {
    const token = socket.handshake.auth?.token;
    if (!token) return next(new Error("Authentication required."));
    const decoded = jwt.verify(token, JWT_SECRET);
    if (!decoded.sub && decoded.username) {
      const existingUser = await User.findOne({ username: String(decoded.username).toLowerCase() }).select("_id username role").lean();
      if (!existingUser) return next(new Error("Session expired. Please sign in again."));
      decoded.sub = String(existingUser._id);
      decoded.username = existingUser.username;
      decoded.role = existingUser.role;
    }
    socket.data.user = decoded;
    next();
  } catch {
    next(new Error("Authentication required."));
  }
});
io.on("connection", (socket) => {
  socket.on("join", async ({ matchId = "demo" } = {}) => {
    const room = `match:${String(matchId).slice(0, 80)}`;
    for (const joined of socket.rooms) if (joined.startsWith("match:")) socket.leave(joined);
    socket.join(room);
    const filter = matchId === "community" ? {} : { matchId };
    const messages = await ChatMessage.find(filter).sort({ createdAt: -1 }).limit(100).lean();
    socket.emit("chat:history", await enrichChatMessages(messages.reverse()));
  });
  socket.on("chat:send", async (payload = {}, ack = () => {}) => {
    if (!socket.data.user) return ack({ error: "Sign in to chat." });
    try {
      const result = await createChatMessage(String(payload.matchId || "demo"), socket.data.user, String(payload.text || "").trim(), payload.replyTo);
      ack(result.error ? { error: result.error, status: result.status } : { message: result.message });
    } catch { ack({ error: "Could not send message." }); }
  });
  // Backwards compatibility with the first client build.
  socket.on("send", async (payload = {}) => {
    if (!socket.data.user) return;
    try { await createChatMessage("demo", socket.data.user, String(payload.text || "").trim(), payload.replyTo); } catch {}
  });
  socket.on("delete", async (id) => {
    if (socket.data.user?.role !== "admin" || !mongoose.isValidObjectId(id)) return;
    const msg = await ChatMessage.findById(id);
    if (!msg) return;
    await ChatMessage.findByIdAndDelete(id);
    io.to(`match:${msg.matchId}`).emit("chat:deleted", id);
    io.emit("deleted", id);
  });
});

// The challenge's native WebSocket contract: /ws?matchId=demo&since=<last-seq>.
httpServer.on("upgrade", (request, socket, head) => {
  const url = new URL(request.url, `http://${request.headers.host}`);
  if (url.pathname !== "/ws") return;
  wss.handleUpgrade(request, socket, head, (ws) => wss.emit("connection", ws, request, url));
});
wss.on("connection", async (ws, _request, url) => {
  const matchId = (url.searchParams.get("matchId") || "demo").slice(0, 80);
  const since = Math.max(0, Number(url.searchParams.get("since")) || 0);
  if (!wsClients.has(matchId)) wsClients.set(matchId, new Set());
  ws.replaying = true;
  ws.pendingLive = [];
  wsClients.get(matchId).add(ws);
  try {
    const missed = await Delivery.find({ matchId, seq: { $gt: since } }).sort({ seq: 1 }).lean();
    let lastSeq = since;
    for (const ball of missed) {
      if (ws.readyState === 1) ws.send(JSON.stringify({ ...ball, type: "ball" }));
      lastSeq = Math.max(lastSeq, ball.seq || 0);
    }
    const queued = ws.pendingLive.splice(0).sort((a, b) => (a.seq || 0) - (b.seq || 0));
    for (const item of queued) {
      if (item.type === "ball" && (item.seq || 0) <= lastSeq) continue;
      if (ws.readyState === 1) ws.send(JSON.stringify(item));
      if (item.type === "ball") lastSeq = Math.max(lastSeq, item.seq || 0);
    }
    ws.replaying = false;
    if (ws.readyState === 1) ws.send(JSON.stringify({ type: "ready", matchId, lastSeq }));
  } catch { ws.replaying = false; if (ws.readyState === 1) ws.send(JSON.stringify({ type: "error", message: "Could not replay deliveries." })); }
  ws.on("close", () => { wsClients.get(matchId)?.delete(ws); if (!wsClients.get(matchId)?.size) wsClients.delete(matchId); });
});

// Hashed Vite assets never change, so browsers can cache them for a year.
app.use("/assets", express.static("../client/dist/assets", { immutable: true, maxAge: "1y" }));
app.use(express.static("../client/dist"));
app.get("*", (_req, res) => res.sendFile(new URL("../client/dist/index.html", import.meta.url).pathname));

await mongoose.connect(MONGO_URI);
await User.init(); await Delivery.init(); await Prediction.init(); await ChatMessage.init();
if (ADMIN_USERNAME && ADMIN_PASSWORD) {
  const username = ADMIN_USERNAME.toLowerCase();
  await User.findOneAndUpdate({ username }, { $set: { username, name: "Krikbuzz Admin", hash: await bcrypt.hash(ADMIN_PASSWORD, 12), role: "admin" } }, { upsert: true, new: true, setDefaultsOnInsert: true });
  console.info(`[auth] Admin account '${username}' synchronized in database '${mongoose.connection.name}'.`);
} else {
  console.warn("[auth] ADMIN_USERNAME or ADMIN_PASSWORD is missing; no admin account was synchronized.");
}
await restoreDemoState();
let demoTimer = setInterval(() => makeBall().catch((error) => console.error("Simulator error:", error.message)), 3000);

// Optional horizontal fan-out. Install redis + @socket.io/redis-adapter and set REDIS_URL to enable.
if (REDIS_URL) {
  try {
    const [{ createAdapter }, { createClient }] = await Promise.all([import("@socket.io/redis-adapter"), import("redis")]);
    const pubClient = createClient({ url: REDIS_URL }); const subClient = pubClient.duplicate();
    await Promise.all([pubClient.connect(), subClient.connect()]);
    io.adapter(createAdapter(pubClient, subClient));
    console.log("Redis Pub/Sub adapter enabled.");
  } catch (error) { console.warn("Redis adapter not enabled:", error.message); }
}
httpServer.listen(Number(PORT), "0.0.0.0", () => console.log(`Krikbuzz running on port ${PORT}`));
