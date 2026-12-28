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
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/health') return reply(res, 200, { ok: true });
  if (url.pathname.startsWith('/api/')) {
    try {
      if (url.pathname === '/api/rooms' && req.method === 'POST') {
        const data = await body(req);
        if (!validState(data.state)) return reply(res, 400, { error: 'state' });
        const code = roomCode(), host = ticket();
        rooms.set(code, { host, guest: null, state: data.state, revision: 0, updated: Date.now(), waiters: new Set() });
        return reply(res, 201, { code, token: host, role: 'host', revision: 0 });
      }
      const match = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]{6})(?:\/(join|state))?$/);
      if (!match) return reply(res, 404, { error: 'missing' });
      const [, code, action] = match;
      const room = findRoom(code);
      if (!room) return reply(res, 404, { error: 'missing' });
      if (action === 'join' && req.method === 'POST') {
        if (room.guest) return reply(res, 409, { error: 'full' });
        room.guest = ticket(); room.updated = Date.now(); room.revision++;
        notify(room);
        return reply(res, 200, { token: room.guest, role: 'guest', state: room.state, revision: room.revision });
      }
      const token = req.headers['x-game-token'];
      const role = token === room.host ? 'host' : token && token === room.guest ? 'guest' : null;
      if (!role) return reply(res, 403, { error: 'participant' });
      if (!action && req.method === 'GET') {
        const since = url.searchParams.get('since');
        const respond = () => reply(res, 200, {
          connected: !!room.guest, revision: room.revision,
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
        rooms.delete(code);
        notify(room, true);
        return reply(res, 200, { ok: true });
      }
      if (action === 'state' && req.method === 'POST') {
        const data = await body(req);
        const expected = role === 'host' ? 'w' : 'b';
        if (!room.guest || !validState(data.state) || room.state.turn !== expected ||
            data.state.turn === expected || data.state.ply !== room.state.ply + 1 ||
            data.revision !== room.revision) return reply(res, 409, { error: 'turn' });
        room.state = data.state; room.updated = Date.now(); room.revision++;
        notify(room);
        return reply(res, 200, { revision: room.revision });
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
