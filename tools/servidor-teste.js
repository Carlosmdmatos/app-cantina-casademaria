// Servidor de teste local: roda o apps-script/Code.gs no Node, com uma planilha simulada
// em memória, e serve o front end. Serve para testar o app sem implantar no Google.
//
//   node tools/servidor-teste.js        → abra http://localhost:8080
//
// Administrador de teste: usuário "admin", senha "admin123" (só existe neste servidor local).
// Os dados somem quando o servidor é encerrado.

const http = require('http');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const RAIZ = path.join(__dirname, '..');
const PORTA = Number(process.env.PORT || 8080);
const FUSO_PADRAO = 'America/Sao_Paulo';

/* ---------- Planilha simulada ---------- */

class Intervalo {
  constructor(folha, linha, col, nLinhas, nCols) {
    Object.assign(this, { folha, linha, col, nLinhas, nCols });
  }
  getValues() {
    const out = [];
    for (let r = 0; r < this.nLinhas; r++) {
      const l = this.folha.dados[this.linha - 1 + r] || [];
      const row = [];
      for (let c = 0; c < this.nCols; c++) {
        const v = l[this.col - 1 + c];
        row.push(v === undefined ? '' : v);
      }
      out.push(row);
    }
    return out;
  }
  setValues(valores) {
    if (this.linha - 1 + valores.length > this.folha.getMaxRows()) throw new Error('Intervalo fora da planilha');
    valores.forEach((row, r) => {
      const i = this.linha - 1 + r;
      while (this.folha.dados.length <= i) this.folha.dados.push([]);
      row.forEach((v, c) => { this.folha.dados[i][this.col - 1 + c] = v; });
    });
    return this;
  }
  setFontWeight() { return this; }
  setNumberFormat() { return this; }
}

class Folha {
  constructor(nome) { this.nome = nome; this.dados = []; this.maxRows = 1000; }
  getName() { return this.nome; }
  getLastRow() {
    let n = this.dados.length;
    while (n > 0 && this.dados[n - 1].every((v) => v === '' || v === undefined)) n--;
    return n;
  }
  getMaxRows() { return this.maxRows; }
  insertRowsAfter(_, n) { this.maxRows += n; }
  getRange(l, c, nl, nc) { return new Intervalo(this, l, c, nl || 1, nc || 1); }
  setFrozenRows() {}
}

const folhas = {};
const planilha = {
  getSheetByName: (n) => folhas[n] || null,
  insertSheet: (n) => (folhas[n] = new Folha(n)),
  getSheets: () => Object.values(folhas),
  deleteSheet: (s) => { delete folhas[s.nome]; }
};

/* ---------- Serviços do Apps Script simulados ---------- */

function partesData(d, fuso) {
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone: fuso, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'longOffset'
  });
  const p = {};
  f.formatToParts(d).forEach((x) => { p[x.type] = x.value; });
  const off = p.timeZoneName === 'GMT' ? '+00:00' : p.timeZoneName.replace('GMT', '');
  return { ...p, off };
}

const cache = new Map();
const props = new Map([['NOVO_ADMIN_USUARIO', 'admin'], ['NOVO_ADMIN_SENHA', 'admin123']]);

const contexto = {
  console,
  SpreadsheetApp: { getActiveSpreadsheet: () => planilha },
  ContentService: {
    MimeType: { JSON: 'application/json' },
    createTextOutput: (texto) => ({ texto, setMimeType() { return this; } })
  },
  LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock() {}, releaseLock() {} }) },
  CacheService: {
    getScriptCache: () => ({
      get: (k) => { const e = cache.get(k); if (!e || e.expira < Date.now()) { cache.delete(k); return null; } return e.v; },
      put: (k, v, s) => cache.set(k, { v: String(v), expira: Date.now() + (s || 600) * 1000 }),
      remove: (k) => cache.delete(k)
    })
  },
  PropertiesService: {
    getScriptProperties: () => ({
      getProperty: (k) => (props.has(k) ? props.get(k) : null),
      setProperty: (k, v) => props.set(k, v),
      deleteProperty: (k) => props.delete(k)
    })
  },
  Utilities: {
    DigestAlgorithm: { SHA_256: 'sha256' },
    Charset: { UTF_8: 'utf8' },
    getUuid: () => crypto.randomUUID(),
    computeDigest: (alg, texto) => [...crypto.createHash(alg).update(texto, 'utf8').digest()].map((b) => (b > 127 ? b - 256 : b)),
    formatDate: (d, fuso, padrao) => {
      const p = partesData(d, fuso || FUSO_PADRAO);
      if (padrao === 'yyyy-MM-dd') return `${p.year}-${p.month}-${p.day}`;
      if (padrao === 'HH:mm') return `${p.hour}:${p.minute}`;
      if (padrao === "yyyy-MM-dd'T'HH:mm:ssXXX") return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${p.off}`;
      throw new Error('Formato não simulado: ' + padrao);
    }
  },
  Logger: { log: (m) => console.log('[Apps Script]', m) }
};
vm.createContext(contexto);
vm.runInContext(fs.readFileSync(path.join(RAIZ, 'apps-script', 'Code.gs'), 'utf8'), contexto, { filename: 'Code.gs' });

contexto.configurarPlanilha();
contexto.criarPrimeiroAdmin();
// SIMULAR_PLANILHA_ANTIGA=1 deixa a planilha como na primeira versão do app: sem a aba "categorias",
// sem as colunas novas e com um aparelho antigo (token "token-antigo", P1, sem letra).
if (process.env.SIMULAR_PLANILHA_ANTIGA) {
  delete folhas.categorias;
  props.delete('versao_esquema');
  folhas.aparelhos.dados[0] = folhas.aparelhos.dados[0].slice(0, 8);
  folhas.vendas.dados[0] = folhas.vendas.dados[0].slice(0, 17);
  folhas.aparelhos.dados.push(['a01', 'Celular antigo', 'P1', contexto.sha256('token-antigo'), true, '2026-11-29T08:00:00-03:00', '', 0]);
}

/* ---------- HTTP ---------- */

const TIPOS = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.json': 'application/json', '.md': 'text/plain; charset=utf-8'
};

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/api' && req.method === 'POST') {
    let corpo = '';
    req.on('data', (c) => { corpo += c; });
    req.on('end', () => {
      const saida = contexto.doPost({ postData: { contents: corpo } });
      const r = JSON.parse(saida.texto);
      let acao = '?';
      try { acao = JSON.parse(corpo).acao; } catch (e) { /* ignora */ }
      console.log(new Date().toLocaleTimeString('pt-BR'), acao, r.ok ? 'ok' : 'ERRO: ' + r.erro);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(saida.texto);
    });
    return;
  }
  if (url.pathname === '/planilha' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(Object.fromEntries(Object.entries(folhas).map(([n, f]) => [n, f.dados])), null, 1));
    return;
  }
  let arquivo = path.normalize(path.join(RAIZ, decodeURIComponent(url.pathname)));
  if (!arquivo.startsWith(RAIZ)) { res.writeHead(403); res.end(); return; }
  if (url.pathname.endsWith('/')) arquivo = path.join(arquivo, 'index.html');
  fs.readFile(arquivo, (err, dados) => {
    if (err) { res.writeHead(404); res.end('não encontrado'); return; }
    res.writeHead(200, { 'Content-Type': TIPOS[path.extname(arquivo)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(dados);
  });
}).listen(PORTA, () => {
  console.log(`Servidor de teste em http://localhost:${PORTA}  (admin / admin123)`);
  console.log(`Ver a planilha simulada: http://localhost:${PORTA}/planilha`);
});
