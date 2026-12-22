'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { URL } = require('url');
const WebSocket = require('ws');
const { WebSocketServer } = WebSocket;
const QRCode = require('qrcode');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_FILE = path.join(ROOT, 'data', 'words.txt');
const PORT_START = Number(process.env.PORT) || 3210;
const MAX_PLAYERS = 10;
const MIN_PLAYERS = 2;
const WRONG_LIMIT = 3;
const RECONNECT_GRACE_MS = 5000;
const ROOM_IDLE_MS = 60 * 60 * 1000;
const FAST_TEST = process.env.TEST_FAST === '1';

const COLORS = [
  '#fb7185', '#38bdf8', '#34d399', '#fbbf24', '#a78bfa',
  '#f97316', '#2dd4bf', '#f472b6', '#818cf8', '#facc15'
];
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

const STATIC_FILES = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/join', 'index.html'],
  ['/app.js', 'app.js'],
  ['/styles.css', 'styles.css']
]);

function normalizeText(value) {
  return String(value == null ? '' : value)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s，。！？、,.!?;；:："'“”‘’（）()【】\[\]{}]/g, '');
}

function loadWords() {
  const lines = fs.readFileSync(DATA_FILE, 'utf8').split(/\r?\n/);
  const list = [];
  const seen = new Set();
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split('|');
    const word = (parts[0] || '').trim();
    const category = (parts[1] || '').trim();
    const level = Number(parts[2] || 1);
    const group = (parts[3] || '').trim();
    const aliasStr = (parts[4] || '').trim();
    if (!word || !category) throw new Error(`词库行格式错误: ${line}`);
    if (seen.has(word)) throw new Error(`词库出现重复词: ${word}`);
    seen.add(word);
    const aliases = aliasStr ? aliasStr.split(',').map(s => s.trim()).filter(Boolean) : [];
    list.push({
      word,
      category,
      level,
      group,
      aliases,
      normWord: normalizeText(word),
      normAliases: aliases.map(normalizeText)
    });
  }
  if (list.length < 300) throw new Error(`词库不足 300 条，当前 ${list.length}`);
  return list;
}

const WORDS = loadWords();

const GAMES = ['headword', 'taboo', 'undercover', 'shuiyu', 'dice', 'zjh'];
const GAME_NAMES = {
  headword: '头顶词',
  taboo: '害你在心口难开',
  undercover: '谁是卧底',
  shuiyu: '水鱼',
  zjh: '炸金花',
  dice: '大话骰'
};

function loadLines(file) {
  const full = path.join(ROOT, 'data', file);
  if (!fs.existsSync(full)) return [];
  return fs.readFileSync(full, 'utf8').split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
}

const TABOO_CARDS = loadLines('taboo.txt');
const UNDERCOVER_PAIRS = loadLines('undercover.txt')
  .map(l => l.split('|').map(x => x.trim()))
  .filter(p => p.length === 2 && p[0] && p[1]);
const THEME_NAMES = [...new Set(WORDS.map(w => w.category))];
const THEME_COUNTS = THEME_NAMES.map(name => ({
  name,
  count: WORDS.filter(w => w.category === name).length
}));
const rooms = new Map();
let activePort = null;
let intervalsStarted = false;

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

function randToken() {
  return crypto.randomBytes(16).toString('hex');
}

function randId(prefix) {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

function makeRoomCode() {
  for (let tries = 0; tries < 2000; tries++) {
    let code = '';
    for (let i = 0; i < 4; i++) {
      code += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
    }
    if (!rooms.has(code)) return code;
  }
  throw new Error('无法生成房间码');
}

function shuffle(array) {
  const a = array.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function pickColor(room) {
  const used = new Set([...room.players.values()].map(p => p.color));
  return COLORS.find(c => !used.has(c)) || COLORS[room.players.size % COLORS.length];
}

function normalizeName(raw) {
  return String(raw == null ? '' : raw)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function isValidName(name) {
  const len = Array.from(name).length;
  return len >= 1 && len <= 12;
}

function nameTaken(room, name) {
  const key = normalizeText(name);
  for (const p of room.players.values()) {
    if (normalizeText(p.name) === key) return true;
  }
  return false;
}

function findPlayerByToken(room, token) {
  if (!token) return null;
  for (const p of room.players.values()) {
    if (safeEqual(p.token, token)) return p;
  }
  return null;
}

function createRoom() {
  const code = makeRoomCode();
  const room = {
    code,
    hostToken: randToken(),
    hostSocket: null,
    hostPlayerId: null,
    players: new Map(),
    sockets: new Set(),
    game: 'headword',
    phase: 'lobby',
    round: 0,
    taboo: null,
    undercover: null,
    shuiyu: null,
    dice: null,
    wants: new Map(),
    settings: {
      secondsPerTurn: 'none',
      rounds: 2,
      showCategory: true,
      theme: 'random',
      tabooLives: 3,
      ucCount: 0,
      syHand: 4,
      zjhA23: true,
      diceCount: 5,
      diceRerolls: 5
    },
    usedWords: new Set(),
    turnOrder: [],
    turnIndex: -1,
    activePlayerId: null,
    turnStartedAt: null,
    turnEndsAt: null,
    lastRoundResults: null,
    roundTheme: null,
    lastActivity: Date.now(),
    createdAt: Date.now()
  };
  rooms.set(code, room);
  return room;
}

function addPlayer(room, name, options) {
  const opts = options || {};
  const player = {
    id: randId('p'),
    name,
    token: randToken(),
    color: pickColor(room),
    score: 0,
    totalGuessMs: 0,
    connected: false,
    waiting: !!opts.waiting,
    guessed: false,
    wrongGuesses: 0,
    word: null,
    category: null,
    group: null,
    aliases: [],
    normWord: '',
    normAliases: [],
    socket: null,
    lives: 0,
    out: false,
    accusedCount: 0,
    hitCount: 0,
    lastAccuser: null,
    tabooCard: null,
    ucWord: null,
    ucUndercover: false,
    alive: true,
    votedFor: null
  };
  room.players.set(player.id, player);

  if (room.phase === 'playing') {
    if (room.game === 'taboo') {
      player.lives = (room.taboo && room.taboo.lives) || 3;
      player.out = false;
      player.tabooCard = nextTabooCard(room, player);
    } else if (room.game === 'undercover') {
      player.alive = false;
      player.waiting = true;
      player.ucWord = null;
    } else {
      player.waiting = true;
    }
  }

  return player;
}

function getTurnSeconds(room) {
  if (room.settings.secondsPerTurn === 'none') return 0;
  if (FAST_TEST) return 5;
  if (room.settings.secondsPerTurn === 'auto') {
    return room.turnOrder.length >= 6 ? 45 : 60;
  }
  return Number(room.settings.secondsPerTurn) || 60;
}

function tryPick(pool, count, maxPerCat, enforceGroup) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const shuffled = shuffle(pool);
    const catCount = new Map();
    const groups = new Set();
    const selected = [];
    for (const w of shuffled) {
      if (selected.length >= count) break;
      const cc = catCount.get(w.category) || 0;
      if (cc >= maxPerCat) continue;
      if (enforceGroup && w.group && groups.has(w.group)) continue;
      selected.push(w);
      catCount.set(w.category, cc + 1);
      if (w.group) groups.add(w.group);
    }
    if (selected.length === count) return selected;
  }
  return null;
}

function pickWordSet(count, usedSet, theme) {
  const isRandom = !theme || theme === 'random';
  const isRandomCategory = theme === 'random-category';
  if (isRandomCategory) {
    return pickRandomCategory(count, usedSet);
  }
  const available = WORDS.filter(w => !usedSet.has(w.word) && (isRandom || w.category === theme));
  if (available.length < count) return null;

  if (!isRandom) {
    // 指定主题时所有人同类别，不能再按“类别不重复”筛选
    for (const enforceGroup of [true, false]) {
      const found = tryPick(available, count, Infinity, enforceGroup);
      if (found) return found;
    }
    return shuffle(available).slice(0, count);
  }

  const primaryLevels = count <= 3 ? new Set([1]) : new Set([1, 2]);
  let pool = available.filter(w => primaryLevels.has(w.level));
  if (count <= 3 && pool.length < count) {
    pool = available.filter(w => w.level <= 2);
  }
  if (pool.length < count) pool = available;

  if (count >= 7) {
    const shortPool = pool.filter(w => Array.from(w.word).length <= 4);
    if (shortPool.length >= count) pool = shortPool;
  }

  const firstCap = count <= 6 ? 1 : 2;
  const attempts = [
    { maxPerCat: firstCap, enforceGroup: true },
    { maxPerCat: 2, enforceGroup: true },
    { maxPerCat: Infinity, enforceGroup: true },
    { maxPerCat: Infinity, enforceGroup: false }
  ];

  for (const attempt of attempts) {
    const found = tryPick(pool, count, attempt.maxPerCat, attempt.enforceGroup);
    if (found) return found;
  }
  return shuffle(pool).slice(0, count);
}

function pickRandomCategory(count, usedSet) {
  const available = WORDS.filter(w => !usedSet.has(w.word));
  const cats = [...new Set(available.map(w => w.category))]
    .filter(c => available.filter(w => w.category === c).length >= count);
  if (!cats.length) return null;
  const cat = cats[Math.floor(Math.random() * cats.length)];
  const pool = available.filter(w => w.category === cat);
  for (const enforceGroup of [true, false]) {
    const found = tryPick(pool, count, Infinity, enforceGroup);
    if (found) {
      found.chosenCategory = cat;
      return found;
    }
  }
  const picked = shuffle(pool).slice(0, count);
  picked.chosenCategory = cat;
  return picked;
}

function getPort() {
  if (activePort) return activePort;
  const addr = server.address();
  return addr && typeof addr === 'object' ? addr.port : null;
}

function lanScore(name, ip) {
  if (/^rmnet|ccmni|pdp/i.test(name)) return 8;
  if (/ap|wlan|wifi|swlan|softap/i.test(name)) return 0;
  if (ip.startsWith('192.168.')) return 1;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return 2;
  if (ip.startsWith('10.')) return 3;
  if (ip.startsWith('169.254.')) return 9;
  return 5;
}

function getLanCandidates(port) {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const [name, addrs] of Object.entries(ifaces)) {
    for (const a of addrs || []) {
      const family = typeof a.family === 'string' ? a.family : (a.family === 4 ? 'IPv4' : '');
      if (family !== 'IPv4' || a.internal) continue;
      if (a.address.startsWith('127.')) continue;
      out.push({
        name,
        address: a.address,
        url: `http://${a.address}:${port}`
      });
    }
  }
  out.sort((a, b) => lanScore(a.name, a.address) - lanScore(b.name, b.address) || a.name.localeCompare(b.name));
  return out;
}

