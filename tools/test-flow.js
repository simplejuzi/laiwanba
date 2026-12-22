#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

const WS_URL = process.env.TEST_WS || 'ws://127.0.0.1:3299/ws';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

class Client {
  constructor(label) {
    this.label = label;
    this.ws = new WebSocket(WS_URL);
    this.queue = [];
    this.waiters = [];
    this.lastState = null;
    this.stateWaiters = [];
    this.ws.on('message', data => this.onMessage(data));
    this.ws.on('error', () => {});
  }

  open() {
    return new Promise((resolve, reject) => {
      if (this.ws.readyState === WebSocket.OPEN) {
        resolve();
        return;
      }
      this.ws.once('open', resolve);
      this.ws.once('error', reject);
    });
  }

  onMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch (err) {
      return;
    }
    if (msg.type === 'state') {
      this.lastState = msg.state;
      for (const waiter of this.stateWaiters.slice()) {
        if (waiter.predicate(this.lastState)) {
          clearTimeout(waiter.timer);
          this.stateWaiters.splice(this.stateWaiters.indexOf(waiter), 1);
          waiter.resolve(this.lastState);
        }
      }
      return;
    }
    const idx = this.waiters.findIndex(w => w.type === msg.type);
    if (idx >= 0) {
      const waiter = this.waiters.splice(idx, 1)[0];
      clearTimeout(waiter.timer);
      waiter.resolve(msg);
    } else {
      this.queue.push(msg);
    }
  }

  send(message) {
    this.ws.send(JSON.stringify(message));
  }

  waitFor(type, timeout = 6000) {
    const idx = this.queue.findIndex(m => m.type === type);
    if (idx >= 0) return Promise.resolve(this.queue.splice(idx, 1)[0]);
    return new Promise((resolve, reject) => {
      const waiter = { type, resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        const i = this.waiters.indexOf(waiter);
        if (i >= 0) this.waiters.splice(i, 1);
        reject(new Error(`${this.label}: 等待 ${type} 超时`));
      }, timeout);
      this.waiters.push(waiter);
    });
  }

  waitState(predicate, timeout = 6000) {
    if (this.lastState && predicate(this.lastState)) return Promise.resolve(this.lastState);
    return new Promise((resolve, reject) => {
      const waiter = { predicate, resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        const i = this.stateWaiters.indexOf(waiter);
        if (i >= 0) this.stateWaiters.splice(i, 1);
        reject(new Error(`${this.label}: 等待状态超时`));
      }, timeout);
      this.stateWaiters.push(waiter);
    });
  }

  close() {
    try { this.ws.close(); } catch (err) { /* ignore */ }
  }
}

function collectWords(clients) {
  const map = new Map();
  for (const client of clients) {
    const st = client.lastState;
    if (!st) continue;
    for (const p of st.players) {
      if (p.id !== st.selfId && p.word) map.set(p.id, p.word);
    }
  }
  return map;
}

function findWordFromOthers(clients, playerId, exclude) {
  for (const client of clients) {
    if (client === exclude) continue;
    const p = client.lastState && client.lastState.players.find(x => x.id === playerId);
    if (p && p.word) return p.word;
  }
  return null;
}

