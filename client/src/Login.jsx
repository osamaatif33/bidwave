import { useState } from 'react';
import { api, setToken } from './api.js';

const DEMOS = [
  { label: 'Demo user', email: 'demo@bidwave.local', password: 'demo123' },
  { label: 'Sara', email: 'sara@bidwave.local', password: 'sara123' },
  { label: 'Admin', email: 'admin@bidwave.local', password: 'admin123' },
];

export default function Login({ onAuth }) {
  const [mode, setMode] = useState('login');
  const [f, setF] = useState({ name: '', email: '', password: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  async function go(body, m = mode) {
    setErr(''); setBusy(true);
    try { const r = await api('/auth/' + m, { method: 'POST', body }); setToken(r.token); onAuth(r.user); }
    catch (e) { setErr(e.message); } finally { setBusy(false); }
  }
  return (
    <div className="auth">
      <div className="auth-card">
        <div className="logo"><span className="wave">≋</span>BidWave</div>
        <p className="muted">Live auctions. Every bid, countdown and winner updates instantly for everyone.</p>
        <form onSubmit={e => { e.preventDefault(); go(f); }}>
          {mode === 'register' && <input placeholder="Display name" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} required maxLength={30} />}
          <input type="email" placeholder="Email" value={f.email} onChange={e => setF({ ...f, email: e.target.value })} required />
          <input type="password" placeholder="Password (6+ characters)" value={f.password} onChange={e => setF({ ...f, password: e.target.value })} required minLength={6} />
          {err && <div className="error">{err}</div>}
          <button className="primary" disabled={busy}>{mode === 'login' ? 'Log in' : 'Create account'}</button>
        </form>
        <button className="link" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setErr(''); }}>
          {mode === 'login' ? 'New here? Create an account' : 'Have an account? Log in'}
        </button>
        <div className="demo">
          <div className="muted small">Demo logins (open two tabs as different users and bid against each other)</div>
          <div className="demo-row">
            {DEMOS.map(d => <button key={d.email} className="chip" onClick={() => go({ email: d.email, password: d.password }, 'login')}>{d.label}</button>)}
          </div>
        </div>
      </div>
    </div>
  );
}