function buildState(room, ws) {
  const viewerPlayerId = ws.playerId || null;
  const viewerPlayer = viewerPlayerId ? room.players.get(viewerPlayerId) : null;
  const isHost = !!ws.isHost;
  const isHostOnly = isHost && !viewerPlayer;
  const viewerWaiting = !!(viewerPlayer && viewerPlayer.waiting && room.phase === 'playing');
  const port = getPort();

  const players = [];
  for (const p of room.players.values()) {
    const isSelf = !!viewerPlayer && p.id === viewerPlayer.id;
    let showWord = false;
    if (room.phase === 'playing') {
      if (viewerWaiting) showWord = false;
      else if (isHostOnly) showWord = true;
      else if (!isSelf) showWord = true;
      else showWord = !!p.guessed;
    } else if (room.phase === 'roundEnd') {
      showWord = true;
    }

    let category = null;
    if (room.settings.showCategory && p.word && !viewerWaiting) {
      if (room.phase === 'playing' || room.phase === 'roundEnd') {
        category = p.category;
      }
    }

    const extra = {};
    if (room.game === 'taboo') {
      extra.lives = p.lives;
      extra.out = !!p.out;
      extra.accusedCount = p.accusedCount || 0;
      extra.hitCount = p.hitCount || 0;
      extra.lastAccuser = p.lastAccuser || null;
      extra.tabooCard = isSelf && !isHostOnly ? null : p.tabooCard;
    } else if (room.game === 'undercover') {
      extra.alive = p.alive !== false;
      extra.ucUndercover = (p.alive === false || room.phase === 'finished') ? p.ucUndercover : null;
      const revealAll = room.phase === 'finished';
      extra.ucWord = isSelf || isHostOnly || p.alive === false || revealAll ? p.ucWord : null;
      extra.votedFor = isSelf ? null : (p.votedFor || null);
      extra.hasVoted = !!p.votedFor;
    }

    players.push(Object.assign({
      id: p.id,
      name: p.name,
      color: p.color,
      score: p.score,
      connected: p.connected,
      waiting: p.waiting,
      guessed: p.guessed,
      wrongGuesses: p.wrongGuesses,
      isHostPlayer: p.id === room.hostPlayerId,
      word: showWord ? p.word : null,
      category
    }, extra));
  }

  let lastRoundResults = null;
  if ((room.phase === 'roundEnd' || room.phase === 'finished') && room.lastRoundResults) {
    lastRoundResults = room.lastRoundResults.map(r => ({
      id: r.id,
      name: r.name,
      word: r.word,
      category: room.settings.showCategory ? r.category : undefined,
      guessed: r.guessed,
      wrongGuesses: r.wrongGuesses,
      score: r.score
    }));
  }

  return {
    roomCode: room.code,
    game: room.game,
    gameName: GAME_NAMES[room.game] || '',
    phase: room.phase,
    round: room.round,
    totalRounds: room.settings.rounds,
    settings: { ...room.settings },
    serverNow: Date.now(),
    players,
    selfId: viewerPlayerId,
    isHost,
    isHostOnly,
    hostConnected: !!room.hostSocket,
    activePlayerId: room.activePlayerId,
    turnEndsAt: room.turnEndsAt,
    turnStartedAt: room.turnStartedAt,
    lastRoundResults,
    finalRanking: room.phase === 'finished' ? computeRanking(room) : null,
    wrongLimit: WRONG_LIMIT,
    maxPlayers: MAX_PLAYERS,
    minPlayers: MIN_PLAYERS,
    usedWordsCount: room.usedWords.size,
    roundTheme: room.roundTheme || null,
    themes: THEME_COUNTS,
    wants: [...room.wants.entries()].map(([playerId, game]) => {
      const p = room.players.get(playerId);
      return { playerId, name: p ? p.name : '', game };
    }).filter(w => room.players.has(w.playerId)),
    myWant: viewerPlayerId ? (room.wants.get(viewerPlayerId) || null) : null,
    sy: room.game === 'shuiyu' ? {
      phase: room.shuiyu ? room.shuiyu.phase : 'idle',
      bankerId: room.shuiyu ? room.shuiyu.bankerId : null,
      handSize: room.shuiyu ? room.shuiyu.handSize : (room.settings.syHand || 4),
      round: room.shuiyu ? room.shuiyu.round : 0,
      remaining: room.shuiyu ? room.shuiyu.remaining : 52,
      total: room.shuiyu ? room.shuiyu.total : 52,
      dealtAt: room.shuiyu ? room.shuiyu.dealtAt : 0,
      cards: viewerPlayer && room.shuiyu ? viewerPlayer.syCards : null,
      reveal: room.shuiyu ? !!room.shuiyu.reveal : false,
      myPick: room.shuiyu && room.shuiyu.picks ? (room.shuiyu.picks[viewerPlayerId] || null) : null,
      picks: room.shuiyu && room.shuiyu.picks ? room.shuiyu.picks : {},
      table: room.game === 'shuiyu' ? syTable(room, viewerPlayerId) : []
    } : null,
    zjh: room.game === 'zjh' ? zjhView(room, viewerPlayerId) : null,
    dice: room.game === 'dice' ? {
      phase: room.dice ? room.dice.phase : 'idle',
      count: room.dice ? room.dice.count : (room.settings.diceCount || 5),
      round: room.dice ? room.dice.round : 0,
      turnPlayerId: null,

      bid: room.dice ? room.dice.bid : null,
      minima: bidMinima(room.dice ? room.dice.order.length : room.players.size),
      playerCount: room.dice ? room.dice.order.length : room.players.size,
      history: room.dice ? room.dice.history.slice(-12) : [],
      myDice: room.dice && viewerPlayer ? (room.dice.dice[viewerPlayer.id] || null) : null,
      myRerolls: room.dice && viewerPlayer ? (room.dice.rerolls[viewerPlayer.id] || 0) : 0,
      rerollLimit: room.dice ? room.dice.rerollLimit : 1,
      rerolledBy: room.dice ? room.dice.rerolledBy.slice(-6) : [],
      allDice: room.dice && room.dice.reveal
        ? Object.entries(room.dice.dice).map(([id, list]) => ({
            playerId: id,
            name: (room.players.get(id) || {}).name || '',
            dice: list
          }))
        : null,
      loserId: null,
      targetId: room.dice ? room.dice.targetId : null,
      openerId: room.dice ? room.dice.openerId : null,
      openerName: room.dice && room.dice.openerId ? ((room.players.get(room.dice.openerId) || {}).name || '') : null,
      openFace: room.dice && room.dice.openFace ? room.dice.openFace : null,
      pureCount: room.dice && room.dice.pureCount !== undefined ? room.dice.pureCount : null,
      flyCount: room.dice && room.dice.flyCount !== undefined ? room.dice.flyCount : null,
      openKind: room.dice ? room.dice.openKind : null,
      multiplier: room.dice && room.dice.multiplier ? room.dice.multiplier : 1,
      actual: room.dice ? room.dice.actual : null,
      success: room.dice ? room.dice.success : null
    } : null,
    taboo: room.game === 'taboo' ? {
      lives: room.taboo ? room.taboo.lives : 3,
      log: room.taboo ? room.taboo.log.slice(-8) : [],
      pending: isHost ? null : null
    } : null,
    uc: room.game === 'undercover' ? {
      phase: room.undercover ? room.undercover.phase : 'deal',
      round: room.undercover ? room.undercover.round : 1,
      speakerId: room.undercover && room.undercover.order
        ? (room.undercover.order[room.undercover.speakerIndex] || null) : null,
      aliveCount: [...room.players.values()].filter(p => p.alive !== false).length,
      votes: room.undercover ? room.undercover.votes : {},
      lastEliminated: room.undercover ? room.undercover.lastEliminated : null,
      winner: room.undercover ? room.undercover.winner : null,
      pairHint: room.undercover && (room.undercover.winner || isHostOnly) ? {
        civilian: room.undercover.civilianWord,
        undercover: room.undercover.undercoverWord
      } : null
    } : null,
    lanCandidates: isHost ? getLanCandidates(port) : null,
    port: isHost ? port : null
  };
}

function computeRanking(room) {
  const list = [...room.players.values()].map(p => ({
    id: p.id,
    name: p.name,
    score: p.score,
    totalGuessMs: p.totalGuessMs
  }));
  list.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.totalGuessMs !== b.totalGuessMs) return a.totalGuessMs - b.totalGuessMs;
    return a.name.localeCompare(b.name, 'zh-CN');
  });
  return list.map((p, i) => ({ ...p, rank: i + 1 }));
}

function sendJson(ws, payload) {
  if (!ws) return;
  try {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  } catch (err) {
    // 连接已断开，忽略本次发送。
  }
}

function sendError(ws, code, message) {
  sendJson(ws, { type: 'error', code, message });
}

function broadcastRoom(room) {
  room.lastActivity = Date.now();
  for (const ws of room.sockets) {
    if (ws.readyState === WebSocket.OPEN) {
      sendJson(ws, { type: 'state', state: buildState(room, ws) });
    }
  }
}

function startNewGame(room) {
  for (const p of room.players.values()) {
    p.score = 0;
    p.totalGuessMs = 0;
    p.guessed = false;
    p.wrongGuesses = 0;
    p.word = null;
    p.category = null;
    p.group = null;
    p.aliases = [];
    p.normWord = '';
    p.normAliases = [];
    p.waiting = false;
  }
  room.usedWords.clear();
  room.round = 0;
  room.turnOrder = [];
  room.turnIndex = -1;
  room.activePlayerId = null;
  room.turnStartedAt = null;
  room.turnEndsAt = null;
  room.lastRoundResults = null;
  room.roundTheme = null;
}

