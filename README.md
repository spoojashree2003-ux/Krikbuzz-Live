# Krikbuzz Live - Cricket Match Centre

A MERN cricket match-centre build based on the supplied `tester.html` visual reference and the five-page `Krikbuzz Live Full Stack Developer Problem Statement`.

## Included experience

- Fan sign-up and sign-in using email/password; legacy username login is supported.
- Admin account seeded from `ADMIN_USERNAME` / `ADMIN_PASSWORD`; protected admin-only simulate and moderation actions.
- Separate role-based CRM-style admin dashboard with live MongoDB counts, seven-day activity chart, user-role donut, prediction-settlement donut, recent fan accounts and chat activity. The protected `/api/admin/overview` endpoint is admin-only.
- Live Cricbuzz scraper listings through the existing Python scraper proxy.
- A persistent `demo` challenge match with one ball every three seconds.
- Ball-accurate score model, sequence numbers, legal-ball over counting, recent deliveries and replay after WebSocket reconnect.
- Per-match Socket.IO fan chat, persisted messages, reply support, admin delete, 5 messages per 10 seconds per user and moderation (basic filter; Groq moderation when configured).
- One prediction per fan per over; lock at over start; 10 points for exact bucket and 3 for adjacent bucket; live leaderboard.
- Grounded “Ask the match” endpoint. Voice uses Web Speech where available and falls back to MediaRecorder + Groq Whisper transcription in modern browsers without Web Speech (requires GROQ_API_KEY).
- Non-blocking LLM ball commentary and grounded LLM answers when a Groq API key is configured; deterministic data-only fallback otherwise.
- Innings highlights endpoint, PWA app shell/offline cached scorecard, wicket notifications and optional Web Push.
- Optional Redis Pub/Sub adapter for multi-instance Socket.IO fan-out.
- Responsive layout matching the supplied match-centre reference, with the supplied WhatsApp-style background image in the fan chat.

## Project folders

```text
krikbuzz-mern/
├── client/       # React + Vite frontend
├── server/       # Express, MongoDB, Socket.IO and native WebSocket API
└── scraper/      # Cricbuzz scraper API on port 8000
```

## Setup

### 1. MongoDB and server environment

Create your own MongoDB Atlas database user and database. In `server/`:

```bash
cp .env.example .env
```

Edit `server/.env` and set:

```env
MONGO_URI=mongodb+srv://<username>:<password>@<cluster>.mongodb.net/krikbuzz?retryWrites=true&w=majority
JWT_SECRET=<long-random-secret>
ADMIN_USERNAME=admin
ADMIN_PASSWORD=<strong-admin-password>
SCORE_API=http://localhost:8000
PORT=5000
```

Generate a JWT secret in a terminal with `openssl rand -hex 32`, then paste the output as the value of `JWT_SECRET`. Do not put the command itself in `.env`. URL-encode reserved characters in the MongoDB password. Never commit `.env` or share it in screenshots.

Install server packages and start the backend:

```bash
cd server
npm install
npm start
```

The backend serves the built client from `client/dist` on `http://localhost:5000`.

### 2. Frontend

In a separate terminal:

```bash
cd client
npm install
npm run build
```

Then refresh `http://localhost:5000`. Re-run `npm run build` after frontend code changes.

### 3. Live cricket scraper

In another terminal:

```bash
cd scraper
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python run.py
```

Test it at `http://localhost:8000/matches/live`. Keep this process running while using live external scores.

## Optional integrations

### Groq LLM

Set `GROQ_API_KEY` in `server/.env` (and optionally `GROQ_MODEL`). This key also enables the MediaRecorder-to-Whisper voice fallback for browsers without the Web Speech API. The server uses it for ball commentary, match Q&A and additional chat moderation. Calls for commentary happen after the ball has been persisted and broadcast, so the live feed is not blocked. Without a key, a deterministic commentary and data-only answer fallback remains available; this is not an LLM response.

### Redis horizontal fan-out

Install the optional packages in `server/` and set `REDIS_URL`:

```bash
npm install redis @socket.io/redis-adapter
```

### Background Web Push

Generate VAPID keys after installing the optional package:

```bash
npm install web-push
npx web-push generate-vapid-keys
```

