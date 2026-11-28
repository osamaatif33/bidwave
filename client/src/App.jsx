import { useEffect, useRef, useState, useCallback } from 'react';
import { io } from 'socket.io-client';
import { api, getToken, setToken } from './api.js';
import Login from './Login.jsx';

const money = n => '$' + Number(n || 0).toLocaleString();
const nextMin = a => (a.bidCount ? a.currentBid + a.minIncrement : a.startPrice);
const art = a => ({ background: `linear-gradient(135deg, hsl(${a.hue} 80% 62%), hsl(${(a.hue + 50) % 360} 75% 38%))` });
const fmt = ms => {
  if (ms <= 0) return '00:00';
  const s = Math.ceil(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  const p = n => String(n).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(x)}` : `${p(m)}:${p(x)}`;
};

function Countdown({ endsAt, offset, ended }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick(n => n + 1), 250); return () => clearInterval(t); }, []);
  const left = new Date(endsAt).getTime() - (Date.now() + offset);
  if (ended || left <= 0) return <span className="count ended">Ended</span>;
  return <span className={'count' + (left < 30000 ? ' hot' : '')}>{fmt(left)}</span>;
}

export default function App() {
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!getToken()) return setReady(true);
    api('/me').then(setUser).catch(() => setToken(null)).finally(() => setReady(true));
  }, []);
  if (!ready) return <div className="center muted">Loading…</div>;
  if (!user) return <Login onAuth={setUser} />;
  return <Board user={user} onLogout={() => { setToken(null); setUser(null); }} />;
}

function Board({ user, onLogout }) {
  const [auctions, setAuctions] = useState([]);
  const [openId, setOpenId] = useState(null);
  const [bids, setBids] = useState([]);
  const [watching, setWatching] = useState(0);
  const [offset, setOffset] = useState(0);
  const [online, setOnline] = useState(false);
  const [toasts, setToasts] = useState([]);
  const [flash, setFlash] = useState({});
  const [view, setView] = useState('auctions');
  const sock = useRef(null);
  const openRef = useRef(null);
  openRef.current = openId;
  const userId = String(user.id);

  const toast = useCallback((text, kind = 'info') => {
    const id = Math.random();
    setToasts(t => [...t, { id, text, kind }]);
    setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), 4000);
  }, []);
  const bump = id => { setFlash(f => ({ ...f, [id]: Date.now() })); setTimeout(() => setFlash(f => (Date.now() - f[id] >= 900 ? { ...f, [id]: 0 } : f)), 1000); };

  const upsert = a => setAuctions(list => {
    const i = list.findIndex(x => x.id === a.id);
    if (i < 0) return [...list, a];
    const n = list.slice(); n[i] = { ...list[i], ...a }; return n;
  });

  useEffect(() => {
    api('/auctions').then(r => { setAuctions(r.auctions); setOffset(r.now - Date.now()); });
    const s = io({ auth: { token: getToken() } });
    sock.current = s;
    s.on('connect', () => { setOnline(true); if (openRef.current) s.emit('auction:join', openRef.current); });
    s.on('disconnect', () => setOnline(false));
    s.on('hello', ({ now }) => setOffset(now - Date.now()));
    s.on('auction:created', a => { upsert(a); toast('New auction: ' + a.title); });
    s.on('auction:deleted', ({ id }) => { setAuctions(l => l.filter(a => a.id !== id)); if (openRef.current === id) setOpenId(null); });
    s.on('auction:update', a => {
      setAuctions(list => {
        const prev = list.find(x => x.id === a.id);
        if (prev && prev.highBidder === userId && a.highBidder !== userId) toast(`You were outbid on ${a.title}: now ${money(a.currentBid)}`, 'warn');
        return list;
      });
      upsert(a); bump(a.id);
      if (a.extended && openRef.current === a.id) toast('Last-second bid: 15s added to the clock', 'info');
    });
    s.on('auction:ended', a => {
      upsert(a);
      if (a.highBidder === userId) toast(`You won ${a.title} for ${money(a.currentBid)}!`, 'win');
      else if (openRef.current === a.id) toast(`${a.title} sold to ${a.winnerName || 'nobody'} for ${money(a.currentBid)}`);
    });
    s.on('bid:new', b => setBids(l => (l.some(x => x.id === b.id) ? l : [b, ...l].slice(0, 30))));
    s.on('watchers', ({ auction, count }) => { if (auction === openRef.current) setWatching(count); });
    return () => s.close();
  }, []);

  function open(id) {
    const s = sock.current;
    if (openRef.current && openRef.current !== id) s.emit('auction:leave', openRef.current);
    setOpenId(id); setBids([]); setWatching(0);
    s.emit('auction:join', id);
    api('/auctions/' + id).then(r => { setBids(r.bids); upsert(r.auction); setOffset(r.now - Date.now()); });
  }
  function close() { sock.current.emit('auction:leave', openId); setOpenId(null); }

  const open_ = auctions.find(a => a.id === openId);
  const live = auctions.filter(a => a.status === 'live');
  const ended = auctions.filter(a => a.status === 'ended');
  const sorted = [...live].sort((a, b) => new Date(a.endsAt) - new Date(b.endsAt));
  const mine = auctions.filter(a => a.status === 'live' && a.highBidder === userId).length;

  return (
    <div className="shell">
      <header className="nav">
        <div className="logo"><span className="wave">≋</span>BidWave</div>
        <nav>
          <button className={view === 'auctions' ? 'tab on' : 'tab'} onClick={() => { setView('auctions'); setOpenId(null); }}>Auctions</button>
          {user.role === 'admin' && <button className={view === 'admin' ? 'tab on' : 'tab'} onClick={() => setView('admin')}>Admin</button>}
        </nav>
        <span className={'status ' + (online ? 'on' : 'off')}>{online ? 'Live' : 'Reconnecting…'}</span>
        <span className="muted who">{user.name}</span>
        <button className="link" onClick={onLogout}>Log out</button>
      </header>
      <div className="toasts">{toasts.map(t => <div key={t.id} className={'toast ' + t.kind}>{t.text}</div>)}</div>

      {view === 'admin' && user.role === 'admin' ? <Admin auctions={auctions} toast={toast} /> : open_ ? (
        <Detail a={open_} bids={bids} watching={watching} offset={offset} user={user} sock={sock.current} onBack={close} flash={flash[open_.id]} toast={toast} />
      ) : (
        <main className="wrap">
          <div className="hero-row">
            <div><h1>Live auctions</h1><p className="muted">{live.length} live now{mine ? ` · you are winning ${mine}` : ''}. Prices and clocks update the moment anyone bids.</p></div>
          </div>
          <div className="grid">
            {sorted.map(a => <Card key={a.id} a={a} offset={offset} flash={flash[a.id]} mine={a.highBidder === userId} onOpen={() => open(a.id)} />)}
          </div>
          {ended.length > 0 && <><h2>Recently ended</h2>
            <div className="grid">{ended.slice(0, 6).map(a => <Card key={a.id} a={a} offset={offset} onOpen={() => open(a.id)} />)}</div></>}
        </main>
      )}
    </div>
  );
}

function Card({ a, offset, flash, mine, onOpen }) {
  const ended = a.status === 'ended';
  return (
    <button className={'card' + (flash ? ' flash' : '') + (ended ? ' done' : '')} onClick={onOpen}>
      <div className="art" style={art(a)}><span>{a.emoji}</span><Countdown endsAt={a.endsAt} offset={offset} ended={ended} /></div>
      <div className="card-body">
        <b>{a.title}</b>
        <div className="row"><span className="price">{money(a.bidCount ? a.currentBid : a.startPrice)}</span><span className="muted small">{a.bidCount} bid{a.bidCount === 1 ? '' : 's'}</span></div>
        <div className="muted small">{ended ? (a.winnerName ? 'Won by ' + a.winnerName : 'No bids') : a.highBidderName ? (mine ? 'You are winning' : 'Leading: ' + a.highBidderName) : 'No bids yet'}</div>
      </div>
    </button>
  );
}

function Detail({ a, bids, watching, offset, user, sock, onBack, flash, toast }) {
  const ended = a.status === 'ended';
  const min = nextMin(a);
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const mine = a.highBidder === String(user.id);
  function bid(v) {
    const val = Math.floor(Number(v));
    setErr(''); setBusy(true);
    sock.emit('bid', { auction: a.id, amount: val }, r => {
      setBusy(false);
      if (r.error) { setErr(r.error); if (r.auction) setAmount(''); }
      else { setAmount(''); toast('Bid placed: ' + money(val)); }
    });
  }
  return (
    <main className="wrap detail">
      <button className="link" onClick={onBack}>← All auctions</button>
      <div className="d-grid">
        <div className="d-art" style={art(a)}><span>{a.emoji}</span></div>
        <div className="d-info">
          <h1>{a.title}</h1>
          <p className="muted">{a.description}</p>
          <div className={'bigprice' + (flash ? ' flash' : '')}>
            <div className="muted small">{a.bidCount ? 'Current bid' : 'Starting price'}</div>
            <div className="amount">{money(a.bidCount ? a.currentBid : a.startPrice)}</div>
            <div className="small">{ended ? (a.winnerName ? `Sold to ${a.winnerName}` : 'Ended with no bids') : a.highBidderName ? (mine ? 'You are the highest bidder' : 'Leading: ' + a.highBidderName) : 'Be the first to bid'}</div>
          </div>
          <div className="clock-row"><div><div className="muted small">Time left</div><Countdown endsAt={a.endsAt} offset={offset} ended={ended} /></div><div className="muted small">👁 {watching} watching · {a.bidCount} bids</div></div>
          {!ended && (
            <div className="bidbox">
              <div className="quick">
                <button className="chip" disabled={busy || mine} onClick={() => bid(min)}>Bid {money(min)}</button>
                <button className="chip" disabled={busy || mine} onClick={() => bid(min + a.minIncrement)}>{money(min + a.minIncrement)}</button>
                <button className="chip" disabled={busy || mine} onClick={() => bid(min + a.minIncrement * 3)}>{money(min + a.minIncrement * 3)}</button>
              </div>
              <form onSubmit={e => { e.preventDefault(); bid(amount || min); }} className="custom">
                <input type="number" min={min} placeholder={`Your max, min ${money(min)}`} value={amount} onChange={e => setAmount(e.target.value)} />
                <button className="primary" disabled={busy || mine}>Place bid</button>
              </form>
              {err && <div className="error">{err}</div>}
              <div className="muted small">Minimum next bid {money(min)}. A bid in the last 15 seconds adds 15 seconds to the clock.</div>
            </div>
          )}
          <h3>Bid history</h3>
          <ul className="history">
            {bids.length === 0 && <li className="muted">No bids yet.</li>}
            {bids.map((b, i) => <li key={b.id} className={i === 0 ? 'top' : ''}><span className="dotc" style={{ background: b.color }} /><span className="nm">{b.userName}</span><span className="muted small">{new Date(b.createdAt).toLocaleTimeString()}</span><b>{money(b.amount)}</b></li>)}
          </ul>
        </div>
      </div>
    </main>
  );
}

function Admin({ auctions, toast }) {
  const [stats, setStats] = useState(null);
  const [f, setF] = useState({ title: '', description: '', emoji: '🎁', startPrice: 20, minIncrement: 5, minutes: 5 });
  const loadStats = () => api('/stats').then(setStats).catch(() => {});
  useEffect(() => { loadStats(); const t = setInterval(loadStats, 4000); return () => clearInterval(t); }, []);
  async function create(e) {
    e.preventDefault();
    try { await api('/auctions', { method: 'POST', body: f }); toast('Auction created'); setF({ ...f, title: '', description: '' }); loadStats(); }
    catch (er) { toast(er.message, 'warn'); }
  }
  const act = (fn, msg) => fn().then(() => { toast(msg); loadStats(); }).catch(er => toast(er.message, 'warn'));
  return (
    <main className="wrap">
      <h1>Admin dashboard</h1>
      {stats && <div className="stats">
        <div><b>{stats.live}</b><span className="muted small">live auctions</span></div>
        <div><b>{stats.ended}</b><span className="muted small">ended</span></div>
        <div><b>{stats.bids}</b><span className="muted small">total bids</span></div>
        <div><b>{stats.users}</b><span className="muted small">users</span></div>
        <div><b>{stats.watching}</b><span className="muted small">connected now</span></div>
      </div>}
      <form className="panel create" onSubmit={create}>
        <h3>New auction</h3>
        <input placeholder="Title" value={f.title} onChange={e => setF({ ...f, title: e.target.value })} required maxLength={60} />
        <input placeholder="Description" value={f.description} onChange={e => setF({ ...f, description: e.target.value })} maxLength={300} />
        <div className="three">
          <label>Emoji<input value={f.emoji} onChange={e => setF({ ...f, emoji: e.target.value })} maxLength={4} /></label>
          <label>Start price<input type="number" min="1" value={f.startPrice} onChange={e => setF({ ...f, startPrice: e.target.value })} /></label>
          <label>Min increment<input type="number" min="1" value={f.minIncrement} onChange={e => setF({ ...f, minIncrement: e.target.value })} /></label>
          <label>Minutes<input type="number" min="1" max="1440" value={f.minutes} onChange={e => setF({ ...f, minutes: e.target.value })} /></label>
        </div>
        <button className="primary">Start auction</button>
      </form>
      <div className="panel">
        <h3>All auctions</h3>
        <table><thead><tr><th>Item</th><th>Status</th><th>Bid</th><th>Leader</th><th></th></tr></thead><tbody>
          {auctions.map(a => <tr key={a.id}><td>{a.emoji} {a.title}</td><td>{a.status}</td><td>{money(a.bidCount ? a.currentBid : a.startPrice)}</td><td>{a.highBidderName || '-'}</td>
            <td className="acts">{a.status === 'live' && <button className="link" onClick={() => act(() => api(`/auctions/${a.id}/end`, { method: 'POST' }), 'Auction ended')}>End now</button>}
              <button className="link danger" onClick={() => act(() => api('/auctions/' + a.id, { method: 'DELETE' }), 'Auction deleted')}>Delete</button></td></tr>)}
        </tbody></table>
      </div>
    </main>
  );
}