function startNextRound(room) {
  const activePlayers = [...room.players.values()];
  if (activePlayers.length < MIN_PLAYERS) {
    return { ok: false, code: 'NOT_ENOUGH_PLAYERS', message: '至少需要 2 名玩家才能开始' };
  }
  const nextRound = room.round + 1;
  if (nextRound > room.settings.rounds) {
    return { ok: false, code: 'NO_MORE_ROUNDS', message: '轮数已经全部完成' };
  }
  const theme = room.settings.theme || 'random';
  const selected = pickWordSet(activePlayers.length, room.usedWords, theme);
  if (!selected) {
    const isRandomAll = theme === 'random' || theme === 'random-category';
    const pool = isRandomAll ? WORDS : WORDS.filter(w => w.category === theme);
    const remaining = pool.filter(w => !room.usedWords.has(w.word)).length;
    const label = theme === 'random'
      ? '全部主题'
      : (theme === 'random-category' ? '已经没有哪个类别能凑够一整轮了' : `「${theme}」`);
    return {
      ok: false,
      code: 'WORDS_RUNNING_LOW',
      message: `${label}只剩 ${remaining} 个没用过的词，不够 ${activePlayers.length} 人这一轮用。换个主题、减少轮数，或让部分人先观战。`
    };
  }

  room.round = nextRound;
  room.roundTheme = selected.chosenCategory
    || (theme !== 'random' && theme !== 'random-category' ? theme : null);
  for (const p of activePlayers) {
    p.waiting = false;
    p.guessed = false;
    p.wrongGuesses = 0;
    p.word = null;
    p.category = null;
    p.group = null;
    p.aliases = [];
    p.normWord = '';
    p.normAliases = [];
  }

  const shuffledWords = shuffle(selected);
  const shuffledPlayers = shuffle(activePlayers);
  for (let i = 0; i < shuffledPlayers.length; i++) {
    const p = shuffledPlayers[i];
    const w = shuffledWords[i];
    p.word = w.word;
    p.category = w.category;
    p.group = w.group;
    p.aliases = w.aliases;
    p.normWord = w.normWord;
    p.normAliases = w.normAliases;
    room.usedWords.add(w.word);
  }

  room.turnOrder = shuffle(activePlayers.map(p => p.id));
  room.turnIndex = 0;
  room.activePlayerId = room.turnOrder[0];
  room.phase = 'playing';
  room.lastRoundResults = null;

  const first = room.players.get(room.activePlayerId);
  const now = Date.now();
  const seconds = getTurnSeconds(room);
  room.turnStartedAt = now;
  room.turnEndsAt = seconds > 0
    ? now + (first && first.connected ? seconds * 1000 : RECONNECT_GRACE_MS)
    : null;
  return { ok: true };
}

function endRound(room) {
  if (room.phase !== 'playing') return;
  room.phase = 'roundEnd';
  room.activePlayerId = null;
  room.turnStartedAt = null;
  room.turnEndsAt = null;
  room.lastRoundResults = room.turnOrder
    .map(id => room.players.get(id))
    .filter(Boolean)
    .map(p => ({
      id: p.id,
      name: p.name,
      word: p.word,
      category: p.category,
      guessed: !!p.guessed,
      wrongGuesses: p.wrongGuesses,
      score: p.score
    }));
}

function advanceTurn(room) {
  if (room.phase !== 'playing') return;
  let nextIndex = room.turnIndex + 1;
  while (nextIndex < room.turnOrder.length && !room.players.has(room.turnOrder[nextIndex])) {
    nextIndex++;
  }
  if (nextIndex >= room.turnOrder.length) {
    endRound(room);
    return;
  }
  room.turnIndex = nextIndex;
  room.activePlayerId = room.turnOrder[nextIndex];
  const p = room.players.get(room.activePlayerId);
  const now = Date.now();
  const seconds = getTurnSeconds(room);
  room.turnStartedAt = now;
  room.turnEndsAt = seconds > 0
    ? now + (p && p.connected ? seconds * 1000 : RECONNECT_GRACE_MS)
    : null;
}

function finishGame(room) {
  if (room.phase === 'playing') endRound(room);
  room.phase = 'finished';
  room.activePlayerId = null;
  room.turnStartedAt = null;
  room.turnEndsAt = null;
}

function returnToLobby(room) {
  startNewGame(room);
  room.phase = 'lobby';
}

function removePlayer(room, player) {
  room.wants.delete(player.id);
  const wasActive = room.phase === 'playing' && room.activePlayerId === player.id;
  if (player.socket) {
    sendJson(player.socket, { type: 'kicked', message: '你已被房主移出房间' });
    const old = player.socket;
    player.socket = null;
    room.sockets.delete(old);
    try { old.close(4000, 'kicked'); } catch (err) { /* ignore */ }
  }
  room.players.delete(player.id);
  if (wasActive) advanceTurn(room);
}

function getBoundRoom(ws) {
  if (!ws.roomCode) {
    sendError(ws, 'NOT_IN_ROOM', '你还没有进入房间');
    return null;
  }
  const room = rooms.get(ws.roomCode);
  if (!room) {
    sendError(ws, 'ROOM_NOT_FOUND', '房间已失效，请重新扫码');
    return null;
  }
  return room;
}

function isCurrentHost(room, ws) {
  return !!ws.isHost && room.hostSocket === ws;
}

function isCurrentPlayer(room, ws) {
  if (!ws.playerId) return false;
  const p = room.players.get(ws.playerId);
  return !!p && p.socket === ws;
}

function detachSocket(ws) {
  if (!ws.roomCode) return;
  const room = rooms.get(ws.roomCode);
  if (room) {
    room.sockets.delete(ws);
    if (ws.playerId) {
      const p = room.players.get(ws.playerId);
      if (p && p.socket === ws) {
        p.socket = null;
        p.connected = false;
      }
    }
    if (room.hostSocket === ws) room.hostSocket = null;
    room.lastActivity = Date.now();
  }
  ws.roomCode = null;
  ws.playerId = null;
  ws.isHost = false;
}

function bindSocket(ws, room, options) {
  const opts = options || {};
  const player = opts.player || null;
  const host = !!opts.host;
  if (ws.roomCode) detachSocket(ws);

  ws.roomCode = room.code;
  room.sockets.add(ws);

  if (player) {
    if (player.socket && player.socket !== ws) {
      const old = player.socket;
      room.sockets.delete(old);
      try { old.close(4001, 'replaced'); } catch (err) { /* ignore */ }
    }
    player.socket = ws;
    player.connected = true;
    ws.playerId = player.id;
  } else {
    ws.playerId = null;
  }

  if (host) {
    if (room.hostSocket && room.hostSocket !== ws) {
      const old = room.hostSocket;
      room.sockets.delete(old);
      try { old.close(4001, 'replaced'); } catch (err) { /* ignore */ }
    }
    room.hostSocket = ws;
    ws.isHost = true;
  } else {
    ws.isHost = false;
  }

  room.lastActivity = Date.now();
}

function handleClose(ws) {
  const room = ws.roomCode ? rooms.get(ws.roomCode) : null;
  if (!room) return;

  room.sockets.delete(ws);

  if (ws.playerId) {
    const p = room.players.get(ws.playerId);
    if (p && p.socket === ws) {
      p.socket = null;
      p.connected = false;
      if (room.phase === 'playing' && room.activePlayerId === p.id && room.turnEndsAt) {
        room.turnEndsAt = Math.min(room.turnEndsAt, Date.now() + RECONNECT_GRACE_MS);
      }
    }
  }
  if (room.hostSocket === ws) room.hostSocket = null;
  room.lastActivity = Date.now();
  broadcastRoom(room);
}

function handleCreateRoom(ws, msg) {
  if (ws.roomCode) {
    sendError(ws, 'ALREADY_IN_ROOM', '你已经在房间里了');
    return;
  }
  const joinAsPlayer = msg.joinAsPlayer !== false;
  let name = '';
  if (joinAsPlayer) {
    name = normalizeName(msg.nickname);
    if (!isValidName(name)) {
      sendError(ws, 'NAME_INVALID', '昵称需要 1–12 个字');
      return;
    }
  }

  const room = createRoom();
  let player = null;
  if (joinAsPlayer) {
    player = addPlayer(room, name, { waiting: false });
    room.hostPlayerId = player.id;
  }
  bindSocket(ws, room, { player, host: true });
  sendJson(ws, {
    type: 'room_created',
    roomCode: room.code,
    hostToken: room.hostToken,
    playerToken: player ? player.token : null,
    playerId: player ? player.id : null
  });
  broadcastRoom(room);
}

function handleJoinRoom(ws, msg) {
  if (ws.roomCode) {
    sendError(ws, 'ALREADY_IN_ROOM', '你已经在房间里了');
    return;
  }
  const code = String(msg.roomCode || '').trim().toUpperCase();
  const room = rooms.get(code);
  if (!room) {
    sendError(ws, 'ROOM_NOT_FOUND', '找不到这个房间，请确认已连上房主热点并重新扫码');
    return;
  }
  const name = normalizeName(msg.nickname);
  if (!isValidName(name)) {
    sendError(ws, 'NAME_INVALID', '昵称需要 1–12 个字');
    return;
  }
  if (nameTaken(room, name)) {
    sendError(ws, 'NAME_TAKEN', '这个昵称已经被用了，换一个吧');
    return;
  }
  if (room.players.size >= MAX_PLAYERS) {
    sendError(ws, 'ROOM_FULL', `房间最多 ${MAX_PLAYERS} 人，已经满了`);
    return;
  }

  const waiting = room.phase === 'playing';
  const player = addPlayer(room, name, { waiting });
  bindSocket(ws, room, { player, host: false });
  sendJson(ws, {
    type: 'joined',
    roomCode: room.code,
    playerToken: player.token,
    playerId: player.id
  });
  broadcastRoom(room);
}

function handleResume(ws, msg) {
  const code = String(msg.roomCode || '').trim().toUpperCase();
  const room = rooms.get(code);
  if (!room) {
    sendError(ws, 'ROOM_NOT_FOUND', '房间已失效，请重新扫码');
    return;
  }
  const hostOk = !!msg.hostToken && safeEqual(String(msg.hostToken), room.hostToken);
  const player = msg.playerToken ? findPlayerByToken(room, String(msg.playerToken)) : null;
  if (!hostOk && !player) {
    sendError(ws, 'RESUME_FAILED', '房间已失效，请重新扫码');
    return;
  }
  bindSocket(ws, room, { player, host: hostOk });
  broadcastRoom(room);
}

function handleStartGame(room, ws) {
  if (!isCurrentHost(room, ws)) {
    sendError(ws, 'HOST_ONLY', '只有房主可以开始游戏');
    return;
  }
  if (room.game === 'taboo') { startTaboo(room, ws); return; }
  if (room.game === 'undercover') { startUndercover(room, ws); return; }
  if (room.game === 'shuiyu') { startShuiyu(room, ws); return; }
  if (room.game === 'dice') { startDice(room, ws); return; }
  if (room.game === 'zjh') { startZjh(room, ws); return; }
  if (room.phase !== 'lobby' && room.phase !== 'finished') {
    sendError(ws, 'BAD_PHASE', '现在不能开始游戏');
    return;
  }
  if (room.players.size < MIN_PLAYERS) {
    sendError(ws, 'NOT_ENOUGH_PLAYERS', '至少需要 2 名玩家才能开始');
    return;
  }
  if (room.phase === 'finished') startNewGame(room);
  const res = startNextRound(room);
  if (!res.ok) {
    sendError(ws, res.code, res.message);
    return;
  }
  broadcastRoom(room);
}

