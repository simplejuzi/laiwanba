#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const wordsFile = path.join(root, 'data', 'words.txt');
const lines = fs.readFileSync(wordsFile, 'utf8').split(/\r?\n/);
const seen = new Set();
const categories = {};
const levels = { 1: 0, 2: 0, 3: 0 };
let aliasCount = 0;

for (const raw of lines) {
  const line = raw.trim();
  if (!line || line.startsWith('#')) continue;
  const parts = line.split('|');
  const word = (parts[0] || '').trim();
  const cat = (parts[1] || '').trim();
  const level = Number(parts[2] || 1);
  const aliasStr = (parts[4] || '').trim();
  if (!word || !cat || ![1, 2, 3].includes(level)) {
    throw new Error(`词库行格式错误：${line}`);
  }
  if (seen.has(word)) throw new Error(`重复词：${word}`);
  seen.add(word);
  categories[cat] = (categories[cat] || 0) + 1;
  levels[level]++;
  if (aliasStr) aliasCount += aliasStr.split(',').filter(Boolean).length;
}

if (seen.size < 300) throw new Error(`词库不足 300 条：${seen.size}`);
if (Object.keys(categories).length < 10) throw new Error('类别数量不足 10');
if (!levels[1] || !levels[2] || !levels[3]) throw new Error('缺少难度等级');

for (const name of ['index.html', 'app.js', 'styles.css']) {
  const file = path.join(root, 'public', name);
  if (!fs.existsSync(file)) throw new Error(`缺少前端文件：${file}`);
}

console.log('词库检查通过');
console.log(`总词数：${seen.size}`);
console.log('分类：', categories);
console.log('难度：', levels);
console.log(`别名：${aliasCount}`);
console.log('前端文件：index.html / app.js / styles.css 都在');