Set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` in `server/.env`, then restart the backend. Users can enable alerts from the dashboard. Browser notifications while the page is open also work when notification permission is granted.

## API contract

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/health` | Health check |
| POST | `/api/auth/signup` | Sign up `{ email, password, name }` |
| POST | `/api/auth/login` | Sign in `{ email, password }` |
| GET | `/api/matches` | Demo and available live matches |
| GET | `/api/matches/:id/balls?since=<seq>` | Ordered delivery replay |
| WS | `/ws?matchId=<id>&since=<seq>` | Native WebSocket ball stream and reconnect replay |
| POST | `/api/matches/:id/predictions` | Save an authenticated prediction |
| GET | `/api/matches/:id/predictions?innings=<n>&over=<n>` | Public fan picks for an innings and over |
| GET | `/api/matches/:id/leaderboard` | Prediction leaderboard |
| POST | `/api/matches/:id/chat` | Authenticated fan chat |
| GET | `/api/matches/:id/chat` | Chat history |
| POST | `/api/matches/:id/ask` | Grounded match Q&A |
| POST | `/api/matches/:id/simulate` | Admin-only manual demo delivery |
| GET | `/api/matches/:id/innings-summary` | Data-derived innings highlights |

The simulator match id is `demo`. It continues to generate deliveries every three seconds and stores deliveries in MongoDB for challenge/API testing. The fan dashboard does not select or display that demo as a live fixture; it selects a real match from `/api/scores/live` and polls its Cricbuzz live score and scorecard. External Cricbuzz data is displayed separately through `/api/scores/live`, `/api/scores/upcoming`, `/api/scores/live-score`, `/api/scores/scorecard`, and `/api/scores/highlights` so generated demo events are not represented as real-world match events.

## Tests

```bash
cd server
npm test
```

The included unit tests cover legal-ball over formatting, prediction buckets and points, basic chat moderation and delivery commentary. End-to-end verification still requires a configured MongoDB Atlas account and a running scraper.

## Security notes

- `server/.env` is intentionally not included in this delivery. Create it from `.env.example`.
- Keep MongoDB credentials, JWT secret, Groq key and VAPID private key out of GitHub.
- The chat moderation keyword list is a baseline. Configure Groq for the optional model-assisted moderation path.

## Live-match dashboard notes

- The dashboard defaults to a real match returned by the Cricbuzz live-match feed. The challenge `demo` simulator remains available in the backend for API/testing, but it is not shown as a real live fixture in the fan scoreboard.
- The selected match's live mini-score is refreshed every five seconds; the full scorecard is refreshed every fifteen seconds. The dashboard shows striker/non-striker information from the live mini-score and falls back to not-out batting rows from the scorecard when the mini-score omits batter names.
- “Ask the match” builds its answers from the selected match's live score and official scorecard. Questions such as “Who is batting now?”, “Who is the top scorer?” and “What is the run rate?” are answered from those fields. Groq-powered answers require `GROQ_API_KEY`; without it, the server uses a deterministic data-only response.
- Predictions are for the next over, are locked once that over has started, and are unique per fan/match/innings/over. Picks are visible to all fans on that match and refresh automatically. The 10-point exact / 3-point adjacent scoring is applied when the scraper provides a completed-over summary.
- The chat uses `client/public/chat-background.webp` as a repeating fixed wallpaper. The file is the supplied WhatsApp-style doodle image.
- The dashboard notification control turns this app's wicket alerts on or off. While the page is open, browser notifications need the user to grant permission. Background push while the page is closed additionally requires the optional `web-push` package and VAPID values above. Turning the app toggle off removes that user's push subscription; it does not revoke Firefox's site-level notification permission.


### Troubleshooting live matches and chat

- Open `http://localhost:8000/health` and `http://localhost:8000/matches/live` to verify the scraper.
- Open `http://localhost:5000/api/debug/scraper` to see whether the backend can reach the scraper and how many live matches it returned. Open `http://localhost:5000/api/debug/database` to verify the connected database name and user/message counts without exposing credentials.
- When there is no live match, fan chat uses the `community` room, so sending a message does not call an empty `/api/matches//chat` URL.
- Existing users remain in the same MongoDB `users` collection. Legacy username/password accounts can sign in with either their username or email. Existing legacy chat messages without a `matchId` are shown in the community room.
- Voice fallback in Firefox and other browsers without Web Speech requires microphone permission and a `GROQ_API_KEY`.


## Deploy on Render

A Render Blueprint is included at the repository root (`render.yaml`). Follow [`RENDER-DEPLOY.md`](./RENDER-DEPLOY.md) to deploy the Python scraper and Node/React service. Secret values belong in the Render dashboard environment settings, never in Git.

## Local development and signup/admin troubleshooting

For Vite hot reload, start the Node API on port 5000 and run `npm run dev` inside `client`; open `http://localhost:5173`. The Vite config proxies API and socket requests to the Node backend. For the built same-origin app, run `npm run build` in `client`, then `npm start` in `server` and open `http://localhost:5000`.

See [NETWORK-ADMIN-LOGIN-FIX.md](./NETWORK-ADMIN-LOGIN-FIX.md) for MongoDB database selection, Vercel-to-Render API configuration, CORS, and admin login troubleshooting.