function handleNextRound(room, ws) {
  if (!isCurrentHost(room, ws)) {
    sendError(ws, 'HOST_ONLY', '只有房主可以开始下一轮');
    return;
  }
  if (room.phase !== 'roundEnd') {
    sendError(ws, 'BAD_PHASE', '现在不能开始下一轮');
    return;
  }
  if (room.round >= room.settings.rounds) {
    finishGame(room);
    broadcastRoom(room);
    return;
  }
  const res = startNextRound(room);
  if (!res.ok) {
    sendError(ws, res.code, res.message);
    return;
  }
  broadcastRoom(room);
}

function handleEndRound(room, ws) {
  if (!isCurrentHost(room, ws)) {
    sendError(ws, 'HOST_ONLY', '只有房主可以结束本轮');
    return;
  }
  if (room.phase !== 'playing') {
    sendError(ws, 'BAD_PHASE', '现在不在游戏中');
    return;
  }
  endRound(room);
  broadcastRoom(room);
}

function handleFinishGame(room, ws) {
  if (!isCurrentHost(room, ws)) {
    sendError(ws, 'HOST_ONLY', '只有房主可以结束游戏');
    return;
  }
  if (room.game === 'headword' && room.phase === 'playing') endRound(room);
  if (room.phase !== 'playing' && room.phase !== 'roundEnd' && room.phase !== 'finished') {
    sendError(ws, 'BAD_PHASE', '现在不能结束游戏');
    return;
  }
  room.phase = 'finished';
  room.activePlayerId = null;
  room.turnStartedAt = null;
  room.turnEndsAt = null;
  broadcastRoom(room);
}

function handleReturnLobby(room, ws) {
  if (!isCurrentHost(room, ws)) {
    sendError(ws, 'HOST_ONLY', '只有房主可以返回大厅');
    return;
  }
  if (room.phase !== 'roundEnd' && room.phase !== 'finished' && room.phase !== 'lobby') {
    sendError(ws, 'BAD_PHASE', '请先结束本轮');
    return;
  }
  const game = room.game;
  resetGameState(room);
  room.game = game;
  room.phase = 'lobby';
  broadcastRoom(room);
}

function handleUpdateSettings(room, ws, msg) {
  if (!isCurrentHost(room, ws)) {
    sendError(ws, 'HOST_ONLY', '只有房主可以修改设置');
    return;
  }
  if (room.phase !== 'lobby' && room.phase !== 'finished') {
    sendError(ws, 'BAD_PHASE', '游戏进行中不能修改设置');
    return;
  }
  const input = msg.settings && typeof msg.settings === 'object' ? msg.settings : {};
  const next = { ...room.settings };

  if (input.secondsPerTurn !== undefined) {
    if (input.secondsPerTurn === 'auto') {
      next.secondsPerTurn = 'auto';
    } else if (input.secondsPerTurn === 'none') {
      next.secondsPerTurn = 'none';
    } else {
      const n = Number(input.secondsPerTurn);
      if (![30, 45, 60, 90, 120].includes(n)) {
        sendError(ws, 'BAD_SETTING', '每人时间只能是 自动/不计时/30/45/60/90/120 秒');
        return;
      }
      next.secondsPerTurn = n;
    }
  }
  if (input.rounds !== undefined) {
    const n = Number(input.rounds);
    if (!Number.isInteger(n) || n < 1 || n > 5) {
      sendError(ws, 'BAD_SETTING', '轮数只能是 1–5 轮');
      return;
    }
    next.rounds = n;
  }
  if (input.showCategory !== undefined) {
    next.showCategory = !!input.showCategory;
  }
  if (input.tabooLives !== undefined) {
    const n = Number(input.tabooLives);
    if (![2, 3, 4, 5].includes(n)) { sendError(ws, 'BAD_SETTING', '生命数只能是 2–5'); return; }
    next.tabooLives = n;
  }
  if (input.syHand !== undefined) {
    const n = Number(input.syHand);
    if (![2, 3, 4, 5].includes(n)) { sendError(ws, 'BAD_SETTING', '水鱼每人 2–5 张'); return; }
    next.syHand = n;
  }
  if (input.diceRerolls !== undefined) {
    const n = Number(input.diceRerolls);
    if (![0, 1, 2, 3, 4, 5].includes(n)) { sendError(ws, 'BAD_SETTING', '重摇次数只能是 0–5'); return; }
    next.diceRerolls = n;
  }
  if (input.zjhA23 !== undefined) next.zjhA23 = !!input.zjhA23;
  if (input.diceCount !== undefined) {
    const n = Number(input.diceCount);
    if (![3, 4, 5, 6].includes(n)) { sendError(ws, 'BAD_SETTING', '骰子每人 3–6 颗'); return; }
    next.diceCount = n;
  }
  if (input.ucCount !== undefined) {
    const n = Number(input.ucCount);
    if (![0, 1, 2].includes(n)) { sendError(ws, 'BAD_SETTING', '卧底数量只能是 自动/1/2'); return; }
    next.ucCount = n;
  }
  if (input.theme !== undefined) {
    const t = String(input.theme);
    if (t !== 'random' && t !== 'random-category' && !THEME_NAMES.includes(t)) {
      sendError(ws, 'BAD_SETTING', '没有这个主题');
      return;
    }
    next.theme = t;
  }

  room.settings = next;
  broadcastRoom(room);
}

function handleRename(room, ws, msg) {
  if (!isCurrentHost(room, ws)) {
    sendError(ws, 'HOST_ONLY', '只有房主可以改名');
    return;
  }
  const target = room.players.get(msg.playerId);
  if (!target) {
    sendError(ws, 'PLAYER_NOT_FOUND', '找不到这名玩家');
    return;
  }
  const name = normalizeName(msg.name);
  if (!isValidName(name)) {
    sendError(ws, 'NAME_INVALID', '昵称需要 1–12 个字');
    return;
  }
  if (nameTaken(room, name) && normalizeText(name) !== normalizeText(target.name)) {
    sendError(ws, 'NAME_TAKEN', '这个名字已经有人用了');
    return;
  }
  target.name = name;
  broadcastRoom(room);
}

function handleKick(room, ws, msg) {
  if (!isCurrentHost(room, ws)) {
    sendError(ws, 'HOST_ONLY', '只有房主可以移除玩家');
    return;
  }
  const target = room.players.get(msg.playerId);
  if (!target) {
    sendError(ws, 'PLAYER_NOT_FOUND', '找不到这名玩家');
    return;
  }
  if (target.id === room.hostPlayerId) {
    sendError(ws, 'CANNOT_KICK_HOST', '房主不能移除自己');
    return;
  }
  removePlayer(room, target);
  broadcastRoom(room);
}

function handleSkipTurn(room, ws) {
  if (room.phase !== 'playing') {
    sendError(ws, 'BAD_PHASE', '现在不在游戏中');
    return;
  }
  const hostOk = isCurrentHost(room, ws);
  const playerOk = isCurrentPlayer(room, ws) && ws.playerId === room.activePlayerId;
  if (!hostOk && !playerOk) {
    sendError(ws, 'NOT_YOUR_TURN', '现在还不能跳过');
    return;
  }
  advanceTurn(room);
  broadcastRoom(room);
}

function handleSubmitGuess(room, ws, msg) {
  if (room.phase !== 'playing') {
    sendError(ws, 'BAD_PHASE', '现在不在游戏中');
    return;
  }
  if (!isCurrentPlayer(room, ws)) {
    sendError(ws, 'NOT_A_PLAYER', '只有当前玩家可以猜词');
    return;
  }
  const player = room.players.get(ws.playerId);
  if (!player) {
    sendError(ws, 'PLAYER_NOT_FOUND', '玩家不存在');
    return;
  }
  if (player.waiting) {
    sendError(ws, 'WAITING', '你将在下一轮开始参与');
    return;
  }
  if (room.activePlayerId !== player.id) {
    sendError(ws, 'NOT_YOUR_TURN', '还没轮到你');
    return;
  }
  if (player.guessed) {
    sendError(ws, 'ALREADY_GUESSED', '你已经猜对了');
    return;
  }
  if (room.turnEndsAt && Date.now() > room.turnEndsAt) {
    advanceTurn(room);
    broadcastRoom(room);
    sendError(ws, 'TIME_UP', '时间到了');
    return;
  }

  const guess = normalizeText(msg.guess);
  if (!guess) {
    sendError(ws, 'EMPTY_GUESS', '先输入你猜的词');
    return;
  }

  const answers = [player.normWord, ...player.normAliases].filter(Boolean);
  if (answers.includes(guess)) {
    player.guessed = true;
    player.score += 1;
    if (room.turnStartedAt) {
      player.totalGuessMs += Math.max(0, Date.now() - room.turnStartedAt);
    }
    sendJson(ws, {
      type: 'guess_result',
      correct: true,
      word: player.word,
      remaining: 0,
      ended: false,
      message: `猜对了！答案是「${player.word}」`
    });
    advanceTurn(room);
    broadcastRoom(room);
    return;
  }

  player.wrongGuesses += 1;
  const remaining = Math.max(0, WRONG_LIMIT - player.wrongGuesses);
  if (remaining === 0) {
    sendJson(ws, {
      type: 'guess_result',
      correct: false,
      word: null,
      remaining: 0,
      ended: true,
      message: `猜错 ${WRONG_LIMIT} 次，你的本轮机会用完了`
    });
    advanceTurn(room);
    broadcastRoom(room);
  } else {
    sendJson(ws, {
      type: 'guess_result',
      correct: false,
      word: null,
      remaining,
      ended: false,
      message: `不对，还可以猜 ${remaining} 次`
    });
    broadcastRoom(room);
  }
}

// ---------------- 合集：切换与两款新游戏 ----------------

