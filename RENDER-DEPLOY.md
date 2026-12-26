# Krikbuzz Live — Render deployment

This repository uses a Render Blueprint to create two web services:

- `krikbuzz-scraper` — the Python Cricbuzz feed (`scraper/`, port provided by Render)
- `krikbuzz-live` — the Node/Express API plus the built React frontend (`client/` + `server/`)

## Deploy with Blueprint

1. Push the repository to GitHub, including `render.yaml` at the repository root.
2. Open https://dashboard.render.com/blueprints and choose **New Blueprint Instance**.
3. Connect `Rajesh006-jerry/Krikbuzz-Live` and select the `main` branch.
4. Render reads `render.yaml`. Enter the secret values when prompted:
   - `MONGO_URI`: the MongoDB Atlas connection string for the existing `krikbuzz` database.
   - `ADMIN_PASSWORD`: a new strong admin password.
5. Keep the generated `JWT_SECRET`. Do not paste it into source code or GitHub.
6. Deploy the Blueprint. The Node service calls the scraper through its public HTTPS URL (`https://krikbuzz-scraper.onrender.com`). This is intentional for the Free plan: Render Free web services can send private-network requests but cannot receive private-network requests. If Render assigns a different scraper subdomain (for example, because the name is already taken), open the `krikbuzz-live` service → Environment and update `SCORE_API` to the exact public scraper URL shown in the scraper service. If you upgrade the scraper to a paid plan, you can switch `SCORE_API` to the private `hostport` reference.
7. Open the `krikbuzz-live` service URL. The Node service serves the React build and `/api/*` endpoints from the same origin.

## If you keep the Vercel frontend

In Vercel → Project → Settings → Environment Variables, set:

`VITE_API_BASE_URL=https://<your-krikbuzz-live-render-host>`

Then redeploy Vercel. In Render, update `FRONTEND_ORIGIN` to the exact Vercel production origin, for example:

`https://krikbuzz-live-iota-seven.vercel.app`

The Render backend already allows its own `RENDER_EXTERNAL_URL` plus the origins listed in `FRONTEND_ORIGIN`.

## Local development

For the normal same-origin local preview, build the client then start Express:

- Python scraper: `cd scraper && python run.py` (defaults to port 8000)
- Frontend build: `cd client && npm ci && npm run build`
- Backend: `cd server && npm ci && npm start` (serves the built site at `http://localhost:5000`)
- Local backend settings: copy `server/.env.example` to `server/.env`, then provide your own values. The MongoDB URI must end in `/krikbuzz?retryWrites=true&w=majority` to use the existing Krikbuzz database.

For hot-reload development, run the backend on port 5000, then in another terminal run `cd client && npm ci && npm run dev`. Open `http://localhost:5173`. Vite proxies `/api`, `/socket.io`, and `/ws` to the local backend. The backend `FRONTEND_ORIGIN` should include `http://localhost:5173`.

## Vercel frontend API connection

If the React frontend is hosted on Vercel and the Node API is hosted separately on Render:

1. In Vercel → Project → Settings → Environment Variables, add `VITE_API_BASE_URL` with the exact HTTPS URL of the Render **Node** service (not the Python scraper URL).
2. In Render → Node service → Environment, set `FRONTEND_ORIGIN` to the exact Vercel production origin, e.g. `https://krikbuzz-live-iota-seven.vercel.app`. If using a Vercel preview URL, add that exact origin too.
3. Redeploy the Vercel frontend after adding/changing `VITE_API_BASE_URL`; Vite variables are embedded at build time.
4. Verify `https://YOUR-RENDER-NODE-URL/api/health` returns `{\"status\":\"ok\"}` before testing signup/login.

Admin login: select Admin and enter `ADMIN_USERNAME` (normally `admin`) plus the exact `ADMIN_PASSWORD` set on the Node service. The server logs a safe confirmation that the admin username was synchronized; it never logs the password. Restart/redeploy the Node service after changing either admin environment variable.

## Security notes

- `MONGO_URI`, `JWT_SECRET`, `ADMIN_PASSWORD`, and `GROQ_API_KEY` belong only in Render Environment / local `server/.env`; never in `client/.env` or `VITE_*` variables.
- `VITE_API_BASE_URL` is a public server URL, not a secret.
- Production debug endpoints return 404. CORS checks the configured origin allow-list; API requests and authentication endpoints have basic rate limits; responses include browser security headers.
- API paths are not secrets and cannot be hidden from a browser's Network panel. Security comes from server-side authentication, authorization, validation, rate limiting, and keeping secret keys off the client.
- No deployment can guarantee that every attack will fail. Keep dependencies updated, rotate exposed passwords/tokens, and review Render logs and MongoDB access.
- Free Render services can spin down when idle, so the first request or scraper response may be delayed. Use an always-on plan for dependable live-match service.
