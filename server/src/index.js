require('dotenv').config();
const http = require('http');
const path = require('path');
const fs = require('fs');
const express = require('express');
const cors = require('cors');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Server } = require('socket.io');
const { User, Auction, Bid } = require('./models');

const SECRET = process.env.JWT_SECRET || 'dev-only-secret-change-me';
const COLORS = ['#7c3aed', '#0891b2', '#059669', '#d97706', '#dc2626', '#db2777', '#2563eb', '#475569'];
const SNIPE_WINDOW = 15000;   // a bid in the last 15s ...
const SNIPE_EXTEND = 15000;   // ... pushes the end time out by 15s (anti-sniping)

const app = express();
app.use(cors());
app.use(express.json());
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const sign = u => jwt.sign({ id: u._id, role: u.role }, SECRET, { expiresIn: '7d' });
const pub = u => ({ id: u._id, name: u.name, email: u.email, role: u.role, color: u.color });
const pubAuction = a => ({
  id: a._id, title: a.title, description: a.description, emoji: a.emoji, hue: a.hue,
  startPrice: a.startPrice, minIncrement: a.minIncrement, currentBid: a.currentBid, bidCount: a.bidCount,
  highBidder: a.highBidder ? String(a.highBidder) : null, highBidderName: a.highBidderName,
  endsAt: a.endsAt, status: a.status, winnerName: a.winnerName,
});
const pubBid = b => ({ id: b._id, auction: String(b.auction), userId: b.user ? String(b.user) : null, userName: b.userName, color: b.color, amount: b.amount, createdAt: b.createdAt });
const nextMin = a => (a.bidCount ? a.currentBid + a.minIncrement : a.startPrice);

const auth = wrap(async (req, res, next) => {
  try {
    const t = jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), SECRET);
    req.user = await User.findById(t.id);
    if (!req.user) throw 0;
    next();
  } catch { res.status(401).json({ error: 'Please log in' }); }
});
const adminOnly = (req, res, next) => req.user.role === 'admin' ? next() : res.status(403).json({ error: 'Admins only' });

// ---- REST: auth
app.post('/api/auth/register', wrap(async (req, res) => {
  const { name, email, password } = req.body;
  if (!name || !email || !password || password.length < 6) return res.status(400).json({ error: 'Name, email and a password of 6+ characters are required' });
  if (await User.findOne({ email: email.toLowerCase() })) return res.status(409).json({ error: 'Email already registered' });
  const u = await User.create({ name: name.trim().slice(0, 30), email, passwordHash: await bcrypt.hash(password, 10), role: 'user', color: COLORS[Math.floor(Math.random() * COLORS.length)] });
  res.status(201).json({ token: sign(u), user: pub(u) });
}));
app.post('/api/auth/login', wrap(async (req, res) => {
  const u = await User.findOne({ email: (req.body.email || '').toLowerCase() });
  if (!u || u.isBot || !(await bcrypt.compare(req.body.password || '', u.passwordHash))) return res.status(401).json({ error: 'Wrong email or password' });
  res.json({ token: sign(u), user: pub(u) });
}));
app.get('/api/me', auth, (req, res) => res.json(pub(req.user)));

// ---- REST: auctions
app.get('/api/auctions', auth, wrap(async (req, res) => {
  const list = await Auction.find().sort({ status: 1, endsAt: 1 }).limit(60);
  res.json({ now: Date.now(), auctions: list.map(pubAuction) });
}));
app.get('/api/auctions/:id', auth, wrap(async (req, res) => {
  const a = await Auction.findById(req.params.id);
  if (!a) return res.status(404).json({ error: 'Auction not found' });
  const bids = await Bid.find({ auction: a._id }).sort('-createdAt').limit(30);
  res.json({ now: Date.now(), auction: pubAuction(a), bids: bids.map(pubBid) });
}));
app.post('/api/auctions', auth, adminOnly, wrap(async (req, res) => {
  const b = req.body;
  const title = String(b.title || '').trim().slice(0, 60);
  const startPrice = Math.floor(Number(b.startPrice)), minIncrement = Math.floor(Number(b.minIncrement) || 5), minutes = Number(b.minutes) || 5;
  if (!title || !(startPrice >= 1) || !(minIncrement >= 1) || !(minutes > 0 && minutes <= 1440)) return res.status(400).json({ error: 'Title, start price, increment and duration are required' });
  const a = await Auction.create({ title, description: String(b.description || '').slice(0, 300), emoji: String(b.emoji || '🎁').slice(0, 4), hue: Math.floor(Math.random() * 360), startPrice, minIncrement, endsAt: new Date(Date.now() + minutes * 60000) });
  io.emit('auction:created', pubAuction(a));
  res.status(201).json(pubAuction(a));
}));
app.post('/api/auctions/:id/end', auth, adminOnly, wrap(async (req, res) => {
  const a = await finishAuction(req.params.id, true);
  if (!a) return res.status(404).json({ error: 'Auction not found or already ended' });
  res.json(pubAuction(a));
}));
app.delete('/api/auctions/:id', auth, adminOnly, wrap(async (req, res) => {
  await Promise.all([Auction.deleteOne({ _id: req.params.id }), Bid.deleteMany({ auction: req.params.id })]);
  io.emit('auction:deleted', { id: req.params.id });
  res.json({ ok: true });
}));
app.get('/api/stats', auth, adminOnly, wrap(async (req, res) => {
  const [live, ended, bids, users] = await Promise.all([Auction.countDocuments({ status: 'live' }), Auction.countDocuments({ status: 'ended' }), Bid.countDocuments(), User.countDocuments({ isBot: false })]);
  res.json({ live, ended, bids, users, watching: io.engine.clientsCount });
}));