function resetGameState(room) {
  room.phase = 'lobby';
  room.round = 0;
  room.taboo = null;
  room.undercover = null;
  room.shuiyu = null;
  room.dice = null;
  room.zjh = null;
  room.turnOrder = [];
  room.turnIndex = -1;
  room.activePlayerId = null;
  room.turnStartedAt = null;
  room.turnEndsAt = null;
  room.lastRoundResults = null;
  room.roundTheme = null;
  for (const p of room.players.values()) {
    p.score = 0;
    p.guessed = false;
    p.wrongGuesses = 0;
    p.word = null;
    p.category = null;
    p.waiting = false;
    p.lives = 0;
    p.out = false;
    p.accusedCount = 0;
    p.hitCount = 0;
    p.lastAccuser = null;
    p.tabooCard = null;
    p.ucWord = null;
    p.ucUndercover = false;
    p.alive = true;
    p.votedFor = null;
  }
}

function handleWantGame(room, ws, msg) {
  const player = room.players.get(ws.playerId);
  if (!player) {
    sendError(ws, 'NOT_A_PLAYER', '只有房间里的玩家可以选');
    return;
  }
  if (room.phase === 'playing') {
    sendError(ws, 'BAD_PHASE', '游戏进行中，等这局结束再选');
    return;
  }
  const game = String(msg.game || '');
  if (game && !GAMES.includes(game)) {
    sendError(ws, 'BAD_GAME', '没有这个游戏');
    return;
  }
  if (!game || room.wants.get(player.id) === game) {
    room.wants.delete(player.id);
  } else {
    room.wants.set(player.id, game);
  }
  broadcastRoom(room);
}

function handleSwitchGame(room, ws, msg) {
  if (!isCurrentHost(room, ws)) {
    sendError(ws, 'HOST_ONLY', '只有房主可以换游戏');
    return;
  }
  if (room.phase === 'playing') {
    sendError(ws, 'BAD_PHASE', '游戏进行中不能换，先结束本局');
    return;
  }
  const game = String(msg.game || '');
  if (!GAMES.includes(game)) {
    sendError(ws, 'BAD_GAME', '没有这个游戏');
    return;
  }
  room.game = game;
  resetGameState(room);
  broadcastRoom(room);
}

function nextTabooCard(room, player) {
  const used = new Set([...room.players.values()].map(p => p.tabooCard).filter(Boolean));
  const pool = TABOO_CARDS.filter(c => !used.has(c));
  if (!pool.length) return TABOO_CARDS[Math.floor(Math.random() * TABOO_CARDS.length)];
  return pool[Math.floor(Math.random() * pool.length)];
}

function startTaboo(room, ws) {
  const players = [...room.players.values()];
  if (players.length < 2) {
    sendError(ws, 'NOT_ENOUGH_PLAYERS', '至少 2 人才能玩');
    return;
  }
  const lives = room.settings.tabooLives || 3;
  room.phase = 'playing';
  room.taboo = { lives, log: [], pending: null };
  const deck = shuffle(TABOO_CARDS.slice());
  players.forEach((p, i) => {
    p.lives = lives;
    p.out = false;
    p.tabooCard = deck[i % deck.length];
    p.waiting = false;
  });
  broadcastRoom(room);
}

function handleTabooAccuse(room, ws, msg) {
  if (room.phase !== 'playing' || !room.taboo) {
    sendError(ws, 'BAD_PHASE', '现在不在游戏中');
    return;
  }
  const accuser = room.players.get(ws.playerId);
  if (!accuser) {
    sendError(ws, 'NOT_A_PLAYER', '你不在这个房间');
    return;
  }
  const target = room.players.get(msg.targetId);
  if (!target) {
    sendError(ws, 'PLAYER_NOT_FOUND', '找不到这名玩家');
    return;
  }
  if (target.id === accuser.id) {
    sendError(ws, 'BAD_TARGET', '不能举报自己');
    return;
  }
  if (target.out) {
    sendError(ws, 'ALREADY_OUT', '他已经出局了');
    return;
  }
  room.taboo.pending = { accuserId: accuser.id, targetId: target.id };
  if (target.socket) {
    sendJson(target.socket, {
      type: 'taboo_prompt',
      fromName: accuser.name,
      card: target.tabooCard
    });
  }
  broadcastRoom(room);
}

function handleTabooJudge(room, ws, msg) {
  if (!room.taboo || !room.taboo.pending) {
    sendError(ws, 'NO_PENDING', '没有待处理的指认');
    return;
  }
  const pending = room.taboo.pending;
  if (pending.targetId !== ws.playerId) {
    sendError(ws, 'NOT_TARGET', '这条指认不是针对你的');
    return;
  }
  const target = room.players.get(pending.targetId);
  room.taboo.pending = null;
  if (!target) {
    broadcastRoom(room);
    return;
  }
  const accuser = room.players.get(pending.accuserId);
  target.accusedCount = (target.accusedCount || 0) + 1;
  target.lastAccuser = accuser ? accuser.name : null;
  if (msg.agree) {
    target.lives = Math.max(0, (target.lives || 0) - 1);
    target.hitCount = (target.hitCount || 0) + 1;
    room.taboo.log.push({
      name: target.name,
      card: target.tabooCard,
      lives: target.lives,
      by: accuser ? accuser.name : '',
      at: Date.now()
    });
    if (target.lives <= 0) target.out = true;
    else target.tabooCard = nextTabooCard(room, target);
  }
  broadcastRoom(room);

  const alive = [...room.players.values()].filter(p => !p.out);
  if (alive.length <= 1) {
    room.phase = 'finished';
    room.taboo.winner = alive.length ? alive[0].name : null;
    broadcastRoom(room);
  }
}

function handleTabooReset(room, ws) {
  if (!isCurrentHost(room, ws)) {
    sendError(ws, 'HOST_ONLY', '只有房主可以重开');
    return;
  }
  for (const p of room.players.values()) {
    p.out = false;
    p.lives = 0;
    p.accusedCount = 0;
    p.hitCount = 0;
    p.lastAccuser = null;
    p.tabooCard = null;
  }
  room.taboo = null;
  startTaboo(room, ws);
}

function startUndercover(room, ws) {
  const players = [...room.players.values()];
  if (players.length < 2) {
    sendError(ws, 'NOT_ENOUGH_PLAYERS', '至少 2 人才能玩');
    return;
  }
  if (!UNDERCOVER_PAIRS.length) {
    sendError(ws, 'NO_PAIRS', '词对数据缺失');
    return;
  }
  const pair = UNDERCOVER_PAIRS[Math.floor(Math.random() * UNDERCOVER_PAIRS.length)];
  const flip = Math.random() < 0.5;
  const civilianWord = flip ? pair[1] : pair[0];
  const undercoverWord = flip ? pair[0] : pair[1];
  const wanted = room.settings.ucCount || 0;
  let ucCount = wanted > 0 ? wanted : (players.length >= 7 ? 2 : 1);
  ucCount = Math.min(ucCount, players.length - 1);

  const ids = shuffle(players.map(p => p.id));
  const ucIds = new Set(ids.slice(0, ucCount));

  players.forEach(p => {
    p.ucUndercover = ucIds.has(p.id);
    p.ucWord = p.ucUndercover ? undercoverWord : civilianWord;
    p.alive = true;
    p.votedFor = null;
    p.waiting = false;
    p.score = 0;
  });

  room.phase = 'playing';
  room.undercover = {
    civilianWord,
    undercoverWord,
    round: 1,
    phase: 'describe',
    order: ids,
    speakerIndex: 0,
    votes: {},
    lastEliminated: null,
    winner: null
  };
  broadcastRoom(room);
}

function aliveIds(room) {
  return [...room.players.values()].filter(p => p.alive !== false).map(p => p.id);
}

function handleUcNext(room, ws) {
  if (room.phase !== 'playing' || !room.undercover) {
    sendError(ws, 'BAD_PHASE', '现在不在游戏中');
    return;
  }
  const uc = room.undercover;
  const speakerId = uc.order[uc.speakerIndex];
  const isSpeaker = ws.playerId && ws.playerId === speakerId;
  if (!isCurrentHost(room, ws) && !isSpeaker) {
    sendError(ws, 'NOT_YOUR_TURN', '还没轮到你');
    return;
  }
  uc.speakerIndex += 1;
  uc.order = uc.order.filter(id => {
    const p = room.players.get(id);
    return p && p.alive !== false;
  });
  if (uc.speakerIndex >= uc.order.length) {
    uc.phase = 'vote';
    uc.votes = {};
  }
  broadcastRoom(room);
}

function handleUcVote(room, ws, msg) {
  if (room.phase !== 'playing' || !room.undercover) {
    sendError(ws, 'BAD_PHASE', '现在不在游戏中');
    return;
  }
  const uc = room.undercover;
  if (uc.phase !== 'vote') {
    sendError(ws, 'BAD_PHASE', '现在不是投票时间');
    return;
  }
  const voter = room.players.get(ws.playerId);
  if (!voter || voter.alive === false) {
    sendError(ws, 'NOT_A_PLAYER', '你不在投票范围内');
    return;
  }
  const target = room.players.get(msg.targetId);
  if (!target || target.alive === false) {
    sendError(ws, 'BAD_TARGET', '这个人不能投');
    return;
  }
  if (target.id === voter.id) {
    sendError(ws, 'BAD_TARGET', '不能投自己');
    return;
  }
  voter.votedFor = target.id;
  uc.votes[voter.id] = target.id;
  const alive = aliveIds(room);
  const votedCount = alive.filter(id => uc.votes[id]).length;
  broadcastRoom(room);
  if (votedCount >= alive.length) tallyVotes(room);
}

function handleUcTally(room, ws) {
  if (!isCurrentHost(room, ws)) {
    sendError(ws, 'HOST_ONLY', '只有房主可以提前计票');
    return;
  }
  if (!room.undercover || room.undercover.phase !== 'vote') {
    sendError(ws, 'BAD_PHASE', '现在不是投票时间');
    return;
  }
  tallyVotes(room);
}

function tallyVotes(room) {
  const uc = room.undercover;
  const alive = aliveIds(room);
  const counts = new Map();
  for (const id of alive) {
    const t = room.players.get(id).votedFor;
    if (t) counts.set(t, (counts.get(t) || 0) + 1);
  }
  let max = 0;
  let top = [];
  for (const [id, n] of counts) {
    if (n > max) { max = n; top = [id]; }
    else if (n === max) top.push(id);
  }

  uc.phase = 'result';
  uc.votes = {};
  for (const p of room.players.values()) p.votedFor = null;

  if (top.length !== 1) {
    uc.lastEliminated = { tie: true, names: top.map(id => room.players.get(id).name) };
    if (alive.length <= 2) {
      uc.winner = '卧底';
      room.phase = 'finished';
    }
    broadcastRoom(room);
    return;
  }

  const out = room.players.get(top[0]);
  out.alive = false;
  uc.lastEliminated = {
    tie: false,
    id: out.id,
    name: out.name,
    wasUndercover: out.ucUndercover
  };
  checkUcEnd(room);
  broadcastRoom(room);
}

