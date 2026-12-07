#!/usr/bin/env node
// cc-statusbar - Claude Code Status Bar (node, used on Windows)
// https://github.com/DreamingStrawberry/claude-code-statusline
//
// Windows used to run statusline.ps1. One Windows PowerShell 5.1 start costs about
// 0.5 s of CPU, and Claude Code starts the command for every session on every poll,
// so a few sessions left open for days kept whole cores busy and piled up processes
// under memory pressure. node is always present (the package is installed with npm)
// and starts in about 0.05 s. This file mirrors statusline.ps1 output exactly.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');

const HOME = process.env.USERPROFILE || os.homedir();
const CLAUDE_DIR = path.join(HOME, '.claude');

// DevLauncher status is shared by every session through one cache file. It is
// refreshed in the background by at most one process at a time (lock file), so
// sessions polling together no longer start one refresher each.
const CACHE = path.join(os.tmpdir(), '.devlauncher-status-cache');
const LOCK = CACHE + '.lock';
const CACHE_TTL_SEC = 25;      // DevLauncher status runs PowerShell (~1 s CPU), so not every poll
const LOCK_STALE_SEC = 120;    // a refresher that died without removing its lock
const REFRESH_TIMEOUT_MS = 20000;

const nowSec = () => Math.floor(Date.now() / 1000);

// ===================================================
// Background refresh mode: node statusline.js --refresh <DevLauncher.ps1>
// ===================================================
if (process.argv[2] === '--refresh') {
  const dlPath = process.argv[3];
  const started = nowSec();
  execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', dlPath, 'status'],
    { windowsHide: true, timeout: REFRESH_TIMEOUT_MS, encoding: 'utf8' },
    (err, stdout) => {
      try {
        // On failure or timeout keep the old cache; the next poll tries again.
        if (!err) {
          // Write then rename, so a reader never sees a half-written cache
          const tmp = CACHE + '.' + process.pid;
          fs.writeFileSync(tmp, started + '\n' + (stdout || ''));
          fs.renameSync(tmp, CACHE);
        }
      } catch (e) {}
      try { fs.unlinkSync(LOCK); } catch (e) {}
    });
  return;
}

// ===================================================
// Read stdin (UTF-8 JSON from Claude Code)
// ===================================================
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { raw += d; });
process.stdin.on('end', () => {
  let out = '';
  try { out = render(raw); } catch (e) { out = ''; }
  if (out) process.stdout.write(out);
});

// PowerShell [int] and [Math]::Round round half to even; keep the same numbers.
function roundEven(x) {
  const n = Number(x) || 0;
  const r = Math.round(n);
  return Math.abs(n % 1) === 0.5 ? 2 * Math.round(n / 2) : r;
}