// ---- Bidding. All conflict handling lives in one atomic conditional update:
// the write only succeeds if the auction is still live, has not ended, and the amount is
// still at least the minimum next bid. Two simultaneous bids can never both win.
async function placeBid(auctionId, user, amount) {
  amount = Math.floor(Number(amount));
  if (!(amount >= 1)) return { error: 'Enter a valid amount' };
  const now = new Date();
  const cur = await Auction.findById(auctionId);
  if (!cur) return { error: 'Auction not found' };
  if (cur.status !== 'live' || cur.endsAt <= now) return { error: 'This auction has ended', code: 'ended' };
  if (cur.highBidder && String(cur.highBidder) === String(user._id)) return { error: 'You are already the highest bidder', code: 'self' };
  const min = nextMin(cur);
  if (amount < min) return { error: 'Outbid. The minimum bid is now $' + min, code: 'outbid', auction: pubAuction(cur) };
  const timeLeft = cur.endsAt - now;
  const extended = timeLeft < SNIPE_WINDOW;
  const upd = {
    $set: { currentBid: amount, highBidder: user._id, highBidderName: user.name, ...(extended ? { endsAt: new Date(+cur.endsAt + SNIPE_EXTEND) } : {}) },
    $inc: { bidCount: 1 },
  };
  const won = await Auction.findOneAndUpdate({
    _id: auctionId, status: 'live', endsAt: { $gt: now },
    $or: [{ bidCount: 0, startPrice: { $lte: amount } }, { bidCount: { $gt: 0 }, $expr: { $lte: [{ $add: ['$currentBid', '$minIncrement'] }, amount] } }],
  }, upd, { new: true });
  if (!won) {
    const fresh = await Auction.findById(auctionId);
    return { error: fresh.status !== 'live' ? 'This auction has ended' : 'Outbid by someone a moment ago. Minimum is now $' + nextMin(fresh), code: 'outbid', auction: pubAuction(fresh) };
  }
  const bid = await Bid.create({ auction: won._id, user: user._id, userName: user.name, color: user.color, amount });
  io.to('auction:' + won._id).emit('bid:new', pubBid(bid));
  io.emit('auction:update', { ...pubAuction(won), extended });
  return { ok: true, auction: pubAuction(won), extended };
}

async function finishAuction(id, force) {
  const q = { _id: id, status: 'live' };
  if (!force) q.endsAt = { $lte: new Date() };
  const a = await Auction.findOne(q);
  if (!a) return null;
  const done = await Auction.findOneAndUpdate({ _id: a._id, status: 'live' }, { $set: { status: 'ended', endsAt: force ? new Date() : a.endsAt, winnerName: a.highBidderName } }, { new: true });
  if (!done) return null;
  io.emit('auction:ended', pubAuction(done));
  if (done.demo) setTimeout(() => relist(done).catch(console.error), 45000);
  return done;
}
async function relist(a) {
  const n = await Auction.create({ title: a.title, description: a.description, emoji: a.emoji, hue: a.hue, startPrice: a.startPrice, minIncrement: a.minIncrement, endsAt: new Date(Date.now() + (4 + Math.random() * 4) * 60000), demo: true });
  io.emit('auction:created', pubAuction(n));
}

// ---- Sockets
const watchers = new Map(); // auctionId -> Set(socket ids)
io.use(wrap(async (socket, next) => {
  try {
    const t = jwt.verify(socket.handshake.auth.token, SECRET);
    const u = await User.findById(t.id);
    if (!u) throw 0;
    socket.user = u; next();
  } catch { next(new Error('unauthorized')); }
}));
function emitWatchers(id) { io.to('auction:' + id).emit('watchers', { auction: id, count: (watchers.get(id) || new Set()).size }); }
io.on('connection', socket => {
  const u = socket.user;
  socket.emit('hello', { now: Date.now() });
  socket.on('auction:join', (id, ack) => {
    id = String(id);
    socket.join('auction:' + id);
    if (!watchers.has(id)) watchers.set(id, new Set());
    watchers.get(id).add(socket.id);
    emitWatchers(id);
    typeof ack === 'function' && ack({ now: Date.now() });
  });
  socket.on('auction:leave', id => { id = String(id); socket.leave('auction:' + id); watchers.get(id)?.delete(socket.id); emitWatchers(id); });
  socket.on('bid', async ({ auction, amount }, ack) => {
    ack = typeof ack === 'function' ? ack : () => {};
    try { ack(await placeBid(auction, u, amount)); } catch (e) { console.error(e); ack({ error: 'Could not place bid' }); }
  });
  socket.on('ping:time', ack => typeof ack === 'function' && ack(Date.now()));
  socket.on('disconnect', () => { for (const [id, s] of watchers) if (s.delete(socket.id)) emitWatchers(id); });
});

