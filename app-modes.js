// Each player's board is shown from their own side.
let gameMode = 'menu', onlineMode = false, myColor = 'w', aiDifficulty = 1;
let offlineSide = 0, offlineHands = [], room = null, pollTimer = null;
let sending = false, awardedRound = 0;

function otherColor(c) { return c === 'w' ? 'b' : 'w'; }
function mirrorSquare(i) { return i == null || i < 0 ? i : (7 - Math.floor(i / 8)) * 8 + i % 8; }
function snapshot() {
  const cleanEffects = effects.map(e => {
    const copy = { ...e };
    if (e.kind === 'poison') {
      copy.at = e.target ? board.indexOf(e.target) : e.at;
      delete copy.target;
    }
    return copy;
  });
  return { board, turn, ply, gameover, last, enPassant, effects: cleanEffects, history, captures };
}
function mirrorState(s) {
  const flipPiece = p => p ? { ...p, c: otherColor(p.c),
    markedBy: p.markedBy == null ? p.markedBy : mirrorSquare(p.markedBy) } : null;
  const b = Array(64).fill(null);
  s.board.forEach((p, i) => { b[mirrorSquare(i)] = flipPiece(p); });
  return {
    board: b, turn: otherColor(s.turn), ply: s.ply, gameover: s.gameover,
    last: s.last ? { from: mirrorSquare(s.last.from), to: mirrorSquare(s.last.to) } : null,
    enPassant: s.enPassant ? { target: mirrorSquare(s.enPassant.target),
      victim: mirrorSquare(s.enPassant.victim), capturer: otherColor(s.enPassant.capturer) } : null,
    effects: (s.effects || []).map(e => ({ ...e, at: mirrorSquare(e.at),
      owner: e.owner ? otherColor(e.owner) : e.owner })),
    history: (s.history || []).map(flipPiece),
    captures: { w: (s.captures?.b || []).map(flipPiece), b: (s.captures?.w || []).map(flipPiece) }
  };
}
function loadSnapshot(s) {
  board = s.board; turn = s.turn; ply = s.ply; gameover = s.gameover;
  last = s.last || null; enPassant = s.enPassant || null;
  history = s.history || []; captures = s.captures || { w: [], b: [] };
  effects = (s.effects || []).map(e => e.kind === 'poison' && board[e.at]
    ? { ...e, target: board[e.at] } : e);
  selected = null; legal = []; chosen = -1; mode = null; pendingShotTarget = -1;
}
function updateRoundCards() {
  rounds = Math.floor(ply / 2);
  if (rounds > 0 && rounds % 3 === 0 && awardedRound !== rounds) {
    awardedRound = rounds;
    hand.push(drawOne());
    say('3라운드가 끝나 카드 1장을 받았어요.', 'cardlog');
  }
}
function checkNextPlayer() {
  if (gameover) return;
  if (kingInCheck(turn)) say((turn === 'w' ? '백' : '흑') + ' 킹 체크!', 'cardlog');
  if (!hasAnyMove(turn)) {
    gameover = true;
    say(kingInCheck(turn) ? '체크메이트!' : '더 이상 이동할 수 없어 무승부입니다.', 'cardlog');
  }
}
function finishOfflineTurn() {
  ply++; tickBlastTurn(); turn = 'b'; selected = null; legal = []; chosen = -1;
  if (ply % 2 === 0) tickEffects();
  checkNextPlayer();
  offlineHands[offlineSide] = hand;
  offlineSide = 1 - offlineSide;
  loadSnapshot(mirrorState(snapshot()));
  hand = offlineHands[offlineSide];
  rounds = Math.floor(ply / 2);
  if (ply > 0 && ply % 6 === 0) {
    offlineHands[0].push(drawOne()); offlineHands[1].push(drawOne());
  }
  render(); updateModeLabels();
}
function finishOnlineTurn() {
  ply++; tickBlastTurn(); turn = 'b'; selected = null; legal = []; chosen = -1;
  if (ply % 2 === 0) tickEffects();
  updateRoundCards(); checkNextPlayer(); render(); updateModeLabels();
  sendOnlineState();
}
function updateModeLabels() {
  if (gameMode === 'offline') {
    el('modePill').textContent = '오프라인 2인';
    el('status').textContent = gameover ? '게임 종료' : '플레이어 ' + (offlineSide + 1) + ' 차례';
    el('substatus').textContent = '기물을 선택하거나 카드를 사용하세요';
  } else if (gameMode === 'online') {
    el('modePill').textContent = '온라인 대전 · ' + (room?.code || '');
    el('status').textContent = gameover ? '게임 종료' : turn === 'w' ? '내 차례' : '상대 차례';
    el('substatus').textContent = gameover ? '게임이 끝났어요' :
      turn === 'w' ? '기물을 선택하거나 카드를 사용하세요' : '상대가 수를 두고 있어요';
  } else if (gameMode === 'ai') {
    el('modePill').textContent = 'AI 대전 · ' + levels[aiDifficulty - 1];
  }
  const blackLabel = el('turnBlack')?.parentElement?.querySelector('small');
  if (blackLabel) blackLabel.textContent = gameMode === 'ai' ? 'AI' : '상대';
}
const originalRender = render;
render = function () { originalRender(); updateModeLabels(); };
const levels = ['입문', '쉬움', '보통', '어려움', '최고 난도'];
function positionValue() {
  let value = 0;
  for (let i = 0; i < 64; i++) {
    const p = board[i]; if (!p) continue;
    const [x, y] = xy(i), sign = p.c === 'b' ? 1 : -1;
    const center = 3.5 - (Math.abs(x - 3.5) + Math.abs(y - 3.5)) / 2;
    value += sign * ((p.t === 'k' ? 0 : pieceValue[p.t] || 1) * 100 + center * 4);
  }
  return value;
}
function withMove(m, fn) {
  const oldBoard = board, oldEP = enPassant;
  board = board.slice();
  const [a, b] = m;
  board[b] = board[a]; board[a] = null; enPassant = null;
  try { return fn(); } finally { board = oldBoard; enPassant = oldEP; }
}
function rankedMoves(color) {
  const result = [];
  for (let i = 0; i < 64; i++) if (board[i]?.c === color) {
    for (const j of legalMoves(i)) result.push([i, j]);
  }
  return result;
}
function chooseAiMove(moves) {
  if (aiDifficulty === 1) return moves[Math.floor(Math.random() * moves.length)];
  const scored = moves.map(m => {
    const capture = board[m[1]];
    const base = withMove(m, () => positionValue());
    return { m, value: base + (capture ? (pieceValue[capture.t] || 1) * 25 : 0) };
  }).sort((a, b) => b.value - a.value);
  if (aiDifficulty === 2) {
    const n = Math.min(5, scored.length);
    return scored[Math.floor(Math.random() * n)].m;
  }
  if (aiDifficulty === 3) return scored[0].m;
  let best = scored[0].m, bestValue = -Infinity;
  const candidates = scored.slice(0, aiDifficulty === 5 ? 12 : 8);
  for (const candidate of candidates) {
    const value = withMove(candidate.m, () => {
      const replies = rankedMoves('w');
      if (!replies.length) return positionValue() + 500;
      let worst = Infinity;
      for (const reply of replies) {
        const v = withMove(reply, () => {
          if (aiDifficulty < 5) return positionValue();
          const responses = rankedMoves('b');
          let bestResponse = positionValue();
          for (const response of responses) bestResponse = Math.max(bestResponse, withMove(response, positionValue));
          return bestResponse;
        });
        worst = Math.min(worst, v);
      }
      return worst;
    });
    if (value > bestValue) { bestValue = value; best = candidate.m; }
  }
  return best;
}