function checkUcEnd(room) {
  const uc = room.undercover;
  const alive = [...room.players.values()].filter(p => p.alive !== false);
  const ucAlive = alive.filter(p => p.ucUndercover).length;
  const civAlive = alive.length - ucAlive;
  if (ucAlive === 0) {
    uc.winner = '平民阵营';
    room.phase = 'finished';
  } else if (ucAlive >= civAlive) {
    uc.winner = '卧底';
    room.phase = 'finished';
  }
}

function handleUcNextRound(room, ws) {
  if (!isCurrentHost(room, ws)) {
    sendError(ws, 'HOST_ONLY', '只有房主可以继续');
    return;
  }
  const uc = room.undercover;
  if (!uc) {
    sendError(ws, 'BAD_PHASE', '现在不在游戏中');
    return;
  }
  if (uc.winner) {
    resetGameState(room);
    broadcastRoom(room);
    return;
  }
  uc.round += 1;
  uc.phase = 'describe';
  uc.speakerIndex = 0;
  uc.order = shuffle(aliveIds(room));
  uc.votes = {};
  uc.lastEliminated = null;
  broadcastRoom(room);
}

// ---------------- 水鱼（发牌器） ----------------

const CARD_SUITS = ['S', 'H', 'D', 'C'];
const CARD_RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

function buildDeck() {
  const deck = [];
  for (const suit of CARD_SUITS) {
    for (const rank of CARD_RANKS) deck.push(suit + rank);
  }
  return shuffle(deck);
}

function startShuiyu(room, ws) {
  const players = [...room.players.values()];
  if (players.length < 2) {
    sendError(ws, 'NOT_ENOUGH_PLAYERS', '至少 2 人才能发牌');
    return;
  }
  const handSize = room.settings.syHand || 4;
  if (players.length * handSize > 52) {
    sendError(ws, 'TOO_MANY_PLAYERS', '人太多，一副牌不够发');
    return;
  }
  let bankerId = room.shuiyu && room.shuiyu.bankerId;
  if (!bankerId || !room.players.has(bankerId)) {
    bankerId = room.hostPlayerId && room.players.has(room.hostPlayerId) ? room.hostPlayerId : players[0].id;
  }
  const deck = buildDeck();
  let cursor = 0;
  for (const p of players) {
    p.syCards = deck.slice(cursor, cursor + handSize);
    cursor += handSize;
    p.waiting = false;
  }
  room.shuiyu = {
    phase: 'playing',
    bankerId,
    handSize,
    round: (room.shuiyu && room.shuiyu.round ? room.shuiyu.round : 0) + 1,
    dealtAt: Date.now(),
    remaining: 52 - handSize * players.length,
    total: 52,
    picks: {}
  };
  room.phase = 'playing';
  broadcastRoom(room);
}

const SY_MODES = { zoushui: '走水', an: '暗攻', qiang: '强攻' };

function handleSyPick(room, ws, msg) {
  const sy = room.shuiyu;
  if (!sy || sy.phase === 'finished') {
    sendError(ws, 'BAD_PHASE', '现在不能选');
    return;
  }
  const player = room.players.get(ws.playerId);
  if (!player || !player.syCards) {
    sendError(ws, 'NOT_A_PLAYER', '你这一局没有牌');
    return;
  }
  if (player.id === sy.bankerId) {
    sendError(ws, 'BANKER_NO_PICK', '庄家不用选亮牌方式');
    return;
  }
  const mode = String(msg.mode || '');
  if (!SY_MODES[mode]) {
    sendError(ws, 'BAD_MODE', '只能选 走水 / 暗攻 / 强攻');
    return;
  }
  sy.picks = sy.picks || {};
  if (sy.picks[player.id]) {
    sendError(ws, 'PICK_LOCKED', '已经选过了，不能改');
    return;
  }
  sy.picks[player.id] = mode;
  broadcastRoom(room);
}