// ---- Ticker: ends auctions on the server clock, and runs the demo bidders
setInterval(async () => {
  try {
    const due = await Auction.find({ status: 'live', endsAt: { $lte: new Date() } });
    for (const a of due) await finishAuction(a._id, false);
  } catch (e) { console.error(e); }
}, 1000);
setInterval(async () => {
  try {
    if (!io.engine.clientsCount) return; // demo bidders only act while someone is watching
    const live = await Auction.find({ status: 'live', demo: true, endsAt: { $gt: new Date(Date.now() + 5000) } });
    if (!live.length) return;
    const a = live[Math.floor(Math.random() * live.length)];
    const bots = await User.find({ isBot: true });
    const options = bots.filter(b => String(b._id) !== String(a.highBidder));
    if (!options.length) return;
    const bot = options[Math.floor(Math.random() * options.length)];
    await placeBid(a._id, bot, nextMin(a) + a.minIncrement * Math.floor(Math.random() * 3));
  } catch (e) { console.error(e); }
}, 7000);

// ---- Static client
const dist = path.join(__dirname, '../../client/dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^\/(?!api|socket\.io).*/, (req, res) => res.sendFile(path.join(dist, 'index.html')));
}
app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: 'Server error' }); });

// ---- Seed + start
async function seed() {
  if (process.env.RESEED) await Promise.all([User.deleteMany(), Auction.deleteMany(), Bid.deleteMany()]);
  if (await User.countDocuments()) return;
  const mk = (name, email, pw, role, color, isBot) => User.create({ name, email, passwordHash: bcrypt.hashSync(pw, 10), role, color, isBot: !!isBot });
  await Promise.all([
    mk('Admin', process.env.ADMIN_EMAIL || 'admin@bidwave.local', process.env.ADMIN_PASSWORD || 'admin123', 'admin', COLORS[4]),
    mk('Demo User', 'demo@bidwave.local', 'demo123', 'user', COLORS[0]),
    mk('Sara', 'sara@bidwave.local', 'sara123', 'user', COLORS[5]),
    mk('Nora (bot)', 'nora@bots.local', Math.random().toString(36), 'user', COLORS[1], true),
    mk('Karim (bot)', 'karim@bots.local', Math.random().toString(36), 'user', COLORS[2], true),
    mk('Layla (bot)', 'layla@bots.local', Math.random().toString(36), 'user', COLORS[3], true),
  ]);
  const items = [
    ['Vintage film camera', 'A restored 35mm rangefinder with leather case.', '📷', 30, 5, 6],
    ['Mechanical keyboard', 'Hot-swappable 75% board, tactile switches, PBT keycaps.', '⌨️', 20, 5, 9],
    ['Limited edition sneakers', 'Size 42, never worn, original box.', '👟', 60, 10, 12],
    ['Retro game console', 'Handheld console with 200 built-in classics.', '🎮', 25, 5, 15],
    ['Noise cancelling headphones', 'Over-ear, 30 hour battery, travel case.', '🎧', 45, 5, 20],
    ['Smart watch', 'AMOLED display, heart rate, GPS, two straps.', '⌚', 55, 10, 25],
  ];
  const hues = [20, 160, 280, 200, 340, 120];
  await Auction.insertMany(items.map(([title, description, emoji, startPrice, minIncrement, mins], i) => ({ title, description, emoji, hue: hues[i], startPrice, minIncrement, endsAt: new Date(Date.now() + mins * 60000), demo: true })));
  // a few opening bids so the board looks alive
  const bots = await User.find({ isBot: true });
  const list = await Auction.find();
  for (const [i, a] of list.entries()) {
    const bot = bots[i % bots.length];
    await placeBid(a._id, bot, a.startPrice + a.minIncrement * (i % 3));
  }
}

(async () => {
  let uri = process.env.MONGO_URI;
  if (!uri) {
    const { MongoMemoryServer } = require('mongodb-memory-server');
    uri = (await MongoMemoryServer.create()).getUri();
    console.log('No MONGO_URI set: using a temporary in-memory MongoDB (demo only).');
  }
  await mongoose.connect(uri);
  await seed();
  const port = process.env.PORT || 4000;
  server.listen(port, () => console.log('BidWave running on http://localhost:' + port));
})();