async function main() {
  const host = new Client('host');
  await host.open();
  host.send({ type: 'create_room', nickname: '房主', joinAsPlayer: true });
  const created = await host.waitFor('room_created');
  assert(created.playerToken, '房主参与时应有玩家 token');
  host.roomCode = created.roomCode;
  host.hostToken = created.hostToken;
  host.playerToken = created.playerToken;
  host.playerId = created.playerId;
  let st = await host.waitState(s => s.phase === 'lobby' && s.players.length === 1);
  assert.strictEqual(st.isHost, true, '房主标记');
  assert.strictEqual(st.selfId, host.playerId, '房主 selfId');
  console.log('1. 创建房间 OK', st.roomCode);

  const p2 = new Client('p2');
  await p2.open();
  p2.send({ type: 'join_room', roomCode: st.roomCode, nickname: '二号' });
  const j2 = await p2.waitFor('joined');
  p2.roomCode = st.roomCode;
  p2.playerToken = j2.playerToken;
  p2.playerId = j2.playerId;
  await p2.waitState(s => s.phase === 'lobby' && s.players.length === 2);

  const p3 = new Client('p3');
  await p3.open();
  p3.send({ type: 'join_room', roomCode: st.roomCode, nickname: '三号' });
  const j3 = await p3.waitFor('joined');
  p3.roomCode = st.roomCode;
  p3.playerToken = j3.playerToken;
  p3.playerId = j3.playerId;
  await p3.waitState(s => s.phase === 'lobby' && s.players.length === 3);
  await host.waitState(s => s.phase === 'lobby' && s.players.length === 3);
  host.send({ type: 'update_settings', settings: { secondsPerTurn: 'auto' } });
  await host.waitState(s => s.settings.secondsPerTurn === 'auto');
  const clients = [host, p2, p3];
  console.log('2. 三名玩家加入 OK');

  host.send({ type: 'start_game' });
  await Promise.all(clients.map(c => c.waitState(s => s.phase === 'playing' && s.round === 1 && s.players.length === 3)));
  console.log('3. 第 1 轮开始 OK');

  const round1Words = collectWords(clients);
  assert.strictEqual(round1Words.size, 3, '第 1 轮应收集到 3 个词');
  assert.strictEqual(new Set(round1Words.values()).size, 3, '第 1 轮词不能重复');

  for (const client of clients) {
    const s = client.lastState;
    const self = s.players.find(p => p.id === s.selfId);
    assert(self && self.word === null, `${client.label} 自己的词应隐藏`);
    const others = s.players.filter(p => p.id !== s.selfId);
    assert.strictEqual(others.length, 2, `${client.label} 应看到 2 个别人的词`);
    assert(others.every(p => typeof p.word === 'string' && p.word.length > 0), `${client.label} 应看到别人的词`);
  }
  console.log('4. 自己词隐藏 / 别人词可见 / 词不重复 OK');

  const activeId = host.lastState.activePlayerId;
  const active = clients.find(c => c.lastState.selfId === activeId);
  assert(active, '应能找到当前玩家');
  const activeWord = findWordFromOthers(clients, activeId, active);
  assert(activeWord, '别人应能看到当前玩家的词');
  active.send({ type: 'submit_guess', guess: activeWord });
  const gr = await active.waitFor('guess_result');
  assert.strictEqual(gr.correct, true, '第一次猜对应正确');
  await Promise.all(clients.map(c => c.waitState(s => {
    const p = s.players.find(x => x.id === activeId);
    return p && p.score === 1 && (s.activePlayerId !== activeId || s.phase === 'roundEnd');
  })));
  const guessedSelf = active.lastState.players.find(p => p.id === activeId);
  assert.strictEqual(guessedSelf.word, activeWord, '猜对后应能看到自己的词');
  console.log('5. 猜对得分与揭晓 OK');

  const active2Id = host.lastState.activePlayerId;
  assert(active2Id && active2Id !== activeId, '应切换到第二位玩家');
  const active2 = clients.find(c => c.lastState.selfId === active2Id);
  active2.send({ type: 'submit_guess', guess: '绝对不是这个词' });
  const wrong = await active2.waitFor('guess_result');
  assert.strictEqual(wrong.correct, false, '错误猜测应返回 false');
  assert.strictEqual(wrong.remaining, 2, '猜错一次后应剩 2 次');
  await active2.waitState(s => {
    const p = s.players.find(x => x.id === active2Id);
    return s.phase === 'playing' && s.activePlayerId === active2Id && p && p.wrongGuesses === 1;
  });
  const word2 = findWordFromOthers(clients, active2Id, active2);
  active2.send({ type: 'submit_guess', guess: word2 });
  const gr2 = await active2.waitFor('guess_result');
  assert.strictEqual(gr2.correct, true, '第二次猜对应正确');
  await Promise.all(clients.map(c => c.waitState(s => {
    const p = s.players.find(x => x.id === active2Id);
    return p && p.score === 1 && (s.activePlayerId !== active2Id || s.phase === 'roundEnd');
  })));
  console.log('6. 猜错剩余次数与再猜 OK');

  const active3Id = host.lastState.activePlayerId;
  assert(active3Id && active3Id !== activeId && active3Id !== active2Id, '应切换到第三位玩家');
  await Promise.all(clients.map(c => c.waitState(s => s.phase === 'roundEnd' && s.round === 1, 9000)));
  const roundEndState = host.lastState;
  assert.strictEqual(roundEndState.lastRoundResults.length, 3, '本轮结果应有 3 条');
  const thirdResult = roundEndState.lastRoundResults.find(r => r.id === active3Id);
  assert.strictEqual(thirdResult.guessed, false, '第三位玩家应超时未猜出');
  console.log('7. 超时自动换人 / 本轮结束 OK');

  p3.close();
  await host.waitState(s => s.phase === 'roundEnd' && s.players.find(p => p.id === p3.playerId).connected === false, 6000);
  const p3r = new Client('p3-reconnect');
  await p3r.open();
  p3r.send({ type: 'resume', roomCode: p3.roomCode, playerToken: p3.playerToken, hostToken: null });
  const resumed = await p3r.waitState(s => s.selfId === p3.playerId && s.phase === 'roundEnd');
  assert(resumed, '断线重连应恢复房间');
  console.log('8. 断线重连 OK');
  clients[2] = p3r;

  host.send({ type: 'next_round' });
  await Promise.all(clients.map(c => c.waitState(s => s.phase === 'playing' && s.round === 2 && s.players.length === 3)));
  const round2Words = collectWords(clients);
  assert.strictEqual(round2Words.size, 3, '第 2 轮应收集到 3 个词');
  assert.strictEqual(new Set(round2Words.values()).size, 3, '第 2 轮词不能重复');
  const round1Set = new Set(round1Words.values());
  for (const word of round2Words.values()) {
    assert(!round1Set.has(word), `跨轮出现重复词：${word}`);
  }
  console.log('9. 第 2 轮跨轮不重复 OK');

  host.send({ type: 'finish_game' });
  await Promise.all(clients.map(c => c.waitState(s => s.phase === 'finished')));
  const finished = host.lastState;
  assert(Array.isArray(finished.finalRanking) && finished.finalRanking.length === 3, '应有 3 人最终排名');
  const scoreById = Object.fromEntries(finished.finalRanking.map(r => [r.id, r.score]));
  assert.strictEqual(scoreById[activeId], 1, '第一位玩家应得 1 分');
  assert.strictEqual(scoreById[active2Id], 1, '第二位玩家应得 1 分');
  assert.strictEqual(scoreById[active3Id], 0, '第三位玩家应得 0 分');
  console.log('10. 最终排名 OK');

  const hostOnly = new Client('host-only');
  await hostOnly.open();
  hostOnly.send({ type: 'create_room', nickname: '', joinAsPlayer: false });
  const created2 = await hostOnly.waitFor('room_created');
  assert.strictEqual(created2.playerToken, null, '只主持模式不应有玩家 token');
  hostOnly.roomCode = created2.roomCode;
  hostOnly.hostToken = created2.hostToken;
  await hostOnly.waitState(s => s.phase === 'lobby' && s.isHostOnly);

  const q1 = new Client('q1');
  await q1.open();
  q1.send({ type: 'join_room', roomCode: created2.roomCode, nickname: '甲' });
  const jq1 = await q1.waitFor('joined');
  q1.roomCode = created2.roomCode;
  q1.playerToken = jq1.playerToken;
  q1.playerId = jq1.playerId;
  await q1.waitState(s => s.phase === 'lobby' && s.players.length === 1);

  const q2 = new Client('q2');
  await q2.open();
  q2.send({ type: 'join_room', roomCode: created2.roomCode, nickname: '乙' });
  const jq2 = await q2.waitFor('joined');
  q2.roomCode = created2.roomCode;
  q2.playerToken = jq2.playerToken;
  q2.playerId = jq2.playerId;
  await q2.waitState(s => s.phase === 'lobby' && s.players.length === 2);
  await hostOnly.waitState(s => s.phase === 'lobby' && s.players.length === 2);

  hostOnly.send({ type: 'start_game' });
  await Promise.all([hostOnly, q1, q2].map(c => c.waitState(s => s.phase === 'playing' && s.round === 1)));
  const hostOnlyState = hostOnly.lastState;
  assert(hostOnlyState.players.every(p => typeof p.word === 'string'), '只主持视角应看到全部词');
  const q1Self = q1.lastState.players.find(p => p.id === q1.playerId);
  assert.strictEqual(q1Self.word, null, '玩家自己的词仍应隐藏');
  console.log('11. 只主持模式与裁判视角 OK');

  // 不计时模式：先结束当前局，回到大厅再改设置
  hostOnly.send({ type: 'finish_game' });
  await hostOnly.waitState(s => s.phase === 'finished');
  hostOnly.send({ type: 'return_lobby' });
  await hostOnly.waitState(s => s.phase === 'lobby');

  hostOnly.send({ type: 'update_settings', settings: { secondsPerTurn: 'none' } });
  await hostOnly.waitState(s => s.settings.secondsPerTurn === 'none');
  assert.strictEqual(hostOnly.lastState.settings.secondsPerTurn, 'none', '设置应切换为不计时');

  hostOnly.send({ type: 'start_game' });
  await Promise.all([hostOnly, q1, q2].map(c => c.waitState(s => s.phase === 'playing' && s.settings.secondsPerTurn === 'none')));
  const idle = hostOnly.lastState;
  assert.strictEqual(idle.turnEndsAt, null, '不计时模式不应有截止时间');
  const idleActive = idle.activePlayerId;
  await sleep(3200);
  assert.strictEqual(hostOnly.lastState.activePlayerId, idleActive, '不计时模式 3 秒内不应自动换人');
  assert(hostOnly.lastState.players.find(p => p.id === idleActive), '当前玩家应仍在');
  console.log('12. 不计时模式不自动换人 OK');

  const idlePlayer = [q1, q2].find(c => c.lastState.selfId === idleActive);
  if (idlePlayer) {
    idlePlayer.send({ type: 'skip_turn' });
    await hostOnly.waitState(s => s.activePlayerId !== idleActive || s.phase !== 'playing');
    assert.notStrictEqual(hostOnly.lastState.activePlayerId, idleActive, '按“下一位”应换人');
  } else {
    hostOnly.send({ type: 'skip_turn' });
    await hostOnly.waitState(s => s.activePlayerId !== idleActive || s.phase !== 'playing');
  }
  console.log('13. 不计时模式手动下一位 OK');

  // 指定主题：整局只出同一类别
  hostOnly.send({ type: 'finish_game' });
  await hostOnly.waitState(s => s.phase === 'finished');
  hostOnly.send({ type: 'return_lobby' });
  await hostOnly.waitState(s => s.phase === 'lobby');

  const foodWords = new Set(
    fs.readFileSync(path.join(__dirname, '..', 'data', 'words.txt'), 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map(l => l.split('|'))
      .filter(p => (p[1] || '').trim() === '食物')
      .map(p => p[0].trim())
  );
  assert(foodWords.size > 10, '词库里应有足够食物词');

  hostOnly.send({ type: 'update_settings', settings: { theme: '食物', secondsPerTurn: 30 } });
  await hostOnly.waitState(s => s.settings.theme === '食物');
  assert(hostOnly.lastState.settings.theme === '食物', '主题应设为食物');
  assert(Array.isArray(hostOnly.lastState.themes) && hostOnly.lastState.themes.length >= 10, '应下发主题列表');

  hostOnly.send({ type: 'start_game' });
  await Promise.all([hostOnly, q1, q2].map(c => c.waitState(s => s.phase === 'playing' && s.settings.theme === '食物')));

  const seenWords = new Set();
  for (const c of [hostOnly, q1, q2]) {
    const st = c.lastState;
    for (const p of st.players) {
      if (p.id === st.selfId) continue;
      assert(p.word, '别人应该有词');
      assert(foodWords.has(p.word), `「${p.word}」不属于食物主题`);
      assert.strictEqual(p.category, '食物', '类别提示应为食物');
      seenWords.add(p.word);
    }
  }
  assert(seenWords.size === 2, '两人局应能收集到 2 个食物词');
  console.log('14. 指定主题（食物）整局同类 OK');

  hostOnly.send({ type: 'end_round' });
  await hostOnly.waitState(s => s.phase === 'roundEnd');
  hostOnly.send({ type: 'next_round' });
  await Promise.all([hostOnly, q1, q2].map(c => c.waitState(s => s.phase === 'playing' && s.round === 2)));
  for (const c of [hostOnly, q1, q2]) {
    const st = c.lastState;
    for (const p of st.players) {
      if (p.id === st.selfId) continue;
      assert(foodWords.has(p.word), `第 2 轮「${p.word}」仍应属于食物主题`);
    }
  }
  console.log('15. 指定主题跨轮保持一致 OK');

  for (const client of [host, p2, p3r, hostOnly, q1, q2]) client.close();
  await sleep(150);
  console.log('全部测试通过');
}

main().catch(err => {
  console.error('测试失败:', err);
  process.exit(1);
});