// ---------------- 炸金花 ----------------
const ZJH_RANKS = { '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9, '10': 10, 'J': 11, 'Q': 12, 'K': 13, 'A': 14 };
const ZJH_TYPE_NAMES = { 6: '豹子', 5: '顺金', 4: '金花', 3: '顺子', 2: '对子', 1: '单张' };

function zjhCardValue(card) {
  return ZJH_RANKS[String(card).slice(1)] || 0;
}

function zjhEvaluate(cards, a23) {
  const vals = cards.map(zjhCardValue).sort((a, b) => b - a);
  const suits = cards.map(c => String(c)[0]);
  const flush = suits[0] === suits[1] && suits[1] === suits[2];
  const uniq = [...new Set(vals)];
  const trip = uniq.length === 1;
  let straight = false;
  let straightHigh = 0;
  if (uniq.length === 3) {
    if (uniq[0] - uniq[1] === 1 && uniq[1] - uniq[2] === 1) {
      straight = true;
      straightHigh = uniq[0];
    } else if (a23 && uniq[0] === 14 && uniq[1] === 3 && uniq[2] === 2) {
      straight = true;
      straightHigh = 3;
    }
  }
  let pairRank = 0;
  let kicker = 0;
  if (uniq.length === 2) {
    const a = vals[0], b = vals[1], c = vals[2];
    pairRank = a === b ? a : (b === c ? b : a);
    kicker = a === b ? c : a;
  }
  let type = 1;
  let key = vals.slice();
  if (trip) { type = 6; key = [vals[0]]; }
  else if (straight && flush) { type = 5; key = [straightHigh]; }
  else if (flush) { type = 4; key = vals.slice(); }
  else if (straight) { type = 3; key = [straightHigh]; }
  else if (pairRank) { type = 2; key = [pairRank, kicker]; }
  return { type, name: ZJH_TYPE_NAMES[type], key };
}

function zjhCompare(a, b) {
  if (a.type !== b.type) return a.type - b.type;
  for (let i = 0; i < Math.max(a.key.length, b.key.length); i++) {
    const av = a.key[i] || 0;
    const bv = b.key[i] || 0;
    if (av !== bv) return av - bv;
  }
  return 0;
}

function startZjh(room, ws) {
  const players = [...room.players.values()];
  if (players.length < 2) {
    sendError(ws, 'NOT_ENOUGH_PLAYERS', '至少 2 人才能发牌');
    return;
  }
  const deck = buildDeck();
  const hands = {};
  let cursor = 0;
  for (const p of players) {
    hands[p.id] = deck.slice(cursor, cursor + 3);
    cursor += 3;
    p.waiting = false;
  }
  room.zjh = {
    phase: 'playing',
    round: (room.zjh && room.zjh.round ? room.zjh.round : 0) + 1,
    dealtAt: Date.now(),
    hands,
    revealed: false
  };
  room.phase = 'playing';
  broadcastRoom(room);
}

function handleZjhDeal(room, ws) {
  if (!isCurrentHost(room, ws)) {
    sendError(ws, 'HOST_ONLY', '只有房主可以发牌');
    return;
  }
  startZjh(room, ws);
}

function handleZjhReveal(room, ws) {
  if (!isCurrentHost(room, ws)) {
    sendError(ws, 'HOST_ONLY', '只有房主可以摊牌');
    return;
  }
  const z = room.zjh;
  if (!z || !z.hands) {
    sendError(ws, 'BAD_PHASE', '还没发牌');
    return;
  }
  z.revealed = true;
  z.phase = 'finished';
  room.phase = 'finished';
  broadcastRoom(room);
}

function zjhView(room, viewerId) {
  const z = room.zjh;
  if (!z) return null;
  const a23 = room.settings.zjhA23 !== false;
  const rows = [...room.players.values()]
    .filter(p => z.hands[p.id])
    .map(p => {
      const cards = z.hands[p.id];
      const ev = zjhEvaluate(cards, a23);
      return {
        playerId: p.id,
        name: p.name,
        cards: z.revealed ? cards : null,
        count: cards.length,
        type: z.revealed ? ev.type : null,
        typeName: z.revealed ? ev.name : null
      };
    });
  let winners = [];
  if (z.revealed) {
    let best = null;
    for (const p of [...room.players.values()].filter(x => z.hands[x.id])) {
      const ev = zjhEvaluate(z.hands[p.id], a23);
      if (!best || zjhCompare(ev, best.ev) > 0) best = { id: p.id, ev };
    }
    if (best) {
      winners = rows.filter(r => {
        const ev = zjhEvaluate(z.hands[r.playerId], a23);
        return zjhCompare(ev, best.ev) === 0;
      }).map(r => r.playerId);
    }
  }
  return {
    phase: z.phase,
    round: z.round,
    revealed: !!z.revealed,
    a23,
    myCards: viewerId && z.hands[viewerId] ? z.hands[viewerId] : null,
    rows,
    winners
  };
}

function handleSyReorder(room, ws, msg) {
  const sy = room.shuiyu;
  if (!sy || sy.reveal) {
    sendError(ws, 'BAD_PHASE', '开牌后不能再挪牌');
    return;
  }
  const player = room.players.get(ws.playerId);
  if (!player || !player.syCards) {
    sendError(ws, 'NOT_A_PLAYER', '你这一局没有牌');
    return;
  }
  const order = Array.isArray(msg.order) ? msg.order.map(String) : [];
  const mine = player.syCards.slice();
  if (order.length !== mine.length) {
    sendError(ws, 'BAD_ORDER', '牌对不上');
    return;
  }
  const left = mine.slice();
  for (const card of order) {
    const idx = left.indexOf(card);
    if (idx === -1) {
      sendError(ws, 'BAD_ORDER', '牌对不上');
      return;
    }
    left.splice(idx, 1);
  }
  player.syCards = order;
  broadcastRoom(room);
}

function handleSyOpen(room, ws) {
  const sy = room.shuiyu;
  if (!sy) {
    sendError(ws, 'BAD_PHASE', '还没发牌');
    return;
  }
  const player = room.players.get(ws.playerId);
  const isBanker = player && player.id === sy.bankerId;
  if (!isBanker && !isCurrentHost(room, ws)) {
    sendError(ws, 'BANKER_ONLY', '只有庄家可以开牌');
    return;
  }
  if (sy.reveal) {
    sendError(ws, 'ALREADY_OPEN', '已经开牌了');
    return;
  }
  sy.reveal = true;
  sy.phase = 'finished';
  broadcastRoom(room);
}

function syTable(room, viewerId) {
  const sy = room.shuiyu;
  if (!sy) return [];
  const picks = sy.picks || {};
  return [...room.players.values()].filter(p => p.syCards).map(p => {
    const isBanker = p.id === sy.bankerId;
    const mode = isBanker ? 'banker' : (picks[p.id] || null);
    const mine = p.syCards || [];
    const revealed = !!sy.reveal;
    // 只有走水、强攻的最上面一张对外可见；庄家永远盖着；开牌后全部可见
    const topVisible = mode === 'zoushui' || mode === 'qiang';
    return {
      playerId: p.id,
      name: p.name,
      banker: isBanker,
      mode,
      count: mine.length,
      top: topVisible || revealed ? mine[0] : null,
      cards: revealed ? mine : null,
      revealed
    };
  });
}

function handleSyDeal(room, ws) {
  if (!isCurrentHost(room, ws)) {
    sendError(ws, 'HOST_ONLY', '只有房主可以发牌');
    return;
  }
  startShuiyu(room, ws);
}

function handleSyBanker(room, ws, msg) {
  if (!isCurrentHost(room, ws)) {
    sendError(ws, 'HOST_ONLY', '只有房主可以指定庄家');
    return;
  }
  const target = room.players.get(msg.playerId);
  if (!target) {
    sendError(ws, 'PLAYER_NOT_FOUND', '找不到这名玩家');
    return;
  }
  if (!room.shuiyu) {
    room.shuiyu = { phase: 'playing', bankerId: target.id, handSize: room.settings.syHand || 4, round: 1 };
  } else {
    room.shuiyu.bankerId = target.id;
  }
  if (room.phase === 'lobby') room.phase = 'playing';
  broadcastRoom(room);
}

// ---------------- 大话骰 ----------------

function rollDice(count) {
  const out = [];
  for (let i = 0; i < count; i++) out.push(1 + Math.floor(Math.random() * 6));
  return out;
}

function startDice(room, ws) {
  const players = [...room.players.values()];
  if (players.length < 2) {
    sendError(ws, 'NOT_ENOUGH_PLAYERS', '至少 2 人才能玩');
    return;
  }
  const count = room.settings.diceCount || 5;
  const rerollLimit = room.settings.diceRerolls !== undefined ? room.settings.diceRerolls : 5;
  const order = players.map(p => p.id);
  const dice = {};
  const rerolls = {};
  for (const p of players) {
    dice[p.id] = rollDice(count);
    rerolls[p.id] = rerollLimit;
    p.waiting = false;
  }
  room.dice = {
    phase: 'playing',
    count,
    order,
    turnIndex: 0,
    turnPlayerId: null,
    bid: null,
    history: [],
    dice,
    rerolls,
    rerollLimit,
    rerolledBy: [],
    loserId: null,
    openerId: null,
    openKind: null,
    multiplier: 1,
    actual: null,
    success: null,
    reveal: false,
    round: (room.dice && room.dice.round ? room.dice.round : 0) + 1
  };
  room.phase = 'playing';
  broadcastRoom(room);
}

function handleDiceStart(room, ws) {
  if (!isCurrentHost(room, ws)) {
    sendError(ws, 'HOST_ONLY', '只有房主可以开始');
    return;
  }
  startDice(room, ws);
}

// 人头一：起步个数跟着人数走
function bidMinima(playerCount) {
  const n = playerCount;
  return {
    one: n,                                  // 叫 1：N 个
    pure: n >= 3 ? n + 1 : n,                // 斋：3 人起 N+1，2 人 N
    fly: n >= 3 ? n + 2 : n + 1              // 飞：3 人起 N+2，2 人 N+1
  };
}

function bidModeOf(face) {
  return Number(face) === 1 ? 'one' : 'fly';
}

function validateBid(room, prev, next) {
  const n = room.dice.order.length;
  const mins = bidMinima(n);
  if (next.mode === 'one' && next.face !== 1) return { ok: false, msg: '叫 1 的时候点数必须是 1' };
  if (next.mode !== 'one' && next.face === 1) return { ok: false, msg: '要叫 1 请用「叫 1」' };
  if (!(next.count >= 1 && next.count <= 99)) return { ok: false, msg: '个数不对' };

  if (!prev) {
    if (next.count < mins[next.mode]) {
      return { ok: false, msg: `起步至少要 ${mins[next.mode]} 个（${next.mode === 'one' ? '叫 1' : next.mode === 'pure' ? '斋' : '飞'}）` };
    }
    return { ok: true };
  }

  if (prev.mode === 'one') {
    // 叫了 1 之后：个数必须比上家多，点数可以换（3 个 2 比 2 个 1 大）
    if (next.count <= prev.count) {
      return { ok: false, msg: `叫了 ${prev.count} 个 1 之后，个数要比它多（至少 ${prev.count + 1} 个）` };
    }
    return { ok: true };
  }

  if (next.mode === 'one') return { ok: false, msg: '已经叫过点数了，不能再改叫 1' };

  if (next.mode === prev.mode) {
    if (next.count > prev.count) return { ok: true };
    if (next.count === prev.count && next.face > prev.face) return { ok: true };
    return { ok: false, msg: '个数要变多，或个数相同点数变大' };
  }

  if (prev.mode === 'pure' && next.mode === 'fly') {
    if (next.count >= prev.count * 2) return { ok: true };
    return { ok: false, msg: `斋转飞个数要翻倍，至少 ${prev.count * 2} 个` };
  }

  if (prev.mode === 'fly' && next.mode === 'pure') {
    const floor = Math.max(mins.pure, prev.count - 2);
    if (next.count >= prev.count - 2 && next.count >= mins.pure
        && (next.count > prev.count - 2 || next.face >= prev.face)) return { ok: true };
    return { ok: false, msg: `飞转斋最多退两个，至少 ${floor} 个` };
  }

  return { ok: false, msg: '这个叫法不合规则' };
}

function handleDiceBidDisabled(room, ws) {
  sendError(ws, 'BID_DISABLED', '叫点改成线下自己喊，用「开 / 劈」结算就行');
}

function handleDiceBid(room, ws, msg) {
  const d = room.dice;
  if (!d || d.phase !== 'bidding') {
    sendError(ws, 'BAD_PHASE', '现在不能叫点');
    return;
  }
  if (ws.playerId !== d.turnPlayerId) {
    sendError(ws, 'NOT_YOUR_TURN', '还没轮到你');
    return;
  }
  const count = Number(msg.count);
  const face = Number(msg.face);
  const mode = ['one', 'pure', 'fly'].includes(String(msg.mode))
    ? String(msg.mode)
    : (face === 1 ? 'one' : (msg.pure ? 'pure' : 'fly'));
  if (!(count >= 1 && count <= 99) || !(face >= 1 && face <= 6)) {
    sendError(ws, 'BAD_BID', '个数或点数不对');
    return;
  }
  const next = { playerId: ws.playerId, count, face, mode };
  const check = validateBid(room, d.bid, next);
  if (!check.ok) {
    sendError(ws, 'BAD_BID', check.msg);
    return;
  }
  d.bid = next;
  const player = room.players.get(ws.playerId);
  d.history.push({ type: 'bid', playerId: ws.playerId, name: player ? player.name : '', count, face, mode });
  d.turnIndex = (d.turnIndex + 1) % d.order.length;
  d.turnPlayerId = d.order[d.turnIndex];
  broadcastRoom(room);
}

function countFaceByMode(room, face, mode) {
  let total = 0;
  for (const list of Object.values(room.dice.dice)) {
    for (const v of list) {
      if (v === face) total++;
      else if (mode === 'fly' && face !== 1 && v === 1) total++;
    }
  }
  return total;
}

function countFace(room, face, pure) {
  let total = 0;
  for (const list of Object.values(room.dice.dice)) {
    for (const v of list) {
      if (v === face) total++;
      else if (!pure && face !== 1 && v === 1) total++;
    }
  }
  return total;
}

function handleDiceReroll(room, ws) {
  const d = room.dice;
  if (!d || d.phase !== 'playing') {
    sendError(ws, 'BAD_PHASE', '现在不能重摇');
    return;
  }
  const id = ws.playerId;
  if (!id || !d.dice[id]) {
    sendError(ws, 'NOT_A_PLAYER', '你不在这一局里');
    return;
  }
  if (d.phase !== 'playing') {
    sendError(ws, 'REROLL_CLOSED', '这局已经开了，不能再摇');
    return;
  }
  const left = d.rerolls[id] || 0;
  if (left <= 0) {
    sendError(ws, 'NO_REROLL', '重摇次数用完了');
    return;
  }
  d.rerolls[id] = left - 1;
  d.dice[id] = rollDice(d.count);
  const player = room.players.get(id);
  if (player) {
    if (!d.rerolledBy.includes(player.name)) d.rerolledBy.push(player.name);
    d.history.push({ type: 'reroll', playerId: id, name: player.name });
  }
  broadcastRoom(room);
}

function handleDiceOpen(room, ws, msg) {
  const d = room.dice;
  if (!d || d.phase !== 'playing') {
    sendError(ws, 'BAD_PHASE', '现在不能开');
    return;
  }
  const opener = room.players.get(ws.playerId);
  if (!opener) {
    sendError(ws, 'NOT_A_PLAYER', '你不在这一局里');
    return;
  }
  const target = room.players.get(msg.targetId);
  if (!target || !d.dice[target.id]) {
    sendError(ws, 'BAD_TARGET', '要开谁？先选一个人');
    return;
  }
  if (target.id === opener.id) {
    sendError(ws, 'CANNOT_OPEN_SELF', '不能开自己');
    return;
  }
  const kind = msg && msg.kind === 'pi' ? 'pi' : 'open';
  const face = Number(msg.face) >= 1 && Number(msg.face) <= 6 ? Number(msg.face) : null;
  d.openFace = face;
  d.pureCount = face ? countFaceByMode(room, face, 'pure') : null;
  d.flyCount = face ? countFaceByMode(room, face, 'fly') : null;
  d.phase = 'opened';
  d.reveal = true;
  d.openerId = opener.id;
  d.targetId = target.id;
  d.openKind = kind;
  d.multiplier = kind === 'pi' ? 2 : 1;
  room.phase = 'finished';
  broadcastRoom(room);
}


function handleDiceNext(room, ws) {
  if (!isCurrentHost(room, ws)) {
    sendError(ws, 'HOST_ONLY', '只有房主可以开下一局');
    return;
  }
  startDice(room, ws);
}

function handleMessage(ws, raw) {
  let msg;
  try {
    msg = JSON.parse(raw.toString());
  } catch (err) {
    sendError(ws, 'BAD_JSON', '消息格式错误');
    return;
  }
  if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
    sendError(ws, 'BAD_MESSAGE', '消息格式错误');
    return;
  }

  try {
    switch (msg.type) {
      case 'create_room':
        handleCreateRoom(ws, msg);
        break;
      case 'join_room':
        handleJoinRoom(ws, msg);
        break;
      case 'resume':
        handleResume(ws, msg);
        break;
      case 'start_game': {
        const room = getBoundRoom(ws);
        if (room) handleStartGame(room, ws);
        break;
      }
      case 'next_round': {
        const room = getBoundRoom(ws);
        if (room) handleNextRound(room, ws);
        break;
      }
      case 'end_round': {
        const room = getBoundRoom(ws);
        if (room) handleEndRound(room, ws);
        break;
      }
      case 'finish_game': {
        const room = getBoundRoom(ws);
        if (room) handleFinishGame(room, ws);
        break;
      }
      case 'return_lobby': {
        const room = getBoundRoom(ws);
        if (room) handleReturnLobby(room, ws);
        break;
      }
      case 'update_settings': {
        const room = getBoundRoom(ws);
        if (room) handleUpdateSettings(room, ws, msg);
        break;
      }
      case 'rename_player': {
        const room = getBoundRoom(ws);
        if (room) handleRename(room, ws, msg);
        break;
      }
      case 'kick_player': {
        const room = getBoundRoom(ws);
        if (room) handleKick(room, ws, msg);
        break;
      }
      case 'skip_turn': {
        const room = getBoundRoom(ws);
        if (room) handleSkipTurn(room, ws);
        break;
      }
      case 'sy_deal': {
        const room = getBoundRoom(ws);
        if (room) handleSyDeal(room, ws);
        break;
      }
      case 'zjh_deal': {
        const room = getBoundRoom(ws);
        if (room) handleZjhDeal(room, ws);
        break;
      }
      case 'zjh_reveal': {
        const room = getBoundRoom(ws);
        if (room) handleZjhReveal(room, ws);
        break;
      }
      case 'sy_reorder': {
        const room = getBoundRoom(ws);
        if (room) handleSyReorder(room, ws, msg);
        break;
      }
      case 'sy_open': {
        const room = getBoundRoom(ws);
        if (room) handleSyOpen(room, ws);
        break;
      }
      case 'sy_pick': {
        const room = getBoundRoom(ws);
        if (room) handleSyPick(room, ws, msg);
        break;
      }
      case 'sy_banker': {
        const room = getBoundRoom(ws);
        if (room) handleSyBanker(room, ws, msg);
        break;
      }
      case 'dice_start': {
        const room = getBoundRoom(ws);
        if (room) handleDiceStart(room, ws);
        break;
      }
      case 'dice_bid': {
        const room = getBoundRoom(ws);
        if (room) handleDiceBidDisabled(room, ws);
        break;
      }
      case 'dice_reroll': {
        const room = getBoundRoom(ws);
        if (room) handleDiceReroll(room, ws);
        break;
      }
      case 'dice_open': {
        const room = getBoundRoom(ws);
        if (room) handleDiceOpen(room, ws, msg);
        break;
      }
      case 'dice_next': {
        const room = getBoundRoom(ws);
        if (room) handleDiceNext(room, ws);
        break;
      }
      case 'want_game': {
        const room = getBoundRoom(ws);
        if (room) handleWantGame(room, ws, msg);
        break;
      }
      case 'switch_game': {
        const room = getBoundRoom(ws);
        if (room) handleSwitchGame(room, ws, msg);
        break;
      }
      case 'taboo_accuse': {
        const room = getBoundRoom(ws);
        if (room) handleTabooAccuse(room, ws, msg);
        break;
      }
      case 'taboo_judge': {
        const room = getBoundRoom(ws);
        if (room) handleTabooJudge(room, ws, msg);
        break;
      }
      case 'taboo_reset': {
        const room = getBoundRoom(ws);
        if (room) handleTabooReset(room, ws);
        break;
      }
      case 'uc_next': {
        const room = getBoundRoom(ws);
        if (room) handleUcNext(room, ws);
        break;
      }
      case 'uc_vote': {
        const room = getBoundRoom(ws);
        if (room) handleUcVote(room, ws, msg);
        break;
      }
      case 'uc_tally': {
        const room = getBoundRoom(ws);
        if (room) handleUcTally(room, ws);
        break;
      }
      case 'uc_next_round': {
        const room = getBoundRoom(ws);
        if (room) handleUcNextRound(room, ws);
        break;
      }
      case 'submit_guess': {
        const room = getBoundRoom(ws);
        if (room) handleSubmitGuess(room, ws, msg);
        break;
      }
      default:
        sendError(ws, 'UNKNOWN_TYPE', '未知消息类型');
    }
  } catch (err) {
    console.error('处理消息失败:', err);
    sendError(ws, 'SERVER_ERROR', '服务器处理消息时出错了');
  }
}

