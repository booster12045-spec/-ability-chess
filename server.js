const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const rooms = new Map();
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const waitingTime = 15 * 60 * 1000;
const activeTime = 2 * 60 * 60 * 1000;
const waitMs = 25000;

function reply(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}
function body(req) {
  return new Promise((resolve, reject) => {
    let text = '';
    req.on('data', chunk => {
      text += chunk;
      if (text.length > 200000) { reject(Error('Too large')); req.destroy(); }
    });
    req.on('end', () => { try { resolve(JSON.parse(text || '{}')); } catch { reject(Error('Invalid JSON')); } });
    req.on('error', reject);
  });
}
function roomCode() {
  let code;
  do { code = Array.from({ length: 6 }, () => alphabet[crypto.randomInt(alphabet.length)]).join(''); }
  while (rooms.has(code) || !/[A-Z]/.test(code) || !/[0-9]/.test(code));
  return code;
}
function ticket() { return crypto.randomBytes(24).toString('hex'); }
function notify(room, missing = false) {
  for (const finish of [...room.waiters]) finish(missing);
}
function findRoom(code) {
  const room = rooms.get(code);
  if (room && Date.now() - room.updated > (room.guest ? activeTime : waitingTime)) {
    clearTimeout(room.clockTimer);
    rooms.delete(code);
    notify(room, true);
    return null;
  }
  return room;
}
function validState(st) {
  return st && Array.isArray(st.board) && st.board.length === 64 &&
    (st.turn === 'w' || st.turn === 'b') && Number.isInteger(st.ply);
}
const durations = new Set([60, 180, 600, 1800]);
function clockView(room) {
  return { ...room.clock, serverNow: Date.now() };
}
function startClock(room) {
  clearTimeout(room.clockTimer);
  const c = room.clock;
  c.active = room.state.turn; c.deadline = Date.now() + c[c.active];
  room.clockTimer = setTimeout(() => expireClock(room), Math.max(1, c[c.active]));
  room.clockTimer.unref();
}
function expireClock(room) {
  const c = room.clock;
  if (!c.active || room.state.gameover) return;
  if (Date.now() < c.deadline) { startClockAtDeadline(room); return; }
  const loser = c.active;
  c[loser] = 0; c.active = null; c.deadline = null;
  room.state = { ...room.state, gameover: true, resultReason: 'timeout', timeoutSide: loser };
  room.revision++; room.updated = Date.now(); notify(room);
}
function startClockAtDeadline(room) {
  clearTimeout(room.clockTimer);
  room.clockTimer = setTimeout(() => expireClock(room), Math.max(1, room.clock.deadline - Date.now()));
  room.clockTimer.unref();
}
function settleClock(room) {
  const c = room.clock;
  if (!c.active) return;
  c[c.active] = Math.max(0, c.deadline - Date.now());
  if (!c[c.active]) expireClock(room);
  clearTimeout(room.clockTimer); c.active = null; c.deadline = null;
}
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/health') return reply(res, 200, { ok: true });
  if (url.pathname.startsWith('/api/')) {
    try {
      if (url.pathname === '/api/rooms' && req.method === 'POST') {
        const data = await body(req);
        if (!validState(data.state)) return reply(res, 400, { error: 'state' });
        const code = roomCode(), host = ticket();
        const seconds = durations.has(data.timeSeconds) ? data.timeSeconds : 600;
        const room = { host, guest: null, state: data.state, initialState: structuredClone(data.state),
          revision: 0, generation: 0, votes: new Set(), updated: Date.now(), waiters: new Set(),
          clock: { seconds, w: seconds*1000, b: seconds*1000, active: null, deadline: null } };
        rooms.set(code, room);
        return reply(res, 201, { code, token: host, role: 'host', revision: 0 });
      }
      const match = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]{6})(?:\/(join|state|rematch))?$/);
      if (!match) return reply(res, 404, { error: 'missing' });
      const [, code, action] = match;
      const room = findRoom(code);
      if (!room) return reply(res, 404, { error: 'missing' });
      if (room.clock.active && Date.now() >= room.clock.deadline) expireClock(room);
      if (action === 'join' && req.method === 'POST') {
        if (room.guest) return reply(res, 409, { error: 'full' });
        room.guest = ticket(); room.updated = Date.now(); room.revision++; startClock(room);
        notify(room);
        return reply(res, 200, { token: room.guest, role: 'guest', state: room.state, revision: room.revision,
          clock: clockView(room), generation: room.generation });
      }
      const token = req.headers['x-game-token'];
      const role = token === room.host ? 'host' : token && token === room.guest ? 'guest' : null;
      if (!role) return reply(res, 403, { error: 'participant' });
      if (!action && req.method === 'GET') {
        const since = url.searchParams.get('since');
        const respond = () => reply(res, 200, {
          connected: !!room.guest, revision: room.revision, clock: clockView(room),
          generation: room.generation, rematchVotes: [...room.votes],
          ...(since === String(room.revision) ? {} : { state: room.state })
        });
        if (since !== String(room.revision)) return respond();
        let timer;
        const cleanup = () => { clearTimeout(timer); room.waiters.delete(finish); };
        const finish = missing => {
          cleanup();
          if (res.destroyed) return;
          if (missing) reply(res, 404, { error: 'missing' });
          else respond();
        };
        room.waiters.add(finish);
        timer = setTimeout(() => finish(false), waitMs);
        res.on('close', cleanup);
        return;
      }
      if (!action && req.method === 'DELETE') {
        clearTimeout(room.clockTimer);
        rooms.delete(code);
        notify(room, true);
        return reply(res, 200, { ok: true });
      }
      if (action === 'rematch' && req.method === 'POST') {
        if (!room.guest || !room.state.gameover) return reply(res, 409, { error: 'turn' });
        room.votes.add(role); room.revision++; room.updated = Date.now();
        if (room.votes.size === 2) {
          room.state = structuredClone(room.initialState); room.generation++; room.votes.clear();
          const ms = room.clock.seconds * 1000;
          room.clock.w = ms; room.clock.b = ms; startClock(room);
        }
        notify(room);
        return reply(res, 200, { revision: room.revision, generation: room.generation });
      }
      if (action === 'state' && req.method === 'POST') {
        const data = await body(req);
        if (room.clock.active && Date.now() >= room.clock.deadline) expireClock(room);
        const expected = role === 'host' ? 'w' : 'b';
        if (!room.guest || room.state.gameover || !validState(data.state) || room.state.turn !== expected ||
            data.state.turn === expected || data.state.ply !== room.state.ply + 1 ||
            data.revision !== room.revision) return reply(res, 409, { error: 'turn' });
        settleClock(room);
        if (room.state.gameover) return reply(res, 409, { error: 'turn' });
        room.state = data.state; room.updated = Date.now(); room.revision++;
        if (!room.state.gameover) startClock(room);
        notify(room);
        return reply(res, 200, { revision: room.revision, clock: clockView(room) });
      }
      return reply(res, 405, { error: 'method' });
    } catch { return reply(res, 400, { error: 'request' }); }
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return reply(res, 405, { error: 'method' });
  const assets = {
    '/': ['ability-chess.html', 'text/html'],
    '/ability-chess.html': ['ability-chess.html', 'text/html'],
    '/app-modes.js': ['app-modes.js', 'text/javascript'],
    '/app-modes.css': ['app-modes.css', 'text/css']
  };
  const asset = assets[url.pathname];
  if (!asset) return reply(res, 404, { error: 'missing' });
  res.writeHead(200, { 'content-type': asset[1] + '; charset=utf-8', 'cache-control': 'no-store' });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(path.join(__dirname, asset[0])).pipe(res);
});
setInterval(() => { for (const code of rooms.keys()) findRoom(code); }, 60000).unref();
const port = Number(process.env.PORT || 4329);
server.listen(port, '0.0.0.0', () => console.log('능력 체스 http://localhost:' + port));
