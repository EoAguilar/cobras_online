const http = require('http');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const N = 300, TICK = 30, DT = 1 / TICK;
const BASE_SPEED = 12, BOOST_MULT = 5, CHARGE_COST = 0.55;
const SPACING = 0.45, MAX_PLAYERS = 30, MAX_FOOD = 450;
const SKINS = ['verde', 'roxa', 'azul', 'amarela', 'brasil', 'arco'];

const server = http.createServer((req, res) => { res.end('Cobras Online no ar'); });
const wss = new WebSocketServer({ server });

const players = new Map();
let comidas = [];
let foodSeq = 0;

function novaComida(x, y) {
  const roll = Math.random();
  let tipo = 'p', pts = 5;
  if (roll >= 0.85) { tipo = 'g'; pts = 25; }
  else if (roll >= 0.55) { tipo = 'm'; pts = 12; }
  return {
    id: ++foodSeq,
    x: x !== undefined ? x : Math.random() * (N - 2) + 1,
    y: y !== undefined ? y : Math.random() * (N - 2) + 1,
    tipo, pts
  };
}
for (let i = 0; i < MAX_FOOD; i++) comidas.push(novaComida());

function criarJogador(ws, nome, skin) {
  const sx = 40 + Math.random() * (N - 80);
  const sy = 40 + Math.random() * (N - 80);
  const corpo = [];
  for (let i = 0; i < 8; i++) corpo.push({ x: sx - i * SPACING, y: sy });
  return {
    ws, id: crypto.randomUUID(), nome, skin, corpo,
    dir: { x: 1, y: 0 }, alvo: { x: 1, y: 0 },
    pontos: 0, cargas: 2, boosting: false, vivo: true,
    msgs: 0
  };
}

function tamanhoAlvo(p) { return 8 + Math.floor(p.pontos / 3); }

function reamostrar(p) {
  // refaz o corpo andando pelo caminho, com espaçamento fixo
  const alvo = tamanhoAlvo(p);
  const novo = [p.corpo[0]];
  let acum = 0;
  for (let i = 1; i < p.corpo.length && novo.length < alvo; i++) {
    const a = p.corpo[i - 1], b = p.corpo[i];
    let d = Math.hypot(b.x - a.x, b.y - a.y);
    while (acum + d >= SPACING && novo.length < alvo) {
      const f = (SPACING - acum) / d;
      const nx = a.x + (b.x - a.x) * f;
      const ny = a.y + (b.y - a.y) * f;
      novo.push({ x: nx, y: ny });
      a.x = nx; a.y = ny;
      d = Math.hypot(b.x - a.x, b.y - a.y);
      acum = 0;
    }
    acum += d;
  }
  while (novo.length < alvo) novo.push({ ...novo[novo.length - 1] });
  p.corpo = novo;
}

function matar(p) {
  if (!p.vivo) return;
  p.vivo = false;
  for (let i = 0; i < p.corpo.length; i += 2) {
    comidas.push(novaComida(p.corpo[i].x, p.corpo[i].y));
  }
  send(p.ws, { t: 'morreu', pontos: p.pontos, tamanho: p.corpo.length });
}

function send(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function passo(p) {
  // direção suavizada
  const turn = Math.min(1, 9 * DT);
  p.dir.x += (p.alvo.x - p.dir.x) * turn;
  p.dir.y += (p.alvo.y - p.dir.y) * turn;
  const len = Math.hypot(p.dir.x, p.dir.y) || 1;
  p.dir.x /= len; p.dir.y /= len;

  const tam = p.corpo.length;
  const sizeFactor = Math.max(0.30, 1 - (tam - 8) * 0.014);
  let spd = BASE_SPEED * sizeFactor;

  if (p.boosting && p.cargas > 0) {
    spd *= BOOST_MULT;
    p.cargas -= CHARGE_COST * DT;
    p.pontos = Math.max(0, p.pontos - 5 * DT);
    if (p.cargas <= 0) { p.cargas = 0; p.boosting = false; }
  } else {
    p.boosting = false;
  }

  const h = p.corpo[0];
  const nx = h.x + p.dir.x * spd * DT;
  const ny = h.y + p.dir.y * spd * DT;

  if (nx < 0.5 || ny < 0.5 || nx >= N - 0.5 || ny >= N - 0.5) { matar(p); return; }

  for (const o of players.values()) {
    if (o === p || !o.vivo) continue;
    for (const s of o.corpo) {
      if (Math.hypot(nx - s.x, ny - s.y) < 0.7) { matar(p); return; }
    }
  }

  p.corpo.unshift({ x: nx, y: ny });

  for (let i = comidas.length - 1; i >= 0; i--) {
    const f = comidas[i];
    const raio = f.tipo === 'g' ? 1.25 : f.tipo === 'm' ? 0.85 : 0.55;
    if (Math.hypot(nx - f.x, ny - f.y) < raio + 0.35) {
      comidas.splice(i, 1);
      p.pontos += f.pts;
      p.cargas = Math.min(10, p.cargas + f.pts / 10);
      if (comidas.length < MAX_FOOD) comidas.push(novaComida());
      break;
    }
  }

  reamostrar(p);
}

function transmitir() {
  const vivos = [...players.values()].filter(p => p.vivo);
  const cobras = vivos.map(p => ({
    id: p.id, nome: p.nome, skin: p.skin,
    pontos: Math.floor(p.pontos),
    corpo: p.corpo.slice(0, 120).map(s => [+s.x.toFixed(2), +s.y.toFixed(2)])
  }));
  for (const p of players.values()) {
    if (!p.vivo) continue;
    const h = p.corpo[0];
    const perto = comidas
      .filter(f => Math.abs(f.x - h.x) < 45 && Math.abs(f.y - h.y) < 45)
      .map(f => [f.id, +f.x.toFixed(2), +f.y.toFixed(2), f.tipo]);
    send(p.ws, { t: 'estado', eu: p.id, cargas: +p.cargas.toFixed(2), boosting: p.boosting, cobras, comidas: perto });
  }
}

setInterval(() => {
  for (const p of players.values()) if (p.vivo) passo(p);
  transmitir();
}, 1000 / TICK);

setInterval(() => {
  for (const [ws, p] of players) { p.msgs = 0; }
}, 1000);

wss.on('connection', ws => {
  ws.on('message', raw => {
    const p = players.get(ws);
    if (p) { if (++p.msgs > 120) return; }
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m.t !== 'string') return;

    if (m.t === 'entrar') {
      if (players.size >= MAX_PLAYERS && !p) return send(ws, { t: 'cheio' });
      let nome = String(m.nome || '').replace(/[<>&]/g, '').trim().slice(0, 12);
      if (!nome) return;
      const skin = SKINS.includes(m.skin) ? m.skin : 'verde';
      players.set(ws, criarJogador(ws, nome, skin));
      return;
    }
    if (!p || !p.vivo) return;

    if (m.t === 'dir') {
      const x = Number(m.x), y = Number(m.y);
      if (!isFinite(x) || !isFinite(y)) return;
      const l = Math.hypot(x, y);
      if (l === 0) return;
      const nx = x / l, ny = y / l;
      if (nx * p.dir.x + ny * p.dir.y < -0.7) return; // sem meia-volta
      p.alvo = { x: nx, y: ny };
    } else if (m.t === 'turbo') {
      p.boosting = !!m.on && p.cargas > 0;
    }
  });

  ws.on('close', () => {
    const p = players.get(ws);
    if (p) { matar(p); players.delete(ws); }
  });
});

server.listen(process.env.PORT || 8080, () => console.log('Servidor no ar'));
