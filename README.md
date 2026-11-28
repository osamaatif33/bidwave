# BidWave (live auction, real-time MERN)

A live auction app built with MongoDB, Express, React (Vite) and Node, with Socket.IO (WebSockets). Bids, countdowns, the leading bidder and winners update instantly for everyone, with no page refresh.

![Auction board](screenshots/01-board.png)
![Auction detail](screenshots/02-auction-detail.png)

Live demo: https://bidwave-k4od.onrender.com (free tier: the first load after 15 minutes idle takes 30 to 60 seconds; data resets when the service restarts).

## Features
- Live auction board: every card shows a countdown, the current price and the leader, updating in real time
- Place bids over WebSockets with instant feedback; "outbid" and "you won" notifications
- Bid conflict handling: each bid is one atomic MongoDB conditional update, so two people bidding at the same moment can never both win, and the loser gets the new minimum price immediately
- Server-authoritative clock: the server ends auctions, and clients correct their countdown by the server time offset
- Anti-sniping: a bid in the last 15 seconds adds 15 seconds to the clock
- Live bid history and "watching now" count per auction
- Admin dashboard: live stats, create auctions, end an auction now, delete auctions
- JWT auth for REST and the socket handshake, bcrypt password hashes, roles (`user`, `admin`; registration always creates a `user`)
- Demo bidders (marked "bot") keep the board moving while someone is watching, and demo auctions relist automatically
- Responsive layout

## Demo logins
| Account | Email | Password |
|---|---|---|
| User | demo@bidwave.local | demo123 |
| User | sara@bidwave.local | sara123 |
| Admin | admin@bidwave.local | admin123 |

Open two browser windows as different users and bid against each other.

## Run
Requires Node 20+.
```
cd server && cp .env.example .env && npm install
cd ../client && npm install && npm run build
cd ../server && npm start        # open http://localhost:4000
```
With `MONGO_URI` set to a real MongoDB, data persists. With it unset, a temporary in-memory MongoDB is used (demo only, data resets on restart).

## How the real-time part works
- Each socket is authenticated with the JWT in the handshake. Opening an auction joins a Socket.IO room for it (`auction:join`), which also drives the "watching" count.
- `bid` is a socket event with an acknowledgement. The server runs one `findOneAndUpdate` that only matches if the auction is still live, not past its end time, and the amount is at least the current bid plus the increment. If nothing matches, the bid is rejected with the fresh minimum.
- On success the server saves the bid, emits `bid:new` to the auction room and `auction:update` to everyone.
- A server ticker ends due auctions (`auction:ended`) once per second.

## API
`POST /api/auth/register`, `POST /api/auth/login`, `GET /api/me`, `GET /api/auctions`, `GET /api/auctions/:id`, and for admins `POST /api/auctions`, `POST /api/auctions/:id/end`, `DELETE /api/auctions/:id`, `GET /api/stats`.
Socket events: `auction:join`, `auction:leave`, `bid`, `bid:new`, `auction:update`, `auction:created`, `auction:ended`, `auction:deleted`, `watchers`.