const modeScreen = document.createElement('div');
modeScreen.className = 'mode-screen';
document.body.appendChild(modeScreen);
const controlArt = {
  ai: '<rect x="7" y="10" width="18" height="14" rx="5"/><path d="M16 10V6m-2 0h4M11 19h10M5 15v5m22-5v5"/><circle cx="12" cy="15" r="1"/><circle cx="20" cy="15" r="1"/>',
  friends: '<circle cx="11" cy="10" r="4"/><circle cx="22" cy="12" r="3.5"/><path d="M3 25c0-6 4-9 8-9s8 3 8 9m0-8c5-1 10 3 10 8"/>',
  offline: '<rect x="5" y="5" width="22" height="22" rx="3"/><path d="M12 5v22m8-22v22M5 12h22M5 20h22"/><path d="m5 5 7 7m0 0 8 8m0 0 7 7"/>',
  online: '<circle cx="16" cy="16" r="12"/><ellipse cx="16" cy="16" rx="5" ry="12"/><path d="M4 16h24M7 9h18M7 23h18"/>',
  code: '<rect x="4" y="8" width="24" height="16" rx="4"/><path d="m11 13-4 3 4 3m10-6 4 3-4 3m-3-8-4 12"/>',
  share: '<circle cx="23" cy="6" r="3"/><circle cx="8" cy="16" r="3"/><circle cx="23" cy="26" r="3"/><path d="m11 14 9-6m-9 10 9 6"/>',
  trash: '<path d="M6 9h20M12 9V5h8v4m-11 0 2 18h10l2-18m-8 4v10m4-10v10"/>',
  sound: '<path d="M5 13h6l7-6v18l-7-6H5zM22 12q5 4 0 8m3-12q9 8 0 16"/>',
  restart: '<path d="M7 12a10 10 0 1 1 0 9M7 5v7h7"/>',
  ability: '<path d="m18 3-12 16h9l-1 10 12-17h-9z"/>',
  back: '<path d="m15 6-10 10 10 10m-10-10h22"/>',
  level: '<path d="M5 25v-5m7 5V15m7 10V10m7 15V5"/>',
  check: '<path d="m6 16 7 8L27 8"/>'
};
function controlIcon(kind) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 32 32'); svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('control-icon'); svg.innerHTML = controlArt[kind] || controlArt.check;
  return svg;
}
function menuIconKind(label) {
  return ({'AI 대전':'ai','친구랑':'friends','오프라인':'offline','온라인':'online',
    '방코드 입력':'code','방 입장':'code','공유하기':'share','방 없애기':'trash',
    '확인':'check'})[label] || (levels.includes(label) ? 'level' : 'check');
}
function decorateControl(button, kind) {
  if (!button || button.querySelector('.control-icon')) return;
  button.classList.add('illustrated-control'); button.prepend(controlIcon(kind));
}
function menuIllustration() {
  const art = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  art.setAttribute('viewBox', '0 0 360 130'); art.setAttribute('aria-hidden', 'true');
  art.classList.add('menu-illustration');
  art.innerHTML = '<defs><pattern id="artBoard" width="32" height="32" patternUnits="userSpaceOnUse"><rect width="32" height="32" fill="#b9a475"/><path d="M0 0h16v16H0zm16 16h16v16H16z" fill="#43554d"/></pattern></defs><circle cx="180" cy="59" r="52" fill="#b49b62" opacity=".12"/><g transform="translate(74 82) skewX(-30) scale(1 .55)"><rect width="240" height="80" rx="3" fill="url(#artBoard)" stroke="#d2ba80" stroke-width="3"/></g><text x="180" y="84" text-anchor="middle" font-family="Georgia,serif" font-size="86" fill="#e1c888" stroke="#77613a" stroke-width="1">♞</text><path d="m72 35 3 7 7 3-7 3-3 7-3-7-7-3 7-3zm211 12 2 5 5 2-5 2-2 5-2-5-5-2 5-2z" fill="#d6ba74"/>';
  return art;
}
function menu(title, description, options = [], back = null) {
  document.body.classList.add('in-menu'); modeScreen.hidden = false;
  modeScreen.replaceChildren();
  const box = document.createElement('section'); box.className = 'mode-box';
  if (options.some(([label]) => label === 'AI 대전')) box.appendChild(menuIllustration());
  const h = document.createElement('h2'); h.textContent = title; box.appendChild(h);
  if (description) { const p = document.createElement('p'); p.textContent = description; box.appendChild(p); }
  const list = document.createElement('div'); list.className = 'mode-options'; box.appendChild(list);
  for (const [label, action] of options) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = label;
    decorateControl(b, menuIconKind(label));
    b.onclick = action; list.appendChild(b);
  }
  if (back) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'mode-back';
    b.textContent = '뒤로'; decorateControl(b, 'back'); b.onclick = back; box.appendChild(b);
  }
  modeScreen.appendChild(box);
  return box;
}
function showBoard() { modeScreen.hidden = true; document.body.classList.remove('in-menu'); render(); }
function stopPolling() { if (pollTimer) pollTimer.abort(); pollTimer = null; }
function home() {
  stopPolling(); room = null; sending = false;
  gameMode = 'menu'; onlineMode = false;
  const url = new URL(location.href);
  if (url.searchParams.has('room')) { url.searchParams.delete('room'); window.history.replaceState(null, '', url); }
  menu('능력 체스', '대전 방식을 선택하세요.', [
    ['AI 대전', aiMenu], ['친구랑', friendMenu]
  ]);
}
function aiMenu() {
  menu('AI 대전', '난이도를 선택하세요.', levels.map((name, i) =>
    [name, () => timeMenu(() => startAi(i + 1), aiMenu)]), home);
}
function startAi(level) {
  gameMode = 'ai'; onlineMode = false; aiDifficulty = level;
  awardedRound = 0; initial(); showBoard();
}
function friendMenu() {
  menu('친구랑', '같은 기기에서 하거나 온라인으로 연결하세요.', [
    ['오프라인', () => timeMenu(startOffline, friendMenu)],
    ['온라인', () => timeMenu(createRoom, friendMenu)], ['방코드 입력', codeMenu]
  ], home);
}
function startOffline() {
  gameMode = 'offline'; onlineMode = false; offlineSide = 0;
  initial(); offlineHands = [hand, drawHand()]; showBoard();
}
async function api(path, method = 'GET', data = null, token = null, signal = undefined) {
  if (location.protocol === 'file:') throw Error('server');
  const headers = {};
  if (data) headers['content-type'] = 'application/json';
  if (token) headers['x-game-token'] = token;
  const res = await fetch('/api/rooms' + path, { method, headers,
    body: data ? JSON.stringify(data) : undefined, cache: 'no-store', signal });
  const result = await res.json();
  if (!res.ok) throw Error(result.error || 'server');
  return result;
}
function messageMenu(message) {
  const box = menu('능력 체스', null, [['확인', home]]);
  const p = document.createElement('p'); p.className = 'mode-message'; p.textContent = message;
  box.insertBefore(p, box.querySelector('.mode-options'));
}
const expiredMessage = '이 게임의 수락 시간이 만료되었습니다';
const missingMessage = '해당 코드의 방이 없습니다. 방의 코드를 다시 확인 하거나 게임 수락 시간이 만료 되지않았는지 확인해주세요';
function codeMenu() {
  const box = menu('방코드 입력', '친구에게 받은 6자리 코드를 입력하세요.', [], friendMenu);
  const input = document.createElement('input'); input.maxLength = 6; input.placeholder = 'ABC123';
  input.setAttribute('aria-label', '방 코드'); input.autocomplete = 'off';
  input.oninput = () => { input.value = input.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6); };
  box.insertBefore(input, box.querySelector('.mode-options'));
  const b = document.createElement('button'); b.textContent = '방 입장';
  decorateControl(b, 'code');
  b.onclick = () => joinRoom(input.value, false);
  box.querySelector('.mode-options').appendChild(b);
  input.onkeydown = e => { if (e.key === 'Enter') b.click(); };
  input.focus();
}
async function createRoom() {
  gameMode = 'online'; onlineMode = true; awardedRound = 0; initial();
  menu('온라인 방 만들기', '방을 준비하고 있어요.');
  try {
    const result = await api('', 'POST', { state: snapshot(), timeSeconds });
    room = { ...result, waiting: true, generation: 0 };
    waitingMenu(); startPolling();
  } catch { messageMenu('온라인 방을 만들 수 없습니다. 웹앱 서버 연결을 확인해 주세요.'); }
}
function waitingMenu() {
  const box = menu('온라인 대전', '아래 코드나 공유 버튼으로 친구를 초대하세요.', [
    ['공유하기', shareRoom], ['방 없애기', deleteRoom]
  ]);
  const code = document.createElement('div'); code.className = 'room-code'; code.textContent = room.code;
  const slots = document.createElement('div'); slots.className = 'room-slots';
  slots.innerHTML = '<div class="room-slot">나 · 준비됨</div><div class="room-slot waiting">상대방 대기중<span class="wait-dots"><i>.</i><i>.</i><i>.</i></span></div>';
  box.insertBefore(code, box.querySelector('.mode-options'));
  box.insertBefore(slots, box.querySelector('.mode-options'));
}
async function shareRoom() {
  if (!room) return;
  const url = new URL(location.href); url.search = ''; url.hash = ''; url.searchParams.set('room', room.code);
  const text = '친구와의 체스 게임에 참여하세요';
  if (navigator.share) {
    try { await navigator.share({ title: '능력 체스', text, url: url.href }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(text + '\n' + url.href); notice('초대 문구와 링크를 복사했어요.'); }
  catch { window.prompt('초대 문구와 링크를 복사하세요.', text + '\n' + url.href); }
}
async function deleteRoom() {
  if (!room) return home();
  try { await api('/' + room.code, 'DELETE', null, room.token); }
  catch (e) { if (e.message !== 'missing') { notice('방을 없애지 못했어요. 다시 시도하세요.'); return; } }
  home();
}
async function joinRoom(code, fromLink) {
  if (!/^[A-Z0-9]{6}$/.test(code)) return messageMenu(fromLink ? expiredMessage : missingMessage);
  menu('방 입장', '방에 연결하고 있어요.');
  try {
    const result = await api('/' + code + '/join', 'POST');
    gameMode = 'online'; onlineMode = true; awardedRound = 0; initial();
    room = { code, token: result.token, role: 'guest', revision: result.revision, waiting: false,
      generation: result.generation };
    receiveRoomClock(result, room);
    loadSnapshot(mirrorState(result.state)); showBoard(); startPolling();
    const url = new URL(location.href); url.searchParams.delete('room'); window.history.replaceState(null, '', url);
  } catch { messageMenu(fromLink ? expiredMessage : missingMessage); }
}
function startPolling() {
  stopPolling();
  if (!room || document.hidden) return;
  const controller = new AbortController();
  pollTimer = controller;
  pollRoom(controller);
}
async function pollRoom(controller) {
  const current = room, signal = controller.signal;
  let retry = 1000;
  while (!signal.aborted && room === current) {
    try {
      const started = Date.now(), since = current.revision;
      const result = await api('/' + current.code + '?since=' + current.revision,
        'GET', null, current.token, signal);
      if (signal.aborted || room !== current) return;
      retry = 1000;
      while (sending && !signal.aborted && room === current) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      if (signal.aborted || room !== current) return;
      receiveRoomClock(result, current);
      if (result.generation != null && result.generation !== current.generation && result.state) {
        current.generation = result.generation; current.revision = result.revision; current.waiting = false;
        awardedRound = 0; initial();
        loadSnapshot(current.role === 'guest' ? mirrorState(result.state) : result.state);
        showBoard(); continue;
      }
      if (current.waiting && result.connected) {
        current.waiting = false; current.revision = result.revision;
        loadSnapshot(result.state); showBoard(); continue;
      }
      if (result.revision > current.revision && result.state) {
        current.revision = result.revision;
        loadSnapshot(current.role === 'guest' ? mirrorState(result.state) : result.state);
        updateRoundCards(); render();
      }
      // Avoid rapid requests if a proxy returns an unchanged response early.
      if (result.revision === since && Date.now() - started < 2000) {
        await new Promise(resolve => setTimeout(resolve, 25000));
      }
    } catch (e) {
      if (signal.aborted || room !== current) return;
      if (e.message === 'missing') {
        stopPolling(); room = null;
        resultLayer.hidden = true;
        messageMenu(gameover ? '상대가 대전을 종료했습니다.' : expiredMessage); return;
      }
      await new Promise(resolve => setTimeout(resolve, retry));
      retry = Math.min(retry * 2, 15000);
    }
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopPolling();
  else if (room) startPolling();
});
window.addEventListener('pagehide', stopPolling);
window.addEventListener('pageshow', () => { if (room && !document.hidden) startPolling(); });
async function sendOnlineState() {
  if (gameMode !== 'online' || !room || room.waiting) return;
  const current = room; sending = true;
  try {
    const state = current.role === 'guest' ? mirrorState(snapshot()) : snapshot();
    const result = await api('/' + current.code + '/state', 'POST',
      { state, revision: current.revision }, current.token);
    receiveRoomClock(result, current);
    current.revision = result.revision;
  } catch (e) {
    if (e.message === 'turn' && room === current) {
      try {
        const latest=await api('/'+current.code+'?since=-1','GET',null,current.token);
        receiveRoomClock(latest,current);
        if(latest.state?.gameover) {
          current.revision=latest.revision;
          loadSnapshot(current.role==='guest'?mirrorState(latest.state):latest.state);
          render(); return;
        }
      } catch {}
    }
    if (room === current) {
      stopPolling(); room = null;
      messageMenu('게임 상태를 전송하지 못했습니다. 방을 다시 열어주세요.');
    }
  } finally { sending = false; }
}
el('restart').textContent = '모드 선택';
el('restart').onclick = async () => {
  if (room && gameMode === 'online') await deleteRoom();
  else home();
};

// Offline players sit at opposite ends of the same device.
const normalDrawOne = drawOne;
drawOne = function () {
  if (gameMode !== 'offline') return normalDrawOne();
  const pool = cardPool.filter(id => id !== 'stealth');
  return pool[Math.floor(Math.random() * pool.length)];
};
const offlineBack = document.createElement('div');
offlineBack.className = 'offline-hand-back';
const boardStage = document.querySelector('.boardstage');
const cardSection = document.querySelector('.boardcol .cards');
const boardColumn = document.querySelector('.boardcol');
function syncOfflineHands() {
  const active = gameMode === 'offline';
  document.body.classList.toggle('face-to-face', active);
  offlineBack.hidden = !active;
  if (!active) {
    boardStage.after(cardSection);
    offlineBack.remove();
    cardSection.classList.remove('opposite-hand');
    return;
  }
  cardSection.classList.toggle('opposite-hand', offlineSide === 1);
  if (offlineSide === 1) {
    boardStage.before(cardSection);
    boardStage.after(offlineBack);
  } else {
    boardStage.before(offlineBack);
    boardStage.after(cardSection);
  }
  offlineBack.classList.toggle('opposite-hand', offlineSide === 0);
  el('handlabel').textContent = '플레이어 ' + (offlineSide + 1) + ' · 카드 ' + hand.length + '장';
  offlineBack.replaceChildren();
  const label = document.createElement('span');
  label.textContent = '플레이어 ' + (2 - offlineSide) + ' 카드';
  const cards = document.createElement('div'); cards.className = 'offline-passive-cards';
  for (const id of offlineHands[1 - offlineSide] || []) {
    const v = cardVisual[id] || ['◆', '#bba46c', '능력'];
    const card = document.createElement('div'); card.className = 'card';
    card.style.setProperty('--accent', v[1]);
    const visual = document.createElement('div'); visual.className = 'cardvisual';
    const symbol = document.createElement('span'); symbol.textContent = v[0]; visual.append(symbol);
    const name = document.createElement('span'); name.className = 'cardname'; name.textContent = CARD[id].name;
    card.append(visual, name); cards.append(card);
  }
  offlineBack.append(label, cards);
  fitBoardSquare();
}
const normalRenderBoard = renderBoard;
renderBoard = function () {
  normalRenderBoard();
  if (gameMode !== 'offline' || offlineSide !== 1) return;
  [...el('board').children].forEach((square, i) => {
    const [x, y] = xy(i);
    square.style.gridRow = String(8 - y);
    square.style.gridColumn = String(x + 1);
    square.classList.toggle('dark', !((x + y) % 2));
    square.classList.toggle('light', !!((x + y) % 2));
    const p = board[i], glyphNode = square.querySelector('.piece');
    if (p && glyphNode) {
      const physicalColor = otherColor(p.c);
      glyphNode.classList.remove(p.c); glyphNode.classList.add(physicalColor);
      if (p.t !== 'tank') glyphNode.textContent = glyph[physicalColor + p.t] || glyph[p.t] || '●';
    }
    square.querySelectorAll('.coords').forEach(c => { if (!c.textContent.startsWith('★')) c.remove(); });
    const physicalY = 7 - y;
    if (x === 0 || physicalY === 7) {
      const c = document.createElement('span'); c.className = 'coords';
      c.textContent = x === 0 ? 8 - physicalY : 'abcdefgh'[x]; square.appendChild(c);
    }
  });
};
const renderWithModes = render;
render = function () { renderWithModes(); syncOfflineHands(); };

const privacy = document.createElement('div');
privacy.className = 'offline-privacy'; privacy.hidden = true;
document.body.appendChild(privacy);
function privacyGate(title, detail, button, next) {
  privacy.replaceChildren(); privacy.hidden = false;
  const box = document.createElement('section'); box.className = 'mode-box';
  const h = document.createElement('h2'); h.textContent = title;
  const p = document.createElement('p'); p.textContent = detail;
  const b = document.createElement('button'); b.className = 'mode-action'; b.textContent = button;
  b.onclick = () => { privacy.hidden = true; next?.(); };
  box.append(h, p, b); privacy.appendChild(box);
}
let hostageSequence = 0, offlineAnimating = false;
function beginOfflineThiefMark(unit) {
  const targets = board.flatMap((p, i) => p?.c === 'b' && ['r', 'n', 'b'].includes(p.t) ? [i] : []);
  if (!targets.length) { say('표식할 상대 룩, 나이트, 비숍이 없어요.', 'cardlog'); cardDone(); return; }
  mode = { id: 'thiefmark', unit, targets }; selected = null; legal = []; render();
  privacyGate('상대 플레이어는 눈을 가려주세요',
    '도적의 인질을 비밀로 지정합니다. 상대가 화면을 보지 않을 때 선택을 시작하세요.',
    '눈을 가렸어요 · 표식 선택', () => { legal = [...targets]; render(); });
}
const normalHandleModeClick = handleModeClick;
handleModeClick = function (i, event) {
  if (gameMode === 'offline' && mode?.id === 'thiefmark') {
    if (!mode.targets.includes(i) || !board[i]) { notice('상대 룩, 나이트, 비숍 중 하나를 고르세요.'); return; }
    const thief = board[mode.unit];
    if (!thief) return;
    const key = 'hostage-' + (++hostageSequence);
    thief.hostageKey = key; board[i].hostageKey = key;
    privacyGate('표식 선택 완료', '화면을 상대에게 넘긴 뒤 확인을 누르세요.', '확인', null);
    say('도적이 인질을 비밀로 지정했어요.', 'cardlog'); cardDone(); return;
  }
  return normalHandleModeClick(i, event);
};
function resolveOfflineHostage(thief) {
  if (gameMode !== 'offline' || thief?.t !== 'thief' || !thief.hostageKey) return;
  const i = board.findIndex(p => p && p !== thief && p.hostageKey === thief.hostageKey);
  if (i < 0) return;
  const target = board[i];
  history.push({ ...target }); recordCapture(thief.c, target); board[i] = null;
  say('도적이 쓰러져 인질 기물도 제거됐어요.', 'cardlog');
  return target;
}
const initialRoom = new URLSearchParams(location.search).get('room');
decorateControl(el('soundBtn'), 'sound');
decorateControl(el('restart'), 'restart');
decorateControl(el('usecard'), 'ability');
decorateControl(el('cancel'), 'back');
home();
if (initialRoom) joinRoom(initialRoom.toUpperCase(), true);

// Hand limits, card announcements and computer card play.
let aiHand = [], lastCardPlay = null, seenCardPlay = null, resultReason = '';
const startAiWithCards = startAi;
startAi = function (level) {
  resultReason = ''; lastCardPlay = null; seenCardPlay = null;
  startAiWithCards(level); aiHand = drawHand();
};
const startOfflineWithResult = startOffline;
startOffline = function () {
  resultReason = ''; lastCardPlay = null; seenCardPlay = null;
  startOfflineWithResult();
};
const initialWithResult = initial;
initial = function () {
  resultReason = ''; timeoutSide = null; lastCardPlay = null; seenCardPlay = null;
  return initialWithResult();
};
const snapshotWithCard = snapshot;
snapshot = function () { return { ...snapshotWithCard(), lastCardPlay, resultReason, timeoutSide }; };
const mirrorWithCard = mirrorState;
mirrorState = function (state) {
  const mirrored = mirrorWithCard(state);
  mirrored.lastCardPlay = state.lastCardPlay
    ? { ...state.lastCardPlay, side: otherColor(state.lastCardPlay.side) } : null;
  mirrored.resultReason = state.resultReason || '';
  mirrored.timeoutSide = state.timeoutSide ? otherColor(state.timeoutSide) : null;
  return mirrored;
};
const loadWithCard = loadSnapshot;
loadSnapshot = function (state) {
  loadWithCard(state);
  lastCardPlay = state.lastCardPlay || null;
  resultReason = state.resultReason || '';
  timeoutSide = state.timeoutSide || null;
  if (gameMode === 'online' && lastCardPlay && lastCardPlay.seq !== seenCardPlay) {
    seenCardPlay = lastCardPlay.seq;
    showPlayedCard(lastCardPlay.id, lastCardPlay.side);
  }
};

// Time controls and clocks
let timeSeconds = 600, localClock = null, onlineClock = null, timeoutSide = null;
const timeControls = [['불렛',60],['블리츠',180],['래피드',600],['클래식',1800]];
function timeMenu(start, back) {
  const box=menu('시간제 선택', '각 플레이어에게 같은 시간이 주어집니다. 시간 초과 시 패배합니다.',
    timeControls.map(([name,seconds]) => [name+' · '+seconds/60+'분', () => {
      timeSeconds=seconds; start();
    }]), back);
  const art = [
    '<path d="M11 25V13l5-8 5 8v12z" fill="#e7bc68"/><path d="M11 20h10v6H11z" fill="#a87932"/><path d="M14 14v5" stroke="#fff1be"/>',
    '<path d="M18 3 7 18h8l-2 11 13-18h-9z" fill="#f5d857"/><path d="m18 5-7 11h6" stroke="#fff4a1"/>',
    '<path d="M3 12q6-5 13 0t13 0M3 18q6-5 13 0t13 0M3 24q6-5 13 0t13 0" fill="none" stroke="#70cbea" stroke-width="3" stroke-linecap="round"/>',
    '<circle cx="16" cy="8" r="4" fill="#d9c69b"/><path d="M12 12h8l-2 5 4 6H10l4-6zM9 24h14l2 4H7z" fill="#d9c69b"/>'
  ];
  box.querySelectorAll('.mode-options button').forEach((button,i) => {
    button.querySelector('.control-icon')?.remove();
    button.classList.add('time-option', 'time-option-'+i);
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 32 32');svg.setAttribute('aria-hidden','true');
    svg.classList.add('time-art');svg.innerHTML=art[i];button.prepend(svg);
  });
}
function receiveRoomClock(result, current) {
  if (result.clock) {
    const c=result.clock, guest=current?.role==='guest';
    timeSeconds=c.seconds;
    onlineClock={ w:guest?c.b:c.w, b:guest?c.w:c.b,
      active:c.active?(guest?otherColor(c.active):c.active):null,
      deadline:c.deadline, offset:c.serverNow-Date.now() };
  }
  if (current && result.rematchVotes) current.rematchVotes=result.rematchVotes;
}
const clockDock=document.querySelector('.deckdock');
const clockNodes={};
for(const side of ['b','w']) {
  const node=document.createElement('div'); node.className='game-clock';
  const label=document.createElement('small'), digits=document.createElement('strong');
  node.append(label,digits); clockNodes[side]={node,label,digits};
}
clockDock.prepend(clockNodes.b.node); clockDock.append(clockNodes.w.node);
function clockSide() { return gameMode==='offline' ? (offlineSide===0?'w':'b') : turn; }
function settleLocalClock() {
  if(!localClock||!localClock.active)return;
  const now=performance.now(),side=localClock.active;
  localClock[side]=Math.max(0,localClock[side]-(now-localClock.stamp)); localClock.stamp=now;
  if(localClock[side]<=0&&!gameover) {
    localClock.active=null; timeoutSide=side; resultReason='timeout'; gameover=true;
    selected=null; legal=[]; mode=null; render();
  }
}
function formatClock(ms) {
  ms=Math.max(0,ms); const sec=Math.ceil(ms/1000);
  const mm=String(Math.floor(sec/60)).padStart(2,'0'),ss=String(sec%60).padStart(2,'0');
  return mm+':'+ss;
}
function paintClocks() {
  const playing=gameMode!=='menu' && !document.body.classList.contains('in-menu');
  document.body.classList.toggle('clocks-visible',playing);
  const c=gameMode==='online'?onlineClock:localClock;
  for(const side of ['w','b']) {
    const {node,label,digits}=clockNodes[side];
    let ms=c?.[side]??timeSeconds*1000;
    if(gameMode==='online'&&c?.active===side&&c.deadline)ms=c.deadline-(Date.now()+c.offset);
    label.textContent=gameMode==='offline' ? '플레이어 '+(side==='w'?1:2) :
      side==='w'?'나':gameMode==='ai'?'AI':'상대';
    digits.textContent=formatClock(ms);
    node.classList.toggle('clock-active',!!c&&c.active===side&&!gameover);
    node.classList.toggle('clock-low',ms<=30000);
  }
}
const boardWithClock=showBoard;
showBoard=function () {
  if(gameMode!=='online') {
    localClock={w:timeSeconds*1000,b:timeSeconds*1000,active:'w',stamp:performance.now()};
    onlineClock=null;
  } else localClock=null;
  boardWithClock(); paintClocks();
};
const homeWithClock=home;
home=function () {
  localClock=null; onlineClock=null; resultLayer.hidden=true;
  homeWithClock(); paintClocks();
};
const fitWithClock=fitBoardSquare;
fitBoardSquare=function () {
  if(gameMode!=='offline')return fitWithClock();
  const stage=document.querySelector('.boardstage'),dock=document.querySelector('.deckdock'),
    wrap=document.querySelector('.boardwrap'),boardEl=el('board');
  if(!stage||!dock||!wrap||!boardEl)return;
  const gap=parseFloat(getComputedStyle(stage).columnGap)||0;
  const dw=Math.ceil(dock.getBoundingClientRect().width),size=Math.max(1,Math.floor(stage.clientWidth-dw-gap));
  stage.style.gridTemplateColumns=dw+'px '+size+'px';
  wrap.style.cssText='width:'+size+'px;height:'+size+'px;min-width:0;min-height:0;aspect-ratio:1/1;position:relative;align-self:center;';
  boardEl.style.width=size+'px';boardEl.style.height=size+'px';
};
const resultLayer=document.createElement('div');resultLayer.className='game-result-layer';
resultLayer.hidden=true;document.body.append(resultLayer);
function showGameResult() {
  if(!gameover||gameMode==='menu') {resultLayer.hidden=true;return;}
  const loser=timeoutSide || (gameMode==='offline'?clockSide():turn);
  const draw=resultReason==='stalemate';
  const title=draw?'무승부':gameMode==='offline'?
    '플레이어 '+(loser==='w'?2:1)+' 승리':loser==='w'?'패배':'승리';
  const reason=resultReason==='timeout'?'시간 초과':draw?'스테일메이트':
    resultReason==='checkmate'?'체크메이트':'게임 종료';
  const vote=room?.rematchVotes||[], requested=gameMode==='online'&&vote.includes(room?.role);
  resultLayer.hidden=false; resultLayer.replaceChildren();
  const box=document.createElement('section');box.className='game-result-box';
  box.setAttribute('role','dialog');box.setAttribute('aria-modal','true');
  const small=document.createElement('small');small.textContent=reason;
  const h=document.createElement('h2');h.textContent=title;
  const actions=document.createElement('div');actions.className='result-actions';
  const end=document.createElement('button');end.textContent='끝내기';
  end.onclick=()=>gameMode==='online'&&room?deleteRoom():home();
  const again=document.createElement('button');again.textContent=requested?'상대 동의 대기':'한번 더';
  again.disabled=requested;
  again.onclick=async()=>{
    if(gameMode==='ai') {startAi(aiDifficulty);return;}
    if(gameMode==='offline') {startOffline();return;}
    if(gameMode==='online'&&room) {
      again.disabled=true;again.textContent='요청 중';
      try {await api('/'+room.code+'/rematch','POST',null,room.token);}
      catch {again.disabled=false;again.textContent='한번 더';notice('재대결을 요청하지 못했어요.');}
    }
  };
  actions.append(end,again);box.append(small,h);
  if(gameMode==='online'&&vote.length&&!requested) {
    const p=document.createElement('p');p.textContent='상대가 재대결을 요청했어요.';box.append(p);
  }
  box.append(actions);resultLayer.append(box);
}
const renderWithClock=render;
render=function () {
  settleLocalClock();
  if(localClock&&!gameover&&gameMode!=='menu') {
    const side=clockSide();
    if(localClock.active!==side) {localClock.active=side;localClock.stamp=performance.now();}
  } else if(localClock&&gameover)localClock.active=null;
  renderWithClock();paintClocks();showGameResult();
};
setInterval(()=>{
  if(gameMode==='menu'||document.body.classList.contains('in-menu'))return;
  if(gameMode!=='online')settleLocalClock();
  paintClocks();
},100);
function showPlayedCard(id, side) {
  if (!CARD[id]) return;
  const v = cardVisual[id] || ['◆', '#bba46c', '능력'];
  const overlay = document.createElement('div'); overlay.className = 'played-card-overlay';
  const card = document.createElement('div'); card.className = 'played-card ' + (side === 'b' ? 'from-opponent' : 'from-player');
  card.style.setProperty('--accent', v[1]);
  const art = document.createElement('div'); art.className = 'played-card-art'; art.textContent = v[0];
  const title = document.createElement('strong'); title.textContent = CARD[id].name;
  const label = document.createElement('small'); label.textContent = side === 'b' ? '상대 카드 사용' : '내 카드 사용';
  card.append(art, title, label); overlay.append(card); document.body.append(overlay);
  setTimeout(() => overlay.remove(), 2600);
}
function announceCard(id, side) {
  if (!CARD[id]) return;
  lastCardPlay = { id, side, seq: Date.now() + '-' + Math.random().toString(36).slice(2) };
  seenCardPlay = lastCardPlay.seq; showPlayedCard(id, side);
}
const doneWithAnnouncement = cardDone;
cardDone = function () {
  if (chosen >= 0) announceCard(hand[chosen], 'w');
  return doneWithAnnouncement();
};

const discardLayer = document.createElement('div');
discardLayer.className = 'discard-layer'; discardLayer.hidden = true;
document.body.append(discardLayer);
let discardHand = null;
function enforceHandLimit() {
  let target = turn === 'w' && hand.length > 5 ? hand : null;
  let player = offlineSide + 1;
  if (!target && gameMode === 'offline' && offlineHands[1-offlineSide]?.length > 5) {
    target = offlineHands[1-offlineSide]; player = 2-offlineSide;
  }
  const active = gameMode !== 'menu' && !gameover && !!target;
  if (!active) { discardLayer.hidden = true; discardHand = null; return; }
  if (discardHand === target && !discardLayer.hidden) return;
  discardHand = target; discardLayer.hidden = false; discardLayer.replaceChildren();
  const box = document.createElement('section'); box.className = 'discard-box';
  box.setAttribute('role','dialog'); box.setAttribute('aria-modal','true');
  const title = document.createElement('h2'); title.textContent =
    (gameMode === 'offline' ? '플레이어 '+player+' · ' : '')+'카드 1장을 버리세요';
  const desc = document.createElement('p'); desc.textContent = '최대 5장까지 보유할 수 있어요. 아래 카드 중 버릴 카드를 선택하세요.';
  const list = document.createElement('div'); list.className = 'discard-options';
  target.forEach((id, i) => {
    const b = document.createElement('button'); b.type = 'button';
    const v = cardVisual[id] || ['◆', '#bba46c', '능력'];
    b.style.setProperty('--accent', v[1]); b.textContent = v[0] + '  ' + CARD[id].name;
    b.onclick = () => {
      target.splice(i, 1); chosen = -1; discardHand = null; discardLayer.hidden = true;
      render();
    };
    list.append(b);
  });
  box.append(title, desc, list); discardLayer.append(box);
}
const renderWithHandLimit = render;
render = function () {
  renderWithHandLimit(); enforceHandLimit();
  if (resultReason === 'stalemate' && gameover) {
    el('status').textContent = '스테일메이트 · 무승부';
    el('substatus').textContent = '체크 상태가 아니지만 합법적인 이동이 없습니다.';
  }
};
const labelsWithResult = updateModeLabels;
updateModeLabels = function () {
  labelsWithResult();
  if (resultReason === 'stalemate' && gameover) {
    el('status').textContent = '스테일메이트 · 무승부';
    el('substatus').textContent = '체크 상태가 아니지만 합법적인 이동이 없습니다.';
  }
};
checkNextPlayer = function () {
  if (gameover) return;
  const checked = kingInCheck(turn);
  if (checked) say((turn === 'w' ? '백' : '흑') + ' 킹 체크!', 'cardlog');
  if (!hasAnyMove(turn)) {
    gameover = true; resultReason = checked ? 'checkmate' : 'stalemate';
    say(checked ? '체크메이트!' : '스테일메이트 · 무승부!', 'cardlog');
  }
};

// Select the hostage after placing a thief, including in online games.
function beginThiefMark(unit) {
  const targets = board.flatMap((p, i) => p?.c === 'b' && ['r','n','b'].includes(p.t) ? [i] : []);
  if (!targets.length) { say('표식할 상대 룩, 나이트, 비숍이 없어요.', 'cardlog'); cardDone(); return; }
  mode = { id: 'thiefmark', unit, targets }; selected = null; legal = [];
  if (gameMode === 'offline') {
    render();
    privacyGate('상대 플레이어는 눈을 가려주세요',
      '도적의 인질을 비밀로 지정합니다.', '눈을 가렸어요 · 표식 선택',
      () => { legal = [...targets]; render(); });
  } else { legal = [...targets]; render(); notice('인질로 지정할 상대 룩, 나이트, 비숍을 선택하세요.'); }
}
const handleWithThief = handleModeClick;
handleModeClick = function (i, event) {
  if ((mode?.id === 'deploy' && mode.unit === 'thief') && legal.includes(i) && !board[i]) {
    board[i] = piece('thief', 'w'); beginThiefMark(i); return;
  }
  if (mode?.id === 'thiefmark') {
    if (!mode.targets.includes(i) || !board[i]) { notice('표시된 인질 후보를 선택하세요.'); return; }
    const key = 'hostage-' + Date.now() + '-' + Math.random().toString(36).slice(2);
    board[mode.unit].hostageKey = key; board[i].hostageKey = key;
    if (gameMode === 'offline') privacyGate('표식 선택 완료', '화면을 상대에게 넘겨주세요.', '확인', null);
    say('도적이 인질을 지정했어요.', 'cardlog'); cardDone(); return;
  }
  return handleWithThief(i, event);
};
resolveOfflineHostage = function (thief) {
  if (thief?.t !== 'thief' || !thief.hostageKey) return;
  const i = board.findIndex(p => p && p !== thief && p.hostageKey === thief.hostageKey);
  if (i < 0) return;
  const target = board[i]; history.push({ ...target }); recordCapture(thief.c, target); board[i] = null;
  say('도적이 쓰러져 인질 기물도 제거됐어요.', 'cardlog'); return target;
};

function computerCardPlan(id) {
  const own = [], enemy = [], empty = [];
  board.forEach((p, i) => { if (!p) empty.push(i); else (p.c === 'w' ? own : enemy).push(i); });
  const ofType = (list, t) => list.filter(i => board[i]?.t === t);
  const bestEnemy = list => [...list].filter(i => board[i]?.t !== 'k')
    .sort((a,b) => sacrificeValue(board[b])-sacrificeValue(board[a]))[0];
  const choose = list => list[Math.floor(Math.random() * list.length)];
  if (summonCosts[id]) {
    const need = summonCosts[id], candidates = own.filter(i => board[i].t !== 'k')
      .sort((a,b) => sacrificeValue(board[a])-sacrificeValue(board[b]));
    function find(start, remaining, picked) {
      if (!remaining) return deploymentSquares(picked).length ? picked : null;
      for (let k=start;k<candidates.length;k++) {
        const i=candidates[k], v=sacrificeValue(board[i]);
        if (v>0 && v<=remaining) { const p=find(k+1,remaining-v,[...picked,i]); if(p)return p; }
      }
      return null;
    }
    const picked=find(0,need,[]); if (!picked) return null;
    const at=choose(deploymentSquares(picked)), t=summonTypes[id];
    const hostage=id==='thief' ? bestEnemy(enemy.filter(i=>['r','n','b'].includes(board[i].t))) : undefined;
    return () => {
      for (const i of picked) { resolveOfflineHostage(board[i]); if(board[i])history.push({...board[i]}); board[i]=null; }
      const cd=t==='medic'?3:t==='sniper'?4:t==='tank'?2:0;
      board[at]=piece(t,'w',{cd,maxCd:cd});
      if (hostage!=null && board[hostage]) {
        const key='hostage-ai-'+Date.now()+'-'+Math.random();
        board[at].hostageKey=key; board[hostage].hostageKey=key;
      }
    };
  }
  if (id==='merc') {
    const spots=deploymentSquares(); if(spots.length<3)return null;
    return () => { for(let n=0;n<3;n++){const i=deploymentSquares()[0];if(i!=null)board[i]=piece('p','w');} };
  }
  if (id==='stealth') {
    const i=bestEnemy(own.filter(i=>board[i].t!=='k'&&!board[i].hidden));
    return i==null?null:()=>{board[i].hidden=3;};
  }
  if (id==='stable') {
    const i=ofType(enemy,'n').find(i=>!board[i].lock);
    return i==null?null:()=>{board[i].lock=3;};
  }
  if (id==='bishopknight') {
    const i=ofType(own,'b').find(i=>!board[i].knightTurn);
    return i==null?null:()=>{board[i].knightTurn=true;};
  }
  if (id==='marathon') {
    const i=ofType(own,'p').find(i=>{const [x,y]=xy(i);return y>=3&&[1,2,3].every(d=>!board[idx(x,y-d)]);});
    return i==null?null:()=>{const [x,y]=xy(i);board[idx(x,y-3)]=board[i];board[i]=null;};
  }
  if (id==='allpawns') {
    if(!ofType(own,'p').some(i=>{const [x,y]=xy(i);return y>0&&!board[idx(x,y-1)];}))return null;
    return () => { for(let i=0;i<64;i++){const p=board[i];if(p?.c!=='w'||p.t!=='p')continue;
      const [x,y]=xy(i);let n=y;while(n>0&&!board[idx(x,n-1)])n--;
      if(n<y){board[idx(x,n)]=p;board[i]=null;} } };
  }
  if (id==='trap') {
    const spots=empty.filter(i=>!effects.some(e=>e.kind==='trap'&&e.at===i));
    if(!spots.length)return null;const i=choose(spots);return ()=>effects.push({kind:'trap',at:i,owner:'w'});
  }
  if (id==='nuke') {
    const spots=empty.map(i=>{const [x,y]=xy(i);let value=0,king=false;
      for(let yy=y-1;yy<=y+1;yy++)for(let xx=x-1;xx<=x+1;xx++)if(inside(xx,yy)){
        const p=board[idx(xx,yy)];if(p?.t==='k')king=true;
        else if(p)value+=(p.c==='b'?1:-1)*sacrificeValue(p);
      }return {i,value,king};
    }).filter(s=>!s.king&&s.value>0).sort((a,b)=>b.value-a.value);
    if(!spots.length)return null;return ()=>effects.push({kind:'blast',at:spots[0].i,left:4,placedPly:ply,owner:'w'});
  }
  if (id==='snipe'||id==='bishophit'||id==='kick') {
    const targets=enemy.filter(i=>{
      if(board[i].t==='k')return false;
      const [x,y]=xy(i);
      if(id==='bishophit')return y<7&&board[idx(x,y+1)]?.c==='w'&&board[idx(x,y+1)]?.t==='b';
      if(id==='kick')return y>0&&board[idx(x,y-1)]?.c==='w'&&board[idx(x,y-1)]?.t==='n';
      return ofType(own,'b').some(j=>{const [a,b]=xy(j),dx=x-a,dy=y-b;
        if(Math.abs(dx)!==Math.abs(dy)||!dx)return false;
        for(let n=1;n<Math.abs(dx);n++)if(board[idx(a+Math.sign(dx)*n,b+Math.sign(dy)*n)])return false;
        return true;});
    });
    const i=bestEnemy(targets);if(i==null)return null;
    return ()=>{const p=board[i];resolveOfflineHostage(p);history.push({...p});recordCapture('w',p);board[i]=null;};
  }
  if (id==='revive') {
    const dead=history.find(p=>p.c==='w'&&['p','n','b','r'].includes(p.t)),spots=deploymentSquares();
    if(!dead||!spots.length)return null;return ()=>{board[choose(spots)]=piece(dead.t,'w');};
  }
  if (id==='travel') {
    const pawn=ofType(own,'p')[0],unit=own.find(i=>['q','r','b','n'].includes(board[i].t));
    if(pawn==null||unit==null||!empty.length)return null;
    const at=[...empty].sort((a,b)=>xy(a)[1]-xy(b)[1])[0];
    return ()=>{board[pawn]=null;board[at]=board[unit];board[unit]=null;};
  }
  return null;
}
function tryComputerCard() {
  if(!aiHand.length||kingInCheck('b')||Math.random()>(.42+aiDifficulty*.075))return false;
  const original=snapshot();
  loadSnapshot(mirrorState(original));
  const mirrored=structuredClone(snapshot());
  let used=-1;
  try {
    const order=aiHand.map((_,i)=>i).sort(()=>Math.random()-.5);
    for(const i of order) {
      const plan=computerCardPlan(aiHand[i]); if(!plan)continue;
      plan();
      if(kingInCheck('w')) { loadSnapshot(mirrored); continue; }
      used=i;break;
    }
  } finally {
    const after=used>=0?mirrorState(snapshot()):original;
    loadSnapshot(after);
  }
  if(used<0)return false;
  const id=aiHand.splice(used,1)[0];announceCard(id,'b');
  say('AI가 '+CARD[id].name+' 카드를 사용했어요.','ai');
  finishTurn();
  if(rounds>0&&rounds%3===0) drawComputerCard();
  return true;
}
function drawComputerCard() {
  aiHand.push(drawOne());
  if(aiHand.length>5) aiHand.splice(Math.floor(Math.random()*aiHand.length),1);
}
const normalComputerTurn=aiTurn;
aiTurn=function () {
  if(gameover||gameMode!=='ai'||turn!=='b')return;
  if(!hasAnyMove('b')) { const checked=kingInCheck('b');gameover=true;
    resultReason=checked?'checkmate':'stalemate';say(checked?'체크메이트!':'스테일메이트 · 무승부!','cardlog');render();return; }
  if(tryComputerCard())return;
  const before=rounds;normalComputerTurn();
  if(rounds!==before&&rounds%3===0)drawComputerCard();
  if(!gameover&&turn==='w'){checkNextPlayer();render();}
};

const boardWithBlastCountdown = renderBoard;
renderBoard = function () {
  boardWithBlastCountdown();
  const squares = el('board').children;
  const blasts = effects.filter(e => e.kind === 'blast' && e.left > 0);
  for (let i = 0; i < 64; i++) {
    const square = squares[i]; if (!square) continue;
    square.querySelectorAll('.blast').forEach(node => node.remove());
    const [x, y] = xy(i);
    const covering = blasts.filter(e => {
      const [cx, cy] = xy(e.at);
      return Math.abs(x-cx) <= 1 && Math.abs(y-cy) <= 1;
    });
    if (!covering.length) continue;
    const nearest = Math.min(...covering.map(e => e.left));
    const heat = document.createElement('div'); heat.className = 'blast-area-heat';
    heat.style.setProperty('--heat', String(Math.min(.78, .16 + Math.max(0,4-nearest)*.20)));
    square.append(heat);
    const centers = covering.filter(e => e.at === i);
    if (centers.length) {
      const count = document.createElement('span'); count.className = 'blast-countdown';
      count.textContent = String(Math.min(...centers.map(e => e.left)));
      count.setAttribute('aria-label', '핵폭발까지 '+count.textContent+'턴');
      square.append(count);
    }
  }
};

// Count each completed move separately, starting after the card was placed.
function tickBlastTurn() {
  for(const e of effects) if(e.kind==='blast') {
    e.left=Math.min(4,e.left);
    if(e.placedPly!==ply-1)e.left--;
  }
  for(const e of effects.filter(e=>e.kind==='blast'&&e.left<=0)) {
    playBlastVisual(e.at);
    const [cx,cy]=xy(e.at);
    for(let y=cy-1;y<=cy+1;y++)for(let x=cx-1;x<=cx+1;x++)if(inside(x,y)) {
      const i=idx(x,y);
      if(board[i]&&board[i].t!=='k') {
        resolveOfflineHostage(board[i]);
        history.push({...board[i]});recordCapture(e.owner||'w',board[i]);board[i]=null;
      }
    }
    say('핵폭발! 3×3 범위가 폭발했어요.','cardlog');
  }
  effects=effects.filter(e=>e.kind!=='blast'||e.left>0);
}