function readConf() {
  const c = {
    SHOW_MODEL: true, SHOW_PATH: true, SHOW_GIT_BRANCH: true, SHOW_CONTEXT: true,
    SHOW_5H_LIMIT: true, SHOW_7D_LIMIT: true, SHOW_COST: false, SHOW_COMMANDS: true,
    SHOW_VERSION: true, SHOW_EFFORT: true, SHOW_FAST: true,
    LANGUAGE: 'en', BAR_STYLE: 'blocks', BAR_WIDTH: 10,
  };
  let text = '';
  try { text = fs.readFileSync(path.join(CLAUDE_DIR, 'statusline.conf'), 'utf8').replace(/^﻿/, ''); } catch (e) { return c; }
  for (const line of text.split(/\r?\n/)) {
    const m = /^(\w+)=(.*)$/.exec(line);
    if (!m) continue;
    const k = m[1];
    const v = m[2].replace(/^["']+|["']+$/g, '');
    if (!Object.prototype.hasOwnProperty.call(c, k)) continue;   // BAR_FILL/BAR_EMPTY: ignored like statusline.ps1, use BAR_STYLE
    if (typeof c[k] === 'boolean') c[k] = v === 'true';
    else if (k === 'BAR_WIDTH') c[k] = parseInt(v, 10) || 0;
    else c[k] = v;
  }
  return c;
}

// Same result as `git branch --show-current` without starting git: read HEAD.
function gitBranch(dir) {
  try {
    let d = path.resolve(dir);
    for (;;) {
      const g = path.join(d, '.git');
      let st = null;
      try { st = fs.statSync(g); } catch (e) {}
      if (st) {
        let gitDir = g;
        if (st.isFile()) {   // worktree or submodule: "gitdir: <path>"
          const m = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(g, 'utf8'));
          if (!m) return '';
          gitDir = path.resolve(d, m[1]);
        }
        const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
        const m = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
        return m ? m[1] : '';   // detached HEAD prints nothing, like git
      }
      const up = path.dirname(d);
      if (up === d) return '';
      d = up;
    }
  } catch (e) { return ''; }
}

function render(input) {
  let json;
  try { json = JSON.parse(input.replace(/^﻿/, '')); } catch (e) { return ''; }
  if (!json) return '';
  const conf = readConf();
  const g = (o, ...ks) => ks.reduce((a, k) => (a == null ? undefined : a[k]), o);

  const model = g(json, 'model', 'display_name') || '';
  const cwd = g(json, 'workspace', 'current_dir') || json.cwd || '';
  const exceeds200k = json.exceeds_200k_tokens;
  const fastMode = json.fast_mode;
  const thinkingEnabled = g(json, 'thinking', 'enabled');
  const effortLevel = g(json, 'effort', 'level');
  const usedPct = roundEven(g(json, 'context_window', 'used_percentage'));
  const ctxSize = roundEven(g(json, 'context_window', 'context_window_size'));
  const fiveHPct = roundEven(g(json, 'rate_limits', 'five_hour', 'used_percentage'));
  const fiveHReset = roundEven(g(json, 'rate_limits', 'five_hour', 'resets_at'));
  const sevenDPct = roundEven(g(json, 'rate_limits', 'seven_day', 'used_percentage'));
  const sevenDReset = roundEven(g(json, 'rate_limits', 'seven_day', 'resets_at'));
  const totalCost = g(json, 'cost', 'total_cost_usd');

  const E = '\x1b';
  const R = `${E}[0m`, B = `${E}[1m`, D = `${E}[2m`, BK = `${E}[5m`;
  const CY = `${E}[36m`, GN = `${E}[32m`, YL = `${E}[33m`, RD = `${E}[31m`;
  const GR = `${E}[90m`, MG = `${E}[35m`, BL = `${E}[34m`;
  const pctColor = (p) => (p >= 80 ? RD : p >= 50 ? YL : GN);

  const STYLES = {
    blocks: ['▓', '░'], dots: ['●', '○'], squares: ['■', '□'],
    lines: ['━', '─'], triangles: ['▰', '▱'], ascii: ['#', '.'],
  };
  const bar = (pct) => {
    const [fill, empty] = STYLES[conf.BAR_STYLE] || STYLES.blocks;
    let n = roundEven(pct * conf.BAR_WIDTH / 100);
    if (n > conf.BAR_WIDTH) n = conf.BAR_WIDTH;
    const m = conf.BAR_WIDTH - n;
    return fill.repeat(Math.max(n, 0)) + empty.repeat(Math.max(m, 0));
  };
  const fmtTime = (sec, fmt) => {
    if (sec <= 0) return 'now';
    if (fmt === 'hm') return `${Math.floor(sec / 3600)}h ${Math.floor(sec % 3600 / 60)}m`;
    return `${Math.floor(sec / 86400)}d ${Math.floor(sec % 86400 / 3600)}h ${Math.floor(sec % 3600 / 60)}m`;
  };

  const LANGS = {
    ko: { ctx: '컨텍스트', h5: '5시간', d7: '7일', svc: '서비스', set: '설정' },
    ja: { ctx: 'ctx', h5: '5h', d7: '7d', svc: 'svc', set: '設定' },
    zh: { ctx: '上下文', h5: '5小时', d7: '7天', svc: '服务', set: '设置' },
  };
  const L = LANGS[conf.LANGUAGE] || { ctx: 'ctx', h5: '5h', d7: '7d', svc: 'svc', set: 'settings' };

  const branch = conf.SHOW_GIT_BRANCH && cwd ? gitBranch(cwd) : '';
  const shortPath = cwd.replace(/\\/g, '/').replace(/^.*\/([^/]+\/[^/]+)$/, '$1');
  const now = nowSec();

  // ===================================================
  // Line 1
  // ===================================================
  let out = '';
  let sep = '';
  if (conf.SHOW_MODEL) {
    out += `${CY}${B}${model}${R}`;
    // Prefer thinking.enabled. Fallback to ctx_size > 200k for older Claude Code.
    if (thinkingEnabled === true) out += ` ${GN}thinking:on${R}`;
    else if (thinkingEnabled === false) out += ` ${GR}thinking:off${R}`;
    else if (exceeds200k || ctxSize > 200000) out += ` ${GN}thinking:on${R}`;
    else out += ` ${GR}thinking:off${R}`;
    if (conf.SHOW_EFFORT && effortLevel) {
      const ec = (effortLevel === 'max' || effortLevel === 'xhigh') ? RD : effortLevel === 'high' ? YL : GN;
      out += ` ${ec}effort:${effortLevel}${R}`;
    }
    if (conf.SHOW_FAST && fastMode === true) out += ` ${YL}fast:on${R}`;
    sep = ` ${GR}|${R} `;
  }
  if (conf.SHOW_PATH) {
    out += `${sep}${BL}${shortPath}${R}`;
    if (branch) out += `${GR}@${R}${MG}${branch}${R}`;
    sep = ` ${GR}|${R} `;
  }
  if (conf.SHOW_CONTEXT) {
    const cc = pctColor(usedPct);
    const usedN = Math.floor(ctxSize * usedPct / 100);
    const usedFmt = usedN >= 1000000 ? `${Math.floor(usedN / 1000000)}.${Math.floor(usedN % 1000000 / 100000)}M`
      : usedN >= 1000 ? `${Math.floor(usedN / 1000)}k` : `${usedN}`;
    const totalFmt = ctxSize >= 1000000 ? `${Math.floor(ctxSize / 1000000)}.${Math.floor(ctxSize % 1000000 / 100000)}M`
      : `${Math.floor(ctxSize / 1000)}k`;
    out += `${sep}${L.ctx} ${cc}${bar(usedPct)}${R} ${cc}${usedPct}%${R} ${GR}${usedFmt}/${totalFmt}${R}`;
    sep = ` ${GR}|${R} `;
  }
  // Only show rate limits when Claude Code actually sends them (resets_at > 0).
  if (conf.SHOW_5H_LIMIT && fiveHReset > 0) {
    const fc = pctColor(fiveHPct);
    out += `${sep}${L.h5} ${fc}${bar(fiveHPct)}${R} ${fc}${fiveHPct}%${R} ${GR}${fmtTime(fiveHReset - now, 'hm')}${R}`;
    sep = ` ${GR}|${R} `;
  }
  if (conf.SHOW_7D_LIMIT && sevenDReset > 0) {
    const sc = pctColor(sevenDPct);
    out += `${sep}${L.d7} ${sc}${bar(sevenDPct)}${R} ${sc}${sevenDPct}%${R} ${GR}${fmtTime(sevenDReset - now, 'dhm')}${R}`;
    sep = ` ${GR}|${R} `;
  }
  if (conf.SHOW_COST && totalCost && Number(totalCost) !== 0) {
    out += `${sep}${GR}$${Number(totalCost).toFixed(2)}${R}`;
    sep = ` ${GR}|${R} `;
  }
  if (conf.SHOW_COMMANDS || conf.SHOW_VERSION) {
    out += sep;
    if (conf.SHOW_VERSION) out += `${GR}v1.1.0${R}`;
    if (conf.SHOW_VERSION && conf.SHOW_COMMANDS) out += ` ${GR}|${R} `;
    if (conf.SHOW_COMMANDS) out += `${D}${GR}${L.set}: npx cc-statusbar${R}`;
  }
  out += '\n';

  // ===================================================
  // Line 2: DevLauncher services
  // ===================================================
  const dlPath = path.join(HOME, 'DevLauncher.ps1');
  if (fs.existsSync(dlPath)) {
    let lines = null;
    try { lines = fs.readFileSync(CACHE, 'utf8').split(/\r?\n/); } catch (e) {}
    const cachedAt = lines ? parseInt(lines[0], 10) || 0 : 0;
    if (now - cachedAt >= CACHE_TTL_SEC) startRefresh(dlPath);
    if (lines) {
      const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠇'];
      const spin = frames[now % 8];
      let parts = '';
      for (const line of lines.slice(1)) {
        if (!line.trim()) continue;
        const f = line.split(/\s+/);
        const nm = f[1], pt = f[3], st = f[4];
        if (st === 'Running') parts += ` ${GN}●${R} ${GN}${B}${nm}${pt}${R}`;
        else if (st === 'Starting') parts += ` ${YL}${spin}${R} ${YL}${B}${nm}${pt}${R}`;
        else if (st === 'Error') parts += ` ${BK}${RD}✖${R} ${RD}${B}${nm}${pt}${R}`;
        else parts += ` ${GR}● ${nm}${pt}${R}`;
      }
      if (parts) out += `${GR}${L.svc}${R}${parts}\n`;
    }
  }

  autoUpdate(now);
  return out;
}

// Start one detached refresher unless another one holds the lock.
function startRefresh(dlPath) {
  try {
    let fd;
    try {
      fd = fs.openSync(LOCK, 'wx');
    } catch (e) {
      if (e.code !== 'EEXIST') return;
      const age = (Date.now() - fs.statSync(LOCK).mtimeMs) / 1000;
      if (age < LOCK_STALE_SEC) return;
      fs.unlinkSync(LOCK);
      fd = fs.openSync(LOCK, 'wx');
    }
    // statusline.ps1 (--shell powershell) reads the start time from the lock, so
    // sessions still on the PowerShell command respect a refresh started here.
    fs.writeSync(fd, String(nowSec()));
    fs.closeSync(fd);
    spawn(process.execPath, [__filename, '--refresh', dlPath],
      { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } catch (e) {}
}

// Auto-update (daily, silent, background)
function autoUpdate(now) {
  const flag = path.join(CLAUDE_DIR, '.cc-last-check');
  try {
    const last = parseInt(fs.readFileSync(flag, 'utf8').trim(), 10) || 0;
    if (now - last < 86400) return;
  } catch (e) {}
  try {
    fs.writeFileSync(flag, String(now));
    spawn('cmd.exe', ['/c', 'npm install -g cc-statusbar@latest >nul 2>&1 && cc-statusbar install >nul 2>&1'],
      { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } catch (e) {}
}
