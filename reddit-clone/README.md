# Threadly

A simple Reddit-style website: accounts, communities, text posts, nested comments, upvotes/downvotes.

## Run locally
    npm install
    npm start
Open http://localhost:3000

## Deploy on Render
1. Push this folder to a GitHub repo.
2. On render.com: New > Web Service > connect the repo.
3. Runtime: Node. Build command: `npm install`. Start command: `npm start`.
4. Deploy.

## Saving data
Posts are stored in `data/db.json`. Render's free tier wipes local files when the service restarts or redeploys,
so data will reset. To keep it, add a Persistent Disk (paid) mounted at `/var/data` and set the
environment variable `DATA_DIR=/var/data`.
