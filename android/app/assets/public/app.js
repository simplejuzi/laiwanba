(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const initialRoom = (params.get('room') || '').trim().toUpperCase();
  const hostEntry = params.get('host') === '1' ||
    ['127.0.0.1', 'localhost', '0.0.0.0', ''].includes(location.hostname);

  let ws = null;
  let wsReady = false;
  let pending = [];
  let reconnectTimer = null;
  let reconnectDelay = 500;
  let terminal = false;
  let state = null;
  let tokens = { code: null, hostToken: null, playerToken: null };
  let lastAction = null;
  let awaitingResume = false;
  let serverOffset = 0;
  let currentTurnKey = '';
  let toastTimer = null;
  let lobbyTab = 'games';
  let wakeLock = null;
  const GAMES = [
    {
      id: 'headword',
      name: '头顶词',
      desc: '你头上有个词，自己看不见。问大家问题把它猜出来。',
      icon: 'i-hat',
      tag: '猜词',
      grad: 'linear-gradient(135deg, #4f8cff, #7c5cff)'
    },
    {
      id: 'taboo',
      name: '害你在心口难开',
      desc: '别人头上有不能说的话、不能做的事，想办法让他中招。',
      icon: 'i-ban',
      tag: '整活',
      grad: 'linear-gradient(135deg, #fb7185, #f97316)'
    },
    {
      id: 'shuiyu',
      name: '水鱼',
      desc: '每人发四张牌，自己手机上看；比大小、喝酒线下自己来。',
      icon: 'i-cards',
      tag: '发牌',
      grad: 'linear-gradient(135deg, #f43f5e, #f59e0b)'
    },
    {
      id: 'dice',
      name: '大话骰',
      desc: '每人五颗骰子，只看自己的点数，轮流叫点，不信就开。',
      icon: 'i-dice',
      tag: '吹牛',
      grad: 'linear-gradient(135deg, #22c55e, #06b6d4)'
    },
    {
      id: 'zjh',
      name: '炸金花',
      desc: '每人三张牌，自己看自己的；房主一摊牌，自动比出谁最大。',
      icon: 'i-flame',
      tag: '比牌',
      grad: 'linear-gradient(135deg, #f97316, #ef4444)'
    },
    {
      id: 'undercover',
      name: '谁是卧底',
      desc: '多数人同一个词，一个卧底拿着相近的词。描述、投票、揪出来。',
      icon: 'i-mask',
      tag: '推理',
      grad: 'linear-gradient(135deg, #a855f7, #22d3ee)'
    }
  ];

  const RULES = {
    headword: {
      title: '头顶词',
      items: [
        '每人头上一个词，自己的词自己看不见，别人的都看得见。',
        '你的词不会显示在你自己的手机上，只能靠问别人猜出来。',
        '轮到你时，向其他人问只能回答「是 / 否」的问题，比如「我是能吃的吗？」',
        '根据回答猜自己头上的词，猜对得 1 分；猜错 3 次机会用完，换下一位。',
        '房主可以设主题（如全人物）、轮数、每人时间。默认不计时，猜完自己按「下一位」。',
        '别人头上的词默认盖住，点一下才显示，防止旁人偷看。'
      ]
    },
    taboo: {
      title: '害你在心口难开',
      items: [
        '每人头上贴一张禁忌卡，写着不能说或不能做的事，比如「不能说‘我’」「不能跷二郎腿」。',
        '自己的卡自己看不见，别人看得见——所以大家会想办法诱导你说出、做出它。',
        '发现谁中招了，点他卡片上的「指认中招」；对方手机上会弹出确认，承认就掉一条命。',
        '掉命后会换一张新卡，命数房主可调（默认 3 条），用完就出局。',
        '最后一个还有人活着的人赢。卡片默认盖住，点「轻点查看」才显示。'
      ]
    },
    shuiyu: {
      title: '水鱼',
      items: [
        '每人发四张牌，只在自己手机上看得到，别人看不到。',
        '比大小、喝酒、算账都在线下进行，App 只负责发牌和记庄家。',
        '房主可以指定谁当庄家，也可以随时重新发牌。',
        '我的牌可以按住拖动换位置，按你们的习惯摆好再看。'
      ]
    },
    zjh: {
      title: '炸金花',
      items: [
        '每人发三张牌，只有自己看得到；点一下看牌，再点盖住。',
        '牌型从大到小：豹子（三张一样）> 顺金（同花顺）> 金花（同花）> 顺子 > 对子 > 单张。',
        '同牌型比点数，A 最大；A23 算不算顺子可以在设置里改（默认算，算作最小的顺子）。',
        '叫注、跟注、看牌这些都在线下自己来，App 不管钱。',
        '房主点「摊牌」，所有人的牌一起亮出来，App 直接算牌型并标出最大的人（可以并列）。',
        '摊完可以「再来一局」重新发牌，也可以提前结束本局。'
      ]
    },
    dice: {
      title: '大话骰',
      items: [
        '每人五颗骰子，只有自己能看到自己的点数，可以重摇（默认 1 次）。',
        '叫点、人头一、斋飞都在线下自己喊，App 不记录也不判定。',
        '点「开」或「劈」，先选要开谁，再确认。',
        '点了之后这一局立刻结束，亮出所有人的骰子。',
        '开的人和被开的人会看到「某某 开了你 / 劈了你」，其他人看到「某某 开了 某某」。',
        '谁赢谁喝，你们自己数骰子决定。'
      ]
    },
    undercover: {
      title: '谁是卧底',
      items: [
        '平民拿到同一个词，卧底拿到一个很相近的另一个词，比如「可乐」和「雪碧」。',
        '轮流用一句话描述自己的词，不能直接把词说出来，也不能说得太明显。',
        '一圈说完进入投票：每人点一个怀疑的人，票最多的出局并公开身份。',
        '平票就没人出局，再描述一轮；只剩 2 人还平票，判定卧底胜。',
        '卧底全部出局 → 平民阵营赢；卧底人数追平平民 → 卧底赢。',
        '2 人也能开，但 3 人以上更好玩；7 人以上会自动出现两个卧底。'
      ]
    }
  };

  let cardReveal = new Map();
  let tabooReveal = new Map();
  let flipId = null;
  let ucFlip = false;
  let ucReveal = false;
  let ucRevealKey = '';
  let tabooPhaseSeen = '';
  let revealRoundKey = '';
  let selectedIp = storageGet('tc_selected_ip') || '';
  let manualMode = storageGet('tc_manual_mode') === '1';

  function storageGet(key) {
    try { return localStorage.getItem(key); } catch (err) { return null; }
  }

  function storageSet(key, value) {
    try {
      if (value == null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch (err) {
      // 本地存储不可用时仍可继续本局游戏。
    }
  }

  function icon(name, cls) {
    const extra = cls ? ' ' + cls : '';
    return `<svg class="ic${extra}" aria-hidden="true"><use href="#${name}" /></svg>`;
  }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    })[ch]);
  }

  function safeColor(color) {
    return /^#[0-9a-fA-F]{6}$/.test(String(color)) ? color : '#38bdf8';
  }

  function isValidIpv4(ip) {
    return /^((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/.test(String(ip || ''));
  }

  function loadTokens(code) {
    return {
      code: code || null,
      hostToken: code ? storageGet('tc_host_' + code) : null,
      playerToken: code ? storageGet('tc_player_' + code) : null
    };
  }

  function persistTokens() {
    if (!tokens.code) return;
    if (tokens.hostToken) {
      storageSet('tc_host_' + tokens.code, tokens.hostToken);
      storageSet('tc_host_last', tokens.code);
    }
    if (tokens.playerToken) storageSet('tc_player_' + tokens.code, tokens.playerToken);
    storageSet('tc_last_room', tokens.code);
  }

  function clearRoomTokens(code) {
    if (!code) return;
    storageSet('tc_host_' + code, null);
    storageSet('tc_player_' + code, null);
    if (storageGet('tc_last_room') === code) storageSet('tc_last_room', null);
    if (storageGet('tc_host_last') === code) storageSet('tc_host_last', null);
  }

  function setConnBanner(text) {
    const el = $('connection-banner');
    el.textContent = text;
    el.classList.remove('hidden');
  }

  function hideConnBanner() {
    $('connection-banner').classList.add('hidden');
  }

  function showToast(text, tone) {
    const el = $('toast');
    if (!el) return;
    el.textContent = text;
    el.className = 'toast' + (tone ? ' ' + tone : '');
    el.classList.remove('hidden');
    // 重新触发入场动画
    void el.offsetWidth;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
  }

  function showScreen(name) {
    const map = {
      landing: 'screen-landing',
      lobby: 'screen-lobby',
      headword: 'screen-game',
      taboo: 'screen-taboo',
      undercover: 'screen-undercover',
      shuiyu: 'screen-shuiyu',
      dice: 'screen-dice',
      zjh: 'screen-zjh'
    };
    for (const key of Object.keys(map)) {
      const el = $(map[key]);
      if (el) el.classList.toggle('hidden', key !== name);
    }
  }

  function on(id, ev, fn) {
    const el = $(id);
    if (el) el.addEventListener(ev, fn);
  }

  function setLandingBusy(busy) {
    $('btn-show-create').disabled = busy;
    if ($('btn-show-join')) $('btn-show-join').disabled = busy;
    $('btn-resume-host').disabled = busy;
  }

  function refreshResumeButton() {
    const code = storageGet('tc_host_last');
    const has = !!code && !!storageGet('tc_host_' + code);
    $('btn-resume-host').classList.toggle('hidden', !has);
    if (has) $('resume-host-code').textContent = code;
  }

  let roomListTimer = null;
  let pendingJoin = null;

  function loadRoomList() {
    const box = $('room-list-body');
    if (!box) return;
    fetch('/api/rooms', { cache: 'no-store' })
      .then(r => r.json())
      .then(data => {
        const list = (data && data.rooms) || [];
        if (!list.length) {
          box.innerHTML = '<div class="empty">还没有房间。让房主先点「开一局」。</div>';
          return;
        }
        const lastRoom = storageGet('tc_last_room');
        box.innerHTML = list.map(room => {
          const mine = !!storageGet('tc_player_' + room.code) || !!storageGet('tc_host_' + room.code);
          const phaseText = { lobby: '等人中', playing: '游戏中', roundEnd: '本轮结束', finished: '已结束' }[room.phase] || room.phase;
          const who = room.hostName ? room.hostName + ' 的房间' : '房间';
          const names = (room.names || []).join('、');
          return `<button class="room-item${mine ? ' mine' : ''}" data-room="${esc(room.code)}">` +
            `<span class="room-code-chip">${esc(room.code)}</span>` +
            `<span class="room-meta">` +
              `<span class="room-title">${esc(room.gameName)} <span class="badge">${esc(phaseText)}</span>` +
                (room.code === lastRoom ? '<span class="badge host">上次在这</span>' : '') +
              `</span>` +
              `<span class="room-sub">${esc(who)} · ${room.players} 人${names ? ' · ' + esc(names) : ''}</span>` +
            `</span>` +
            `<span class="room-go">${mine ? '回去' : '加入'}</span>` +
          `</button>`;
        }).join('');

        box.querySelectorAll('[data-room]').forEach(btn => {
          btn.addEventListener('click', () => enterRoom(btn.getAttribute('data-room')));
        });
      })
      .catch(() => {
        box.innerHTML = '<div class="empty">房间列表读不到，扫码或者手动输房间号也可以。</div>';
      });
  }

  function enterRoom(code) {
    if (!code) return;
    const tokens2 = loadTokens(code);
    if (tokens2.hostToken || tokens2.playerToken) {
      tokens = tokens2;
      awaitingResume = true;
      lastAction = 'resume';
      setLandingBusy(true);
      setConnBanner('正在回到房间 ' + code + '…');
      ensureConnected();
      send({
        type: 'resume',
        roomCode: code,
        hostToken: tokens2.hostToken,
        playerToken: tokens2.playerToken
      });
      return;
    }
    joinByDialog(code);
  }

  const NAME_A = ['爱笑的', '贪吃的', '慢吞吞的', '闪电', '安静的', '话痨', '熬夜的', '会跳舞的',
    '怕冷的', '冒失的', '认真的', '装睡的', '社恐的', '话最多的', '爱抬杠的', '不吃辣的'];
  const NAME_B = ['河马', '土豆', '橘子', '团子', '柯基', '刺猬', '水母', '烤肠', '栗子', '布丁',
    '熊猫', '海豹', '冰淇淋', '蘑菇', '汤圆', '柚子', '猕猴桃', '花生', '年糕', '骆驼'];

  function randomNickname() {
    const a = NAME_A[Math.floor(Math.random() * NAME_A.length)];
    const b = NAME_B[Math.floor(Math.random() * NAME_B.length)];
    return a + b;
  }

  function joinByDialog(code, presetName) {
    const guess = presetName || randomNickname();
    openDialog({
      title: '加入房间 ' + code,
      text: '起个名字，房主和别的玩家会看到。' +
        `<div class="name-suggest-row">` +
          `<button type="button" class="name-suggest" id="name-suggest">用「${esc(guess)}」</button>` +
          `<button type="button" class="name-dice" id="name-dice" aria-label="换一个">换一个</button>` +
        `</div>`,
      input: true,
      value: '',
      placeholder: '输入昵称（1–12 字）',
      okText: '进房间',
      cancelText: '取消'
    }).then(name => {
      if (typeof name !== 'string') return;
      const value = name.trim();
      if (!value) {
        showToast('昵称不能为空', 'warn');
        return;
      }
      storageSet('tc_name_' + code, value);
      lastAction = 'join';
      ensureConnected();
      send({ type: 'join_room', roomCode: code, nickname: value });
      pendingJoin = { code, name: value };
      setConnBanner('正在进房间 ' + code + '…');
    });

    const suggest = $('name-suggest');
    const dice = $('name-dice');
    if (suggest) {
      suggest.addEventListener('click', () => {
        $('dialog-input').value = suggest.textContent.replace(/^用「|」$/g, '');
      });
    }
    if (dice) {
      dice.addEventListener('click', () => {
        const next = randomNickname();
        suggest.textContent = `用「${next}」`;
        $('dialog-input').value = next;
      });
    }
  }

  function startRoomListPolling() {
    if (roomListTimer) return;
    loadRoomList();
    roomListTimer = setInterval(() => {
      const landing = $('screen-landing');
      if (landing && !landing.classList.contains('hidden')) loadRoomList();
    }, 5000);
  }

  function showLandingHome() {
    showScreen('landing');
    $('landing-menu').classList.remove('hidden');
    $('create-form').classList.add('hidden');
    $('join-form').classList.add('hidden');
    setLandingBusy(false);
    refreshResumeButton();
    startRoomListPolling();
  }

  function showCreateForm() {
    showScreen('landing');
    $('landing-menu').classList.add('hidden');
    $('join-form').classList.add('hidden');
    $('create-form').classList.remove('hidden');
    setLandingBusy(false);
    $('create-name').disabled = !$('create-join-as-player').checked;
  }

  function loadRoomInfo(code) {
    const box = $('join-room-info');
    if (!box) return;
    if (!code) { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    box.textContent = '正在找房间 ' + code + '…';
    fetch('/api/room?code=' + encodeURIComponent(code), { cache: 'no-store' })
      .then(r => r.json())
      .then(info => {
        if (!info || !info.exists) {
          box.innerHTML = `房间 <b>${esc(code)}</b> 没找到。确认已连上房主的热点，再让房主刷新一下二维码。`;
          return;
        }
        const who = info.hostName ? `${esc(info.hostName)} 的房间` : '这个房间';
        box.innerHTML = `<b>${who}</b> · ${esc(info.gameName)} · 已有 ${info.players} 人<br>` +
          `<span class="small muted">${esc((info.names || []).join('、'))}</span>`;
      })
      .catch(() => { box.textContent = '房间信息读不到，直接输昵称也能进。'; });
  }

  function showJoinForm(code) {
    showScreen('landing');
    $('landing-menu').classList.add('hidden');
    $('create-form').classList.add('hidden');
    $('join-form').classList.remove('hidden');
    if (code) $('join-room').value = String(code).toUpperCase();
    loadRoomInfo(code || '');
    setLandingBusy(false);
  }

  function ensureConnected() {
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
    terminal = false;
    connect();
  }

  function connect() {
    if (terminal) return;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;

    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);

    ws.onopen = () => {
      wsReady = true;
      reconnectDelay = 500;
      hideConnBanner();
      if (tokens.code && (tokens.hostToken || tokens.playerToken)) {
        awaitingResume = true;
        lastAction = 'resume';
        ws.send(JSON.stringify({
          type: 'resume',
          roomCode: tokens.code,
          hostToken: tokens.hostToken,
          playerToken: tokens.playerToken
        }));
      } else {
        awaitingResume = false;
        flushPending();
      }
    };

    ws.onmessage = event => handleMessage(event.data);

    ws.onclose = event => {
      wsReady = false;
      ws = null;
      if (terminal) return;
      if (event.code === 4000) {
        terminal = true;
        const code = tokens.code;
        clearRoomTokens(code);
        tokens = { code: null, hostToken: null, playerToken: null };
        state = null;
        pending = [];
        awaitingResume = false;
        history.replaceState(null, '', '/');
        showLandingHome();
        setConnBanner('你已被移出房间');
        return;
      }
      if (event.code === 4001) {
        terminal = true;
        setConnBanner('此房间已在另一处打开，当前页面已断开');
        return;
      }
      setConnBanner('连接断开，正在重连…');
      scheduleReconnect();
    };

    ws.onerror = () => {
      setConnBanner('连接不稳定，正在重试…');
    };
  }

  function scheduleReconnect() {
    if (terminal) return;
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => {
      connect();
    }, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 1.7, 5000);
  }

  function send(message) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
    } else {
      pending.push(message);
    }
  }

  function flushPending() {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const queued = pending;
    pending = [];
    for (const message of queued) {
      ws.send(JSON.stringify(message));
    }
  }

  function handleMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch (err) {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    switch (msg.type) {
      case 'state': {
        const wasResuming = awaitingResume;
        state = msg.state;
        serverOffset = Number(state.serverNow || Date.now()) - Date.now();
        awaitingResume = false;
        hideConnBanner();
        if (wasResuming) {
          const gname = { headword: '头顶词', taboo: '害你在心口难开', undercover: '谁是卧底' }[state.game] || '';
          const pname = {
            lobby: '大厅', playing: state.game === 'undercover' ? (state.uc && state.uc.phase === 'vote' ? '投票中' : '游戏中') : '游戏中',
            roundEnd: '本轮结束', finished: '已结束'
          }[state.phase] || state.phase;
          showToast(`已重新连上：${gname} · ${pname}`);
        }
        setLandingBusy(false);
        flushPending();
        render();
        break;
      }
      case 'room_created': {
        tokens = {
          code: msg.roomCode,
          hostToken: msg.hostToken,
          playerToken: msg.playerToken || null
        };
        persistTokens();
        history.replaceState(null, '', `/?room=${msg.roomCode}`);
        lastAction = null;
        break;
      }
      case 'joined': {
        tokens = {
          code: msg.roomCode,
          hostToken: null,
          playerToken: msg.playerToken
        };
        persistTokens();
        history.replaceState(null, '', `/?room=${msg.roomCode}`);
        lastAction = null;
        break;
      }
      case 'guess_result': {
        showToast(msg.message || (msg.correct ? '猜对了' : '不对'));
        $('guess-input').value = '';
        if (navigator.vibrate) {
          navigator.vibrate(msg.correct ? [30] : [15, 40, 15]);
        }
        break;
      }
      case 'taboo_prompt': {
        openDialog({
          title: '有人指认你中招',
          text: `<b>${esc(msg.fromName || '有人')}</b> 说你刚才说了 / 做了<br><b>「${esc(msg.card || '违规的事')}」</b><br>承认吗？承认会掉一条命。`,
          okText: '承认，掉一条命',
          cancelText: '没有，否认',
          danger: true
        }).then(v => {
          ensureConnected();
          send({ type: 'taboo_judge', agree: v === true });
        });
        break;
      }
      case 'kicked': {
        terminal = true;
        pending = [];
        awaitingResume = false;
        const code = tokens.code;
        clearRoomTokens(code);
        tokens = { code: null, hostToken: null, playerToken: null };
        state = null;
        hideConnBanner();
        history.replaceState(null, '', '/');
        showLandingHome();
        showToast(msg.message || '你已被移出房间');
        break;
      }
      case 'error': {
        if (pendingJoin && (msg.code === 'NAME_TAKEN' || msg.code === 'NAME_INVALID')) {
          const { code, name } = pendingJoin;
          pendingJoin = null;
          hideConnBanner();
          setLandingBusy(false);
          openDialog({
            title: '换个名字',
            text: esc(msg.message || '这个名字用不了') +
              `<div class="name-suggest-row"><button type="button" class="name-suggest" id="name-suggest">用「${esc(randomNickname())}」</button></div>`,
            input: true,
            value: '',
            placeholder: '输入昵称（1–12 字）',
            okText: '再试一次'
          }).then(next => {
            if (typeof next !== 'string' || !next.trim()) return;
            send({ type: 'join_room', roomCode: code, nickname: String(next).trim() });
            pendingJoin = { code, name: String(next).trim() };
            setConnBanner('正在进房间 ' + code + '…');
          });
          break;
        }
        handleError(msg);
        break;
      }
      default:
        break;
    }
  }

  function leftAsHost() {
    if (hostEntry) return true;
    if (tokens && tokens.hostToken) return true;
    const lastRoom = storageGet('tc_last_room');
    return !!(lastRoom && storageGet('tc_host_' + lastRoom));
  }

  function handleError(msg) {
    const code = msg.code || '';

    if (code === 'RESUME_FAILED') {
      const roomCode = tokens.code || initialRoom;
      const wasHost = leftAsHost();
      clearRoomTokens(roomCode);
      tokens = { code: null, hostToken: null, playerToken: null };
      state = null;
      pending = [];
      awaitingResume = false;
      lastAction = null;
      hideConnBanner();
      if (wasHost) {
        history.replaceState(null, '', '/?host=1');
        showCreateForm();
        showToast('上次的房间已经结束，重新开一个吧', 'warn');
      } else if (roomCode) {
        history.replaceState(null, '', `/?room=${encodeURIComponent(roomCode)}`);
        showJoinForm(roomCode);
        showToast(msg.message || '身份已失效，请重新加入', 'warn');
      } else {
        history.replaceState(null, '', '/');
        showLandingHome();
      }
      return;
    }

    if (code === 'ROOM_NOT_FOUND' && (lastAction === 'resume' || awaitingResume)) {
      const roomCode = tokens.code || initialRoom;
      const wasHost = leftAsHost();
      clearRoomTokens(roomCode);
      tokens = { code: null, hostToken: null, playerToken: null };
      state = null;
      pending = [];
      awaitingResume = false;
      lastAction = null;
      hideConnBanner();
      if (wasHost) {
        history.replaceState(null, '', '/?host=1');
        showCreateForm();
        showToast('房间已经结束，重新开一个吧', 'warn');
      } else {
        history.replaceState(null, '', '/');
        showLandingHome();
        showToast(msg.message || '房间已失效，请重新扫码', 'warn');
      }
      return;
    }

    if (code === 'ROOM_NOT_FOUND') {
      showJoinForm(($('join-room').value || initialRoom || '').trim().toUpperCase());
      showToast(msg.message || '找不到房间');
      return;
    }

    if (code === 'NAME_TAKEN' || code === 'NAME_INVALID') {
      if (lastAction === 'join') {
        $('join-name').focus();
        $('join-name').select();
      } else if (lastAction === 'create') {
        $('create-name').focus();
        $('create-name').select();
      }
    }

    if (code === 'BAD_SETTING' && state) render();
    showToast(msg.message || '出错了');
  }

  function render() {
    if (!state) return;
    if (state.phase === 'lobby') {
      renderLobby(state);
      showScreen('lobby');
    } else {
      renderGameDispatch(state);
    }
  }

  function renderLobby(current) {
    applyTheme(current.game || 'headword');
    $('lobby-room-code').textContent = current.roomCode;

    const isHost = !!current.isHost;
    const self = current.selfId ? current.players.find(p => p.id === current.selfId) : null;

    $('lobby-host-qr').classList.remove('hidden');
    $('lobby-host-qr').classList.toggle('guest', !isHost);
    const qrSub = $('lobby-qr-sub');
    if (qrSub) {
      qrSub.textContent = isHost ? '先连你的热点，再扫码' : '让其他人扫这个码就能进来';
    }
    if (isHost) renderHostQr(current);
    else {
      updateQrElements(current);
    }

    $('lobby-player-count').textContent = `${current.players.length} / ${current.maxPlayers}`;
    $('lobby-players').innerHTML = renderPlayerRows(current);

    if (isHost && !current.isHostOnly) {
      $('lobby-self-note').textContent = '你是房主，也会参与猜词。';
    } else if (isHost && current.isHostOnly) {
      $('lobby-self-note').textContent = '你是主持人（只主持，不参与猜词）。';
    } else if (self) {
      $('lobby-self-note').textContent = '你是玩家，等待房主开始。';
    } else {
      $('lobby-self-note').textContent = '';
    }

    renderGameSettings(current, isHost);

    // 底栏：所有人生都固定显示，只有“开始游戏”是房主的
    const footer = $('lobby-footer');
    footer.classList.remove('hidden');
    const tabbar = $('lobby-tabbar');
    tabbar.classList.remove('hidden');
    const panes = {
      games: $('lobby-pane-games'),
      invite: $('lobby-pane-invite'),
      players: $('lobby-pane-players')
    };
    if (!panes[lobbyTab]) lobbyTab = 'games';
    for (const key of Object.keys(panes)) {
      if (!panes[key]) continue;
      panes[key].classList.toggle('hidden', key !== lobbyTab);
    }
    for (const btn of tabbar.querySelectorAll('.tab')) {
      btn.classList.toggle('active', btn.getAttribute('data-tab') === lobbyTab);
    }
    renderGameList(current, isHost);

    const inviteHint = $('lobby-invite-hint');
    if (inviteHint) inviteHint.classList.toggle('hidden', isHost);
    $('screen-lobby').classList.add('has-tabbar');
    $('screen-lobby').classList.toggle('no-cta', !isHost);

    const waitNote = $('lobby-waiting-note');
    if (waitNote) {
      waitNote.classList.remove('hidden');
      waitNote.textContent = isHost
        ? '你是房主，选好游戏后点下面开始。'
        : '等房主选游戏并开始，开着这个页面就行。';
    }
    const startBtn = $('btn-start-game');
    if (startBtn) {
      startBtn.classList.toggle('hidden', !isHost);
      if (isHost) {
        const enough = current.players.length >= current.minPlayers;
        startBtn.disabled = !enough;
        const label = enough ? '开始游戏' : `还要再等 ${current.minPlayers - current.players.length} 人`;
        startBtn.innerHTML = `${icon('i-play')}${esc(label)}`;
      }
    }
  }

  function renderPlayerRows(current) {
    if (!current.players.length) {
      return '<div class="empty">还没有人进来，把二维码给他们扫一下。</div>';
    }
    return current.players.map(p => {
      const badges = [];
      if (p.isHostPlayer) badges.push(`<span class="badge host">${icon('i-crown')}房主</span>`);
      if (p.waiting) badges.push(`<span class="badge">${icon('i-hourglass')}下一轮</span>`);
      if (!p.connected) badges.push(`<span class="badge offline">${icon('i-wifi-off')}离线</span>`);
      const canManage = current.isHost && !p.isHostPlayer;
      const rename = canManage ? `<button class="btn tiny ghost" data-rename="${esc(p.id)}">改名</button>` : '';
      const kick = canManage ? `<button class="btn tiny danger" data-kick="${esc(p.id)}">移除</button>` : '';
      return `<div class="player-row" style="--stripe:${safeColor(p.color)}">` +
        `<span class="player-name">${esc(p.name)}</span>` +
        `<span class="badges">${badges.join('')}</span>` +
        `${rename}${kick}` +
        `</div>`;
    }).join('');
  }

  const SETTING_DEFS = {
    headword: {
      title: '头顶词设置',
      fields: [
        { key: 'theme', label: '词库主题', kind: 'choice', options: cur => {
          const themes = Array.isArray(cur.themes) ? cur.themes : [];
          const total = themes.reduce((sum, t) => sum + t.count, 0);
          return [['random', `随机混合（${total} 词）`], ['random-category', '每轮随机一个类型']]
            .concat(themes.map(t => [t.name, `${t.name}（${t.count} 词）`]));
        } },
        { key: 'secondsPerTurn', label: '每人时间', kind: 'choice', options: () => [
          ['auto', '自动（按人数算）'], ['none', '不计时'], ['30', '30 秒'], ['45', '45 秒'],
          ['60', '60 秒'], ['90', '90 秒'], ['120', '120 秒']
        ] },
        { key: 'rounds', label: '轮数', kind: 'choice', cast: 'number', options: () => [1, 2, 3, 4, 5].map(n => [n, `${n} 轮`]) },
        { key: 'showCategory', label: '显示类别提示', kind: 'toggle' }
      ],
      note: cur => {
        if (cur.players.length < (cur.minPlayers || 2)) return `至少需要 ${cur.minPlayers || 2} 名玩家。`;
        const theme = cur.settings.theme === 'random-category' ? '每轮随机一个类型'
          : (cur.settings.theme && cur.settings.theme !== 'random' ? `主题「${cur.settings.theme}」` : '主题随机混合');
        const time = cur.settings.secondsPerTurn === 'none' ? '不计时' : `${cur.settings.secondsPerTurn} 秒`;
        return `${theme} · ${cur.settings.rounds} 轮 · 每人 ${time}`;
      }
    },
    taboo: {
      title: '害你设置',
      fields: [{ key: 'tabooLives', label: '每人生命', kind: 'choice', cast: 'number', options: () => [2, 3, 4, 5].map(n => [n, `${n} 条命`]) }],
      note: cur => `每人 ${cur.settings.tabooLives || 3} 条命，掉光就出局；最后一个活着的赢。`
    },
    undercover: {
      title: '卧底设置',
      fields: [{ key: 'ucCount', label: '卧底数量', kind: 'choice', cast: 'number', options: () => [[0, '自动（7 人以上两个）'], [1, '固定 1 个'], [2, '固定 2 个']] }],
      note: cur => `当前 ${cur.players.length} 人，${(cur.settings.ucCount || 0) === 0 ? '按人数自动分配卧底' : `固定 ${cur.settings.ucCount} 个卧底`}。`
    },
    shuiyu: {
      title: '水鱼设置',
      fields: [{ key: 'syHand', label: '每人几张牌', kind: 'choice', cast: 'number', options: () => [2, 3, 4, 5].map(n => [n, `${n} 张`]) }],
      note: cur => {
        const n = cur.settings.syHand || 4;
        return `${cur.players.length} 人 × ${n} 张 = ${cur.players.length * n} 张，一副牌还剩 ${52 - cur.players.length * n} 张。`;
      }
    },
    dice: {
      title: '骰子设置',
      fields: [
        { key: 'diceCount', label: '每人几颗骰子', kind: 'choice', cast: 'number', options: () => [3, 4, 5, 6].map(n => [n, `${n} 颗`]) },
        { key: 'diceRerolls', label: '重摇次数', kind: 'choice', cast: 'number', options: () => [[0, '不能重摇'], [1, '1 次'], [2, '2 次'], [3, '3 次'], [4, '4 次'], [5, '5 次']] }
      ],
      note: cur => `每人 ${cur.settings.diceCount || 5} 颗骰子，可以重摇 ${cur.settings.diceRerolls === undefined ? 5 : cur.settings.diceRerolls} 次。`
    },
    zjh: {
      title: '炸金花设置',
      fields: [{ key: 'zjhA23', label: 'A23 算不算顺子', kind: 'toggle', onText: '算（最小的顺子）', offText: '不算（只是单张）' }],
      note: cur => `每人 3 张牌；豹子 > 顺金 > 金花 > 顺子 > 对子 > 单张。${cur.settings.zjhA23 === false ? 'A23 不算顺子' : 'A23 算最小的顺子'}。`
    }
  };

  function currentSettingDisplay(cur, def) {
    const st = cur.settings || {};
    if (def.kind === 'toggle') {
      const on = !!st[def.key];
      return on ? (def.onText || '开启') : (def.offText || '关闭');
    }
    const raw = st[def.key];
    const opts = def.options(cur);
    const hit = opts.find(o => String(o[0]) === String(raw));
    if (hit) return hit[1];
    if (raw === undefined || raw === null || raw === '') return opts.length ? opts[0][1] : '未设置';
    return String(raw);
  }

  function renderGameSettings(current, isHost) {
    const box = $('game-settings');
    if (!box) return;
    if (!isHost) {
      box.classList.add('hidden');
      box.innerHTML = '';
      box.dataset.game = '';
      return;
    }
    box.classList.remove('hidden');
    const game = current.game || 'headword';
    const def = SETTING_DEFS[game] || SETTING_DEFS.headword;

    const signature = `${game}|${current.players.length}|${JSON.stringify(current.settings || {})}|${(current.themes || []).length}`;
    if (box.dataset.sig !== signature) {
      box.dataset.sig = signature;
      box.dataset.game = game;
      box.innerHTML =
        `<div class="card-title-row"><h2>${esc(def.title)}</h2><span class="pill">房主可改</span></div>` +
        `<div class="setting-list">` +
          def.fields.map(f => {
            const on = f.kind === 'toggle' ? !!current.settings[f.key] : null;
            return `<button type="button" class="setting-row${f.kind === 'toggle' ? ' toggle' : ''}${on ? ' on' : ''}" data-key="${f.key}">` +
              `<span class="setting-label">${esc(f.label)}</span>` +
              `<span class="setting-value">${esc(currentSettingDisplay(current, f))}` +
                `<svg class="ic sm" aria-hidden="true"><use href="#i-arrow-right" /></svg></span>` +
            `</button>`;
          }).join('') +
        `</div>` +
        `<div id="set-note" class="note"></div>` +
        `<div class="text-hint">点一行就能改，改完立刻同步给房间里所有人。</div>`;

      box.querySelectorAll('.setting-row').forEach(row => {
        row.addEventListener('click', () => {
          const key = row.getAttribute('data-key');
          const field = def.fields.find(f => f.key === key);
          if (!field || !state) return;
          applySettingPush(current, field);
        });
      });
    }

    const note = $('set-note');
    if (note && def.note) note.textContent = def.note(current);
  }

  function applySettingPush(cur, field) {
    const st = cur.settings || {};
    if (field.kind === 'toggle') {
      const next = !st[field.key];
      ensureConnected();
      send({ type: 'update_settings', settings: { [field.key]: next } });
      showToast(`${field.label}：${next ? (field.onText || '开启') : (field.offText || '关闭')}`, 'good');
      return;
    }
    const opts = field.options(cur).map(o => ({
      value: o[0],
      label: o[1],
      selected: String(o[0]) === String(st[field.key])
    }));
    uiChoose(field.label, opts).then(picked => {
      if (picked === null || picked === undefined) return;
      const raw = field.cast === 'number' ? Number(picked) : String(picked);
      ensureConnected();
      send({ type: 'update_settings', settings: { [field.key]: raw } });
    });
  }

  function renderGameList(current, isHost) {
    const box = $('game-list');
    if (!box) return;
    const active = current.game || 'headword';
    const wants = Array.isArray(current.wants) ? current.wants : [];
    const myWant = current.myWant || null;
    const countOf = id => wants.filter(w => w.game === id).length;
    const namesOf = id => wants.filter(w => w.game === id).map(w => w.name);

    box.innerHTML = GAMES.map(g => {
      const isActive = g.id === active;
      const n = countOf(g.id);
      const mine = myWant === g.id;
      return `<button class="game-card${isActive ? ' active' : ''}${mine ? ' mine' : ''}" data-game="${g.id}" style="--grad:${g.grad}">` +
        `<span class="game-icon"><svg class="ic lg" aria-hidden="true"><use href="#${g.icon}" /></svg></span>` +
        `<span class="game-body">` +
          `<span class="game-name">${esc(g.name)}${mine ? '<span class="game-tag mine-tag">你想玩</span>' : ''}</span>` +
          `<span class="game-desc">${esc(g.desc)}</span>` +
          (n > 0 ? `<span class="game-want-names">${esc(namesOf(g.id).join('、'))} 想玩</span>` : '') +
        `</span>` +
        `<span class="game-right">` +
          (n > 0 ? `<span class="game-tag want">${n} 人想玩</span>` : '') +
          `<span class="game-tag${isActive ? ' current' : ''}">${isActive ? '进行中' : esc(g.tag)}</span>` +
        `</span>` +
        `</button>`;
    }).join('');

    box.querySelectorAll('.game-card').forEach(btn => {
      btn.addEventListener('click', () => {
        const game = btn.getAttribute('data-game');
        if (!state) return;
        if (!state.isHost) {
          if (state.phase === 'playing') {
            showToast('这局打完再选下一款', 'warn');
            return;
          }
          ensureConnected();
          send({ type: 'want_game', game });
          if (state.myWant === game) {
            showToast('取消选这款', 'warn');
          } else {
            const name = (GAMES.find(g => g.id === game) || {}).name || '';
            showToast(`已告诉房主你想玩「${name}」`, 'good');
          }
          return;
        }
        if (state.phase === 'playing' && state.game !== game) {
          showToast('游戏进行中，先结束本局再换', 'warn');
          return;
        }
        ensureConnected();
        send({ type: 'switch_game', game });
      });
    });
  }

  function renderHostQr(current) {
    const candidates = Array.isArray(current.lanCandidates) ? current.lanCandidates : [];
    const select = $('lobby-ip-select');
    const manual = $('lobby-ip-manual');

    const options = ['<option value="">手动输入…</option>'].concat(candidates.map(c => {
      const isMobile = /^rmnet|ccmni|pdp/i.test(c.name);
      const label = `${c.name} · ${c.address}${isMobile ? '（移动数据，通常不可用）' : ''}`;
      return `<option value="${esc(c.address)}">${esc(label)}</option>`;
    }));
    select.innerHTML = options.join('');

    if (!manualMode) {
      const current = candidates.find(c => c.address === selectedIp);
      const currentIsMobile = current && /^rmnet|ccmni|pdp/i.test(current.name);
      const hotspotCandidate = candidates.find(c => /ap|wlan|wifi|swlan|softap/i.test(c.name) || c.address.startsWith('192.168.'));
      if (!current || currentIsMobile) {
        selectedIp = hotspotCandidate
          ? hotspotCandidate.address
          : (candidates.length ? candidates[0].address : '');
        if (selectedIp) storageSet('tc_selected_ip', selectedIp);
      }
    }

    const inCandidates = candidates.some(c => c.address === selectedIp);
    select.value = inCandidates ? selectedIp : '';

    if (document.activeElement !== manual) {
      manual.value = selectedIp;
    }

    const note = $('lobby-ip-note');
    const hasHotspotLike = candidates.some(c => /ap|wlan|wifi|swlan|softap/i.test(c.name) || c.address.startsWith('192.168.'));
    if (!candidates.length) {
      note.textContent = '未检测到可用 IPv4 地址。请先开手机热点，然后点右上角“刷新”。';
    } else if (!hasHotspotLike) {
      note.textContent = '没看到典型热点地址（192.168.x.x / ap / wlan）。确认热点已开，再点右上角“刷新”。';
    } else {
      note.textContent = 'rmnet 是移动数据，别人连不上。';
    }

    updateQrElements(current);
  }

  function buildJoinUrl(current) {
    if (!current) return '';
    const host = location.hostname;
    const viaLocalhost = host === '127.0.0.1' || host === 'localhost' || host === '0.0.0.0' || host === '';
    if (!viaLocalhost) {
      // 玩家是从热点地址打开发的，直接用当前地址给下一个人扫
      return `${location.origin}/?room=${encodeURIComponent(current.roomCode)}`;
    }
    if (!current.port || !isValidIpv4(selectedIp)) return '';
    return `http://${selectedIp}:${current.port}/?room=${encodeURIComponent(current.roomCode)}`;
  }

  function updateQrElements(current) {
    const url = buildJoinUrl(current);
    const urlText = url || '先开热点，再选择热点地址';
    const urlEl = $('lobby-join-url');
    const modalUrlEl = $('modal-join-url');
    const modalCodeEl = $('modal-room-code');

    urlEl.textContent = urlText;
    modalUrlEl.textContent = urlText;
    modalCodeEl.textContent = current.roomCode;

    const pairs = [
      ['lobby-qr-img', 'lobby-qr-placeholder'],
      ['modal-qr-img', 'modal-qr-placeholder']
    ];

    for (const [imgId, placeholderId] of pairs) {
      const img = $(imgId);
      const placeholder = $(placeholderId);
      bindQrFallback(img, placeholder);
      if (url) {
        const src = `/api/qr.png?text=${encodeURIComponent(url)}`;
        const broken = img.dataset.src === src && img.complete && img.naturalWidth === 0;
        if (img.dataset.src !== src || broken) {
          img.dataset.src = src;
          img.src = src + (broken ? `&r=${Date.now()}` : '');
        }
        img.classList.remove('hidden');
        placeholder.classList.add('hidden');
      } else {
        img.classList.add('hidden');
        placeholder.classList.remove('hidden');
        placeholder.textContent = '先开热点，再选择热点地址';
      }
    }
  }

  function bindQrFallback(img, placeholder) {
    if (img.dataset.bound === '1') return;
    img.dataset.bound = '1';
    img.addEventListener('load', () => {
      img.dataset.tries = '0';
      img.classList.remove('hidden');
      placeholder.classList.add('hidden');
    });
    img.addEventListener('error', () => {
      const tries = Number(img.dataset.tries || '0') + 1;
      img.dataset.tries = String(tries);
      const url = img.dataset.src;
      if (!url) return;
      if (tries <= 3) {
        setTimeout(() => {
          img.src = url + `&r=${Date.now()}`;
        }, 400 * tries);
        return;
      }
      img.classList.add('hidden');
      placeholder.classList.remove('hidden');
      placeholder.textContent = '二维码没加载出来，直接用下面的网址打开';
    });
  }

  function animateOnce(screenId, key) {
    const el = $(screenId);
    if (!el) return;
    if (el.dataset.animKey === key) return;
    el.dataset.animKey = key;
    el.classList.add('anim');
    setTimeout(() => el.classList.remove('anim'), 900);
  }

  function applyTheme(game) {
    const g = game || 'headword';
    if (document.body.dataset.game !== g) document.body.dataset.game = g;
  }

  function renderGameDispatch(current) {
    const game = current.game || 'headword';
    applyTheme(game);
    const key = `${game}:${current.phase}:${current.round}:${current.players.length}`;
    if (game === 'taboo') {
      renderTaboo(current);
      showScreen('taboo');
      animateOnce('screen-taboo', key);
      return;
    }
    if (game === 'undercover') {
      renderUndercover(current);
      showScreen('undercover');
      animateOnce('screen-undercover', key);
      return;
    }
    if (game === 'shuiyu') {
      renderShuiyu(current);
      showScreen('shuiyu');
      animateOnce('screen-shuiyu', key);
      return;
    }
    if (game === 'dice') {
      renderDice(current);
      showScreen('dice');
      animateOnce('screen-dice', key);
      return;
    }
    if (game === 'zjh') {
      renderZjh(current);
      showScreen('zjh');
      animateOnce('screen-zjh', key);
      return;
    }
    renderGame(current);
    showScreen('headword');
    animateOnce('screen-game', key);
  }

  function heartsHtml(lives, max) {
    let out = '';
    for (let i = 0; i < (max || 3); i++) {
      out += `<svg class="ic${i < lives ? '' : ' off'}" aria-hidden="true"><use href="#i-heart" /></svg>`;
    }
    return `<span class="hearts">${out}</span>`;
  }

  function renderTaboo(current) {
    const self = current.selfId ? current.players.find(p => p.id === current.selfId) : null;
    const isHost = !!current.isHost;

    $('taboo-room-code').textContent = current.roomCode;
    $('btn-taboo-qr').classList.toggle('hidden', !isHost);

    const selfBox = $('taboo-self');
    const maxLives = (current.taboo && current.taboo.lives) || 3;
    if (self) {
      const left = self.lives || 0;
      selfBox.innerHTML =
        `<div class="hero-label">你头上的卡</div>` +
        `<div class="hero-hidden">${icon('i-lock', 'lg')}只有别人看得见</div>` +
        `<div class="hero-meta">${heartsHtml(left, maxLives)}<span>还剩 ${left} 条命</span>` +
        (self.out ? '<span class="badge offline">已出局</span>' : '') + `</div>`;
    } else {
      selfBox.innerHTML =
        `<div class="hero-label">你是指挥</div>` +
        `<div class="hero-word">裁判视角</div>` +
        `<div class="hero-meta"><span>只主持，能看到所有人的卡</span></div>`;
    }

    $('taboo-tip').textContent = isHost && !self
      ? '点任意一张卡可以把人踢出局（谨慎使用）。'
      : '点别人的卡 = 指认他中招了；对方会收到确认，承认就掉一条命。';

    if (current.phase !== tabooPhaseSeen) {
      tabooPhaseSeen = current.phase;
      if (current.phase === 'playing') tabooReveal = new Map();
    }

    const grid = $('taboo-grid');
    const others = current.players.filter(p => !self || p.id !== self.id);
    grid.innerHTML = others.map((p, i) => {
      const revealed = tabooReveal.has(p.id) ? tabooReveal.get(p.id) : !!current.isHostOnly;
      const card = p.tabooCard || '（暂时看不到）';
      return `<div class="taboo-card${p.out ? ' out' : ''}" style="--stripe:${safeColor(p.color)};--i:${i}">` +
        `<div class="who"><span>${esc(p.name)}</span>${p.out ? '<span class="badge offline">已出局</span>' : ''}</div>` +
        ((p.accusedCount || 0) > 0
          ? `<div class="accused-note">被指认 ${p.accusedCount} 次${p.lastAccuser ? ' · 最近：' + esc(p.lastAccuser) : ''}</div>`
          : '') +
        `<button class="taboo-face${revealed ? (flipId === p.id ? ' flip' : '') : ' covered'}" data-reveal="${esc(p.id)}">` +
          (revealed ? esc(card) : `${icon('i-eye', 'sm')}轻点查看`) +
        `</button>` +
        heartsHtml(p.lives || 0, maxLives) +
        (p.out ? '' : `<div class="taboo-actions">` +
          `<button class="taboo-accuse" data-accuse="${esc(p.id)}">` +
            `<span class="hold-fill"></span><span class="hold-label">按住指认</span>` +
          `</button>` +
          `<button class="taboo-stage" data-stage="${esc(p.id)}" data-name="${esc(p.name)}">举起来</button>` +
        `</div>`) +
        `</div>`;
    }).join('') || '<div class="empty">等待更多玩家加入</div>';

    grid.querySelectorAll('[data-reveal]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-reveal');
        const now = tabooReveal.has(id) ? tabooReveal.get(id) : !!current.isHostOnly;
        tabooReveal.set(id, !now);
        flipId = now ? null : id;
        renderTaboo(current);
        flipId = null;
      });
    });

    grid.querySelectorAll('[data-accuse]').forEach(btn => {
      bindHold(btn, () => {
        const id = btn.getAttribute('data-accuse');
        const p = current.players.find(x => x.id === id);
        if (!p || p.out) return;
        ensureConnected();
        send({ type: 'taboo_accuse', targetId: id });
        showToast(`已指认 ${p.name}，等他确认`);
      });
    });

    grid.querySelectorAll('[data-stage]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-stage');
        const p = current.players.find(x => x.id === id);
        if (!p) return;
        openStage(p.name || '他的卡', p.tabooCard || '看不到');
      });
    });

    const allBtn = $('btn-taboo-all');
    if (allBtn) {
      const anyHidden = others.some(p => !(tabooReveal.has(p.id) ? tabooReveal.get(p.id) : !!current.isHostOnly));
      allBtn.textContent = anyHidden ? '全部显示' : '全部隐藏';
      allBtn.onclick = () => {
        const show = anyHidden;
        others.forEach(p => tabooReveal.set(p.id, show));
        renderTaboo(current);
      };
    }

    const log = current.taboo && current.taboo.log ? current.taboo.log.slice().reverse() : [];
    const logBox = $('taboo-log');
    if (log.length) {
      logBox.classList.remove('hidden');
      logBox.innerHTML = `<h2>中招记录</h2>` + log.map(l =>
        `<div class="log-row"><span class="log-name">${esc(l.name)}</span>` +
        `<span class="log-card">${esc(l.card)}</span>` +
        (l.by ? `<span class="log-by">${esc(l.by)} 抓的</span>` : '') +
        `<span class="log-lives">剩 ${esc(l.lives)}</span></div>`
      ).join('');
    } else {
      logBox.classList.add('hidden');
      logBox.innerHTML = '';
    }

    const finalBox = $('taboo-final');
    if (finalBox) {
      if (current.phase === 'finished') {
        const winner = current.taboo && current.taboo.winner;
        finalBox.classList.remove('hidden');
        finalBox.innerHTML =
          `<div class="final-kicker">本局结束</div>` +
          `<div class="final-title">${winner ? esc(winner) + ' 笑到最后' : '本局结束'}</div>` +
          `<div class="final-list">` +
            current.players.map(p => {
              const state = p.out ? '出局' : `${p.lives || 0} 条命`;
              const hits = p.hitCount ? ` · 中招 ${p.hitCount} 次` : '';
              return `<div class="final-row"><span>${esc(p.name)}</span><span>${state}${hits}</span></div>`;
            }).join('') +
          `</div>`;
      } else {
        finalBox.classList.add('hidden');
        finalBox.innerHTML = '';
      }
    }

    const controls = [];
    if (isHost) {
      if (current.phase === 'finished') {
        controls.push(`<button class="btn primary" data-action="again">${icon('i-refresh', 'sm')}再来一局</button>`);
        controls.push(`<button class="btn outline" data-action="lobby">${icon('i-home', 'sm')}回大厅</button>`);
      } else {
        controls.push(`<button class="btn outline" data-action="end_round">${icon('i-flag', 'sm')}结束本局</button>`);
        controls.push(`<button class="btn ghost" data-action="taboo_reset">${icon('i-refresh', 'sm')}重开</button>`);
      }
    }
    const ctrlBox = $('taboo-controls');
    ctrlBox.innerHTML = controls.join('');
    ctrlBox.querySelectorAll('[data-action]').forEach(btn => {
      btn.addEventListener('click', () => {
        const action = btn.getAttribute('data-action');
        ensureConnected();
        if (action === 'lobby') {
          send({ type: 'return_lobby' });
        } else if (action === 'again') {
          send({ type: 'start_game' });
        } else if (action === 'end_round') {
          uiConfirm('结束这一局？', '会公布本局结果，然后可以再来一局或回大厅。', { okText: '结束' })
            .then(ok => { if (ok) send({ type: 'finish_game' }); });
        } else if (action === 'taboo_reset') {
          uiConfirm('重开一局？', '所有人重新发卡，生命回到满。', { okText: '重开' })
            .then(ok => { if (ok) send({ type: 'taboo_reset' }); });
        }
      });
    });
  }

  // ---------------- 水鱼 ----------------
  let syHand = [];
  let syHandKey = '';

  function miniCardHtml(card, faceUp, offset = 0, isTop = true) {
    if (!card || !faceUp) {
      return `<span class="pcard mini${isTop ? ' top' : ''}${faceUp ? '' : ' back'}" style="--o:${offset}"></span>`;
    }
    const suit = card[0];
    const rank = card.slice(1);
    const symbol = { S: '♠', H: '♥', D: '♦', C: '♣' }[suit] || '?';
    const red = suit === 'H' || suit === 'D';
    return `<span class="pcard mini${red ? ' red' : ''}${isTop ? ' top' : ''}" style="--o:${offset}">` +
      `<span class="pcard-rank">${esc(rank)}</span>` +
      `<span class="pcard-suit">${symbol}</span>` +
      `<span class="pcard-rank bottom">${esc(rank)}</span>` +
      `</span>`;
  }

  function cardLabel(card) {
    if (!card) return '';
    const suit = card[0];
    const rank = card.slice(1);
    const symbol = { S: '♠', H: '♥', D: '♦', C: '♣' }[suit] || '?';
    return rank + symbol;
  }

  function cardHtml(card, index) {
    const suit = card[0];
    const rank = card.slice(1);
    const symbol = { S: '♠', H: '♥', D: '♦', C: '♣' }[suit] || '?';
    const red = suit === 'H' || suit === 'D';
    return `<div class="pcard${red ? ' red' : ''}" data-card="${esc(card)}" data-index="${index}" style="--i:${index}">` +
      `<span class="pcard-rank">${esc(rank)}</span>` +
      `<span class="pcard-suit">${symbol}</span>` +
      `<span class="pcard-rank bottom">${esc(rank)}</span>` +
      `</div>`;
  }

  // ---------------- 炸金花 ----------------
  let zjhPeek = false;
  let zjhTileKey = '';

  function renderZjh(current) {
    const z = current.zjh || {};
    const isHost = !!current.isHost;
    $('zjh-room-code').textContent = current.roomCode;
    $('zjh-round').textContent = String(z.round || 1);
    if ($('btn-zjh-qr')) $('btn-zjh-qr').classList.toggle('hidden', !isHost);

    const phaseText = {
      playing: '看自己的牌，叫注线下自己来',
      finished: '已摊牌'
    }[z.phase] || '等房主发牌';
    $('zjh-phase').textContent = phaseText;

    const selfBox = $('zjh-self');
    if (selfBox) {
      selfBox.classList.add('zjh-tile');
      const my = Array.isArray(z.myCards) ? z.myCards : null;
      const key = my ? my.join(',') + '|' + (z.revealed ? '1' : '0') + '|' + (zjhPeek ? '1' : '0') : 'none';
      if (key !== zjhTileKey) {
        zjhTileKey = key;
        if (!my) {
          selfBox.innerHTML =
            `<div class="tile-top"><span class="tile-kicker">我的牌</span></div>` +
            `<div class="tile-face"><span class="tile-mask">等房主发牌</span></div>` +
            `<div class="tile-foot"></div>`;
        } else {
          const show = zjhPeek || z.revealed;
          const ev = zjhEvaluateClient(my, z.a23 !== false);
          selfBox.innerHTML =
            `<div class="tile-top"><span class="tile-kicker">我的牌</span>` +
              `<span class="badge">${show ? (ev ? ev.name : '') : '点一下看牌'}</span></div>` +
            `<button type="button" class="tile-face zjh-face" id="btn-zjh-peek">` +
              (show
                ? `<span class="zjh-row">${my.map(c => miniCardHtml(c, true)).join('')}</span>`
                : `<span class="tile-mask">${icon('i-eye', 'lg')}点一下看牌</span>`) +
            `</button>` +
            `<div class="tile-foot"><span>${show ? '别让旁边的人看到' : '盖着更安全'}</span></div>`;
          const peek = $('btn-zjh-peek');
          if (peek) {
            peek.addEventListener('click', event => {
              event.preventDefault();
              event.stopPropagation();
              zjhPeek = !zjhPeek;
              zjhTileKey = '';
              renderZjh(current);
            });
          }
        }
      }
    }

    const tableBox = $('zjh-table');
    if (tableBox) {
      const rows = Array.isArray(z.rows) ? z.rows : [];
      if (rows.length && z.revealed) {
        tableBox.classList.remove('hidden');
        tableBox.innerHTML =
          `<div class="card-title-row"><h2>摊牌</h2>` +
            `<span class="pill">${z.a23 === false ? 'A23 不算顺子' : 'A23 算顺子'}</span></div>` +
          rows.map(row => {
            const win = (z.winners || []).includes(row.playerId);
            return `<div class="zjh-row-line${win ? ' win' : ''}">` +
              `<span class="who">${esc(row.name)}${row.playerId === current.selfId ? '（你）' : ''}` +
                `<span class="mode-tag">${esc(row.typeName || '')}</span>` +
                (win ? `<span class="badge good">最大</span>` : '') + `</span>` +
              `<span class="zjh-cards">${(row.cards || []).map(c => miniCardHtml(c, true)).join('')}</span>` +
            `</div>`;
          }).join('');
      } else if (rows.length) {
        tableBox.classList.remove('hidden');
        tableBox.innerHTML =
          `<div class="card-title-row"><h2>牌桌</h2><span class="pill">房主摊牌后亮牌</span></div>` +
          rows.map(row =>
            `<div class="zjh-row-line">` +
              `<span class="who">${esc(row.name)}${row.playerId === current.selfId ? '（你）' : ''}</span>` +
              `<span class="zjh-cards">${Array.from({ length: row.count || 3 }, () => '<span class="pcard mini back"></span>').join('')}</span>` +
            `</div>`
          ).join('');
      } else {
        tableBox.classList.add('hidden');
        tableBox.innerHTML = '';
      }
    }

    const ctrlBox = $('zjh-controls');
    if (ctrlBox) {
      const controls = [];
      if (isHost) {
        if (z.phase === 'playing' && !z.revealed) {
          controls.push(`<button type="button" class="btn primary" data-action="reveal">${icon('i-eye', 'sm')}摊牌</button>`);
          controls.push(`<button type="button" class="btn outline" data-action="end">${icon('i-flag', 'sm')}提前结束</button>`);
          controls.push(`<button type="button" class="btn ghost" data-action="deal">${icon('i-refresh', 'sm')}重新发牌</button>`);
        } else if (z.revealed) {
          controls.push(`<button type="button" class="btn primary" data-action="deal">${icon('i-refresh', 'sm')}再来一局</button>`);
          controls.push(`<button type="button" class="btn outline" data-action="lobby">${icon('i-home', 'sm')}回大厅</button>`);
        } else {
          controls.push(`<button type="button" class="btn primary" data-action="deal">${icon('i-play', 'sm')}发牌</button>`);
        }
      }
      ctrlBox.innerHTML = controls.join('');
      ctrlBox.querySelectorAll('[data-action]').forEach(btn => {
        btn.addEventListener('click', () => {
          const action = btn.getAttribute('data-action');
          ensureConnected();
          if (action === 'deal') send({ type: 'zjh_deal' });
          else if (action === 'reveal') {
            uiConfirm('摊牌？', '所有人的牌会一起亮出来，App 直接比大小。', { okText: '摊牌' })
              .then(yes => { if (yes) send({ type: 'zjh_reveal' }); });
          } else if (action === 'end') {
            uiConfirm('提前结束本局？', '这局不算摊牌，直接回大厅。', { okText: '结束', danger: true })
              .then(yes => { if (yes) send({ type: 'finish_game' }); });
          } else if (action === 'lobby') {
            send({ type: 'return_lobby' });
          }
        });
      });
    }
  }

  // 与服务端同款的牌型判定
  function zjhEvaluateClient(cards, a23) {
    if (!Array.isArray(cards) || cards.length !== 3) return null;
    const val = c => ({ '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9, '10': 10, 'J': 11, 'Q': 12, 'K': 13, 'A': 14 }[String(c).slice(1)] || 0);
    const vals = cards.map(val).sort((a, b) => b - a);
    const suits = cards.map(c => String(c)[0]);
    const flush = suits[0] === suits[1] && suits[1] === suits[2];
    const uniq = [...new Set(vals)];
    const names = { 6: '豹子', 5: '顺金', 4: '金花', 3: '顺子', 2: '对子', 1: '单张' };
    let type = 1;
    let straight = false;
    if (uniq.length === 3) {
      if (uniq[0] - uniq[1] === 1 && uniq[1] - uniq[2] === 1) straight = true;
      else if (a23 && uniq[0] === 14 && uniq[1] === 3 && uniq[2] === 2) straight = true;
    }
    if (uniq.length === 1) type = 6;
    else if (straight && flush) type = 5;
    else if (flush) type = 4;
    else if (straight) type = 3;
    else if (uniq.length === 2) type = 2;
    return { type, name: names[type] };
  }

  function renderShuiyu(current) {
    const self = current.selfId ? current.players.find(p => p.id === current.selfId) : null;
    const isHost = !!current.isHost;
    const sy = current.sy || {};

    $('sy-room-code').textContent = current.roomCode;
    $('sy-round').textContent = String(sy.round || 1);
    $('btn-sy-qr').classList.toggle('hidden', !isHost);

    const banker = current.players.find(p => p.id === sy.bankerId);
    const remain = typeof sy.remaining === 'number' ? sy.remaining : 52;
    $('sy-banker').innerHTML =
      `${icon('i-crown', 'sm')}<span>庄家：${esc(banker ? banker.name : '还没定')}</span>` +
      `<span class="badge">第 ${sy.round || 1} 局</span>` +
      `<span class="badge">每人 ${sy.handSize || 4} 张</span>` +
      `<span class="badge${remain <= (sy.handSize || 4) ? ' warn' : ''}">牌堆剩 ${remain} 张</span>`;

    const cards = Array.isArray(sy.cards) ? sy.cards : [];
    const key = cards.join(',');
    const handBox = $('sy-hand');
    if (key !== syHandKey) {
      syHandKey = key;
      syHand = cards.slice();
      handBox.innerHTML = syHand.length
        ? syHand.map((c, i) => cardHtml(c, i)).join('')
        : '<div class="empty">等房主发牌</div>';
      bindHandDrag();

      if (syHand.length) {
        playDeal();
        const who = banker ? banker.name : '房主';
        showToast(`发牌完成 · 第 ${sy.round || 1} 局 · 每人 ${sy.handSize || 4} 张 · 牌堆还剩 ${remain} 张`, 'good');
        const tip = $('sy-tip');
        if (tip) {
          tip.textContent = syHand.length
            ? `你拿到 ${syHand.length} 张牌，按住可以拖动换位置；庄家是 ${who}。`
            : '';
        }
      }
    }

    const pickBox = $('sy-pick');
    if (pickBox) {
      const syModes = { zoushui: '走水', an: '暗攻', qiang: '强攻' };
      const isBankerMe = sy.bankerId === current.selfId;
      const myPick = sy.myPick;
      if (sy.cards && sy.cards.length) {
        pickBox.classList.remove('hidden');
        if (isBankerMe) {
          pickBox.innerHTML =
            `<div class="note">你是庄家，不用选亮牌方式。</div>` +
            (sy.reveal
              ? `<div class="pick-locked">已经开牌，所有人的牌都亮出来了</div>`
              : `<button type="button" class="btn primary" id="btn-sy-open">开牌（亮所有人的牌）</button>`);
          const openBtn = $('btn-sy-open');
          if (openBtn) {
            openBtn.addEventListener('click', () => {
              uiConfirm('确定开牌？', '开了之后这一局的牌全部亮出来，不能再盖回去。', { okText: '开牌' })
                .then(yes => {
                  if (!yes) return;
                  ensureConnected();
                  send({ type: 'sy_open' });
                });
            });
          }
        } else if (myPick) {
          pickBox.innerHTML =
            `<div class="pick-locked">你选了 <b>${syModes[myPick]}</b>，这一局不能改了</div>`;
        } else {
          pickBox.innerHTML =
            `<div class="card-title-row"><h2>选亮牌方式</h2><span class="pill">选完不能改</span></div>` +
            `<div class="bid-buttons">` +
              `<button type="button" class="btn outline" data-pick="zoushui">走水<span class="pick-sub">四张全明</span></button>` +
              `<button type="button" class="btn outline" data-pick="an">暗攻<span class="pick-sub">四张全暗</span></button>` +
              `<button type="button" class="btn outline" data-pick="qiang">强攻<span class="pick-sub">一张明</span></button>` +
            `</div>`;
          pickBox.querySelectorAll('[data-pick]').forEach(btn => {
            btn.addEventListener('click', () => {
              const mode = btn.getAttribute('data-pick');
              uiConfirm(`选 ${syModes[mode]}？`, '选完这一局就不能改了。', { okText: '确定' })
                .then(yes => {
                  if (!yes) return;
                  ensureConnected();
                  send({ type: 'sy_pick', mode });
                });
            });
          });
        }
      } else {
        pickBox.classList.add('hidden');
        pickBox.innerHTML = '';
      }
    }

    const tableBox = $('sy-table');
    if (tableBox) {
      const rows = Array.isArray(sy.table) ? sy.table : [];
      if (rows.length) {
        const modeName = { banker: '庄家', zoushui: '走水', an: '暗攻', qiang: '强攻' };
        // 叠牌：最上面那张最清楚，其余依次往左平移漏出边
        const stackHtml = row => {
          if (row.revealed && Array.isArray(row.cards)) {
            return `<span class="sy-open-row">` +
              row.cards.map(c => miniCardHtml(c, true)).join('') +
              `</span>`;
          }
          const n = row.count || 4;
          const parts = [];
          for (let i = n - 1; i >= 0; i--) {
            const isTop = i === 0;
            const faceUp = row.mode === 'zoushui' || (row.mode === 'qiang' && isTop);
            const card = isTop && row.top ? row.top : null;
            parts.push(miniCardHtml(card, faceUp, i, isTop));
          }
          return `<span class="sy-stack">${parts.join('')}</span>`;
        };
        tableBox.classList.remove('hidden');
        tableBox.innerHTML =
          `<div class="card-title-row"><h2>牌桌</h2><span class="pill">按各自摆牌方式</span></div>` +
          rows.map(row =>
            `<div class="sy-row-line">` +
              `<span class="who">${esc(row.name)}${row.playerId === current.selfId ? '（你）' : ''}` +
                `<span class="mode-tag">${modeName[row.mode] || '未选'}</span></span>` +
              stackHtml(row) +
            `</div>`
          ).join('');
      } else {
        tableBox.classList.add('hidden');
        tableBox.innerHTML = '';
      }
    }

    const tipBox = $('sy-tip');
    if (tipBox && !syHand.length) {
      tipBox.textContent = '等房主发牌；发牌后你的牌只显示在自己手机上。';
    }

    $('sy-grid').innerHTML = current.players.map(p =>
      `<div class="sy-row" style="--stripe:${safeColor(p.color)}">` +
        `<span class="sy-name">${esc(p.name)}${p.id === sy.bankerId ? ' · 庄' : ''}</span>` +
        (p.id === current.selfId ? '<span class="badge good">你</span>' : '<span class="badge">已发牌</span>') +
      `</div>`
    ).join('');

    const finalBox = $('sy-final');
    if (finalBox) {
      if (current.phase === 'finished') {
        finalBox.classList.remove('hidden');
        finalBox.innerHTML =
          `<div class="final-kicker">本局结束</div>` +
          `<div class="final-title">${sy.round ? '第 ' + sy.round + ' 局' : '已结束'}</div>` +
          `<div class="final-list">` +
            `<div class="final-row"><span>庄家</span><span>${esc(banker ? banker.name : '—')}</span></div>` +
            `<div class="final-row"><span>每人</span><span>${sy.handSize || 4} 张</span></div>` +
          `</div>`;
      } else {
        finalBox.classList.add('hidden');
        finalBox.innerHTML = '';
      }
    }

    const controls = [];
    if (isHost) {
      if (current.phase === 'finished') {
        controls.push(`<button class="btn primary" data-action="deal">${icon('i-refresh', 'sm')}再来一局</button>`);
        controls.push(`<button class="btn outline" data-action="lobby">${icon('i-home', 'sm')}回大厅</button>`);
      } else {
        controls.push(`<button class="btn primary" data-action="deal">${icon('i-refresh', 'sm')}重新发牌</button>`);
        controls.push(`<button class="btn outline" data-action="banker">${icon('i-crown', 'sm')}指定庄家</button>`);
        controls.push(`<button class="btn outline" data-action="end">${icon('i-flag', 'sm')}结束本局</button>`);
      }
    }
    const ctrl = $('sy-controls');
    ctrl.innerHTML = controls.join('');
    ctrl.querySelectorAll('[data-action]').forEach(btn => {
      btn.addEventListener('click', () => {
        const action = btn.getAttribute('data-action');
        if (action === 'deal') {
          ensureConnected();
          send({ type: 'sy_deal' });
        } else if (action === 'lobby') {
          ensureConnected();
          send({ type: 'return_lobby' });
        } else if (action === 'banker') {
          pickBanker(current);
        } else if (action === 'end') {
          uiConfirm('结束这一局？', '会回到大厅，牌作废。', { okText: '结束' })
            .then(ok => { if (ok) send({ type: 'finish_game' }); });
        }
      });
    });
  }

  function pickBanker(current) {
    const rows = current.players.map(p =>
      `<button class="pick-row" data-pick="${esc(p.id)}">${esc(p.name)}${p.id === (current.sy && current.sy.bankerId) ? '（当前庄家）' : ''}</button>`
    ).join('');
    openDialog({
      title: '指定庄家',
      text: rows,
      okText: '取消',
      cancel: false
    });
    document.querySelectorAll('#dialog-text [data-pick]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-pick');
        closeDialog(null);
        ensureConnected();
        send({ type: 'sy_banker', playerId: id });
      });
    });
  }

  function reorderHand(from, to) {
    const box = $('sy-hand');
    if (!box || from === to) return;
    if (state && state.sy && state.sy.reveal) return;   // 开牌后位置锁定
    const els = [...box.querySelectorAll('.pcard')];
    if (!els.length) return;

    const before = new Map();
    els.forEach(el => before.set(el, el.getBoundingClientRect()));

    const [movedCard] = syHand.splice(from, 1);
    syHand.splice(to, 0, movedCard);
    const movedEl = els.splice(from, 1)[0];
    els.splice(to, 0, movedEl);

    // 只调整顺序，不重建元素，保证不闪
    els.forEach(el => box.appendChild(el));
    els.forEach((el, i) => { el.dataset.index = String(i); });

    // FLIP：从旧位置滑到新位置
    els.forEach(el => {
      const oldRect = before.get(el);
      if (!oldRect) return;
      const newRect = el.getBoundingClientRect();
      const dx = oldRect.left - newRect.left;
      if (Math.abs(dx) < 0.5) return;
      el.style.transition = 'none';
      el.style.transform = `translateX(${dx}px)`;
      requestAnimationFrame(() => {
        el.style.transition = 'transform .26s cubic-bezier(.2, .8, .3, 1)';
        el.style.transform = '';
        setTimeout(() => { el.style.transition = ''; }, 300);
      });
    });

    movedEl.classList.add('settle');
    setTimeout(() => movedEl.classList.remove('settle'), 420);

    // 把新顺序记到服务端，开牌时按这个顺序亮
    if (typeof send === 'function') {
      ensureConnected();
      send({ type: 'sy_reorder', order: syHand.slice() });
    }
  }

  function bindHandDrag() {
    const box = $('sy-hand');
    if (!box) return;
    const revealNow = !!(state && state.sy && state.sy.reveal);
    if (revealNow) return;   // 开牌后锁定位置
    let dragIndex = -1;
    let startX = 0;
    let ghost = null;
    let cursor = null;

    const ensureGhost = () => {
      if (ghost) return ghost;
      ghost = document.createElement('div');
      ghost.className = 'drag-ghost';
      document.body.appendChild(ghost);
      return ghost;
    };

    const ensureCursor = () => {
      if (cursor) return cursor;
      cursor = document.createElement('div');
      cursor.className = 'drop-cursor';
      box.appendChild(cursor);
      return cursor;
    };

    const cleanup = () => {
      box.querySelectorAll('.pcard').forEach(el => {
        el.classList.remove('dragging', 'lifted');
        el.style.transform = '';
      });
      if (ghost) { ghost.remove(); ghost = null; }
      if (cursor) { cursor.remove(); cursor = null; }
      dragIndex = -1;
    };

    // 返回插入位置 0..n（有几个卡的右半边在手指左边）
    const slotFor = x => {
      const cards = [...box.querySelectorAll('.pcard')];
      let slot = 0;
      cards.forEach(el => {
        const r = el.getBoundingClientRect();
        if (x > r.left + r.width / 2) slot++;
      });
      return slot;
    };

    const placeCursor = slot => {
      const el = ensureCursor();
      const cards = [...box.querySelectorAll('.pcard')];
      const base = box.getBoundingClientRect();
      let left = base.width / 2;
      if (slot <= 0 && cards[0]) {
        left = cards[0].getBoundingClientRect().left - base.left - 6;
      } else if (slot >= cards.length && cards.length) {
        left = cards[cards.length - 1].getBoundingClientRect().right - base.left + 2;
      } else if (cards[slot]) {
        left = cards[slot].getBoundingClientRect().left - base.left - 6;
      }
      el.style.left = left + 'px';
      el.style.height = (cards[0] ? cards[0].getBoundingClientRect().height : 100) + 'px';
    };

    box.querySelectorAll('.pcard').forEach(card => {
      card.addEventListener('pointerdown', event => {
        dragIndex = Number(card.dataset.index);
        startX = event.clientX;
        card.classList.add('lifted');
        card.setPointerCapture(event.pointerId);
        if (navigator.vibrate) navigator.vibrate(8);
        const suit = { S: '♠', H: '♥', D: '♦', C: '♣' }[card.dataset.card[0]] || '';
        ensureGhost().textContent = suit + card.dataset.card.slice(1);
        ensureGhost().classList.add('show');
        ensureGhost().style.left = event.clientX + 'px';
        ensureGhost().style.top = event.clientY - 58 + 'px';
      });

      card.addEventListener('pointermove', event => {
        if (dragIndex < 0) return;
        const dx = event.clientX - startX;
        card.classList.add('dragging');
        card.style.transform = `translateX(${dx}px) scale(1.06) rotate(${Math.max(-6, Math.min(6, dx / 12))}deg)`;
        if (ghost) {
          ghost.style.left = event.clientX + 'px';
          ghost.style.top = event.clientY - 58 + 'px';
        }
        placeCursor(slotFor(event.clientX));
      });

      card.addEventListener('pointerup', event => {
        if (dragIndex < 0) { cleanup(); return; }
        const from = dragIndex;
        const moved = Math.abs(event.clientX - startX) > 6;
        let to = slotFor(event.clientX);
        if (to > from) to -= 1;
        cleanup();
        if (moved && to !== from && syHand.length) {
          if (navigator.vibrate) navigator.vibrate(14);
          reorderHand(from, to);
        }
      });

      card.addEventListener('pointercancel', () => cleanup());
    });
  }


  // ---------------- 大话骰 ----------------
  let diceRevealed = false;
  let diceValuesKey = '';
  let diceTileKey = '';
  let dicePeek = false;
  let diceBidDraft = { mode: 'one', count: 3, face: 1 };
  let diceDraftKey = '';
  let diceTargetId = null;
  let diceOpenFace = 6;

  let diceHistoryLen = 0;
  let diceLastRerollSeen = 0;

  let audioCtx = null;
  let soundOn = storageGet('tc_sound') !== '0';

  function audio() {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return null;
    if (!audioCtx) audioCtx = new Ctor();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    return audioCtx;
  }

  function noiseHit(ctx, at, dur, gain, freq) {
    const frames = Math.floor(ctx.sampleRate * dur);
    const buffer = ctx.createBuffer(1, frames, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < frames; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / frames, 2.2);
    }
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = freq;
    filter.Q.value = 1.2;
    const g = ctx.createGain();
    g.gain.value = gain;
    src.connect(filter).connect(g).connect(ctx.destination);
    src.start(at);
    src.stop(at + dur);
  }

  function playShake() {
    if (!soundOn) return;
    const ctx = audio();
    if (!ctx) return;
    const t0 = ctx.currentTime;
    for (let i = 0; i < 7; i++) {
      noiseHit(ctx, t0 + i * 0.055 + Math.random() * 0.02, 0.05, 0.5, 2600 + Math.random() * 1400);
    }
  }

  function playDeal() {
    if (!soundOn) return;
    const ctx = audio();
    if (!ctx) return;
    const t0 = ctx.currentTime;
    for (let i = 0; i < 4; i++) {
      noiseHit(ctx, t0 + i * 0.07, 0.06, 0.35, 1600 + i * 220);
    }
  }

  function playOpen() {
    if (!soundOn) return;
    const ctx = audio();
    if (!ctx) return;
    const t0 = ctx.currentTime;
    noiseHit(ctx, t0, 0.09, 0.7, 1200);
    noiseHit(ctx, t0 + 0.08, 0.12, 0.5, 2400);
  }

  function validateBidClient(prev, next, minima) {
    const m = minima || { one: 3, pure: 4, fly: 5 };
    if (next.mode === 'one' && next.face !== 1) return { ok: false, msg: '叫 1 的时候点数必须是 1' };
    if (next.mode !== 'one' && next.face === 1) return { ok: false, msg: '要叫 1 请用「叫 1」' };
    if (!prev) {
      if (next.count < m[next.mode]) {
        return { ok: false, msg: `起步至少要 ${m[next.mode]} 个（${next.mode === 'one' ? '叫 1' : next.mode === 'pure' ? '斋' : '飞'}）` };
      }
      return { ok: true };
    }
    if (prev.mode === 'one') {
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
      if (next.count >= prev.count - 2 && next.count >= m.pure
          && (next.count > prev.count - 2 || next.face >= prev.face)) return { ok: true };
      return { ok: false, msg: `飞转斋最多退两个，至少 ${Math.max(m.pure, prev.count - 2)} 个` };
    }
    return { ok: false, msg: '这个叫法不合规则' };
  }

  function diceHtml(values) {
    return (values || []).map(v => {
      const pips = {
        1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8]
      }[v] || [];
      const red = v === 1 || v === 4;
      const cells = Array.from({ length: 9 }, (_, i) =>
        `<span class="pip${pips.includes(i) ? ' on' : ''}${red ? ' red' : ''}"></span>`).join('');
      return `<div class="die${red ? ' red' : ''}">${cells}</div>`;
    }).join('');
  }

  function renderDice(current) {
    const self = current.selfId ? current.players.find(p => p.id === current.selfId) : null;
    const isHost = !!current.isHost;
    const d = current.dice || { phase: 'idle' };

    $('dice-room-code').textContent = current.roomCode;
    $('dice-round').textContent = String(d.round || 1);
    $('btn-dice-qr').classList.toggle('hidden', !isHost);


    const phaseText = {
      idle: '等房主发骰子',
      playing: '大家线下叫点，谁想开就点下面的开/劈',
      opened: '已开盅'
    }[d.phase] || '';
    $('dice-phase').innerHTML = `${icon('i-dice', 'sm')}<span>${esc(phaseText)}</span>`;

    const selfBox = $('dice-self');
    if (self && Array.isArray(d.myDice)) {
      const show = dicePeek || diceRevealed;
      const valuesKey = d.myDice.join(',');
      const tileKey = valuesKey + '|' + (show ? '1' : '0') + '|' + (d.bid ? '1' : '0') +
        '|' + (d.myRerolls || 0) + '|' + (d.phase || '');
      if (tileKey !== diceTileKey) {
        const changed = diceValuesKey !== '' && diceValuesKey !== valuesKey;
        diceTileKey = tileKey;
        diceValuesKey = valuesKey;
        selfBox.innerHTML =
          `<div class="tile-top"><span class="tile-kicker">我的骰子</span>` +
            `<span class="badge">${show ? '点一下盖住' : '点一下查看'}</span></div>` +
          `<button type="button" class="tile-face dice-face" id="btn-dice-peek">` +
            (show ? `<span class="dice-row${changed ? ' shake' : ''}">${diceHtml(d.myDice)}</span>` : `<span class="tile-mask">${icon('i-eye', 'lg')}点一下查看</span>`) +
          `</button>` +
          `<div class="tile-foot dice-foot">` +
            `<span>${show ? '别让旁边的人看到' : '盖着更安全'}</span>` +
            (d.phase === 'playing' && (d.myRerolls || 0) > 0
              ? `<button type="button" class="reroll-btn" id="btn-dice-reroll">重摇（还剩 ${d.myRerolls} 次）</button>`
              : (d.phase === 'opened' ? '<span class="reroll-closed">已经开了，不能再摇</span>' : '')) +
          `</div>`;

        const rerollBtn = $('btn-dice-reroll');
        if (rerollBtn) {
          rerollBtn.addEventListener('click', () => {
            ensureConnected();
            send({ type: 'dice_reroll' });
            dicePeek = true;
            playShake();
          });
        }
        const peek = $('btn-dice-peek');
        if (peek) {
          peek.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            dicePeek = !dicePeek;
            // 只切换这一块，不重绘整页，避免记录/开盅区被重建
            peek.className = 'tile-face dice-face' + (dicePeek || diceRevealed ? '' : ' masked');
            peek.innerHTML = (dicePeek || diceRevealed)
              ? `<span class="dice-row">${diceHtml(d.myDice)}</span>`
              : `<span class="tile-mask">${icon('i-eye', 'lg')}点一下查看</span>`;
            const badge = selfBox.querySelector('.tile-top .badge');
            if (badge) badge.textContent = (dicePeek || diceRevealed) ? '点一下盖住' : '点一下查看';
            const foot = selfBox.querySelector('.tile-foot span');
            if (foot) foot.textContent = (dicePeek || diceRevealed) ? '别让旁边的人看到' : '盖着更安全';
            diceTileKey = '';
          });
        }
      }
    } else {
      selfBox.innerHTML = `<div class="tile-top"><span class="tile-kicker">我的骰子</span></div>` +
        `<div class="tile-face"><span class="tile-mask">等房主开局</span></div><div class="tile-foot"></div>`;
    }

    const bidBox = $('dice-bid');
    if (bidBox) {
      if (d.bid) {
        const bidder = current.players.find(p => p.id === d.bid.playerId);
        bidBox.classList.remove('hidden');
        bidBox.innerHTML = `<div class="card-title-row"><h2>当前叫点</h2>` +
          `<span class="pill">${esc(bidder ? bidder.name : '')}</span></div>` +
          `<div class="bid-big">${d.bid.count} 个 ${d.bid.face}</div>`;
      } else {
        bidBox.classList.add('hidden');
        bidBox.innerHTML = '';
      }
    }

    const revealBox = $('dice-reveal');
    if (revealBox) {
      if (d.phase === 'opened' && Array.isArray(d.allDice)) {
        if (!diceRevealed) playOpen();
        diceRevealed = true;
        const openerName = d.openerName || ((current.players.find(p => p.id === d.openerId) || {}).name || '');
        const targetName = ((current.players.find(p => p.id === d.targetId) || {}).name || '');
        const toMe = d.targetId && d.targetId === current.selfId;
        const byMe = d.openerId && d.openerId === current.selfId;
        const verb = d.openKind === 'pi' ? '劈' : '开';
        const headline = toMe
          ? `${esc(openerName)} ${verb}了你`
          : (byMe ? `你${verb}了 ${esc(targetName)}` : `${esc(openerName)} ${verb}了 ${esc(targetName)}`);
        revealBox.classList.remove('hidden');
        revealBox.innerHTML =
          `<div class="dice-verdict ${toMe ? 'lose' : 'win'}">${headline}</div>` +
          `<div class="verdict-sub">骰子都在下面，输赢你们自己看` +
            (d.openKind === 'pi' ? '<span class="pill">劈 · 翻倍</span>' : '') + `</div>` +
          (d.openFace
            ? `<div class="count-line">开的 ${d.openFace} 点：<b>斋 ${d.pureCount} 个</b> · <b>飞 ${d.flyCount} 个</b></div>`
            : '') +
          d.allDice.map(row =>
            `<div class="dice-row-line${row.playerId === d.targetId ? ' lose' : ''}">` +
              `<span class="who">${esc(row.name)}</span>` +
              `<span class="dice-mini">${diceHtml(row.dice)}</span>` +
            `</div>`
          ).join('');
      } else {
        revealBox.classList.add('hidden');
        revealBox.innerHTML = '';
      }
    }

    const actionBox = $('dice-actions');
    if (actionBox) {
      const others = current.players.filter(p => p.id !== current.selfId);
      if (d.phase === 'playing' && others.length) {
        if (!diceTargetId || !others.some(p => p.id === diceTargetId)) diceTargetId = others[0].id;
        const target = others.find(p => p.id === diceTargetId);
        actionBox.classList.remove('hidden');
        actionBox.innerHTML =
          `<div class="card-title-row"><h2>开 / 劈</h2><span class="pill">线下叫点</span></div>` +
          `<div class="open-people">` +
            others.map(p => `<button type="button" class="person-chip${p.id === diceTargetId ? ' on' : ''}" data-target="${esc(p.id)}">${esc(p.name)}</button>`).join('') +
          `</div>` +
          `<div class="note">开几点：</div>` +
          `<div class="open-faces">` +
            [1,2,3,4,5,6].map(f => `<button type="button" class="face-chip${f === diceOpenFace ? ' on' : ''}${f === 1 || f === 4 ? ' red' : ''}" data-face="${f}">${f}</button>`).join('') +
          `</div>` +
          `<div class="bid-buttons">` +
            `<button type="button" class="btn outline" data-act="open">开 ${esc(target ? target.name : '')}</button>` +
            `<button type="button" class="btn danger" data-act="pi">劈 ${esc(target ? target.name : '')}</button>` +
          `</div>`;
        actionBox.querySelectorAll('[data-face]').forEach(btn => {
          btn.addEventListener('click', () => {
            diceOpenFace = Number(btn.getAttribute('data-face'));
            renderDice(current);
          });
        });
        actionBox.querySelectorAll('[data-target]').forEach(btn => {
          btn.addEventListener('click', () => {
            diceTargetId = btn.getAttribute('data-target');
            renderDice(current);
          });
        });
        actionBox.querySelectorAll('[data-act]').forEach(btn => {
          btn.addEventListener('click', () => {
            const kind = btn.getAttribute('data-act');
            const who = target ? target.name : '';
            uiConfirm(kind === 'pi' ? `劈 ${who}？` : `开 ${who}？`,
              '会立刻结束这一局，亮出所有人的骰子，输赢你们自己看。',
              { okText: kind === 'pi' ? '劈' : '开', danger: true })
              .then(yes => {
                if (!yes) return;
                ensureConnected();
                send({ type: 'dice_open', kind, targetId: diceTargetId, face: diceOpenFace });
              });
          });
        });
      } else {
        actionBox.classList.add('hidden');
        actionBox.innerHTML = '';
      }
    }

    const hist = $('dice-history');
    if (Array.isArray(d.history) && d.history.length) {
      hist.classList.remove('hidden');
      hist.innerHTML = `<h2>叫点记录</h2>` + d.history.slice().reverse().map(h =>
        h.type === 'reroll'
          ? `<div class="log-row reroll"><span class="log-name">${esc(h.name)}</span>` +
            `<span class="log-card">重摇了一次 🎲</span></div>`
          : `<div class="log-row"><span class="log-name">${esc(h.name)}</span>` +
            `<span class="log-card">${h.count} 个 ${h.face} · ${h.mode === 'one' ? '1' : h.mode === 'pure' ? '斋' : '飞'}</span></div>`).join('');
    } else {
      hist.classList.add('hidden');
      hist.innerHTML = '';
    }

    const controls = [];
    if (isHost) {
      if (d.phase === 'playing' && current.phase !== 'finished') {
        controls.push(`<button type="button" class="btn outline" data-action="end">${icon('i-flag', 'sm')}提前结束本局</button>`);
      }
      if (d.phase === 'idle' || d.phase === 'opened' || d.phase === 'finished' || current.phase === 'finished') {
        controls.push(`<button class="btn primary" data-action="dice-new">${icon('i-refresh', 'sm')}${d.phase === 'bidding' ? '重开' : (d.phase === 'opened' || d.phase === 'finished' ? '下一局' : '发骰子')}</button>`);
      }
      controls.push(`<button class="btn outline" data-action="lobby">${icon('i-home', 'sm')}回大厅</button>`);
      if (d.phase === 'bidding') {
        controls.push(`<button class="btn outline" data-action="end">${icon('i-flag', 'sm')}结束本局</button>`);
      }
    }
    const ctrl = $('dice-controls');
    ctrl.innerHTML = controls.join('');
    ctrl.querySelectorAll('[data-action]').forEach(btn => {
      btn.addEventListener('click', () => {
        const action = btn.getAttribute('data-action');
        if (action === 'lobby') {
          ensureConnected();
          send({ type: 'return_lobby' });
        } else if (action === 'dice-new') {
          ensureConnected();
          send({ type: 'dice_start' });
          dicePeek = false;
          diceRevealed = false;
        } else if (action === 'end') {
          uiConfirm('结束这一局？', '会回到大厅。', { okText: '结束' })
            .then(ok => { if (ok) send({ type: 'finish_game' }); });
        }
      });
    });
  }

  function renderUndercover(current) {
    const self = current.selfId ? current.players.find(p => p.id === current.selfId) : null;
    const isHost = !!current.isHost;
    const uc = current.uc || { phase: 'deal', round: 1, votes: {} };

    $('uc-room-code').textContent = current.roomCode;
    $('uc-round').textContent = String(uc.round || 1);
    $('btn-uc-qr').classList.toggle('hidden', !isHost);

    let phaseText = {
      describe: '描述阶段：轮流用一句话形容你的词，别说得太直白',
      vote: '投票阶段：点一个你怀疑的人',
      result: '结果：看看票数落在谁头上',
      finished: '本局结束'
    }[uc.phase] || '';
    if (uc.phase === 'vote') {
      const alivePlayers = current.players.filter(p => p.alive !== false);
      const voted = alivePlayers.filter(p => p.hasVoted).length;
      phaseText = `投票阶段 · 已投 ${voted}/${alivePlayers.length}` +
        (voted < alivePlayers.length ? '，提醒还没投的人' : '，统计中…');
    }
    $('uc-phase').innerHTML = `${icon('i-mask', 'sm')}<span>${esc(phaseText)}</span>`;

    const roundKey = `${current.roomCode}:${uc.round || 1}`;
    if (roundKey !== ucRevealKey) {
      ucRevealKey = roundKey;
      ucReveal = false;
    }
    if (self && self.alive === false && self.ucWord) ucReveal = true;

    const selfBox = $('uc-self');
    selfBox.classList.add('word-tile');
    if (self && self.ucWord) {
      const roleTag = self.alive === false
        ? (self.ucUndercover ? '<span class="badge offline">你是卧底</span>' : '<span class="badge good">你是平民</span>')
        : '';
      const face = ucReveal
        ? `<span class="tile-word${ucFlip ? ' flip' : ''}">${esc(self.ucWord)}</span>`
        : `<span class="tile-mask">${icon('i-eye', 'lg')}轻点查看</span>`;
      selfBox.innerHTML =
        `<div class="tile-top"><span class="tile-kicker">你的词</span>${roleTag}</div>` +
        `<button class="tile-face${ucReveal ? '' : ' masked'}" id="btn-uc-reveal">${face}</button>` +
        `<div class="tile-foot">${ucReveal ? '再点一下盖上' : '盖着更安全，别人看不到'}</div>`;
      const toggle = $('btn-uc-reveal');
      if (toggle) {
        toggle.addEventListener('click', () => {
          ucReveal = !ucReveal;
          ucFlip = ucReveal;
          renderUndercover(current);
          ucFlip = false;
        });
      }
    } else if (isHost) {
      selfBox.innerHTML =
        `<div class="hero-label">你是指挥</div>` +
        `<div class="hero-word">裁判视角</div>` +
        `<div class="hero-meta"><span>两个词都能看到</span></div>`;
    } else {
      selfBox.innerHTML = `<div class="hero-label">你的词</div><div class="hero-hidden">${icon('i-lock', 'lg')}等待发词</div>`;
    }

    const speakerBox = $('uc-speaker');
    if (uc.phase === 'describe' && uc.speakerId) {
      const sp = current.players.find(p => p.id === uc.speakerId);
      const isSpeaker = self && self.id === uc.speakerId;
      speakerBox.classList.remove('hidden');
      speakerBox.innerHTML =
        `<div class="card-title-row"><h2>${isSpeaker ? '轮到你描述' : `轮到 ${esc(sp ? sp.name : '')}`}</h2>` +
        `<span class="pill">${esc(uc.aliveCount || 0)} 人存活</span></div>` +
        `<div class="note">说完点下面的按钮交给下一位。</div>` +
        `<div class="row" style="margin-top:10px">` +
        `<button class="btn primary" id="btn-uc-next">${icon('i-next', 'sm')}下一位</button></div>`;
      const nextBtn = $('btn-uc-next');
      if (nextBtn) {
        const allowed = isHost || isSpeaker;
        nextBtn.disabled = !allowed;
        nextBtn.addEventListener('click', () => {
          ensureConnected();
          send({ type: 'uc_next' });
        });
      }
    } else {
      speakerBox.classList.add('hidden');
      speakerBox.innerHTML = '';
    }

    const voteCounts = {};
    if (uc.phase === 'vote' && uc.votes) {
      Object.values(uc.votes).forEach(t => { voteCounts[t] = (voteCounts[t] || 0) + 1; });
    }

    const grid = $('uc-grid');
    const canVote = uc.phase === 'vote' && self && self.alive !== false;
    grid.innerHTML = current.players.map((p, i) => {
      const dead = p.alive === false;
      const isSpeaker = uc.speakerId === p.id;
      const classes = ['uc-card'];
      if (dead) classes.push('dead');
      if (isSpeaker) classes.push('speaker');
      if (canVote) classes.push('uc-vote-card');
      if (self && p.votedFor && p.votedFor === self.id) classes.push('voted');

      const states = [];
      if (p.id === (self && self.id)) states.push('<span class="badge">你</span>');
      if (p.isHostPlayer) states.push(`<span class="badge host">${icon('i-crown')}房主</span>`);
      if (isSpeaker) states.push('<span class="badge good">正在描述</span>');
      if (dead && !p.waiting) states.push('<span class="badge offline">已出局</span>');
      if (p.waiting) states.push('<span class="badge">旁观·下局参与</span>');
      if (dead && p.ucUndercover !== null && p.ucUndercover !== undefined) {
        states.push(p.ucUndercover ? '<span class="badge offline">卧底</span>' : '<span class="badge good">平民</span>');
      }
      if (!dead && uc.phase === 'vote') {
        if (p.hasVoted) states.push('<span class="badge good">已投票</span>');
        else states.push('<span class="badge">还没投</span>');
        if (voteCounts[p.id]) states.push(`<span class="badge host">${voteCounts[p.id]} 票</span>`);
      }
      if (dead && p.ucWord) states.push(`<span class="badge">${esc(p.ucWord)}</span>`);

      return `<button class="${classes.join(' ')}" data-vote="${esc(p.id)}" style="--stripe:${safeColor(p.color)};--i:${i}"` +
        (canVote && !dead && (!self || p.id !== self.id) ? '' : ' disabled') + `>` +
        `<span class="who">${esc(p.name)}</span>` +
        `<span class="state">${states.join('')}</span>` +
        `</button>`;
    }).join('');

    if (canVote) {
      grid.querySelectorAll('[data-vote]').forEach(btn => {
        btn.addEventListener('click', () => {
          if (btn.disabled) return;
          const id = btn.getAttribute('data-vote');
          ensureConnected();
          send({ type: 'uc_vote', targetId: id });
        });
      });
    }

    const resultBox = $('uc-result');
    const lines = [];
    if (uc.phase === 'result' && uc.lastEliminated) {
      const le = uc.lastEliminated;
      if (le.tie) {
        lines.push(`<h2>平票</h2><div class="note">${esc((le.names || []).join('、'))} 票数相同，本轮没人出局。</div>`);
      } else {
        lines.push(`<h2>${esc(le.name)} 出局</h2>` +
          `<div class="note">身份：${le.wasUndercover ? '卧底' : '平民'}</div>`);
      }
    }
    if (uc.winner) {
      lines.push(`<h2>${esc(uc.winner)}胜利</h2>` +
        `<div class="note">平民词：${esc((uc.pairHint && uc.pairHint.civilian) || '—')} · 卧底词：${esc((uc.pairHint && uc.pairHint.undercover) || '—')}</div>`);
    }
    if (lines.length) {
      resultBox.classList.remove('hidden');
      resultBox.innerHTML = lines.join('<div style="height:8px"></div>');
    } else {
      resultBox.classList.add('hidden');
      resultBox.innerHTML = '';
    }

    const finalBox = $('uc-final');
    if (finalBox) {
      if (current.phase === 'finished' && uc.winner) {
        const ucs = current.players.filter(p => p.ucUndercover === true);
        finalBox.classList.remove('hidden');
        finalBox.innerHTML =
          `<div class="final-kicker">本局结束</div>` +
          `<div class="final-title">${esc(uc.winner)}胜利</div>` +
          `<div class="final-words">` +
            `<span class="chip">平民词 · ${esc((uc.pairHint && uc.pairHint.civilian) || '—')}</span>` +
            `<span class="chip undercover">卧底词 · ${esc((uc.pairHint && uc.pairHint.undercover) || '—')}</span>` +
          `</div>` +
          `<div class="final-list">` +
            current.players.map(p => {
              const role = p.ucUndercover === true ? '卧底' : (p.ucUndercover === false ? '平民' : '—');
              return `<div class="final-row"><span>${esc(p.name)}</span><span>${role}${p.alive === false ? ' · 已出局' : ''}</span></div>`;
            }).join('') +
          `</div>` +
          (ucs.length ? `<div class="note">卧底：${ucs.map(p => esc(p.name)).join('、')}</div>` : '');
      } else {
        finalBox.classList.add('hidden');
        finalBox.innerHTML = '';
      }
    }

    const controls = [];
    if (isHost) {
      if (uc.phase === 'vote') {
        controls.push(`<button class="btn primary" data-action="uc_tally">${icon('i-check', 'sm')}直接计票</button>`);
      }
      if (current.phase === 'finished') {
        controls.push(`<button class="btn primary" data-action="again">${icon('i-refresh', 'sm')}再来一局</button>`);
        controls.push(`<button class="btn outline" data-action="lobby">${icon('i-home', 'sm')}回大厅</button>`);
      } else {
        if (uc.phase === 'result') {
          controls.push(`<button class="btn primary" data-action="uc_next_round">${icon('i-arrow-right', 'sm')}${uc.winner ? '回大厅' : '继续下一轮'}</button>`);
        }
        controls.push(`<button class="btn outline" data-action="end_round">${icon('i-flag', 'sm')}结束本局</button>`);
      }
    }
    const ctrlBox = $('uc-controls');
    ctrlBox.innerHTML = controls.join('');
    ctrlBox.querySelectorAll('[data-action]').forEach(btn => {
      btn.addEventListener('click', () => {
        ensureConnected();
        const action = btn.getAttribute('data-action');
        if (action === 'lobby') send({ type: 'return_lobby' });
        else if (action === 'again') send({ type: 'start_game' });
        else if (action === 'uc_tally') send({ type: 'uc_tally' });
        else if (action === 'uc_next_round') send({ type: 'uc_next_round' });
        else if (action === 'end_round') {
          uiConfirm('结束这一局？', '会公布本局结果，然后可以再来一局或回大厅。', { okText: '结束' })
            .then(ok => { if (ok) send({ type: 'finish_game' }); });
        }
      });
    });
  }

  function renderGame(current) {
    const key = `${current.round}:${current.phase}`;
    if (key !== revealRoundKey) {
      revealRoundKey = key;
      cardReveal = new Map();
    }
    const self = current.selfId ? current.players.find(p => p.id === current.selfId) : null;
    const active = current.activePlayerId ? current.players.find(p => p.id === current.activePlayerId) : null;
    const isHost = !!current.isHost;

    $('game-room-code').textContent = current.roomCode;
    $('game-round-label').textContent = current.phase === 'finished'
      ? '游戏结束'
      : `第 ${current.round} / ${current.totalRounds} 轮`;

    $('btn-game-qr').classList.toggle('hidden', !isHost);
    $('btn-game-wake').classList.toggle('hidden', !isHost);

    $('host-offline-banner').classList.toggle('hidden', !!current.hostConnected);

    const status = [];
    if (current.phase === 'playing') {
      status.push(`轮到 ${active ? active.name : '…'}`);
      if (self && current.activePlayerId === self.id) status.push('你');
    } else if (current.phase === 'roundEnd') {
      status.push(current.round >= current.totalRounds ? '最后一轮结束' : '本轮结束');
    } else if (current.phase === 'finished') {
      status.push('最终排名已出');
    }
    const shownTheme = current.roundTheme
      || (current.settings.theme && current.settings.theme !== 'random'
        && current.settings.theme !== 'random-category' ? current.settings.theme : null);
    if (shownTheme) {
      const suffix = current.settings.theme === 'random-category' ? '（随机）' : '';
      status.push(`主题：${shownTheme}${suffix}`);
    }
    if (current.phase === 'playing') {
      status.push(current.isHostOnly
        ? '裁判视角：默认显示全部词，可点卡片收起'
        : '别人的词默认盖住，点卡片查看');
    }
    $('game-status').textContent = status.join(' · ');

    renderOwnCard(current, self);
    renderWaitingBanner(current, self);
    renderOthersGrid(current, self);
    renderRoundSummary(current);
    renderTurnPanel(current, self, active);
    renderHostControls(current);
    renderFinalRanking(current);
  }

  function renderOwnCard(current, self) {
    const el = $('own-card');

    if (!self) {
      if (current.isHost) {
        el.className = 'own-card';
        el.innerHTML = `<div class="own-label">你是指挥</div>` +
          `<div class="own-word">裁判视角</div>` +
          `<div class="own-meta">只主持、不猜词，所有词你都能看到。</div>`;
      } else {
        el.className = 'own-card';
        el.innerHTML = `<div class="own-hidden">${icon('i-lock', 'lg')}等待房间信息…</div>`;
      }
      return;
    }

    if (current.phase === 'finished') {
      const rank = current.finalRanking ? current.finalRanking.find(r => r.id === self.id) : null;
      el.className = 'own-card';
      el.innerHTML = `<div class="own-label">游戏结束</div>` +
        `<div class="own-word">${esc(self.name)} · ${esc(self.score)} 分</div>` +
        `<div class="own-meta">${rank ? `第 ${esc(rank.rank)} 名` : ''}${self.isHostPlayer ? ' · 房主' : ''}</div>`;
      return;
    }

    if (current.phase === 'roundEnd' && !self.word) {
      el.className = 'own-card';
      el.innerHTML = `<div class="own-label">下一轮</div>` +
        `<div class="own-hidden">${icon('i-hourglass', 'lg')}等待加入</div>` +
        `<div class="own-meta">你将在下一轮开始参与。</div>`;
      return;
    }

    if (self.waiting) {
      el.className = 'own-card';
      el.innerHTML = `<div class="own-label">你头上的词</div>` +
        `<div class="own-hidden">${icon('i-hourglass', 'lg')}等待下一轮</div>` +
        `<div class="own-meta">房主开始下一轮后你就能参与。</div>`;
      return;
    }

    if (self.word) {
      const meta = [];
      if (self.category) meta.push(`<span class="category-chip">${esc(self.category)}</span>`);
      meta.push(`<span>得分 ${esc(self.score)}</span>`);
      if (self.guessed) meta.push(`<span class="badge good">${icon('i-check')}已猜对</span>`);
      el.className = 'own-card';
      el.innerHTML = `<div class="own-label">${self.guessed ? '你头上的词 · 已猜对' : '你头上的词 · 已揭晓'}</div>` +
        `<div class="own-word revealed">${esc(self.word)}</div>` +
        `<div class="own-meta">${meta.join('')}</div>`;
      return;
    }

    const meta = [];
    if (self.category) meta.push(`<span class="category-chip">${esc(self.category)}</span>`);
    if (self.wrongGuesses > 0) meta.push(`<span>已猜错 ${esc(self.wrongGuesses)} / ${esc(current.wrongLimit)}</span>`);
    meta.push(`<span>得分 ${esc(self.score)}</span>`);
    el.className = 'own-card';
    el.innerHTML = `<div class="own-label">你头上的词</div>` +
      `<div class="own-hidden">${icon('i-lock', 'lg')}已隐藏</div>` +
      `<div class="own-meta">${meta.join('')}</div>`;
  }

  function renderWaitingBanner(current, self) {
    const el = $('waiting-banner');
    if (!self || !self.waiting || current.phase === 'finished') {
      el.classList.add('hidden');
      el.textContent = '';
      return;
    }
    el.classList.remove('hidden');
    el.textContent = current.phase === 'playing'
      ? '你已加入，当前轮先等待；房主开始下一轮后你就能参与。'
      : '你已加入，下一轮开始参与。';
  }

  function renderOthersGrid(current, self) {
    const grid = $('others-grid');

    if (current.phase !== 'playing' || (self && self.waiting)) {
      grid.classList.add('hidden');
      grid.innerHTML = '';
      return;
    }

    const players = current.players.filter(p => !self || p.id !== self.id);
    if (!players.length) {
      grid.classList.add('hidden');
      grid.innerHTML = '';
      return;
    }

    grid.classList.remove('hidden');
    $('mask-controls').classList.remove('hidden');

    const defaultReveal = !!current.isHostOnly;
    let anyHidden = false;

    grid.innerHTML = players.map((p, i) => {
      const classes = ['word-card'];
      if (p.id === current.activePlayerId) classes.push('active');
      if (p.guessed) classes.push('guessed');

      const revealed = cardReveal.has(p.id) ? cardReveal.get(p.id) : defaultReveal;
      if (!revealed) {
        classes.push('masked');
        anyHidden = true;
      }

      let wordHtml = '';
      if (p.waiting) {
        wordHtml = '<div class="word-text dim">等待下一轮</div>';
      } else if (!p.word) {
        wordHtml = '<div class="word-text dim">—</div>';
      } else if (revealed) {
        wordHtml = `<div class="word-text">${esc(p.word)}</div>`;
      } else {
        wordHtml = `<div class="word-text mask-hint">${icon('i-eye')}轻点查看</div>`;
      }

      const footer = [];
      if (p.id === current.activePlayerId) footer.push('<span class="badge host">本轮</span>');
      if (p.guessed) footer.push(`<span class="badge good">${icon('i-check')}已猜出</span>`);
      if (p.wrongGuesses > 0 && !p.guessed) footer.push(`<span class="badge">猜错 ${esc(p.wrongGuesses)}</span>`);
      if (p.waiting) footer.push(`<span class="badge">${icon('i-hourglass')}下一轮</span>`);
      if (!p.connected) footer.push(`<span class="badge offline">${icon('i-wifi-off')}离线</span>`);
      if (p.isHostPlayer) footer.push(`<span class="badge host">${icon('i-crown')}房主</span>`);
      if (current.isHost && !p.isHostPlayer) footer.push(`<button class="btn tiny danger kick-inline" data-kick="${esc(p.id)}">移除</button>`);
      if (p.word && !p.waiting) footer.push(`<button class="btn tiny ghost stage-inline" data-stage="${esc(p.id)}">举牌</button>`);

      const canToggle = !!p.word && !p.waiting;
      return `<div class="${classes.join(' ')}" style="--stripe:${safeColor(p.color)};--i:${i}"${canToggle ? ` data-reveal="${esc(p.id)}" role="button" tabindex="0"` : ''}>` +
        `<div class="word-name"><span>${esc(p.name)}</span></div>` +
        wordHtml +
        (p.category ? `<div class="own-meta"><span class="category-chip">${esc(p.category)}</span></div>` : '') +
        `<div class="word-footer">${footer.join('')}</div>` +
        `</div>`;
    }).join('');

    $('btn-reveal-all').textContent = anyHidden ? '全部显示' : '全部隐藏';
    $('btn-reveal-all').dataset.mode = anyHidden ? 'show' : 'hide';
  }

  function toggleCard(playerId) {
    const def = state && state.isHostOnly;
    const now = cardReveal.has(playerId) ? cardReveal.get(playerId) : !!def;
    cardReveal.set(playerId, !now);
    if (state) renderGame(state);
  }

  function toggleAllCards() {
    if (!state) return;
    const btn = $('btn-reveal-all');
    const shouldShow = btn.dataset.mode === 'show';
    cardReveal = new Map();
    for (const p of state.players) {
      if (p.id === state.selfId) continue;
      cardReveal.set(p.id, shouldShow);
    }
    renderGame(state);
  }

  function renderRoundSummary(current) {
    const el = $('round-summary');
    if ((current.phase !== 'roundEnd' && current.phase !== 'finished') || !Array.isArray(current.lastRoundResults)) {
      el.classList.add('hidden');
      el.innerHTML = '';
      return;
    }

    const title = current.phase === 'finished' ? '最后一轮答案' : `第 ${current.round} 轮答案`;
    const rows = current.lastRoundResults.map(r => {
      let result = '<span class="summary-result summary-miss">没猜出</span>';
      if (r.guessed) {
        result = '<span class="summary-result summary-correct">猜对 +1</span>';
      } else if (r.wrongGuesses >= current.wrongLimit) {
        result = `<span class="summary-result summary-miss">猜错 ${esc(r.wrongGuesses)} 次</span>`;
      }
      return `<div class="summary-row">` +
        `<span class="summary-name">${esc(r.name)}</span>` +
        `<span class="summary-word">${esc(r.word || '—')}</span>` +
        result +
        `</div>`;
    }).join('');

    el.classList.remove('hidden');
    el.innerHTML = `<h2>${esc(title)}</h2><div class="summary-list">${rows}</div>`;
  }

  function renderTurnPanel(current, self, active) {
    const panel = $('turn-panel');

    if (current.phase !== 'playing') {
      panel.classList.add('hidden');
      return;
    }

    if (self && self.waiting) {
      panel.classList.add('hidden');
      return;
    }

    panel.classList.remove('hidden');

    const title = $('turn-title');
    const hint = $('turn-hint');
    const inputRow = $('turn-input-row');
    const actions = $('turn-actions');
    const input = $('guess-input');
    const guessBtn = $('btn-guess');
    const skipBtn = $('btn-skip');

    const isSelfTurn = !!self && current.activePlayerId === self.id;

    const noTimer = current.settings && current.settings.secondsPerTurn === 'none';

    if (isSelfTurn) {
      title.textContent = '轮到你了';
      hint.textContent = noTimer
        ? '不限时。问大家是/否问题，猜对了就自动换人；问答完也可以自己点“下一位”。'
        : '问大家是/否问题，然后输入答案。最多猜错 3 次。';
      skipBtn.textContent = noTimer ? '下一位' : '跳过本轮';
      inputRow.classList.remove('hidden');
      actions.classList.remove('hidden');
      input.disabled = false;
      guessBtn.disabled = false;
      skipBtn.disabled = false;

      const turnKey = `${current.round}:${current.turnStartedAt}`;
      if (currentTurnKey !== turnKey) {
        currentTurnKey = turnKey;
        input.value = '';
      }
    } else {
      title.textContent = active ? `轮到 ${active.name}` : '等待下一位玩家';
      hint.textContent = '看你自己屏幕上的词，回答他/她的问题。';
      inputRow.classList.add('hidden');
      actions.classList.add('hidden');
      input.disabled = true;
      guessBtn.disabled = true;
      skipBtn.disabled = true;
    }
  }

  function renderHostControls(current) {
    const el = $('host-controls');
    if (!current.isHost) {
      el.classList.add('hidden');
      el.innerHTML = '';
      return;
    }

    const buttons = [];
    if (current.phase === 'playing') {
      buttons.push(`<button class="btn outline" data-action="skip">${icon('i-next', 'sm')}跳过当前玩家</button>`);
      buttons.push(`<button class="btn outline" data-action="end_round">${icon('i-flag', 'sm')}提前结束本轮</button>`);
    } else if (current.phase === 'roundEnd') {
      if (current.round < current.totalRounds) {
        buttons.push(`<button class="btn primary" data-action="next_round">${icon('i-arrow-right', 'sm')}下一轮</button>`);
        buttons.push(`<button class="btn outline" data-action="finish_game">${icon('i-flag', 'sm')}结束游戏</button>`);
      } else {
        buttons.push(`<button class="btn primary" data-action="next_round">${icon('i-trophy', 'sm')}查看排名</button>`);
      }
    } else if (current.phase === 'finished') {
      buttons.push(`<button class="btn primary" data-action="start_game">${icon('i-refresh', 'sm')}再来一局</button>`);
      buttons.push(`<button class="btn outline" data-action="return_lobby">${icon('i-home', 'sm')}返回大厅</button>`);
    }

    if (!buttons.length) {
      el.classList.add('hidden');
      el.innerHTML = '';
      return;
    }
    el.classList.remove('hidden');
    el.innerHTML = buttons.join('');
  }

  function formatGuessTime(ms) {
    if (!ms) return '—';
    const sec = Math.round(Number(ms) / 1000);
    if (sec < 60) return `${sec}秒`;
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}分${s}秒`;
  }

  function renderFinalRanking(current) {
    const el = $('final-ranking');
    if (current.phase !== 'finished' || !Array.isArray(current.finalRanking)) {
      el.classList.add('hidden');
      el.innerHTML = '';
      return;
    }

    const rows = current.finalRanking.map(r => {
      const rankMark = r.rank === 1 ? icon('i-trophy') : esc(r.rank);
      return `<div class="rank-row ${r.rank === 1 ? 'top' : ''}">` +
        `<span class="rank-num">${rankMark}</span>` +
        `<span class="rank-name">${esc(r.name)}</span>` +
        `<span class="rank-score">${esc(r.score)} 分</span>` +
        `<span class="rank-time">${esc(formatGuessTime(r.totalGuessMs))}</span>` +
        `</div>`;
    }).join('');

    el.classList.remove('hidden');
    el.innerHTML = `<h2>最终排名</h2>${rows}`;
  }

  function updateTimer() {
    const el = $('timer');
    if (!el) return;
    if (!state || state.phase !== 'playing' || !state.turnEndsAt) {
      const isLoose = state && state.phase === 'playing' && state.settings
        && state.settings.secondsPerTurn === 'none';
      el.textContent = isLoose ? '不限时' : '--';
      el.classList.remove('low');
      el.classList.toggle('loose', !!isLoose);
      return;
    }
    el.classList.remove('loose');
    const now = Date.now() + serverOffset;
    const ms = Math.max(0, state.turnEndsAt - now);
    const sec = Math.ceil(ms / 1000);
    el.textContent = `${sec}s`;
    el.classList.toggle('low', sec <= 10);
    el.classList.remove('loose');
  }

  function submitGuess() {
    if (!state || state.phase !== 'playing') return;
    const input = $('guess-input');
    const guess = input.value.trim();
    if (!guess) {
      showToast('先输入你猜的词');
      input.focus();
      return;
    }
    send({ type: 'submit_guess', guess });
    input.value = '';
  }

  async function toggleWakeLock() {
    if (!('wakeLock' in navigator)) {
      showToast('这个浏览器不支持保持常亮');
      return;
    }
    if (wakeLock) {
      try { await wakeLock.release(); } catch (err) { /* ignore */ }
      wakeLock = null;
      updateWakeButtons();
      return;
    }
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => {
        wakeLock = null;
        updateWakeButtons();
      });
      updateWakeButtons();
      showToast('已开启屏幕常亮');
    } catch (err) {
      showToast('无法开启常亮，请手动保持屏幕亮着');
    }
  }

  function updateWakeButtons() {
    const active = !!wakeLock;
    $('btn-lobby-wake').textContent = active ? '常亮已开' : '保持常亮';
    $('btn-game-wake').textContent = active ? '常亮已开' : '保持常亮';
  }

  let dialogResolve = null;

  function closeDialog(result) {
    const box = $('dialog');
    if (!box || box.classList.contains('hidden')) return;
    box.classList.add('hidden');
    const resolve = dialogResolve;
    dialogResolve = null;
    if (resolve) resolve(result);
  }

  function openDialog(opts) {
    const box = $('dialog');
    if (!box) return Promise.resolve(false);
    if (dialogResolve) closeDialog(null);

    $('dialog-title').textContent = opts.title || '提示';
    $('dialog-text').innerHTML = opts.text ? String(opts.text) : '';

    const input = $('dialog-input');
    if (opts.input) {
      input.classList.remove('hidden');
      input.value = opts.value || '';
      input.placeholder = opts.placeholder || '';
      setTimeout(() => { try { input.focus(); } catch (err) {} }, 120);
    } else {
      input.classList.add('hidden');
    }

    const actions = $('dialog-actions');
    const buttons = [];
    if (opts.cancel !== false) {
      buttons.push(`<button class="btn ghost" data-dialog="cancel">${esc(opts.cancelText || '取消')}</button>`);
    }
    buttons.push(`<button class="btn ${opts.danger ? 'danger' : 'primary'}" data-dialog="ok">${esc(opts.okText || '确定')}</button>`);
    actions.innerHTML = buttons.join('');

    box.classList.remove('hidden');

    return new Promise(resolve => {
      dialogResolve = resolve;
      actions.querySelectorAll('[data-dialog]').forEach(btn => {
        btn.addEventListener('click', () => {
          const ok = btn.getAttribute('data-dialog') === 'ok';
          const value = ok && opts.input ? input.value.trim() : null;
          closeDialog(ok ? (opts.input ? (value || null) : true) : (opts.input ? null : false));
        });
      });
      input.onkeydown = event => {
        if (event.key === 'Enter') {
          const value = input.value.trim();
          closeDialog(value || null);
        }
      };
      box.querySelector('.dialog-backdrop').onclick = () => closeDialog(opts.input ? null : false);
    });
  }

  function uiChoose(title, options) {
    const box = $('dialog');
    if (!box) return Promise.resolve(null);
    if (dialogResolve) closeDialog(null);
    $('dialog-title').textContent = title || '选择';
    $('dialog-input').classList.add('hidden');
    $('dialog-text').innerHTML = '<div class="choose-list">' +
      options.map(o =>
        `<button type="button" class="choose-item${o.selected ? ' on' : ''}" data-value="${esc(String(o.value))}">` +
          `<span>${esc(o.label)}</span>` +
          (o.selected ? '<svg class="ic sm" aria-hidden="true"><use href="#i-check" /></svg>' : '') +
        `</button>`
      ).join('') + '</div>';
    const actions = $('dialog-actions');
    actions.innerHTML = `<button class="btn ghost" data-dialog="cancel">关闭</button>`;
    box.classList.remove('hidden');
    return new Promise(resolve => {
      dialogResolve = resolve;
      $('dialog-text').querySelectorAll('[data-value]').forEach(btn => {
        btn.addEventListener('click', () => closeDialog(btn.getAttribute('data-value')));
      });
      actions.querySelector('[data-dialog="cancel"]').addEventListener('click', () => closeDialog(null));
    });
  }

  function uiConfirm(title, text, opts) {
    const o = opts || {};
    return openDialog({
      title,
      text,
      okText: o.okText || '确定',
      cancelText: o.cancelText || '取消',
      danger: !!o.danger
    }).then(v => v === true);
  }

  function uiPrompt(title, value, text) {
    return openDialog({
      title,
      text: text || '',
      input: true,
      value: value || '',
      placeholder: '输入名字',
      okText: '保存'
    }).then(v => (typeof v === 'string' ? v : null));
  }

  function openStage(kicker, word) {
    const stage = $('card-stage');
    if (!stage) return;
    $('stage-kicker').textContent = kicker || '';
    const wordEl = $('stage-word');
    wordEl.style.fontSize = '';
    wordEl.textContent = word || '';
    const len = Array.from(String(word || '')).length;
    if (len > 6) {
      const base = parseFloat(getComputedStyle(wordEl).fontSize) || 60;
      wordEl.style.fontSize = Math.max(28, base * Math.max(0.42, 6 / len)) + 'px';
    }
    stage.classList.remove('hidden');
    stage.dataset.open = '1';
    const el = document.documentElement;
    const lock = () => {
      if (screen.orientation && screen.orientation.lock) {
        screen.orientation.lock('landscape').catch(() => {});
      }
    };
    if (el.requestFullscreen) {
      el.requestFullscreen().then(lock).catch(() => {});
    } else {
      lock();
    }
    const hint = $('stage-hint');
    if (hint) {
      hint.textContent = '横过来看更清楚 · 点任意位置关闭';
    }
  }

  function closeStage() {
    const stage = $('card-stage');
    if (!stage) return;
    stage.classList.add('hidden');
    stage.dataset.open = '';
    try {
      if (screen.orientation && screen.orientation.unlock) screen.orientation.unlock();
    } catch (err) { /* 忽略 */ }
    if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
  }

  function bindHold(btn, onDone) {
    let timer = null;
    let fired = false;
    const clear = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      btn.classList.remove('holding');
    };
    const start = event => {
      if (event.button && event.button !== 0) return;
      if (btn.disabled) return;
      fired = false;
      btn.classList.add('holding');
      timer = setTimeout(() => {
        fired = true;
        btn.classList.remove('holding');
        timer = null;
        if (navigator.vibrate) navigator.vibrate(35);
        onDone();
      }, 1000);
    };
    const end = () => clear();
    btn.addEventListener('pointerdown', start);
    btn.addEventListener('pointerup', end);
    btn.addEventListener('pointerleave', end);
    btn.addEventListener('pointercancel', end);
    btn.addEventListener('click', event => {
      if (!fired) {
        event.preventDefault();
        event.stopPropagation();
        showToast('按住 1 秒才生效，防止手滑', 'warn');
      } else {
        fired = false;
      }
    });
  }

  function openRules(gameId) {
    const game = gameId || (state && state.game) || 'headword';
    const rules = RULES[game] || RULES.headword;
    $('rules-kicker').textContent = '怎么玩';
    $('rules-heading').textContent = rules.title;
    $('rules-list').innerHTML = rules.items.map(t => `<li>${esc(t)}</li>`).join('');
    $('rules-modal').classList.remove('hidden');
  }

  function closeRules() {
    $('rules-modal').classList.add('hidden');
  }

  function openQrModal() {
    if (!state) return;
    $('qr-modal').classList.remove('hidden');
    if (state.isHost) renderHostQr(state);
    else updateQrElements(state);
  }

  function closeQrModal() {
    $('qr-modal').classList.add('hidden');
  }

  function createRoom() {
    ensureConnected();
    const joinAsPlayer = $('create-join-as-player').checked;
    const nickname = $('create-name').value.trim();
    if (joinAsPlayer && !nickname) {
      showToast('请输入房主昵称');
      $('create-name').focus();
      return;
    }
    lastAction = 'create';
    send({
      type: 'create_room',
      nickname,
      joinAsPlayer
    });
  }

  function joinRoom() {
    ensureConnected();
    const roomCode = $('join-room').value.trim().toUpperCase();
    const nickname = $('join-name').value.trim();
    if (!roomCode) {
      showToast('请输入房间码', 'warn');
      $('join-room').focus();
      return;
    }
    if (!nickname) {
      showToast('请输入昵称', 'warn');
      $('join-name').focus();
      return;
    }
    lastAction = 'join';
    send({
      type: 'join_room',
      roomCode,
      nickname
    });
  }

  function bindEvents() {
    $('btn-show-create').addEventListener('click', showCreateForm);
    on('btn-goto-join', 'click', showCreateForm);
    on('btn-rules', 'click', () => openRules(state && state.game));
    on('btn-game-rules', 'click', () => openRules('headword'));
    on('btn-taboo-rules', 'click', () => openRules('taboo'));
    on('btn-uc-rules', 'click', () => openRules('undercover'));
    on('btn-sy-rules', 'click', () => openRules('shuiyu'));
    on('btn-dice-rules', 'click', () => openRules('dice'));
    on('btn-zjh-rules', 'click', () => openRules('zjh'));
    on('btn-dice-sound', 'click', () => {
      soundOn = !soundOn;
      storageSet('tc_sound', soundOn ? '1' : '0');
      const btn = $('btn-dice-sound');
      if (btn) btn.textContent = soundOn ? '🔊' : '🔇';
      if (soundOn) playShake();
    });
    on('btn-sy-qr', 'click', openQrModal);
    on('btn-dice-qr', 'click', openQrModal);
    on('btn-zjh-qr', 'click', openQrModal);
    on('btn-rules-close', 'click', closeRules);
    on('btn-room-refresh', 'click', loadRoomList);
    on('btn-join-dice', 'click', () => {
      const input = $('join-name');
      if (input) {
        input.value = randomNickname();
        input.focus();
      }
    });
    on('btn-create-dice', 'click', () => {
      const input = $('create-name');
      if (input) {
        input.value = randomNickname();
        input.focus();
      }
    });
    on('btn-manual-join', 'click', () => showJoinForm(''));
    on('btn-join-create', 'click', showCreateForm);
    on('btn-create-dice', 'click', () => {
      const input = $('create-name');
      if (input) {
        input.value = randomNickname();
        input.focus();
      }
    });
    on('card-stage', 'click', closeStage);
    on('rules-modal', 'click', event => {
      if (event.target && event.target.classList.contains('modal-backdrop')) closeRules();
    });
    $('btn-cancel-create').addEventListener('click', showLandingHome);
    $('btn-cancel-join').addEventListener('click', showLandingHome);
    $('btn-resume-host').addEventListener('click', () => {
      const code = storageGet('tc_host_last');
      if (code) location.href = `/?room=${encodeURIComponent(code)}`;
    });

    $('btn-create').addEventListener('click', createRoom);
    $('btn-join').addEventListener('click', joinRoom);
    $('create-join-as-player').addEventListener('change', () => {
      $('create-name').disabled = !$('create-join-as-player').checked;
    });

    $('create-name').addEventListener('keydown', event => {
      if (event.key === 'Enter') createRoom();
    });
    $('join-name').addEventListener('keydown', event => {
      if (event.key === 'Enter') joinRoom();
    });
    $('join-room').addEventListener('keydown', event => {
      if (event.key === 'Enter') joinRoom();
    });

    $('btn-start-game').addEventListener('click', () => {
      ensureConnected();
      send({ type: 'start_game' });
    });

    // 设置项在每个状态渲染时动态生成，点击即生效

    $('lobby-tabbar').addEventListener('click', event => {
      const btn = event.target.closest('.tab');
      if (!btn) return;
      lobbyTab = btn.getAttribute('data-tab') || 'invite';
      if (state) renderLobby(state);
    });

    $('lobby-players').addEventListener('click', event => {
      const rn = event.target.closest('button[data-rename]');
      if (rn && state && state.isHost) {
        const id = rn.getAttribute('data-rename');
        const p = state.players.find(x => x.id === id);
        uiPrompt('给玩家改名', p ? p.name : '', '1–12 个字，别人能看到。').then(name => {
          if (name && name.trim()) {
            ensureConnected();
            send({ type: 'rename_player', playerId: id, name: name.trim() });
          }
        });
        return;
      }
      const btn = event.target.closest('button[data-kick]');
      if (!btn || !state || !state.isHost) return;
      const id = btn.getAttribute('data-kick');
      uiConfirm('移除这名玩家？', '移除后他可以重新扫码进来。', { okText: '移除', danger: true })
        .then(ok => { if (ok) { ensureConnected(); send({ type: 'kick_player', playerId: id }); } });
    });

    $('others-grid').addEventListener('click', event => {
      const btn = event.target.closest('button[data-kick]');
      if (btn) {
        if (!state || !state.isHost) return;
        const id = btn.getAttribute('data-kick');
        uiConfirm('移除这名玩家？', '移除后他可以重新扫码进来。', { okText: '移除', danger: true })
          .then(ok => { if (ok) { ensureConnected(); send({ type: 'kick_player', playerId: id }); } });
        return;
      }
      const stageBtn = event.target.closest('[data-stage]');
      if (stageBtn) {
        event.preventDefault();
        const id = stageBtn.getAttribute('data-stage');
        const target = state && state.players ? state.players.find(x => x.id === id) : null;
        if (target && target.word) openStage(target.name, target.word);
        return;
      }
      const card = event.target.closest('[data-reveal]');
      if (card) toggleCard(card.getAttribute('data-reveal'));
    });

    $('others-grid').addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const card = event.target.closest('[data-reveal]');
      if (!card) return;
      event.preventDefault();
      toggleCard(card.getAttribute('data-reveal'));
    });

    $('btn-reveal-all').addEventListener('click', toggleAllCards);

    $('host-controls').addEventListener('click', event => {
      const btn = event.target.closest('button[data-action]');
      if (!btn) return;
      if (btn.dataset.locked === '1') return;
      btn.dataset.locked = '1';
      setTimeout(() => { btn.dataset.locked = ''; }, 700);

      const action = btn.getAttribute('data-action');
      if (action === 'skip') {
        send({ type: 'skip_turn' });
      } else if (action === 'end_round') {
        uiConfirm('提前结束本轮？', '本轮的成绩照常计入。', { okText: '结束本轮' })
          .then(ok => { if (ok) send({ type: 'end_round' }); });
      } else if (action === 'next_round') {
        send({ type: 'next_round' });
      } else if (action === 'finish_game') {
        uiConfirm('结束游戏并查看排名？', '可以再开一局，设置会保留。', { okText: '看排名' })
          .then(ok => { if (ok) send({ type: 'finish_game' }); });
      } else if (action === 'start_game') {
        send({ type: 'start_game' });
      } else if (action === 'return_lobby') {
        uiConfirm('返回大厅？', '本局分数和已用词会清空，游戏设置保留。', { okText: '返回大厅', danger: true })
          .then(ok => { if (ok) send({ type: 'return_lobby' }); });
      }
    });

    $('btn-guess').addEventListener('click', submitGuess);
    $('guess-input').addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        submitGuess();
      }
    });
    $('btn-skip').addEventListener('click', () => {
      uiConfirm('跳过这位玩家？', '跳到下一位，本轮继续。', { okText: '跳过' })
        .then(ok => { if (ok) send({ type: 'skip_turn' }); });
    });

    $('btn-lobby-wake').addEventListener('click', toggleWakeLock);
    $('btn-game-wake').addEventListener('click', toggleWakeLock);
    $('btn-lobby-refresh').addEventListener('click', () => location.reload());

    $('btn-lobby-qr-open').addEventListener('click', openQrModal);
    $('btn-game-qr').addEventListener('click', openQrModal);
    $('btn-qr-close').addEventListener('click', closeQrModal);
    $('qr-modal').addEventListener('click', event => {
      if (event.target && event.target.classList.contains('modal-backdrop')) closeQrModal();
    });

    $('lobby-ip-select').addEventListener('change', event => {
      if (!state || !state.isHost) return;
      const value = event.target.value;
      if (!value) {
        manualMode = true;
        storageSet('tc_manual_mode', '1');
        $('lobby-ip-manual').focus();
        return;
      }
      manualMode = true;
      storageSet('tc_manual_mode', '1');
      selectedIp = value;
      storageSet('tc_selected_ip', value);
      $('lobby-ip-manual').value = value;
      updateQrElements(state);
    });

    $('lobby-ip-manual').addEventListener('input', event => {
      if (!state || !state.isHost) return;
      const value = event.target.value.trim();
      if (!isValidIpv4(value)) {
        $('lobby-ip-note').textContent = 'IP 格式不对，例如：192.168.43.1';
        return;
      }
      manualMode = true;
      storageSet('tc_manual_mode', '1');
      selectedIp = value;
      storageSet('tc_selected_ip', value);
      const select = $('lobby-ip-select');
      const candidates = Array.isArray(state.lanCandidates) ? state.lanCandidates : [];
      select.value = candidates.some(c => c.address === value) ? value : '';
      $('lobby-ip-note').textContent = `已手动设置为 ${value}`;
      updateQrElements(state);
    });

    $('lobby-wifi-name').value = storageGet('tc_hotspot_name') || '';
    $('lobby-wifi-pass').value = storageGet('tc_hotspot_pass') || '';
    $('lobby-wifi-name').addEventListener('input', event => {
      storageSet('tc_hotspot_name', event.target.value);
    });
    $('lobby-wifi-pass').addEventListener('input', event => {
      storageSet('tc_hotspot_pass', event.target.value);
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && !terminal) {
        if (!ws || ws.readyState === WebSocket.CLOSED) connect();
      }
    });
  }

  function sendSettings() {
    if (!state || !state.isHost) return;
    ensureConnected();
    const game = state.game || 'headword';
    const patch = {};
    if (game === 'headword') {
      if ($('set-theme')) patch.theme = $('set-theme').value || 'random';
      if ($('set-seconds')) patch.secondsPerTurn = $('set-seconds').value;
      if ($('set-rounds')) patch.rounds = Number($('set-rounds').value);
      if ($('set-category')) patch.showCategory = $('set-category').checked;
    } else if (game === 'zjh') {
      if ($('set-zjh-a23')) patch.zjhA23 = $('set-zjh-a23').value === '1';
    } else if (game === 'shuiyu') {
      if ($('set-syhand')) patch.syHand = Number($('set-syhand').value);
    } else if (game === 'dice') {
      if ($('set-dicecount')) patch.diceCount = Number($('set-dicecount').value);
      if ($('set-rerolls')) patch.diceRerolls = Number($('set-rerolls').value);
    } else if (game === 'taboo') {
      if ($('set-lives')) patch.tabooLives = Number($('set-lives').value);
    } else {
      if ($('set-uc')) patch.ucCount = Number($('set-uc').value);
    }
    send({ type: 'update_settings', settings: patch });
  }

  function init() {
    bindEvents();
    setInterval(updateTimer, 100);
    const soundBtn = $('btn-dice-sound');
    if (soundBtn) soundBtn.textContent = soundOn ? '🔊' : '🔇';
    refreshResumeButton();

    if (initialRoom) {
      tokens = loadTokens(initialRoom);
      if (tokens.hostToken || tokens.playerToken) {
        setLandingBusy(true);
        setConnBanner('正在恢复房间…');
      } else {
        showJoinForm(initialRoom);
      }
    } else {
      // 地址栏没有房间号时：先尝试回到上次的房间，回不去再显示房间列表
      const lastRoom = storageGet('tc_last_room');
      const lastTokens = lastRoom ? loadTokens(lastRoom) : null;
      if (lastTokens && (lastTokens.hostToken || lastTokens.playerToken)) {
        tokens = lastTokens;
        awaitingResume = true;
        lastAction = 'resume';
        setLandingBusy(true);
        setConnBanner('正在回到上次的房间 ' + lastRoom + '…');
      } else if (hostEntry) {
        showCreateForm();
      } else {
        showLandingHome();
      }
    }

    connect();
  }

  init();
})();