const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

wss.on('connection', ws => {
  ws.isAlive = true;
  ws.roomCode = null;
  ws.playerId = null;
  ws.isHost = false;

  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', data => handleMessage(ws, data));
  ws.on('close', () => handleClose(ws));
  ws.on('error', () => { /* close 事件会接手清理 */ });
});

const server = http.createServer((req, res) => {
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch (err) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad request');
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method not allowed');
    return;
  }

  if (url.pathname === '/api/rooms') {
    const list = [...rooms.values()]
      .filter(room => room.players.size > 0)
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
      .slice(0, 20)
      .map(room => ({
        code: room.code,
        game: room.game,
        gameName: GAME_NAMES[room.game] || '',
        phase: room.phase,
        players: room.players.size,
        maxPlayers: 10,
        hostName: (room.players.get(room.hostPlayerId) || {}).name || '',
        names: [...room.players.values()].map(p => p.name).slice(0, 6)
      }));
    const body = JSON.stringify({ rooms: list });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }

  if (url.pathname === '/api/room') {
    const code = String(url.searchParams.get('code') || '').toUpperCase();
    const room = rooms.get(code);
    const payload = room
      ? {
          exists: true,
          roomCode: room.code,
          game: room.game,
          gameName: GAME_NAMES[room.game] || '',
          phase: room.phase,
          players: room.players.size,
          hostName: (room.players.get(room.hostPlayerId) || {}).name || '',
          names: [...room.players.values()].map(p => p.name).slice(0, 10)
        }
      : { exists: false, roomCode: code };
    const body = JSON.stringify(payload);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }

  if (url.pathname === '/api/health') {
    const body = JSON.stringify({
      ok: true,
      app: '来玩吧',
      rooms: rooms.size,
      port: getPort(),
      now: Date.now()
    });
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }

  if (url.pathname === '/api/qr' || url.pathname === '/api/qr.png' || url.pathname === '/api/qr.svg') {
    const text = url.searchParams.get('text') || '';
    if (!text || text.length > 500) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Missing text');
      return;
    }
    const wantSvg = url.pathname === '/api/qr.svg' || url.searchParams.get('format') === 'svg';
    const options = {
      errorCorrectionLevel: 'M',
      margin: 3,
      width: 480,
      color: { dark: '#000000', light: '#ffffff' }
    };

    if (wantSvg) {
      QRCode.toString(text, { ...options, type: 'svg' }).then(svg => {
        res.writeHead(200, {
          'Content-Type': 'image/svg+xml; charset=utf-8',
          'Cache-Control': 'no-store'
        });
        res.end(req.method === 'HEAD' ? undefined : svg);
      }).catch(() => {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('QR error');
      });
      return;
    }

    QRCode.toBuffer(text, { ...options, type: 'png' }).then(png => {
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': png.length,
        'Cache-Control': 'no-store'
      });
      res.end(req.method === 'HEAD' ? undefined : png);
    }).catch(() => {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('QR error');
    });
    return;
  }

  if (url.pathname === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }

  const fileName = STATIC_FILES.get(url.pathname);
  if (!fileName) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  const filePath = path.join(PUBLIC_DIR, fileName);
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
});

server.on('upgrade', (req, socket, head) => {
  let pathname = '';
  try {
    pathname = new URL(req.url, 'http://localhost').pathname;
  } catch (err) {
    socket.destroy();
    return;
  }
  if (pathname !== '/ws') {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
});

function startIntervals() {
  if (intervalsStarted) return;
  intervalsStarted = true;

  setInterval(() => {
    const now = Date.now();
    for (const room of rooms.values()) {
      if (room.phase === 'playing' && room.turnEndsAt && now >= room.turnEndsAt) {
        advanceTurn(room);
        broadcastRoom(room);
      }
    }
  }, 250);

  setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      try { ws.ping(); } catch (err) { /* ignore */ }
    }
  }, 30000);

  setInterval(() => {
    const now = Date.now();
    for (const [code, room] of rooms) {
      if (room.sockets.size === 0 && now - room.lastActivity > ROOM_IDLE_MS) {
        rooms.delete(code);
      }
    }
  }, 5 * 60 * 1000);
}

function listenWithFallback(startPort) {
  return new Promise((resolve, reject) => {
    let port = startPort;
    let tries = 0;
    const attempt = () => {
      const onError = err => {
        server.removeListener('error', onError);
        if (err && err.code === 'EADDRINUSE' && tries < 20) {
          tries++;
          port++;
          attempt();
        } else {
          reject(err);
        }
      };
      server.once('error', onError);
      server.listen(port, '0.0.0.0', () => {
        server.removeListener('error', onError);
        resolve(port);
      });
    };
    attempt();
  });
}

async function main() {
  activePort = await listenWithFallback(PORT_START);
  startIntervals();

  const candidates = getLanCandidates(activePort);
  console.log('《头顶词》已启动');
  console.log(`房主页面： http://127.0.0.1:${activePort}`);
  console.log(`房间服务监听： 0.0.0.0:${activePort}`);
  if (candidates.length) {
    console.log('可用地址：');
    for (const c of candidates) {
      console.log(`  ${c.name}  ${c.address}  http://${c.address}:${activePort}`);
    }
  } else {
    console.log('未检测到非回环 IPv4 地址；请先开启手机热点，然后刷新房主页面。');
  }
  console.log('提示：房主页面用浏览器打开；玩家连上热点后扫页面里的二维码。');
}

process.on('SIGINT', () => {
  try { server.close(); } catch (err) { /* ignore */ }
  process.exit(0);
});
process.on('SIGTERM', () => {
  try { server.close(); } catch (err) { /* ignore */ }
  process.exit(0);
});

main().catch(err => {
  console.error('启动失败:', err);
  process.exit(1);
});
