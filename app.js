'use strict';

/* =========================================================================
 * Constantes
 * ========================================================================= */

const FORMAS = { dinheiro: 'Dinheiro', debito: 'Débito', credito: 'Crédito', pix: 'Pix', a_pagar: 'A pagar', ja_pago: 'Já pago' };
const FORMAS_PAGAS = ['dinheiro', 'debito', 'credito', 'pix'];
const MODOS = { normal: 'Venda', ficha_venda: 'Vender ficha', ficha_resgate: 'Resgatar ficha' };
// As categorias vêm do servidor (aba Categorias da administração). Esta lista só é usada se o
// cardápio guardado no aparelho for de antes das categorias existirem.
const CATEGORIAS_PADRAO = [['comida', 'Comidas'], ['bebida', 'Bebidas'], ['doce', 'Doces']];
const INTERVALO_SYNC = 30 * 1000;
const INTERVALO_STATUS = 60 * 1000;
const INTERVALO_CATALOGO = 10 * 60 * 1000;
const LOTE_ENVIO = 50;

/* =========================================================================
 * Armazenamento local
 * ========================================================================= */

const LS = {
  get(chave, padrao) {
    try {
      const v = localStorage.getItem(chave);
      return v === null ? padrao : JSON.parse(v);
    } catch (e) {
      return padrao;
    }
  },
  // Lança erro se não conseguir gravar (usado na fila de vendas, que não pode falhar em silêncio).
  set(chave, valor) {
    localStorage.setItem(chave, JSON.stringify(valor));
  },
  remove(chave) {
    try { localStorage.removeItem(chave); } catch (e) { /* ignora */ }
  }
};

function lerSessao() {
  try { return JSON.parse(sessionStorage.getItem('sessao_admin') || 'null'); } catch (e) { return null; }
}
function gravarSessao(s) {
  try {
    if (s) sessionStorage.setItem('sessao_admin', JSON.stringify(s));
    else sessionStorage.removeItem('sessao_admin');
  } catch (e) { /* ignora */ }
}

/* =========================================================================
 * Estado da tela
 * ========================================================================= */

const estado = {
  tela: null,
  operador: '',
  modo: 'normal',
  carrinho: [],            // [{ produto, qtd }]
  forma: null,
  entregue: '',
  ultimaVenda: null,
  sessao: lerSessao(),     // { sessao, usuario }
  aposLogin: 'admin',      // 'admin' | 'configurar'
  ponto: null,             // escolhido a cada início de turno (P1 ou P2)
  cliente: '',             // nome de quem está reservando (venda de ficha)
  reservas: null,          // reservas de hoje (todos os aparelhos e pontos), vindas do servidor
  reservasErro: '',
  reservasCarregando: false,
  reserva: null,           // reserva escolhida para resgatar
  busca: '',               // filtro da lista de reservas
  envio: null,             // { id, numero, contador, criado_em } da ficha/resgate em envio: "Tentar de novo" reusa, para não duplicar
  enviando: false,
  sincronizando: false,
  erroSync: '',
  semConexao: false,
  ultimoStatus: 0,
  ultimoCatalogo: 0,
  abaAdmin: 'resumo',
  toastAcao: null,
  folhaOk: null,
  admin: { produtos: null, categorias: null, aparelhos: null, admins: null, resumo: null, dataResumo: null, fech: null, dataFech: null, sujos: {} }
};

/* =========================================================================
 * Utilitários
 * ========================================================================= */

const $ = (sel) => document.querySelector(sel);

function esc(s) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function reais(c) {
  const n = Number(c) || 0;
  const s = (Math.abs(n) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (n < 0 ? '− ' : '') + 'R$ ' + s;
}

function reaisSinal(c) {
  if (!c) return reais(0);
  return (c > 0 ? '+ ' : '') + reais(c);
}

// "20" → 2000, "4,50" → 450, "1.234,50" → 123450. Retorna NaN se inválido.
function lerReais(txt) {
  let s = String(txt || '').replace(/R\$/i, '').replace(/\s/g, '');
  if (!s) return NaN;
  if (s.indexOf(',') >= 0) s = s.replace(/\./g, '').replace(',', '.');
  if (!/^\d+(\.\d{0,2})?$/.test(s)) return NaN;
  return Math.round(parseFloat(s) * 100);
}

function centavosParaCampo(c) {
  return (Number(c || 0) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function hoje() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
}

function agoraISO() {
  const d = new Date();
  const off = -d.getTimezoneOffset();
  const p = (n) => String(Math.floor(Math.abs(n))).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' +
    p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()) +
    (off >= 0 ? '+' : '-') + p(off / 60) + ':' + p(off % 60);
}

function hora(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return isNaN(d) ? '—' : d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

function dataHora(iso) {
  if (!iso) return 'nunca';
  const d = new Date(iso);
  if (isNaN(d)) return '—';
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) + ' ' + hora(iso);
}

function minutosDesde(iso) {
  if (!iso) return Infinity;
  return Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
}

function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
}

// Aviso rápido no rodapé. `acao` opcional: { rotulo, fn } vira um botão (ex.: Desfazer).
let toastTimer = null;
function toast(msg, tipo, acao) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(msg)}</span>` +
    (acao ? `<button class="link" data-acao="toast-acao">${esc(acao.rotulo)}</button>` : '');
  estado.toastAcao = acao ? acao.fn : null;
  el.className = 'toast ' + (tipo || '');
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; estado.toastAcao = null; }, (acao || tipo === 'erro') ? 6000 : 3500);
}

function formasPermitidas(tipo, ponto) {
  if (tipo === 'normal') return FORMAS_PAGAS.slice();
  if (tipo === 'ficha_venda') return ponto === 'P1' ? FORMAS_PAGAS.concat(['a_pagar']) : FORMAS_PAGAS.slice();
  if (tipo === 'ficha_resgate') return ponto === 'P1' ? ['ja_pago'].concat(FORMAS_PAGAS) : ['ja_pago'];
  return [];
}

/* =========================================================================
 * API
 * ========================================================================= */

async function api(acao, dados, auth) {
  const url = window.CONFIG && window.CONFIG.API_URL;
  if (!url || url.indexOf('COLE_AQUI') >= 0) {
    const e = new Error('Endereço do servidor não configurado (config.js).');
    e.rede = true;
    throw e;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  let resp;
  try {
    resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ acao, token: auth && auth.token, sessao: auth && auth.sessao, dados: dados || {} }),
      redirect: 'follow',
      signal: ctrl.signal
    });
  } catch (err) {
    const e = new Error('Sem conexão com o servidor.');
    e.rede = true;
    throw e;
  } finally {
    clearTimeout(timer);
  }
  let json;
  try {
    json = await resp.json();
  } catch (err) {
    const e = new Error('Resposta inválida do servidor.');
    e.rede = true;
    throw e;
  }
  if (!json.ok) {
    const e = new Error(json.erro || 'Erro no servidor.');
    e.servidor = true;
    e.codigo = json.codigo;
    throw e;
  }
  return json.dados;
}

function apiAparelho(acao, dados) {
  const ap = LS.get('aparelho', null);
  return api(acao, dados, { token: ap && ap.token });
}

async function apiAdmin(acao, dados) {
  try {
    return await api(acao, dados, { sessao: estado.sessao && estado.sessao.sessao });
  } catch (e) {
    if (e.codigo === 'sessao') {
      estado.sessao = null;
      gravarSessao(null);
      estado.aposLogin = 'admin';
      toast(e.message, 'erro');
      mostrar('login');
    }
    throw e;
  }
}

/* =========================================================================
 * Catálogo, fila e histórico
 * ========================================================================= */

function catalogo() {
  return LS.get('catalogo', { produtos: [], atualizado_em: '' });
}

async function atualizarCatalogo() {
  const fila = LS.get('fila_vendas', []);
  const dados = await apiAparelho('catalogo', { pendentes: fila.length });
  try { LS.set('catalogo', dados); } catch (e) { /* ignora */ }
  estado.ultimoCatalogo = Date.now();
  if (estado.tela === 'venda' && estado.carrinho.length === 0) renderVenda();
}

function historico() {
  const h = LS.get('historico', null);
  if (!h || h.data !== hoje()) return { data: hoje(), vendas: [] };
  return h;
}

function salvarHistorico(h) {
  try { LS.set('historico', h); } catch (e) { /* o histórico é só para consulta */ }
}

// Número do pedido: ponto + letra do aparelho + contador do dia deste aparelho (ex.: P1-A007).
// A letra garante que dois aparelhos no mesmo ponto nunca gerem o mesmo número.
function proximoNumero(ponto) {
  const c = LS.get('contador', null);
  const n = (c && c.data === hoje()) ? c.n + 1 : 1;
  const ap = LS.get('aparelho', {});
  return { numero: ponto + '-' + (ap.letra || '') + String(n).padStart(3, '0'), contador: { data: hoje(), n } };
}

// Reservas (fichas vendidas com nome) de hoje, de todos os aparelhos e pontos. Fichas só funcionam
// com internet: a lista vem sempre do servidor, que também impede retirar a mesma reserva duas vezes.
async function carregarReservas() {
  if (estado.reservasCarregando) return;
  estado.reservasCarregando = true;
  atualizarListaReservas();
  try {
    estado.reservas = (await apiAparelho('reservas', {})).reservas;
    estado.reservasErro = '';
  } catch (e) {
    estado.reservasErro = e.rede ? 'Sem internet.' : e.message;
  } finally {
    estado.reservasCarregando = false;
  }
  atualizarListaReservas();
  if (estado.tela === 'historico') renderHistorico();
}

function reservasAbertas() {
  return (estado.reservas || []).filter((r) => !r.retirada);
}

function semAcento(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

function textoItens(itens) {
  return itens.map((i) => i.quantidade + '× ' + esc(i.produto_nome)).join(', ');
}

/* =========================================================================
 * Sincronização
 * ========================================================================= */

async function sincronizar(forcarStatus) {
  const ap = LS.get('aparelho', null);
  if (!ap || estado.sincronizando) return;
  estado.sincronizando = true;
  atualizarAviso();
  let enviouAlgo = false;
  try {
    // 1) Vendas da fila
    let fila = LS.get('fila_vendas', []);
    while (fila.length) {
      const lote = fila.slice(0, LOTE_ENVIO).map(limparVenda);
      const r = await apiAparelho('registrar_vendas', { vendas: lote, pendentes: fila.length });
      const saem = new Set(r.aceitas.concat(r.duplicadas));
      const rejeitadas = new Map(r.rejeitadas.map((x) => [x.id, x.erro]));
      // Relê a fila: outra venda pode ter entrado enquanto esperava a resposta.
      fila = LS.get('fila_vendas', [])
        .filter((v) => !saem.has(v.id))
        .map((v) => (rejeitadas.has(v.id) ? Object.assign({}, v, { erro: rejeitadas.get(v.id) }) : v));
      LS.set('fila_vendas', fila);
      enviouAlgo = enviouAlgo || saem.size > 0;
      if (saem.size === 0) break; // só sobraram rejeitadas
    }

    // 2) Cancelamentos (só depois que a venda foi enviada)
    const naFila = new Set(LS.get('fila_vendas', []).map((v) => v.id));
    for (const c of LS.get('fila_cancelamentos', [])) {
      if (naFila.has(c.id)) continue;
      try {
        await apiAparelho('cancelar_venda', { id: c.id, motivo: c.motivo });
        finalizarCancelamento(c.id, null);
      } catch (e) {
        if (!e.servidor || e.codigo === 'aparelho') throw e;
        finalizarCancelamento(c.id, e.message);
      }
      enviouAlgo = true;
    }

    // 3) Status (informa as pendentes) e catálogo
    if (enviouAlgo || forcarStatus || Date.now() - estado.ultimoStatus > INTERVALO_STATUS) {
      const st = await apiAparelho('status', { pendentes: LS.get('fila_vendas', []).length, ponto: estado.ponto || undefined });
      estado.ultimoStatus = Date.now();
      // Guarda a letra do aparelho (aparelhos autorizados antes dela existir a recebem aqui).
      const apLocal = LS.get('aparelho', null);
      if (apLocal && st.aparelho && st.aparelho.letra && apLocal.letra !== st.aparelho.letra) {
        try { LS.set('aparelho', Object.assign(apLocal, { letra: st.aparelho.letra })); } catch (e) { /* ignora */ }
        if (estado.tela === 'venda' || estado.tela === 'turno') RENDER[estado.tela]();
      }
    }
    if (Date.now() - estado.ultimoCatalogo > INTERVALO_CATALOGO) await atualizarCatalogo();

    estado.erroSync = '';
    estado.semConexao = false;
  } catch (e) {
    if (e.rede) {
      estado.semConexao = true;
      estado.erroSync = '';
    } else {
      estado.semConexao = false;
      estado.erroSync = e.message;
    }
  } finally {
    estado.sincronizando = false;
    atualizarAviso();
    if (estado.tela === 'historico') renderHistorico();
    // A lista de reservas se atualiza junto com cada envio enquanto o modo "Resgatar ficha" está aberto.
    if (estado.tela === 'venda' && estado.modo === 'ficha_resgate') carregarReservas();
  }
}

function limparVenda(v) {
  const c = Object.assign({}, v);
  delete c.erro;
  return c;
}

function finalizarCancelamento(id, erro) {
  LS.set('fila_cancelamentos', LS.get('fila_cancelamentos', []).filter((c) => c.id !== id));
  const h = historico();
  const v = h.vendas.find((x) => x.id === id);
  if (v) {
    if (erro) {
      v.status = 'confirmada';
      v.erro_cancelamento = erro;
    } else {
      delete v.erro_cancelamento;
    }
    salvarHistorico(h);
  }
  if (erro) toast('Cancelamento recusado: ' + erro, 'erro');
}

function atualizarAviso() {
  const fila = LS.get('fila_vendas', []);
  const canc = LS.get('fila_cancelamentos', []);
  const rejeitadas = fila.filter((v) => v.erro).length;
  let texto, classe, botao = '';
  if (estado.erroSync) {
    texto = estado.erroSync;
    classe = 'erro';
    botao = 'Tentar de novo';
  } else if (rejeitadas) {
    texto = rejeitadas + (rejeitadas === 1 ? ' venda recusada' : ' vendas recusadas') + ' pelo servidor. Veja no Histórico.';
    classe = 'erro';
  } else if (fila.length) {
    texto = fila.length + (fila.length === 1 ? ' venda aguardando internet' : ' vendas aguardando internet');
    classe = 'pendente';
    botao = 'Enviar agora';
  } else if (canc.length) {
    texto = canc.length + (canc.length === 1 ? ' cancelamento aguardando internet' : ' cancelamentos aguardando internet');
    classe = 'pendente';
    botao = 'Enviar agora';
  } else if (estado.semConexao) {
    texto = 'Sem internet · nada pendente';
    classe = 'ok';
  } else {
    texto = 'Tudo enviado para a planilha';
    classe = 'ok';
  }
  if (estado.sincronizando) { texto += ' · enviando…'; botao = ''; }
  document.querySelectorAll('.aviso-sync').forEach((el) => {
    el.className = 'aviso-sync ' + classe + (el.dataset.solto ? ' solto' : '');
    el.innerHTML = `<span>${esc(texto)}</span>` +
      (botao ? `<button class="link" data-acao="sincronizar">${botao}</button>` : '');
  });
  const sc = $('#sync-confirmado');
  if (sc && estado.ultimaVenda) {
    const pendente = fila.some((v) => v.id === estado.ultimaVenda.id);
    sc.textContent = pendente
      ? (estado.sincronizando ? 'Salva no aparelho · enviando para a planilha…' : 'Salva no aparelho · será enviada quando houver internet')
      : 'Enviada para a planilha';
  }
}

/* =========================================================================
 * Peças comuns de tela
 * ========================================================================= */

const RENDER = {
  config: renderConfig,
  login: renderLogin,
  autorizar: renderAutorizar,
  turno: renderTurno,
  venda: renderVenda,
  pagamento: renderPagamento,
  confirmado: renderConfirmado,
  historico: renderHistorico,
  admin: renderAdmin
};

function mostrar(tela) {
  document.querySelectorAll('.tela').forEach((s) => { s.hidden = true; });
  estado.tela = tela;
  const el = $('#tela-' + tela);
  el.hidden = false;
  RENDER[tela]();
  window.scrollTo(0, 0);
  atualizarAviso();
}

// Logo do Centro Espiritualista Casa de Maria (imagem oficial recortada, fundo transparente).
// Decorativa: o nome já aparece em texto ao lado.
function logo(tam) {
  return `<img class="logo" src="icones/logo.png" width="${tam}" height="${tam}" alt="">`;
}

const NOME_PONTO = { P1: 'Médiuns', P2: 'Público' };

function rotuloAparelho() {
  const ap = LS.get('aparelho', {});
  return ap.letra ? 'Aparelho ' + ap.letra : (ap.nome || '');
}

function faixaSync(solto) {
  return `<div class="aviso-sync" role="status" ${solto ? 'data-solto="1"' : ''}></div>`;
}

/* ---------- Tema claro/escuro ---------- */
// Sem escolha salva, o app segue o tema do celular. O botão grava a escolha neste aparelho.

function temaAtual() {
  const t = document.documentElement.dataset.tema;
  if (t) return t;
  return window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'escuro' : 'claro';
}

function aplicarTema(t) {
  if (t === 'claro' || t === 'escuro') document.documentElement.dataset.tema = t;
  else delete document.documentElement.dataset.tema;
  const cor = temaAtual() === 'escuro' ? '#162323' : '#FFFFFF';
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute('content', cor));
  document.querySelectorAll('[data-acao="tema"]').forEach((b) => { b.outerHTML = botaoTema(); });
}

const ICONE_SOL = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4.5"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8"/></svg>';
const ICONE_LUA = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/></svg>';

// Mostra o tema atual; tocar troca para o outro.
function botaoTema() {
  const escuro = temaAtual() === 'escuro';
  return `<button class="btn btn-tema" data-acao="tema" aria-label="Tema ${escuro ? 'escuro' : 'claro'}. Toque para mudar para o tema ${escuro ? 'claro' : 'escuro'}">
    ${escuro ? ICONE_LUA : ICONE_SOL}<span>${escuro ? 'Escuro' : 'Claro'}</span></button>`;
}

function topoAtendente() {
  return `
    <header class="cab">
      ${logo(40)}
      <div class="quem"><b>${esc(estado.ponto)} · ${NOME_PONTO[estado.ponto] || ''}</b><span>${esc(estado.operador)} · ${esc(rotuloAparelho())}</span></div>
      ${botaoTema()}
      <button class="btn" data-acao="historico">Histórico</button>
      <button class="btn" data-acao="menu">Menu</button>
    </header>`;
}

/* ---------- Folha (dialog que sobe de baixo) ---------- */

function abrirFolha(html) {
  $('#folha-conteudo').innerHTML = html;
  const d = $('#folha');
  if (!d.open) d.showModal();
  const foco = d.querySelector('[autofocus]') || d.querySelector('input, textarea, button');
  if (foco) foco.focus();
}

function fecharFolha() {
  const d = $('#folha');
  if (d.open) d.close();
  estado.folhaOk = null;
}

// Confirmação para ações que não têm volta (revogar, desativar, sair sem salvar…).
function confirmar(opcoes) {
  estado.folhaOk = opcoes.onOk;
  abrirFolha(`
    <h2 id="folha-titulo">${esc(opcoes.titulo)}</h2>
    ${opcoes.texto ? `<p style="margin:0">${opcoes.texto}</p>` : ''}
    <button class="btn ${opcoes.perigo === false ? 'prim' : 'perigo'} grande w100" data-acao="folha-ok">${esc(opcoes.botao)}</button>
    <button class="btn w100" data-acao="fechar-folha" autofocus>${esc(opcoes.voltar || 'Voltar')}</button>`);
}

function avisoGrave(titulo, texto) {
  estado.folhaOk = null;
  abrirFolha(`
    <h2 id="folha-titulo">${esc(titulo)}</h2>
    <p class="alerta erro">${esc(texto)}</p>
    <button class="btn prim grande w100" data-acao="fechar-folha">Entendi</button>`);
}

/* =========================================================================
 * Tela 0: configurar aparelho, login e autorização
 * ========================================================================= */

function renderConfig() {
  $('#tela-config').innerHTML = `
    <div class="centro">
      <div class="marca-grande">
        ${logo(112)}
        <h1>Cantina Casa de Maria</h1>
        <p class="sutil" style="font-size:17px">Este aparelho ainda não pode registrar vendas. Peça a um administrador para autorizar.</p>
      </div>
      <button class="btn prim grande w100" data-acao="configurar-aparelho">Configurar este aparelho</button>
      <button class="btn w100" data-acao="abrir-admin">Entrar como administrador</button>
    </div>`;
}

function renderLogin() {
  const titulo = estado.aposLogin === 'configurar' ? 'Configurar aparelho' : 'Login de administrador';
  const ap = LS.get('aparelho', null);
  $('#tela-login').innerHTML = `
    <form class="centro" data-form="login" novalidate>
      <div class="marca-grande">${logo(72)}<h1>${titulo}</h1>
        ${estado.aposLogin === 'configurar' ? '<p class="sutil">Entre com um usuário de administrador.</p>' : ''}</div>
      <label class="campo">Usuário <input name="usuario" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>
      <label class="campo">Senha <input name="senha" type="password" autocomplete="current-password" required></label>
      <p class="erro-form" id="erro-login" role="alert" hidden></p>
      <button class="btn prim grande w100" type="submit">Entrar</button>
      <button class="btn w100" type="button" data-acao="${ap ? 'ir-venda' : 'ir-config'}">Voltar</button>
    </form>`;
}

async function enviarLogin(form) {
  const btn = form.querySelector('button[type=submit]');
  const erro = $('#erro-login');
  const usuario = form.usuario.value.trim();
  const senha = form.senha.value;
  form.usuario.removeAttribute('aria-invalid');
  form.senha.removeAttribute('aria-invalid');
  if (!usuario || !senha) {
    erro.textContent = 'Preencha o usuário e a senha.';
    erro.hidden = false;
    (usuario ? form.senha : form.usuario).setAttribute('aria-invalid', 'true');
    (usuario ? form.senha : form.usuario).focus();
    return;
  }
  btn.disabled = true;
  btn.textContent = 'Entrando…';
  try {
    const r = await api('login', { usuario, senha });
    estado.sessao = { sessao: r.sessao, usuario: r.usuario };
    gravarSessao(estado.sessao);
    mostrar(estado.aposLogin === 'configurar' ? 'autorizar' : 'admin');
  } catch (e) {
    erro.textContent = e.rede ? e.message + ' Confira a internet e tente de novo.' : e.message;
    erro.hidden = false;
    form.senha.setAttribute('aria-invalid', 'true');
    form.senha.select();
    btn.disabled = false;
    btn.textContent = 'Entrar';
  }
}

function renderAutorizar() {
  const ap = LS.get('aparelho', null);
  const fila = LS.get('fila_vendas', []);
  $('#tela-autorizar').innerHTML = `
    <header class="topo">
      <button class="btn" data-acao="${estado.sessao && estado.aposLogin === 'admin' ? 'ir-admin' : (ap ? 'ir-admin' : 'ir-config')}">← Voltar</button>
      <h1>Autorizar aparelho</h1>
    </header>
    <form class="corpo" data-form="autorizar" id="form-autorizar" novalidate>
      ${ap ? `<p class="alerta av">Este aparelho já está autorizado como <b>${esc(rotuloAparelho())} · ${esc(ap.nome)}</b>. Autorizar de novo substitui essa configuração e dá uma letra nova a ele.</p>` : ''}
      ${fila.length ? `<p class="alerta erro">Há ${fila.length} venda(s) não enviadas neste aparelho. Conecte à internet e envie antes de autorizar de novo.</p>` : ''}
      <label class="campo">Nome do aparelho <input name="nome" autocomplete="off" placeholder="Ex.: Celular da cantina 1…" value=""></label>
      <div class="cartao" style="text-align:center"><div class="rotulo">Este aparelho será o</div>
        <div class="destaque" id="proxima-letra">Aparelho …</div>
        <p class="sutil" style="margin:6px 0 0">A letra aparece no número dos pedidos (ex.: P1-A007) e nunca muda.</p></div>
      <p class="sutil" style="margin:0">O ponto (P1 ou P2) não fica preso ao aparelho: é escolhido em cada início de turno.</p>
      <p class="erro-form" id="erro-autorizar" role="alert" hidden></p>
    </form>
    <div class="rodape"><button class="btn prim grande w100" type="submit" form="form-autorizar" ${fila.length ? 'disabled' : ''}>Autorizar este aparelho</button></div>`;
  // Mostra a próxima letra (o servidor dá a letra seguinte à quantidade de aparelhos já autorizados).
  apiAdmin('aparelhos_listar').then((r) => {
    const el = $('#proxima-letra');
    if (el) el.textContent = 'Aparelho ' + letraDoIndice(r.aparelhos.length);
  }).catch(() => {
    const el = $('#proxima-letra');
    if (el) el.textContent = 'Aparelho (letra definida ao autorizar)';
  });
}

function letraDoIndice(i) {
  let n = i + 1, s = '';
  while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

async function enviarAutorizar(form) {
  const btn = $('#tela-autorizar .rodape button');
  const erro = $('#erro-autorizar');
  const nome = form.nome.value.trim();
  if (!nome) {
    erro.textContent = 'Dê um nome ao aparelho, por exemplo “Celular da cantina 1”.';
    erro.hidden = false;
    form.nome.setAttribute('aria-invalid', 'true');
    form.nome.focus();
    return;
  }
  btn.disabled = true;
  btn.textContent = 'Autorizando…';
  try {
    const r = await apiAdmin('aparelho_autorizar', { nome });
    LS.set('aparelho', { id: r.aparelho_id, nome: r.nome, letra: r.letra, token: r.token });
    try { LS.remove('contador'); } catch (e) { /* ignora */ }
    estado.admin.aparelhos = null;
    toast('Autorizado: Aparelho ' + r.letra + ' · ' + r.nome, 'ok');
    try { await atualizarCatalogo(); } catch (e) { toast('Autorizado, mas o cardápio não carregou: ' + e.message, 'erro'); }
    mostrar('turno');
  } catch (e) {
    if (e.codigo === 'sessao') return;
    erro.textContent = e.message;
    erro.hidden = false;
    btn.disabled = false;
    btn.textContent = 'Autorizar este aparelho';
  }
}

/* =========================================================================
 * Tela 1: início do turno
 * ========================================================================= */

// O ponto nunca vem marcado: precisa ser escolhido em cada início de turno.
function renderTurno() {
  const recentes = LS.get('operadores_recentes', []);
  estado.pontoTurno = null;
  $('#tela-turno').innerHTML = `
    <form class="centro" data-form="turno" novalidate>
      <div class="marca-grande">${logo(64)}<span class="sutil">${esc(rotuloAparelho())}</span></div>
      <label class="campo">Quem está atendendo? <input name="nome" autocomplete="off" autocapitalize="words" value="${esc(LS.get('operador', ''))}"></label>
      <p class="erro-campo" id="erro-turno" role="alert" hidden>Digite seu nome para começar.</p>
      ${recentes.length ? `<div class="chips"><span class="sutil" style="width:100%">Usados neste aparelho:</span>
        ${recentes.map((n) => `<button type="button" class="btn" data-acao="operador-recente" data-nome="${esc(n)}">${esc(n)}</button>`).join('')}</div>` : ''}
      <fieldset class="opcoes">
        <legend class="campo">Em qual ponto?</legend>
        <label class="ponto-op"><input type="radio" name="ponto" value="P1"><span><b>P1</b><br><span class="sutil">Médiuns</span></span></label>
        <label class="ponto-op"><input type="radio" name="ponto" value="P2"><span><b>P2</b><br><span class="sutil">Público de fora</span></span></label>
      </fieldset>
      <button class="btn prim grande w100" type="submit" id="btn-comecar" disabled>Começar a vender</button>
      <p class="sutil" id="dica-ponto" style="margin:-4px 0 0;text-align:center">Escolha o ponto para começar.</p>
      ${faixaSync(true)}
    </form>`;
}

function comecarTurno(nome, ponto) {
  estado.operador = nome;
  estado.ponto = ponto;
  estado.modo = 'normal';
  estado.carrinho = [];
  try {
    LS.set('operador', nome);
    const r = [nome].concat(LS.get('operadores_recentes', []).filter((n) => n.toLowerCase() !== nome.toLowerCase())).slice(0, 4);
    LS.set('operadores_recentes', r);
  } catch (err) { /* ignora */ }
  mostrar('venda');
  sincronizar(true); // informa ao servidor o ponto em que o aparelho está atendendo
}

function atualizarBotaoTurno(form) {
  const ponto = form.querySelector('input[name=ponto]:checked');
  const ok = !!ponto && !!form.nome.value.trim();
  $('#btn-comecar').disabled = !ok;
  $('#dica-ponto').textContent = !ponto ? 'Escolha o ponto para começar.' : (!form.nome.value.trim() ? 'Digite seu nome para começar.' : '');
}

/* =========================================================================
 * Tela 2: venda
 * ========================================================================= */

const TOTAL_ROTULO = { normal: 'Total do pedido', ficha_venda: 'Total das fichas', ficha_resgate: 'Itens a retirar' };
const COBRAR = {
  normal: ['Cobrar', 'prim'],
  ficha_venda: ['Cobrar fichas', 'ficha'],
  ficha_resgate: ['Registrar resgate', 'resg']
};
const FAIXA_MODO = {
  ficha_venda: 'VENDENDO FICHA · depois do pagamento, entregue o vale card',
  ficha_resgate: 'RESGATANDO FICHA · recolha o vale card e entregue os produtos'
};
const RESUMO_PREFIXO = { normal: '', ficha_venda: 'Reserva: ', ficha_resgate: 'Retirar: ' };

function qtdItens(lista) {
  const n = lista.reduce((s, i) => s + (i.qtd || i.quantidade || 0), 0);
  return n + (n === 1 ? ' item' : ' itens');
}

function renderVenda() {
  if (estado.modo === 'ficha_resgate') { renderResgate(); return; }
  const prods = catalogo().produtos || [];
  const cats = catalogo().categorias;
  const lista = cats && cats.length ? cats.map((c) => [c.id, c.nome]) : CATEGORIAS_PADRAO;
  const grupos = lista.map(([cat, titulo]) => {
    const itens = prods.filter((p) => p.categoria === cat);
    if (!itens.length) return '';
    return `<h2 class="cat">${esc(titulo)}</h2>
      <div class="grade">${itens.map((p) => `
        <div class="prod" data-prod="${esc(p.id)}">
          <button class="toque" data-acao="adicionar" data-id="${esc(p.id)}">
            <span class="nome">${esc(p.nome)}</span><span class="preco">${reais(p.preco_centavos)}</span>
          </button>
          <div class="lado" hidden>
            <span class="qtd"><b data-qtd="${esc(p.id)}"></b><span class="qtd-txt"> no pedido</span></span>
            <button class="menos" data-acao="remover" data-id="${esc(p.id)}" aria-label="Tirar 1 ${esc(p.nome)}">−</button>
          </div>
        </div>`).join('')}
      </div>`;
  }).join('');
  const [rotuloCobrar, classeCobrar] = COBRAR[estado.modo];

  $('#tela-venda').className = 'tela modo-' + estado.modo;
  $('#tela-venda').innerHTML = `
    ${topoAtendente()}
    ${faixaSync()}
    <nav class="modos" aria-label="Tipo de lançamento">
      ${Object.keys(MODOS).map((m) => `<button class="modo modo-${m} ${estado.modo === m ? 'sel' : ''}" aria-pressed="${estado.modo === m}" data-acao="modo" data-modo="${m}">${MODOS[m]}</button>`).join('')}
    </nav>
    ${FAIXA_MODO[estado.modo] ? `<div class="faixa-modo ${estado.modo}">${FAIXA_MODO[estado.modo]}</div>` : ''}
    <main class="produtos">
      ${grupos || '<p class="vazio">Nenhum produto carregado. Conecte à internet e toque em “Enviar agora” na faixa de cima.</p>'}
    </main>
    <footer class="barra">
      <div>
        <div class="resumo-pedido"><span id="barra-resumo"></span><button class="link" id="btn-limpar" data-acao="limpar">Limpar</button></div>
        <div class="linha-total">
          <div class="valor"><small>${TOTAL_ROTULO[estado.modo]}</small><b id="barra-total">R$ 0,00</b></div>
          <button id="btn-cobrar" class="btn ${classeCobrar} grande" data-acao="pagamento" disabled>${rotuloCobrar}</button>
        </div>
      </div>
    </footer>`;
  atualizarCarrinhoUI();
  atualizarAviso();
}

/* ---------- Resgatar ficha: lista de reservas (só com internet) ---------- */

function renderResgate() {
  $('#tela-venda').className = 'tela modo-ficha_resgate';
  $('#tela-venda').innerHTML = `
    ${topoAtendente()}
    ${faixaSync()}
    <nav class="modos" aria-label="Tipo de lançamento">
      ${Object.keys(MODOS).map((m) => `<button class="modo modo-${m} ${estado.modo === m ? 'sel' : ''}" aria-pressed="${estado.modo === m}" data-acao="modo" data-modo="${m}">${MODOS[m]}</button>`).join('')}
    </nav>
    <div class="faixa-modo ficha_resgate">${FAIXA_MODO.ficha_resgate}</div>
    <main class="produtos reservas">
      <label class="campo busca">Buscar pelo nome ou pedido
        <input id="busca-reservas" type="search" autocomplete="off" placeholder="Ex.: Maria, B010…" value="${esc(estado.busca)}"></label>
      <div id="lista-reservas" aria-live="polite"></div>
    </main>`;
  atualizarListaReservas();
  atualizarAviso();
}

function atualizarListaReservas() {
  const el = $('#lista-reservas');
  if (!el) return;
  const busca = $('#tela-venda .busca');
  if (estado.reservasErro) {
    if (busca) busca.hidden = true;
    el.innerHTML = `<div class="sem-rede">
        <h2>O resgate de fichas precisa de internet</h2>
        <p class="sutil">${esc(estado.reservasErro)} Sem a lista, não dá para saber se a reserva já foi retirada em outro aparelho.</p>
        <button class="btn prim grande w100" data-acao="atualizar-reservas" ${estado.reservasCarregando ? 'disabled' : ''}>${estado.reservasCarregando ? 'Tentando…' : 'Tentar de novo'}</button>
      </div>`;
    return;
  }
  if (busca) busca.hidden = false;
  if (estado.reservas === null) {
    el.innerHTML = '<p class="vazio" role="status">Carregando reservas…</p>';
    return;
  }
  const abertas = reservasAbertas();
  const termo = semAcento(estado.busca).trim();
  const lista = termo ? abertas.filter((r) => semAcento(r.cliente + ' ' + r.numero_pedido).indexOf(termo) >= 0) : abertas;
  const qtd = abertas.length;
  el.innerHTML = `
    <div class="contagem"><span>${qtd ? qtd + (qtd === 1 ? ' reserva aguardando retirada' : ' reservas aguardando retirada') : 'Nenhuma reserva aguardando retirada'}</span>
      <button class="link" data-acao="atualizar-reservas" ${estado.reservasCarregando ? 'disabled' : ''}>${estado.reservasCarregando ? 'Atualizando…' : 'Atualizar'}</button></div>
    ${termo && !lista.length ? `<p class="vazio">Nenhuma reserva com “${esc(estado.busca)}”.</p>` : ''}
    ${lista.map((r) => {
      const deve = !r.paga;
      return `<button class="res ${deve ? 'apagar' : ''}" data-acao="abrir-reserva" data-id="${esc(r.id)}">
        <span class="l"><span class="quem-res">${esc(r.cliente)}</span>${deve ? `<span class="tag pendente">A pagar · ${reais(r.total_centavos)}</span>` : '<span class="tag ok">Paga</span>'}</span>
        <span class="itens-res">${textoItens(r.itens)}</span>
        <span class="sutil">${esc(r.numero_pedido)} · ${hora(r.criado_em)} · vendida no ${esc(r.ponto)}</span>
      </button>`;
    }).join('')}`;
}

function acharReserva(id) {
  return (estado.reservas || []).find((r) => r.id === id) || null;
}

// Reserva paga: folha com os itens e só "Confirmar resgate". Reserva a pagar: tela de pagamento.
function abrirReserva(id) {
  const r = acharReserva(id);
  if (!r || r.retirada) { carregarReservas(); return; }
  estado.reserva = r;
  estado.envio = null;
  if (!r.paga) {
    estado.forma = null;
    estado.entregue = '';
    mostrar('pagamento');
    return;
  }
  estado.folhaOk = null;
  abrirFolha(`
    <div class="rotulo">Resgatar a reserva de</div>
    <h2 id="folha-titulo" class="nome-grande">${esc(r.cliente)}</h2>
    <ul class="itens-g">${r.itens.map((i) => `<li>${i.quantidade}× ${esc(i.produto_nome)}</li>`).join('')}</ul>
    <p class="sutil" style="margin:0">${esc(r.numero_pedido)} · ${hora(r.criado_em)} · paga com ${FORMAS[r.forma_pagamento] || '—'}</p>
    <div class="troco neutro">Já paga · nada a cobrar<b>R$ 0,00</b></div>
    <button class="btn resg grande w100" data-acao="confirmar-resgate">Confirmar resgate</button>
    <button class="btn w100" data-acao="fechar-folha" autofocus>Voltar à lista</button>`);
}

function totalCarrinho() {
  return estado.carrinho.reduce((s, i) => s + i.qtd * i.produto.preco_centavos, 0);
}

// Valor da tela de pagamento: o pedido, ou a reserva que está sendo retirada.
function totalPagamento() {
  return estado.modo === 'ficha_resgate' && estado.reserva ? estado.reserva.total_centavos : totalCarrinho();
}

function atualizarCarrinhoUI() {
  document.querySelectorAll('[data-prod]').forEach((el) => {
    const item = estado.carrinho.find((i) => i.produto.id === el.dataset.prod);
    el.classList.toggle('sel', !!item);
    el.querySelector('.lado').hidden = !item;
    if (item) el.querySelector('[data-qtd]').textContent = item.qtd;
    const nome = el.querySelector('.nome').textContent;
    const preco = el.querySelector('.preco').textContent;
    el.querySelector('.toque').setAttribute('aria-label',
      nome + ', ' + preco + (item ? ', ' + item.qtd + ' no pedido' : '') + '. Toque para somar 1');
  });
  const resumo = $('#barra-resumo');
  if (!resumo) return;
  resumo.textContent = estado.carrinho.length
    ? RESUMO_PREFIXO[estado.modo] + estado.carrinho.map((i) => i.qtd + '× ' + i.produto.nome).join(' · ')
    : 'Toque nos produtos para montar o pedido';
  $('#btn-limpar').hidden = estado.carrinho.length === 0;
  // No resgate a barra mostra quantos itens saem, não dinheiro (o valor só aparece se houver algo a cobrar).
  $('#barra-total').textContent = estado.modo === 'ficha_resgate' ? qtdItens(estado.carrinho) : reais(totalCarrinho());
  $('#btn-cobrar').disabled = estado.carrinho.length === 0;
}

function adicionar(id) {
  const p = (catalogo().produtos || []).find((x) => x.id === id);
  if (!p) return;
  const item = estado.carrinho.find((i) => i.produto.id === id);
  if (item) item.qtd++;
  else estado.carrinho.push({ produto: p, qtd: 1 });
  atualizarCarrinhoUI();
}

function remover(id) {
  const item = estado.carrinho.find((i) => i.produto.id === id);
  if (!item) return;
  item.qtd--;
  if (item.qtd <= 0) estado.carrinho = estado.carrinho.filter((i) => i !== item);
  atualizarCarrinhoUI();
}

function limparPedido() {
  const antes = estado.carrinho.map((i) => ({ produto: i.produto, qtd: i.qtd }));
  estado.carrinho = [];
  atualizarCarrinhoUI();
  toast('Pedido limpo', '', {
    rotulo: 'Desfazer',
    fn: () => {
      estado.carrinho = antes;
      if (estado.tela === 'venda') atualizarCarrinhoUI();
    }
  });
}

/* =========================================================================
 * Tela 3: pagamento
 * ========================================================================= */

const ORDEM_FORMAS = ['ja_pago', 'dinheiro', 'pix', 'debito', 'credito', 'a_pagar'];
const TITULO_PAGAMENTO = { normal: 'Pagamento', ficha_venda: 'Pagamento das fichas', ficha_resgate: 'Resgate · a pagar' };
const CONFIRMAR = {
  normal: ['Confirmar venda', 'prim'],
  ficha_venda: ['Confirmar fichas', 'ficha'],
  ficha_resgate: ['Confirmar resgate', 'resg']
};

function nomeCliente() {
  return String(estado.cliente || '').trim().replace(/\s+/g, ' ');
}

// Venda comum, venda de ficha (com o nome de quem reserva) ou resgate de reserva "a pagar".
// A reserva já paga não passa por aqui: é confirmada direto na folha da lista.
function renderPagamento() {
  const ponto = estado.ponto;
  const resgate = estado.modo === 'ficha_resgate';
  const reserva = estado.reserva;
  if (resgate && !reserva) { mostrar('venda'); return; }
  const formas = (resgate ? FORMAS_PAGAS.slice() : formasPermitidas(estado.modo, ponto))
    .sort((a, b) => ORDEM_FORMAS.indexOf(a) - ORDEM_FORMAS.indexOf(b));
  if (formas.indexOf(estado.forma) < 0) estado.forma = null;
  const total = totalPagamento();
  const notas = [1000, 2000, 5000, 10000].filter((v) => v > total).slice(0, 3);
  const [rotulo, classe] = CONFIRMAR[estado.modo];
  const cartao = ['debito', 'credito', 'pix'].indexOf(estado.forma) >= 0;
  const rodape = estado.forma === 'a_pagar' ? rotulo + ' · a pagar' : rotulo + ' · ' + reais(total);
  const linhas = resgate
    ? reserva.itens.map((i) => `<div class="linha"><span>${i.quantidade}× ${esc(i.produto_nome)}</span><span class="n">${reais(i.quantidade * i.preco_unitario_centavos)}</span></div>`).join('')
    : estado.carrinho.map((i) => `<div class="linha"><span>${i.qtd}× ${esc(i.produto.nome)}</span><span class="n">${reais(i.qtd * i.produto.preco_centavos)}</span></div>`).join('');

  $('#tela-pagamento').className = 'tela modo-' + estado.modo;
  $('#tela-pagamento').innerHTML = `
    <header class="topo">${resgate
      ? '<button class="btn" data-acao="voltar-lista">← Voltar à lista</button>'
      : '<button class="btn" data-acao="ir-venda">← Voltar ao pedido</button>'}<h1>${TITULO_PAGAMENTO[estado.modo]}</h1></header>
    ${FAIXA_MODO[estado.modo] ? `<div class="faixa-modo ${estado.modo}">${FAIXA_MODO[estado.modo]}</div>` : ''}
    <div class="corpo">
      ${estado.modo === 'ficha_venda' ? `
        <label class="campo">Nome de quem está reservando
          <input id="campo-cliente" autocomplete="off" autocapitalize="words" spellcheck="false" maxlength="60" placeholder="Ex.: Maria Souza…" value="${esc(estado.cliente)}"></label>` : ''}
      ${resgate ? `
        <div class="cartao" style="padding:10px 14px"><div class="rotulo">Reserva de</div><div class="nome-reserva">${esc(reserva.cliente)}</div>
          ${linhas}<div class="sutil">${esc(reserva.numero_pedido)} · ${hora(reserva.criado_em)} · ficou a pagar</div></div>
        <div class="total-g" style="font-size:36px">Cobrar ${reais(total)}</div>`
      : `<div class="cartao" style="padding:6px 14px">${linhas}</div>
        <div class="total-g">${reais(total)}</div>`}
      <h2 class="pergunta" id="pergunta-forma">${resgate ? 'Como vai pagar agora?' : 'Como o cliente vai pagar?'}</h2>
      <div class="formas" role="radiogroup" aria-labelledby="pergunta-forma">
        ${formas.map((f) => `<button class="forma forma-${f} ${estado.forma === f ? 'sel' : ''}" role="radio" aria-checked="${estado.forma === f}" data-acao="forma" data-forma="${f}">${FORMAS[f]}</button>`).join('')}
      </div>
      ${estado.forma === 'a_pagar' ? '<p class="alerta av">Fica <b>a pagar</b>: o pagamento é feito hoje, na retirada.</p>' : ''}
      ${cartao ? `<p class="alerta info">Cobre <b>${reais(total)}</b> na maquininha do ${esc(ponto)}.</p>` : ''}
      ${estado.forma === 'dinheiro' ? `
        <div class="dinheiro">
          <label class="campo">${resgate ? 'Quanto entregou?' : 'Quanto o cliente entregou?'}
            <input id="campo-entregue" inputmode="decimal" autocomplete="off" placeholder="Ex.: 20,00…" value="${esc(estado.entregue)}" aria-describedby="troco">
          </label>
        </div>
        <div class="atalhos">
          <button class="btn" data-acao="entregue" data-valor="${total}">Exato</button>
          ${notas.map((v) => `<button class="btn" data-acao="entregue" data-valor="${v}">${reais(v).replace(',00', '')}</button>`).join('')}
        </div>
        <div class="troco" id="troco" aria-live="polite" hidden></div>` : ''}
      ${estado.modo !== 'normal' ? '<p class="sutil" style="margin:0;text-align:center">Fichas só são registradas com internet.</p>' : ''}
    </div>
    <div class="rodape"><button id="btn-confirmar" class="btn ${classe} grande w100" data-acao="confirmar" disabled>${rodape}</button></div>`;
  atualizarPagamentoUI();
}

function atualizarPagamentoUI() {
  const total = totalPagamento();
  const resgate = estado.modo === 'ficha_resgate';
  let ok = !!estado.forma && (resgate ? !!estado.reserva : estado.carrinho.length > 0);
  if (estado.modo === 'ficha_venda' && !nomeCliente()) ok = false;
  if (estado.enviando) ok = false;
  if (estado.forma === 'dinheiro') {
    const entregue = lerReais(estado.entregue);
    const troco = $('#troco');
    const campo = $('#campo-entregue');
    if (isNaN(entregue)) {
      troco.hidden = true;
      campo.removeAttribute('aria-invalid');
      ok = false;
    } else if (entregue < total) {
      troco.hidden = false;
      troco.className = 'troco falta';
      troco.innerHTML = 'Faltam<b>' + reais(total - entregue) + '</b>';
      campo.setAttribute('aria-invalid', 'true');
      ok = false;
    } else {
      troco.hidden = false;
      troco.className = 'troco';
      troco.innerHTML = 'Devolver de troco<b>' + reais(entregue - total) + '</b>';
      campo.removeAttribute('aria-invalid');
    }
  }
  const btn = $('#btn-confirmar');
  if (btn) btn.disabled = !ok;
}

function confirmarVenda() {
  if (estado.modo === 'ficha_venda') { enviarFicha(); return; }
  if (estado.modo === 'ficha_resgate') { enviarResgate(estado.forma); return; }
  const ap = LS.get('aparelho', null);
  if (!ap || !estado.forma || !estado.carrinho.length) return;
  if (!estado.ponto) { mostrar('turno'); return; }
  const total = totalCarrinho();
  const dinheiro = estado.forma === 'dinheiro';
  const entregue = dinheiro ? lerReais(estado.entregue) : null;
  if (dinheiro && (isNaN(entregue) || entregue < total)) return;
  const num = proximoNumero(estado.ponto);
  const venda = {
    id: uuid(),
    numero_pedido: num.numero,
    criado_em: agoraISO(),
    ponto: estado.ponto,
    operador: estado.operador,
    tipo: 'normal',
    forma_pagamento: estado.forma,
    total_centavos: total,
    valor_recebido_centavos: total,
    dinheiro_entregue_centavos: dinheiro ? entregue : null,
    troco_centavos: dinheiro ? entregue - total : null,
    itens: itensDoCarrinho()
  };
  // A venda comum vai para a fila local ANTES de qualquer envio (funciona sem internet).
  try {
    const fila = LS.get('fila_vendas', []);
    fila.push(venda);
    LS.set('fila_vendas', fila);
  } catch (e) {
    avisoGrave('A venda NÃO foi registrada', 'Não foi possível salvar a venda neste aparelho. Toque em Entendi e confirme de novo. Se repetir, avise um administrador.');
    return;
  }
  try { LS.set('contador', num.contador); } catch (e) { /* ignora */ }
  const h = historico();
  h.vendas.push(Object.assign({ status: 'confirmada' }, venda));
  salvarHistorico(h);
  limparPosVenda(venda);
  mostrar('confirmado');
  sincronizar();
}

function itensDoCarrinho() {
  return estado.carrinho.map((i) => ({
    produto_id: i.produto.id,
    produto_nome: i.produto.nome,
    categoria: i.produto.categoria,
    quantidade: i.qtd,
    preco_unitario_centavos: i.produto.preco_centavos
  }));
}

function limparPosVenda(venda) {
  estado.ultimaVenda = venda;
  estado.carrinho = [];
  estado.forma = null;
  estado.entregue = '';
  estado.cliente = '';
  estado.reserva = null;
  estado.busca = '';
  estado.envio = null;
  estado.enviando = false;
  estado.modo = 'normal';  // R13: volta para o modo Venda
}

/* ---------- Fichas: registradas direto na planilha (só com internet) ---------- */

// Na primeira tentativa cria id, número e hora; "Tentar de novo" reusa os mesmos, e a planilha
// reconhece o reenvio em vez de duplicar. O número é gasto já na primeira tentativa.
function baseEnvio() {
  if (!estado.envio) {
    const num = proximoNumero(estado.ponto);
    try { LS.set('contador', num.contador); } catch (e) { /* ignora */ }
    estado.envio = { id: uuid(), numero: num.numero, criado_em: agoraISO() };
  }
  return estado.envio;
}

function marcarEnviando(sim) {
  document.querySelectorAll('#btn-confirmar, [data-acao="confirmar-resgate"]').forEach((b) => {
    if (sim) {
      b.dataset.texto = b.textContent;
      b.textContent = 'Registrando na planilha…';
      b.disabled = true;
    } else if (b.dataset.texto) {
      b.textContent = b.dataset.texto;
      b.disabled = false;
    }
  });
  if (!sim && estado.tela === 'pagamento') atualizarPagamentoUI();
}

async function enviarOnline(chamada, aoConcluir, falha) {
  estado.enviando = true;
  marcarEnviando(true);
  try {
    await chamada();
  } catch (e) {
    estado.enviando = false;
    marcarEnviando(false);
    estado.folhaOk = null;
    if (e.rede) {
      abrirFolha(`
        <h2 id="folha-titulo">Sem internet: ${esc(falha.titulo)}</h2>
        <p class="alerta erro">${esc(falha.texto)}</p>
        <button class="btn prim grande w100" data-acao="${falha.repetir}">Tentar de novo</button>
        <button class="btn w100" data-acao="fechar-folha">Voltar</button>`);
    } else if (/já foi retirada/.test(e.message)) {
      abrirFolha(`
        <h2 id="folha-titulo">Esta reserva já foi retirada</h2>
        <p class="alerta erro">${esc(e.message)} Não entregue os produtos de novo.</p>
        <button class="btn prim grande w100" data-acao="voltar-lista">Voltar à lista</button>`);
    } else {
      abrirFolha(`
        <h2 id="folha-titulo">${esc(falha.titulo.charAt(0).toUpperCase() + falha.titulo.slice(1))}</h2>
        <p class="alerta erro">${esc(e.message)}</p>
        <button class="btn prim grande w100" data-acao="fechar-folha">Entendi</button>`);
    }
    return;
  }
  aoConcluir();
}

function concluirOnline(venda) {
  const h = historico();
  h.vendas.push(Object.assign({ status: 'confirmada', online: true }, venda));
  salvarHistorico(h);
  limparPosVenda(venda);
  fecharFolha();
  mostrar('confirmado');
  carregarReservas();
}

function enviarFicha() {
  const ap = LS.get('aparelho', null);
  if (!ap || !estado.forma || !estado.carrinho.length || estado.enviando) return;
  if (!estado.ponto) { mostrar('turno'); return; }
  const cliente = nomeCliente();
  if (!cliente) return;
  const total = totalCarrinho();
  const dinheiro = estado.forma === 'dinheiro';
  const entregue = dinheiro ? lerReais(estado.entregue) : null;
  if (dinheiro && (isNaN(entregue) || entregue < total)) return;
  const b = baseEnvio();
  const venda = {
    id: b.id,
    numero_pedido: b.numero,
    criado_em: b.criado_em,
    ponto: estado.ponto,
    operador: estado.operador,
    cliente,
    tipo: 'ficha_venda',
    forma_pagamento: estado.forma,
    total_centavos: total,
    valor_recebido_centavos: estado.forma === 'a_pagar' ? 0 : total,
    dinheiro_entregue_centavos: dinheiro ? entregue : null,
    troco_centavos: dinheiro ? entregue - total : null,
    itens: itensDoCarrinho()
  };
  enviarOnline(() => apiAparelho('registrar_ficha', { venda }), () => concluirOnline(venda), {
    titulo: 'a reserva NÃO foi registrada',
    texto: 'Não entregue os vale cards. Se o cliente já pagou no Pix ou no cartão, toque em “Tentar de novo” assim que a internet voltar.',
    repetir: 'confirmar'
  });
}

function enviarResgate(forma) {
  const r = estado.reserva;
  if (!r || estado.enviando || !forma) return;
  if (!estado.ponto) { mostrar('turno'); return; }
  const total = r.total_centavos;
  const dinheiro = forma === 'dinheiro';
  const entregue = dinheiro ? lerReais(estado.entregue) : null;
  if (dinheiro && (isNaN(entregue) || entregue < total)) return;
  const pagaAgora = FORMAS_PAGAS.indexOf(forma) >= 0;
  const b = baseEnvio();
  const dados = {
    id: b.id, numero_pedido: b.numero, criado_em: b.criado_em, ponto: estado.ponto, operador: estado.operador,
    reserva_id: r.id, forma_pagamento: forma, dinheiro_entregue_centavos: dinheiro ? entregue : null
  };
  const venda = {
    id: b.id,
    numero_pedido: b.numero,
    criado_em: b.criado_em,
    ponto: estado.ponto,
    operador: estado.operador,
    cliente: r.cliente,
    reserva_id: r.id,
    reserva_numero: r.numero_pedido,
    tipo: 'ficha_resgate',
    forma_pagamento: forma,
    total_centavos: total,
    valor_recebido_centavos: pagaAgora ? total : 0,
    dinheiro_entregue_centavos: dinheiro ? entregue : null,
    troco_centavos: dinheiro ? entregue - total : null,
    itens: r.itens.map((i) => ({
      produto_id: i.produto_id, produto_nome: i.produto_nome, categoria: i.categoria,
      quantidade: i.quantidade, preco_unitario_centavos: i.preco_unitario_centavos
    }))
  };
  enviarOnline(() => apiAparelho('resgatar_reserva', dados), () => concluirOnline(venda), {
    titulo: 'o resgate NÃO foi registrado',
    texto: 'Não entregue os produtos ainda. Toque em “Tentar de novo” assim que a internet voltar.',
    repetir: r.paga ? 'confirmar-resgate' : 'confirmar'
  });
}

/* =========================================================================
 * Tela 4: venda registrada
 * ========================================================================= */

const TITULO_CONFIRMADO = { normal: 'Venda registrada', ficha_venda: 'Reserva registrada', ficha_resgate: 'Resgate registrado' };

function renderConfirmado() {
  const v = estado.ultimaVenda;
  if (!v) { mostrar('venda'); return; }
  const n = v.itens.reduce((s, i) => s + i.quantidade, 0);
  const cards = n + ' vale card' + (n === 1 ? '' : 's');
  let faixa = '';
  let cabeca = `<div><div class="rotulo">Pedido</div><div class="num-pedido">${esc(v.numero_pedido)}</div></div>`;
  if (v.tipo === 'ficha_venda') {
    cabeca = `<div><div class="rotulo">Reserva de</div><div class="nome-grande">${esc(v.cliente)}</div><div class="sutil">Pedido ${esc(v.numero_pedido)}</div></div>`;
    faixa = `<div class="faixa-modo ficha_venda grande">Entregar ${cards} e separar no expositor: ${v.itens.map((i) => i.quantidade + ' ' + esc(i.produto_nome.toLowerCase())).join(', ')}</div>`;
  } else if (v.tipo === 'ficha_resgate') {
    cabeca = `<div><div class="rotulo">Entregar para</div><div class="nome-grande">${esc(v.cliente)}</div><div class="sutil">Pedido ${esc(v.numero_pedido)}</div></div>`;
    faixa = `<div class="faixa-modo ficha_resgate grande">Recolha ${cards} e entregue os produtos</div>`;
  }
  let pagto = reais(v.total_centavos) + ' · ' + FORMAS[v.forma_pagamento];
  if (v.forma_pagamento === 'a_pagar') pagto = reais(v.total_centavos) + ' · <b>A pagar</b> (paga na retirada)';
  else if (v.forma_pagamento === 'ja_pago') pagto = 'Reserva já paga · nada a cobrar';
  $('#tela-confirmado').className = 'tela';
  $('#tela-confirmado').innerHTML = `
    <div class="corpo confirmado">
      <div class="ok-circulo ${v.tipo === 'ficha_resgate' ? 'resg' : ''}"><svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg></div>
      <h1 role="status">${TITULO_CONFIRMADO[v.tipo]}</h1>
      ${cabeca}
      ${faixa}
      <ul class="itens-g">${v.itens.map((i) => `<li>${i.quantidade}× ${esc(i.produto_nome)}</li>`).join('')}</ul>
      <p class="sutil" style="font-size:17px;margin:0">${pagto}</p>
      ${v.forma_pagamento === 'dinheiro' ? `<div class="troco">Devolver de troco<b>${reais(v.troco_centavos)}</b></div>` : ''}
      <p class="sutil" id="sync-confirmado" style="margin:0">${v.online ? 'Registrada na planilha' : ''}</p>
    </div>
    <div class="rodape"><button class="btn prim grande w100" data-acao="nova-venda">Nova venda</button></div>`;
}

/* =========================================================================
 * Tela 5: histórico do dia
 * ========================================================================= */

function renderHistorico() {
  const h = historico();
  const naFila = new Map(LS.get('fila_vendas', []).map((v) => [v.id, v]));
  const cancPend = new Set(LS.get('fila_cancelamentos', []).map((c) => c.id));
  const vendas = h.vendas.slice().reverse();
  const conf = h.vendas.filter((v) => v.status !== 'cancelada');
  const totalDia = conf.reduce((s, v) => s + v.valor_recebido_centavos, 0);
  // Situação das reservas (retirada, paga) vem da lista do servidor, quando há internet.
  const reservas = new Map((estado.reservas || []).map((r) => [r.id, r]));

  $('#tela-historico').className = 'tela';
  $('#tela-historico').innerHTML = `
    <header class="topo"><button class="btn" data-acao="ir-venda">← Venda</button><h1>Vendas de hoje</h1></header>
    ${faixaSync()}
    <div class="corpo">
      <div class="dupla">
        <div class="cartao"><div class="rotulo">Vendas</div><div class="destaque">${conf.length}</div></div>
        <div class="cartao"><div class="rotulo">Recebido neste aparelho</div><div class="destaque">${reais(totalDia)}</div></div>
      </div>
      ${vendas.length ? '' : '<p class="vazio">Nenhuma venda hoje neste aparelho.</p>'}
      <ul class="historico">
        ${vendas.map((v) => {
          const fila = naFila.get(v.id);
          const cancelada = v.status === 'cancelada';
          let situacao;
          if (cancelada) situacao = cancPend.has(v.id) ? '<span class="tag pendente">Cancelamento aguardando internet</span>' : '';
          else if (fila && fila.erro) situacao = '<span class="tag erro">Recusada: ' + esc(fila.erro) + '</span>';
          else if (fila) situacao = '<span class="tag pendente">Aguardando internet</span>';
          else situacao = '<span class="tag ok">Enviada</span>';
          let forma = FORMAS[v.forma_pagamento];
          if (v.tipo === 'ficha_venda') {
            forma += ' · <b>' + esc(v.cliente) + '</b>';
            const r = reservas.get(v.id);
            if (r && !cancelada) {
              forma += r.retirada
                ? ` <span class="tag ok">Retirada às ${hora(r.resgate.criado_em)}</span>`
                : ' <span class="tag pendente">Aguardando retirada</span>';
              if (r.a_pagar) forma += r.paga ? ' <span class="tag ok">Paga na retirada</span>' : '';
            }
          } else if (v.tipo === 'ficha_resgate' && v.cliente) {
            forma = (v.reserva_numero ? `Reserva de <b>${esc(v.cliente)}</b> (${esc(v.reserva_numero)})` : `Reserva de <b>${esc(v.cliente)}</b>`) +
              ' · ' + FORMAS[v.forma_pagamento];
          }
          const valor = v.forma_pagamento === 'ja_pago' ? 'Ficha já paga' : reais(v.total_centavos);
          return `
          <li class="venda ${cancelada ? 'cancelada' : ''}">
            <div class="l1"><b>${esc(v.numero_pedido)}</b><span class="sutil">${hora(v.criado_em)}</span>
              ${cancelada ? '<span class="tag cancelada">Cancelada</span>' : (v.tipo !== 'normal' ? `<span class="tag ${v.tipo}">${v.tipo === 'ficha_venda' ? 'Venda de ficha' : 'Resgate de ficha'}</span>` : '')}
              <span class="total-venda n">${valor}</span></div>
            <div class="itens">${v.itens.map((i) => i.quantidade + '× ' + esc(i.produto_nome)).join(', ')}</div>
            <div class="sutil">${forma} · ${esc(v.operador)} ${situacao ? '· ' + situacao : ''}</div>
            ${v.motivo_cancelamento ? `<div class="sutil">Motivo: ${esc(v.motivo_cancelamento)}</div>` : ''}
            ${v.erro_cancelamento ? `<p class="alerta erro">Cancelamento recusado: ${esc(v.erro_cancelamento)}</p>` : ''}
            ${!cancelada ? `<button class="btn contorno-perigo" data-acao="cancelar" data-id="${esc(v.id)}" aria-label="Cancelar a venda ${esc(v.numero_pedido)}">Cancelar esta venda…</button>` : ''}
          </li>`;
        }).join('')}
      </ul>
    </div>`;
  atualizarAviso();
}

const MOTIVOS = ['Lançada errado', 'Cliente desistiu', 'Forma de pagamento errada'];

function pedirCancelamento(id) {
  const v = historico().vendas.find((x) => x.id === id);
  if (!v) return;
  // Reserva já retirada não pode ser cancelada antes do resgate (a planilha também confere).
  const r = v.tipo === 'ficha_venda' ? acharReserva(v.id) : null;
  if (r && r.retirada) {
    estado.folhaOk = null;
    abrirFolha(`
      <h2 id="folha-titulo">Não dá para cancelar a reserva ${esc(v.numero_pedido)}</h2>
      <p class="alerta av">A reserva de ${esc(r.cliente)} já foi retirada (pedido ${esc(r.resgate.numero_pedido)}). Para desfazer, cancele primeiro o resgate; depois a reserva pode ser cancelada.</p>
      <button class="btn prim grande w100" data-acao="fechar-folha">Entendi</button>`);
    return;
  }
  const tipo = v.tipo === 'ficha_venda' ? ' · Venda de ficha' : v.tipo === 'ficha_resgate' ? ' · Resgate de ficha' : '';
  const quem = v.cliente ? ' · ' + esc(v.cliente) : '';
  const naMaquininha = ['debito', 'credito', 'pix'].indexOf(v.forma_pagamento) >= 0;
  estado.folhaOk = null;
  abrirFolha(`
    <form data-form="cancelar" data-id="${esc(id)}" style="display:flex;flex-direction:column;gap:12px" novalidate>
      <h2 id="folha-titulo">Cancelar a venda ${esc(v.numero_pedido)}?</h2>
      <div class="cartao" style="padding:10px 12px">${v.itens.map((i) => i.quantidade + '× ' + esc(i.produto_nome)).join(', ')}<br>
        <b>${reais(v.total_centavos)}</b>${tipo} · ${FORMAS[v.forma_pagamento]}${quem}</div>
      <fieldset class="opcoes">
        <legend class="rotulo">Qual o motivo?</legend>
        ${MOTIVOS.map((m) => `<label class="opcao"><input type="radio" name="motivo" value="${esc(m)}">${esc(m)}</label>`).join('')}
        <label class="opcao"><input type="radio" name="motivo" value="outro">Outro motivo…</label>
      </fieldset>
      <label class="campo" id="campo-outro" hidden>Descreva o motivo<textarea name="outro" rows="2" maxlength="200"></textarea></label>
      ${naMaquininha ? '<p class="alerta av">Foi pago na maquininha: faça o estorno também na maquininha.</p>' : ''}
      <button class="btn perigo grande w100" type="submit" disabled>Cancelar venda ${esc(v.numero_pedido)}</button>
      <button class="btn w100" type="button" data-acao="fechar-folha">Voltar sem cancelar</button>
    </form>`);
}

function motivoEscolhido(form) {
  const m = form.querySelector('input[name=motivo]:checked');
  if (!m) return '';
  return m.value === 'outro' ? form.outro.value.trim() : m.value;
}

function atualizarFormCancelar(form) {
  const m = form.querySelector('input[name=motivo]:checked');
  $('#campo-outro').hidden = !(m && m.value === 'outro');
  form.querySelector('button[type=submit]').disabled = !motivoEscolhido(form);
}

function enviarCancelamento(form) {
  const id = form.dataset.id;
  const motivo = motivoEscolhido(form);
  if (!motivo) return;
  const h = historico();
  const v = h.vendas.find((x) => x.id === id);
  if (!v) { fecharFolha(); return; }
  try {
    const fila = LS.get('fila_cancelamentos', []).filter((c) => c.id !== id);
    fila.push({ id, motivo });
    LS.set('fila_cancelamentos', fila);
  } catch (e) {
    avisoGrave('O cancelamento NÃO foi salvo', 'Não foi possível salvar o cancelamento neste aparelho. Tente de novo.');
    return;
  }
  v.status = 'cancelada';
  v.motivo_cancelamento = motivo;
  delete v.erro_cancelamento;
  salvarHistorico(h);
  fecharFolha();
  toast('Venda ' + v.numero_pedido + ' cancelada.', 'ok');
  renderHistorico();
  sincronizar();
}

/* =========================================================================
 * Área de administrador
 * ========================================================================= */

const ABAS_ADMIN = [
  ['resumo', 'Resumo'],
  ['fechamento', 'Fechamento'],
  ['produtos', 'Produtos'],
  ['categorias', 'Categorias'],
  ['aparelhos', 'Aparelhos'],
  ['admins', 'Administradores']
];

function renderAdmin() {
  if (!estado.sessao) { estado.aposLogin = 'admin'; mostrar('login'); return; }
  const ap = LS.get('aparelho', null);
  $('#tela-admin').className = 'tela';
  $('#tela-admin').innerHTML = `
    <header class="cab">
      ${logo(40)}
      <div class="quem"><b>Administração</b><span>${esc(estado.sessao.usuario)}</span></div>
      ${botaoTema()}
      ${ap ? '<button class="btn" data-acao="ir-venda">Vendas</button>' : ''}
      <button class="btn" data-acao="logout">Sair</button>
    </header>
    <nav class="abas" aria-label="Seções da administração">
      ${ABAS_ADMIN.map(([id, t]) => `<button class="aba ${estado.abaAdmin === id ? 'sel' : ''}" aria-current="${estado.abaAdmin === id ? 'page' : 'false'}" data-acao="aba" data-aba="${id}">${t}</button>`).join('')}
    </nav>
    <div class="corpo" id="admin-conteudo"><p class="sutil" role="status">Carregando…</p></div>`;
  const sel = $('#tela-admin .aba.sel');
  if (sel) sel.scrollIntoView({ block: 'nearest', inline: 'center' });
  carregarAbaAdmin();
}

async function carregarAbaAdmin(forcar) {
  const a = estado.admin;
  const aba = estado.abaAdmin;
  try {
    if (aba === 'produtos' && (forcar || !a.produtos)) {
      const r = await apiAdmin('produtos_listar');
      a.produtos = r.produtos;
      a.categorias = r.categorias;
    }
    if (aba === 'categorias' && (forcar || !a.categorias)) a.categorias = (await apiAdmin('categorias_listar')).categorias;
    if (aba === 'aparelhos' && (forcar || !a.aparelhos)) a.aparelhos = (await apiAdmin('aparelhos_listar')).aparelhos;
    if (aba === 'admins' && (forcar || !a.admins)) a.admins = (await apiAdmin('admins_listar')).admins;
    if (aba === 'resumo') {
      a.dataResumo = a.dataResumo || hoje();
      if (forcar || !a.resumo || a.resumo.data !== a.dataResumo) a.resumo = await apiAdmin('resumo_dia', { data: a.dataResumo });
    }
    if (aba === 'fechamento') {
      a.dataFech = a.dataFech || hoje();
      if (forcar || !a.fech || a.fech.resumo.data !== a.dataFech) {
        prepararFechamento(await apiAdmin('resumo_dia', { data: a.dataFech }));
      }
    }
  } catch (e) {
    if (estado.tela !== 'admin' || e.codigo === 'sessao') return;
    $('#admin-conteudo').innerHTML = `<p class="alerta erro">${esc(e.message)}${e.rede ? ' Confira a internet.' : ''}</p>
      <button class="btn" data-acao="recarregar-aba">Tentar de novo</button>`;
    return;
  }
  if (estado.tela !== 'admin' || estado.abaAdmin !== aba) return;
  ({ produtos: renderProdutos, categorias: renderCategorias, aparelhos: renderAparelhos, admins: renderAdmins, resumo: renderResumo, fechamento: renderFechamento })[aba]();
}

function carregando() {
  const c = $('#admin-conteudo');
  if (c) c.innerHTML = '<p class="sutil" role="status">Carregando…</p>';
}

// Avisa antes de sair da aba Produtos com preços alterados e não salvos.
function precosNaoSalvos() {
  return estado.abaAdmin === 'produtos' && Object.keys(estado.admin.sujos || {}).length > 0;
}
function sairComCuidado(seguir) {
  if (estado.tela === 'admin' && precosNaoSalvos()) {
    confirmar({
      titulo: 'Sair sem salvar os preços?',
      texto: 'Há preços alterados que ainda não foram salvos.',
      botao: 'Sair sem salvar',
      voltar: 'Continuar editando',
      onOk: () => { estado.admin.sujos = {}; seguir(); }
    });
  } else {
    seguir();
  }
}

/* ---------- Seleção de data ---------- */

function somarDias(aaaammdd, n) {
  const [a, m, d] = aaaammdd.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d + n)).toISOString().slice(0, 10);
}

function rotuloData(aaaammdd) {
  const [a, m, d] = aaaammdd.split('-').map(Number);
  const txt = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', timeZone: 'UTC' }).format(new Date(Date.UTC(a, m - 1, d)));
  return (aaaammdd === hoje() ? 'Hoje, ' : '') + txt;
}

function seletorData(valor, qual) {
  return `
    <div class="seletor-data">
      <button class="btn" data-acao="dia" data-qual="${qual}" data-delta="-1">← Anterior</button>
      <span class="data">${rotuloData(valor)}</span>
      <button class="btn" data-acao="dia" data-qual="${qual}" data-delta="1" ${valor >= hoje() ? 'disabled' : ''}>Próximo →</button>
    </div>
    <div class="linha" style="padding:0">
      <label class="ir-data" style="flex:1">Ir para <input type="date" value="${valor}" max="${hoje()}" data-data="${qual}"></label>
      <button class="link" data-acao="recarregar-aba">Atualizar</button>
    </div>`;
}

/* ---------- Resumo do dia ---------- */

function blocoAparelhos(r, comPasso) {
  if (!r.aparelhos.length) return '';
  return `<section class="cartao">
    <h3 class="${comPasso ? 'passo' : ''}">${comPasso ? '<i>1</i>' : ''}${comPasso ? 'Aparelhos sincronizados?' : 'Aparelhos'}</h3>
    ${r.aparelhos.map((a) => {
      const alerta = alertaAparelho(a, r);
      return `<div class="linha"><span><b>${a.letra ? 'Aparelho ' + esc(a.letra) : ''}</b> · ${esc(a.nome)}<br>
        <span class="sutil">Último envio: ${dataHora(a.ultima_sincronizacao)} · ${a.pendentes} pendente(s)</span></span>
        ${alerta ? '<span class="tag pendente">Verificar</span>' : '<span class="tag ok">Pronto</span>'}</div>
        ${alerta ? `<p class="alerta av">${esc(alerta)}</p>` : ''}`;
    }).join('')}
  </section>`;
}

// R12: avisa se o aparelho informou vendas pendentes ou está sem contato há muito tempo no dia do fechamento.
function alertaAparelho(a, r) {
  if (a.pendentes > 0) return a.pendentes + ' venda(s) pendente(s) no ' + (a.letra ? 'Aparelho ' + a.letra : a.nome) + '. Conecte-o à internet antes de fechar.';
  if (r.data === hoje()) {
    const min = minutosDesde(a.ultima_sincronizacao);
    if (min > 15) {
      return (a.ultima_sincronizacao ? 'Sem contato há ' + (min > 120 ? Math.floor(min / 60) + ' h' : min + ' min') : 'Nunca sincronizou') +
        '. Pode ter vendas que ainda não chegaram: abra o app nesse aparelho com internet.';
    }
  }
  return '';
}

function renderResumo() {
  const r = estado.admin.resumo;
  const recebido = (p) => FORMAS_PAGAS.reduce((s, f) => s + r.pontos[p].por_forma[f], 0);
  const qtd = r.pontos.P1.qtd_vendas + r.pontos.P2.qtd_vendas;
  const cancs = r.pontos.P1.cancelamentos.map((c) => Object.assign({ ponto: 'P1' }, c))
    .concat(r.pontos.P2.cancelamentos.map((c) => Object.assign({ ponto: 'P2' }, c)));
  const cartaoPonto = (p) => {
    const d = r.pontos[p];
    return `<div class="cartao" style="padding:12px">
      <h3>${p} · ${d.qtd_vendas} venda(s)</h3>
      ${FORMAS_PAGAS.map((f) => `<div class="linha" style="font-size:15px"><span>${FORMAS[f]}</span><span class="n">${reais(d.por_forma[f])}</span></div>`).join('')}
      <div class="linha" style="font-size:15px"><b>Total</b><b class="n">${reais(recebido(p))}</b></div>
      <p class="sutil" style="margin:6px 0 0">Fichas vendidas: ${d.por_tipo.ficha_venda} · resgatadas: ${d.por_tipo.ficha_resgate}</p>
    </div>`;
  };
  $('#admin-conteudo').innerHTML = `
    ${seletorData(estado.admin.dataResumo, 'resumo')}
    <div class="cartao"><div class="rotulo">Recebido no dia (P1 + P2)</div>
      <div class="destaque">${reais(recebido('P1') + recebido('P2'))}</div>
      <div class="sutil">${qtd} venda(s) · ${cancs.length} cancelamento(s)</div></div>
    <div class="dupla">${cartaoPonto('P1')}${cartaoPonto('P2')}</div>
    ${r.reservas ? cartaoReservas(r) : cartaoFichasAPagar(r, false)}
    <div class="cartao"><h3>Mais vendidos</h3>
      ${r.por_produto.length ? `<table class="tabela">
        <thead><tr><th>Produto</th><th class="n">Qtd</th><th class="n">Total</th></tr></thead>
        <tbody>${r.por_produto.map((p) => `<tr><td>${esc(p.produto_nome)}</td><td class="n">${p.quantidade}</td><td class="n">${reais(p.total_centavos)}</td></tr>`).join('')}</tbody>
      </table>
      <p class="sutil" style="margin:6px 0 0">Cada venda e cada ficha contam uma vez (a ficha conta quando é vendida). Itens de fichas resgatadas no dia: ${r.itens_resgatados || 0}.</p>` : '<p class="vazio">Sem vendas neste dia.</p>'}
    </div>
    <div class="cartao"><h3>Por atendente</h3>
      ${(r.por_operador || []).length ? r.por_operador.map((o) => `<div class="linha"><span>${esc(o.operador)} <span class="sutil">(${esc(o.ponto)})</span></span><span class="n">${o.qtd_vendas} venda(s)</span></div>`).join('')
        : '<p class="sutil" style="margin:0">Sem vendas neste dia.</p>'}</div>
    <div class="cartao"><h3>Cancelamentos (${cancs.length})</h3>${listaCancelamentos(cancs)}</div>
    ${blocoAparelhos(r, false)}`;
}

// Fichas "a pagar" do dia, com o nome do médium e a situação (pendente ou paga na retirada).
function cartaoFichasAPagar(r, compacto) {
  const lista = r.fichas_a_pagar || [];
  const pendente = lista.filter((f) => !f.paga).reduce((s, f) => s + f.total_centavos, 0);
  if (compacto) {
    const pend = lista.filter((f) => !f.paga);
    return pend.length
      ? `<div class="linha"><span>Fichas a pagar pendentes</span><b class="n">${pend.length} · ${reais(pendente)}</b></div>
         <ul class="lista-simples">${pend.map((f) => `<li>${esc(f.cliente)} · ${reais(f.total_centavos)} · ${esc(f.numero_pedido)}</li>`).join('')}</ul>`
      : '<div class="linha"><span>Fichas a pagar pendentes</span><b>nenhuma</b></div>';
  }
  return `<div class="cartao"><h3>Fichas a pagar (P1)</h3>
    ${lista.length ? `<div class="destaque" style="font-size:26px;${pendente ? 'color:var(--aviso)' : ''}">${pendente ? reais(pendente) + ' pendente' : 'Tudo pago'}</div>
      ${lista.map((f) => `<div class="linha"><span><b>${esc(f.cliente)}</b><br>
        <span class="sutil">${f.itens.map((i) => i.quantidade + '× ' + esc(i.produto_nome)).join(', ')} · ${hora(f.criado_em)} · ${esc(f.numero_pedido)}</span></span>
        ${f.paga ? `<span class="tag ok">Paga · ${FORMAS[f.paga_forma] || ''}</span>` : `<span class="tag pendente">Pendente · ${reais(f.total_centavos)}</span>`}</div>`).join('')}
      ${pendente ? '<p class="sutil" style="margin:6px 0 0">Ficou pendente no fim do dia? Cobre a pessoa e anote na observação do fechamento.</p>' : ''}`
      : '<p class="sutil" style="margin:0">Nenhuma ficha “a pagar” neste dia.</p>'}
  </div>`;
}

// Reservas do dia: não retiradas primeiro, com a situação da retirada e do pagamento.
function cartaoReservas(r) {
  const lista = r.reservas.slice().sort((a, b) => (a.retirada - b.retirada) || (a.criado_em < b.criado_em ? -1 : 1));
  const retiradas = lista.filter((x) => x.retirada).length;
  const aPagar = lista.filter((x) => !x.paga).reduce((s, x) => s + x.total_centavos, 0);
  return `<div class="cartao"><h3>Reservas do dia</h3>
    ${lista.length ? `
      <div class="dupla" style="margin-bottom:8px">
        <div><div class="rotulo">Retiradas</div><div class="destaque" style="font-size:28px">${retiradas} de ${lista.length}</div></div>
        <div><div class="rotulo">A pagar pendente</div><div class="destaque" style="font-size:28px;${aPagar ? 'color:var(--aviso)' : ''}">${reais(aPagar)}</div></div>
      </div>
      ${lista.map((x) => `<div class="linha"><span><b>${esc(x.cliente)}</b><br>
        <span class="sutil">${textoItens(x.itens)} · ${esc(x.numero_pedido)} · ${hora(x.criado_em)}</span></span>
        <span class="tags-col">${x.retirada
          ? `<span class="tag ok">Retirada · ${esc(x.resgate.ponto)} ${hora(x.resgate.criado_em)}</span>`
          : '<span class="tag pendente">Não retirada</span>'}
          ${!x.paga ? '<span class="tag pendente">A pagar</span>' : (x.a_pagar ? `<span class="tag ok">Paga · ${FORMAS[x.resgate.forma_pagamento] || ''}</span>` : '')}</span></div>`).join('')}`
      : '<p class="sutil" style="margin:0">Nenhuma reserva neste dia.</p>'}
  </div>`;
}

function reservasNoFechamento(r) {
  const naoRetiradas = r.reservas.filter((x) => !x.retirada);
  const pend = r.reservas.filter((x) => !x.paga);
  const valorPend = pend.reduce((s, x) => s + x.total_centavos, 0);
  return `
    <div class="linha"><span>Reservas não retiradas</span><b>${naoRetiradas.length || 'nenhuma'}</b></div>
    ${naoRetiradas.length ? `<ul class="lista-simples">${naoRetiradas.map((x) =>
      `<li>${esc(x.cliente)} · ${esc(x.numero_pedido)} · ${x.paga ? 'paga' : '<b>a pagar ' + reais(x.total_centavos) + '</b>'}</li>`).join('')}</ul>` : ''}
    <div class="linha"><span>Fichas a pagar pendentes</span><b class="n">${pend.length ? pend.length + ' · ' + reais(valorPend) : 'nenhuma'}</b></div>`;
}

function listaCancelamentos(lista) {
  if (!lista.length) return '<p class="sutil" style="margin:0">Nenhum cancelamento.</p>';
  return `<ul class="lista-simples">${lista.map((c) =>
    `<li>${esc(c.numero_pedido)} · ${reais(c.total_centavos)} · ${FORMAS[c.forma_pagamento] || ''} · ${esc(c.operador)} — ${esc(c.motivo)}</li>`).join('')}</ul>`;
}

/* ---------- Fechamento do dia ---------- */

function prepararFechamento(resumo) {
  const ex = resumo.fechamento_existente;
  const campos = { observacao: '' };
  ['P1', 'P2'].forEach((p) => {
    const f = ex && ex.pontos[p];
    campos[p + '.credito'] = f ? centavosParaCampo(f.credito_maquininha_centavos) : '';
    campos[p + '.debito'] = f ? centavosParaCampo(f.debito_maquininha_centavos) : '';
    campos[p + '.pix'] = f ? centavosParaCampo(f.pix_maquininha_centavos) : '';
    if (f && f.observacao) campos.observacao = f.observacao;
  });
  const c = ex && ex.caixa_dinheiro;
  campos.fundo = c ? centavosParaCampo(c.fundo_troco_centavos) : '';
  campos.contado = c ? centavosParaCampo(c.dinheiro_contado_centavos) : '';
  if (c && c.observacao) campos.observacao = c.observacao;
  estado.admin.fech = { resumo, campos, erros: {} };
}

function valorCampo(chave) {
  const v = lerReais(estado.admin.fech.campos[chave]);
  return isNaN(v) ? null : v;
}

function campoFech(chave, rotulo) {
  const f = estado.admin.fech;
  const erro = f.erros[chave];
  return `<input inputmode="decimal" autocomplete="off" placeholder="Digite…" data-fech="${chave}" value="${esc(f.campos[chave])}"
    aria-label="${esc(rotulo)}" ${erro ? `aria-invalid="true" aria-describedby="erro-${chave.replace('.', '-')}"` : ''}>`;
}

function erroFech(chave) {
  const erro = estado.admin.fech.erros[chave];
  return erro ? `<p class="erro-campo" id="erro-${chave.replace('.', '-')}">${esc(erro)}</p>` : '';
}

function renderFechamento() {
  const { resumo: r, campos } = estado.admin.fech;
  const ex = r.fechamento_existente;
  const ultimo = ex ? (ex.caixa_dinheiro || Object.values(ex.pontos)[0] || {}) : null;
  const secaoPonto = (p, n) => {
    const app = r.pontos[p].por_forma;
    return `<section class="cartao">
      <h3 class="passo"><i>${n}</i>Maquininha do ${p}</h3>
      <p class="sutil" style="margin:0 0 4px">Digite os totais do relatório da maquininha do ${p}.</p>
      ${['credito', 'debito', 'pix'].map((f) => `
        <div class="maq"><span class="forma-n">${FORMAS[f]}<small>App: ${reais(app[f])}</small></span>
          ${campoFech(p + '.' + f, FORMAS[f] + ' na maquininha do ' + p)}
          <span class="dif" id="dif-${p}-${f}"></span>
          ${erroFech(p + '.' + f)}</div>`).join('')}
      <div class="maq soma"><span>Total</span><span class="n" style="text-align:right" id="maq-${p}-total"></span><span class="dif" id="dif-${p}-total"></span></div>
      <p class="alerta info" id="dica-${p}" hidden><b>Dica:</b> as diferenças de crédito e de débito se anulam. Provavelmente a forma foi escolhida errada; não é falta de dinheiro.</p>
    </section>`;
  };
  $('#admin-conteudo').innerHTML = `
    ${seletorData(estado.admin.dataFech, 'fechamento')}
    ${ex ? `<p class="alerta av">Este dia já foi fechado por ${esc(ultimo.responsavel)} em ${dataHora(ultimo.fechado_em)}. Salvar de novo substitui o fechamento (a versão anterior fica registrada).</p>` : ''}
    ${blocoAparelhos(r, true) || '<p class="alerta av">Nenhum aparelho ativo.</p>'}
    ${secaoPonto('P1', 2)}
    ${secaoPonto('P2', 3)}
    <section class="cartao">
      <h3 class="passo"><i>4</i>Dinheiro (caixa único)</h3>
      <div class="maq"><span class="forma-n">Fundo de troco<small>no início do dia</small></span>${campoFech('fundo', 'Fundo de troco')}<span></span>${erroFech('fundo')}</div>
      <div class="linha"><span>Lançado no P1</span><span class="n">${reais(r.pontos.P1.por_forma.dinheiro)}</span></div>
      <div class="linha"><span>Lançado no P2</span><span class="n">${reais(r.pontos.P2.por_forma.dinheiro)}</span></div>
      <div class="linha"><b>Esperado no caixa</b><b class="n" id="din-esperado"></b></div>
      <div class="maq"><span class="forma-n">Contado<small>no fim do dia</small></span>${campoFech('contado', 'Dinheiro contado')}<span class="dif" id="din-dif"></span>${erroFech('contado')}</div>
    </section>
    <section class="cartao">
      <h3 class="passo"><i>5</i>Conferir e salvar</h3>
      ${r.reservas ? reservasNoFechamento(r) : cartaoFichasAPagar(r, true)}
      <div class="linha"><span>Cancelamentos</span><b>${r.pontos.P1.cancelamentos.length + r.pontos.P2.cancelamentos.length}</b></div>
      ${listaCancelamentos(r.pontos.P1.cancelamentos.concat(r.pontos.P2.cancelamentos))}
      <label class="campo" style="margin-top:10px">Observação
        <textarea rows="2" data-fech="observacao" placeholder="Ex.: diferença no P1 é Pix lançado como débito…">${esc(campos.observacao)}</textarea></label>
    </section>
    <button class="btn prim grande w100" data-acao="salvar-fechamento">Salvar fechamento de ${rotuloData(r.data).replace('Hoje, ', '')}</button>`;
  atualizarFechamentoUI();
}

function celulaDif(id, valor) {
  const el = $('#' + id);
  if (!el) return;
  if (valor === null) { el.textContent = '—'; el.className = 'dif'; return; }
  el.textContent = valor === 0 ? 'ok' : reaisSinal(valor);
  el.className = 'dif ' + (valor === 0 ? 'zero' : 'erro');
}

function atualizarFechamentoUI() {
  const { resumo: r } = estado.admin.fech;
  ['P1', 'P2'].forEach((p) => {
    const app = r.pontos[p].por_forma;
    let somaMaq = 0, somaDif = 0, completo = true;
    const difs = {};
    ['credito', 'debito', 'pix'].forEach((f) => {
      const m = valorCampo(p + '.' + f);
      if (m === null) { completo = false; difs[f] = null; celulaDif(`dif-${p}-${f}`, null); return; }
      somaMaq += m;
      somaDif += m - app[f];
      difs[f] = m - app[f];
      celulaDif(`dif-${p}-${f}`, difs[f]);
    });
    $(`#maq-${p}-total`).textContent = completo ? reais(somaMaq) : '—';
    celulaDif(`dif-${p}-total`, completo ? somaDif : null);
    $(`#dica-${p}`).hidden = !(difs.credito && difs.debito !== null && difs.credito + difs.debito === 0);
  });
  const fundo = valorCampo('fundo');
  const contado = valorCampo('contado');
  const lancado = r.pontos.P1.por_forma.dinheiro + r.pontos.P2.por_forma.dinheiro;
  $('#din-esperado').textContent = fundo === null ? '—' : reais(fundo + lancado);
  celulaDif('din-dif', fundo === null || contado === null ? null : contado - fundo - lancado);
}

function salvarFechamento() {
  const f = estado.admin.fech;
  const r = f.resumo;
  f.erros = {};
  const chaves = ['P1.credito', 'P1.debito', 'P1.pix', 'P2.credito', 'P2.debito', 'P2.pix', 'fundo', 'contado'];
  chaves.forEach((k) => {
    if (valorCampo(k) === null) f.erros[k] = f.campos[k] ? 'Valor inválido. Use o formato 12,50.' : 'Preencha este valor (use 0 se não houve).';
  });
  if (Object.keys(f.erros).length) {
    renderFechamento();
    const primeiro = $('#admin-conteudo [aria-invalid="true"]');
    if (primeiro) primeiro.focus();
    return;
  }
  const alertas = r.aparelhos.map((a) => alertaAparelho(a, r)).filter(Boolean);
  if (alertas.length) {
    confirmar({
      titulo: 'Salvar mesmo assim?',
      texto: alertas.map(esc).join('<br><br>'),
      botao: 'Salvar fechamento',
      perigo: false,
      voltar: 'Voltar e conferir',
      onOk: enviarFechamento
    });
  } else {
    enviarFechamento();
  }
}

async function enviarFechamento() {
  const f = estado.admin.fech;
  const r = f.resumo;
  const btn = $('[data-acao="salvar-fechamento"]');
  const pontos = ['P1', 'P2'].map((p) => ({
    ponto: p,
    credito_maquininha_centavos: valorCampo(p + '.credito'),
    debito_maquininha_centavos: valorCampo(p + '.debito'),
    pix_maquininha_centavos: valorCampo(p + '.pix')
  }));
  if (btn) { btn.disabled = true; btn.textContent = 'Salvando…'; }
  try {
    await apiAdmin('fechamento_salvar', {
      data: r.data,
      pontos,
      dinheiro: { fundo_troco_centavos: valorCampo('fundo'), dinheiro_contado_centavos: valorCampo('contado') },
      observacao: f.campos.observacao || ''
    });
    toast('Fechamento de ' + rotuloData(r.data).replace('Hoje, ', '') + ' salvo.', 'ok');
    await carregarAbaAdmin(true);
  } catch (e) {
    if (e.codigo === 'sessao') return;
    toast(e.message, 'erro');
    if (btn) { btn.disabled = false; btn.textContent = 'Salvar fechamento'; }
  }
}

/* ---------- Produtos ---------- */

function categoriasAdmin() {
  const cs = estado.admin.categorias;
  return cs && cs.length ? cs : CATEGORIAS_PADRAO.map(([id, nome]) => ({ id, nome, ativo: true }));
}

function opcoesCategoria(sel) {
  return categoriasAdmin().map((c) =>
    `<option value="${esc(c.id)}" ${c.id === sel ? 'selected' : ''}>${esc(c.nome)}${c.ativo ? '' : ' (fora da venda)'}</option>`).join('');
}

function linhaProduto(p, primeiro, ultimo) {
  const sujos = estado.admin.sujos || {};
  const mudou = sujos[p.id] !== undefined;
  const l2 = mudou
    ? `<p class="alerta av" style="padding:6px 10px">Antes: ${reais(p.preco_centavos)}</p>
       <button class="btn peq" data-acao="preco-desfazer" data-id="${esc(p.id)}">Desfazer</button>
       <button class="btn prim peq" data-acao="preco-salvar" data-id="${esc(p.id)}">Salvar</button>`
    : `<button class="chave" role="switch" aria-checked="${p.ativo}" data-acao="produto-ativo" data-id="${esc(p.id)}">
         <span class="trilho" aria-hidden="true"></span>${p.ativo ? 'Aparece na venda' : 'Fora da venda'}</button>
       <button class="btn peq" data-acao="mover" data-id="${esc(p.id)}" data-dir="-1" ${primeiro ? 'disabled' : ''} aria-label="Subir ${esc(p.nome)}">Subir</button>
       <button class="btn peq" data-acao="mover" data-id="${esc(p.id)}" data-dir="1" ${ultimo ? 'disabled' : ''} aria-label="Descer ${esc(p.nome)}">Descer</button>
       <button class="btn peq" data-acao="produto-editar" data-id="${esc(p.id)}" aria-label="Editar ${esc(p.nome)}">Editar</button>`;
  return `<div class="prod-adm ${mudou ? 'mudou' : ''} ${p.ativo ? '' : 'inativo'}" data-produto="${esc(p.id)}">
    <div class="l1"><b>${esc(p.nome)}</b>
      <label class="preco-rotulo">R$ <input class="preco-in" inputmode="decimal" autocomplete="off" data-preco="${esc(p.id)}"
        value="${esc(mudou ? sujos[p.id] : centavosParaCampo(p.preco_centavos))}" aria-label="Preço de ${esc(p.nome)}"></label></div>
    <div class="l2">${l2}</div>
  </div>`;
}

function renderProdutos() {
  const ps = estado.admin.produtos;
  estado.admin.sujos = estado.admin.sujos || {};
  $('#admin-conteudo').innerHTML = `
    <button class="btn prim w100" data-acao="produto-novo">+ Novo produto</button>
    <p class="sutil" style="margin:0">Mude o preço na própria linha e toque em Salvar. Produto “fora da venda” não aparece na tela de venda.</p>
    ${categoriasAdmin().concat([{ id: null, nome: 'Sem categoria', ativo: true }]).map((c) => {
      const conhecidas = new Set(categoriasAdmin().map((x) => x.id));
      const lista = ps.filter((p) => (c.id === null ? !conhecidas.has(p.categoria) : p.categoria === c.id));
      if (!lista.length) return '';
      return `<section class="cartao"><h3>${esc(c.nome)}${c.ativo ? '' : ' <span class="tag cancelada">Categoria fora da venda</span>'}</h3>
        ${lista.map((p, i) => linhaProduto(p, i === 0, i === lista.length - 1)).join('')}</section>`;
    }).join('')}`;
}

/* ---------- Categorias ---------- */

function renderCategorias() {
  const cs = estado.admin.categorias;
  $('#admin-conteudo').innerHTML = `
    <button class="btn prim w100" data-acao="categoria-nova">+ Nova categoria</button>
    <p class="sutil" style="margin:0">A ordem desta lista é a ordem na tela de venda. Categoria “fora da venda” esconde todos os produtos dela.</p>
    <section class="cartao">
      ${cs.map((c, i) => `
        <div class="prod-adm ${c.ativo ? '' : 'inativo'}">
          <div class="l1"><b>${esc(c.nome)}</b><span class="sutil">${c.qtd_produtos} produto${c.qtd_produtos === 1 ? '' : 's'}</span></div>
          <div class="l2">
            <button class="chave" role="switch" aria-checked="${c.ativo}" data-acao="categoria-ativo" data-id="${esc(c.id)}">
              <span class="trilho" aria-hidden="true"></span>${c.ativo ? 'Aparece na venda' : 'Fora da venda'}</button>
            <button class="btn peq" data-acao="categoria-mover" data-id="${esc(c.id)}" data-dir="-1" ${i === 0 ? 'disabled' : ''} aria-label="Subir ${esc(c.nome)}">Subir</button>
            <button class="btn peq" data-acao="categoria-mover" data-id="${esc(c.id)}" data-dir="1" ${i === cs.length - 1 ? 'disabled' : ''} aria-label="Descer ${esc(c.nome)}">Descer</button>
            <button class="btn peq" data-acao="categoria-renomear" data-id="${esc(c.id)}" aria-label="Renomear ${esc(c.nome)}">Renomear</button>
          </div>
        </div>`).join('')}
    </section>`;
}

function formCategoria(id) {
  const cs = estado.admin.categorias || [];
  const c = id ? cs.find((x) => x.id === id) : null;
  const ultima = cs.length ? cs[cs.length - 1].nome : '';
  estado.folhaOk = null;
  abrirFolha(`
    <form data-form="categoria" data-id="${c ? esc(c.id) : ''}" style="display:flex;flex-direction:column;gap:12px" novalidate>
      <h2 id="folha-titulo">${c ? 'Renomear ' + esc(c.nome) : 'Nova categoria'}</h2>
      <label class="campo">Nome da categoria <input name="nome" autocomplete="off" maxlength="40" value="${c ? esc(c.nome) : ''}" placeholder="Ex.: Sabonetes…"></label>
      ${c ? `<p class="sutil" style="margin:0">O nome muda em todo o app. Os ${c.qtd_produtos} produto(s) continuam nesta categoria.</p>`
          : `<p class="sutil" style="margin:0">Vai aparecer na tela de venda${ultima ? ', depois de ' + esc(ultima) : ''}. Dá para mudar a ordem depois.</p>
             <p class="alerta info">Depois de criar, cadastre os produtos dela em <b>Produtos → + Novo produto</b>.</p>`}
      <p class="erro-form" role="alert" hidden></p>
      <button class="btn prim grande w100" type="submit">${c ? 'Salvar nome' : 'Criar categoria'}</button>
      <button class="btn w100" type="button" data-acao="fechar-folha">Voltar</button>
    </form>`);
}

async function enviarFormCategoria(form) {
  const erro = form.querySelector('.erro-form');
  const nome = form.nome.value.trim().replace(/\s+/g, ' ');
  const id = form.dataset.id || null;
  form.nome.removeAttribute('aria-invalid');
  let msg = '';
  if (!nome) msg = 'Informe o nome da categoria.';
  else {
    const igual = (estado.admin.categorias || []).find((x) => x.nome.toLowerCase() === nome.toLowerCase() && x.id !== id);
    if (igual) msg = 'Já existe a categoria “' + igual.nome + '”.';
  }
  if (msg) {
    erro.textContent = msg;
    erro.hidden = false;
    form.nome.setAttribute('aria-invalid', 'true');
    form.nome.focus();
    return;
  }
  const atual = id ? estado.admin.categorias.find((x) => x.id === id) : null;
  const btn = form.querySelector('button[type=submit]');
  const rotulo = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Salvando…';
  try {
    await apiAdmin('categoria_salvar', { categoria: { id, nome, ativo: atual ? atual.ativo : true } });
    toast(atual ? 'Categoria renomeada para ' + nome + '.' : 'Categoria ' + nome + ' criada.', 'ok');
    estado.ultimoCatalogo = 0;
    estado.admin.produtos = null;
    fecharFolha();
    await carregarAbaAdmin(true);
  } catch (e) {
    if (e.codigo === 'sessao') return;
    erro.textContent = e.message;
    erro.hidden = false;
    btn.disabled = false;
    btn.textContent = rotulo;
  }
}

async function salvarCategoria(c, ativo) {
  try {
    await apiAdmin('categoria_salvar', { categoria: { id: c.id, nome: c.nome, ativo } });
    toast(c.nome + (ativo ? ' voltou para a venda.' : ' saiu da venda.'), 'ok');
    estado.ultimoCatalogo = 0;
    estado.admin.produtos = null;
    await carregarAbaAdmin(true);
  } catch (e) {
    if (e.codigo !== 'sessao') toast(e.message, 'erro');
  }
}

function alternarCategoria(id) {
  const c = estado.admin.categorias.find((x) => x.id === id);
  if (c.ativo && c.qtd_produtos > 0) {
    confirmar({
      titulo: 'Tirar ' + c.nome + ' da venda?',
      texto: 'Os ' + c.qtd_produtos + ' produto(s) desta categoria deixam de aparecer na tela de venda. Eles continuam cadastrados e dá para voltar depois.',
      botao: 'Tirar da venda',
      onOk: () => salvarCategoria(c, false)
    });
  } else {
    salvarCategoria(c, !c.ativo);
  }
}

async function moverCategoria(id, dir) {
  const cs = estado.admin.categorias.slice();
  const i = cs.findIndex((x) => x.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= cs.length) return;
  [cs[i], cs[j]] = [cs[j], cs[i]];
  estado.admin.categorias = cs;
  renderCategorias();
  try {
    await apiAdmin('categorias_ordenar', { ids: cs.map((x) => x.id) });
    estado.ultimoCatalogo = 0;
    estado.admin.produtos = null;
    await carregarAbaAdmin(true);
  } catch (e) {
    if (e.codigo !== 'sessao') toast(e.message, 'erro');
  }
}

function atualizarLinhaProduto(id) {
  const ps = estado.admin.produtos;
  const p = ps.find((x) => x.id === id);
  const lista = ps.filter((x) => x.categoria === p.categoria);
  const i = lista.indexOf(p);
  const atual = document.querySelector(`[data-produto="${CSS.escape(id)}"]`);
  const tmp = document.createElement('div');
  tmp.innerHTML = linhaProduto(p, i === 0, i === lista.length - 1);
  const nova = tmp.firstElementChild;
  // Mantém o campo de preço (e o foco nele) e troca só o resto da linha.
  atual.className = nova.className;
  atual.querySelector('.l2').replaceWith(nova.querySelector('.l2'));
}

function precoDigitado(input) {
  const id = input.dataset.preco;
  const p = estado.admin.produtos.find((x) => x.id === id);
  const sujos = estado.admin.sujos;
  const eraSujo = sujos[id] !== undefined;
  if (lerReais(input.value) === p.preco_centavos) delete sujos[id];
  else sujos[id] = input.value;
  input.removeAttribute('aria-invalid');
  if (eraSujo !== (sujos[id] !== undefined)) atualizarLinhaProduto(id);
}

async function salvarProduto(produto, btn, rotuloBtn) {
  if (btn) { btn.disabled = true; btn.textContent = 'Salvando…'; }
  try {
    await apiAdmin('produto_salvar', { produto });
    toast('Produto salvo: ' + produto.nome, 'ok');
    estado.ultimoCatalogo = 0;
    if (produto.id) delete estado.admin.sujos[produto.id];
    fecharFolha();
    await carregarAbaAdmin(true);
    return true;
  } catch (e) {
    if (e.codigo !== 'sessao') toast(e.message, 'erro');
    if (btn) { btn.disabled = false; btn.textContent = rotuloBtn; }
    return false;
  }
}

function salvarPreco(id, btn) {
  const p = estado.admin.produtos.find((x) => x.id === id);
  const preco = lerReais(estado.admin.sujos[id]);
  if (isNaN(preco)) {
    const campo = document.querySelector(`[data-preco="${CSS.escape(id)}"]`);
    campo.setAttribute('aria-invalid', 'true');
    campo.focus();
    toast('Preço inválido. Use o formato 6,00.', 'erro');
    return;
  }
  salvarProduto(Object.assign({}, p, { preco_centavos: preco }), btn, 'Salvar');
}

function formProduto(id) {
  const p = id ? estado.admin.produtos.find((x) => x.id === id) : null;
  estado.folhaOk = null;
  abrirFolha(`
    <form data-form="produto" data-id="${p ? esc(p.id) : ''}" style="display:flex;flex-direction:column;gap:12px" novalidate>
      <h2 id="folha-titulo">${p ? 'Editar ' + esc(p.nome) : 'Novo produto'}</h2>
      <label class="campo">Nome <input name="nome" autocomplete="off" value="${p ? esc(p.nome) : ''}" placeholder="Ex.: Pão de queijo…"></label>
      <label class="campo">Categoria <select name="categoria">${opcoesCategoria(p ? p.categoria : 'comida')}</select></label>
      <label class="campo">Preço (R$) <input name="preco" inputmode="decimal" autocomplete="off" value="${p ? centavosParaCampo(p.preco_centavos) : ''}" placeholder="Ex.: 6,00…"></label>
      <p class="erro-form" role="alert" hidden></p>
      <button class="btn prim grande w100" type="submit">${p ? 'Salvar produto' : 'Criar produto'}</button>
      <button class="btn w100" type="button" data-acao="fechar-folha">Voltar</button>
    </form>`);
}

function enviarFormProduto(form) {
  const erro = form.querySelector('.erro-form');
  const nome = form.nome.value.trim();
  const preco = lerReais(form.preco.value);
  form.nome.removeAttribute('aria-invalid');
  form.preco.removeAttribute('aria-invalid');
  let msg = '';
  if (!nome) { msg = 'Informe o nome do produto.'; form.nome.setAttribute('aria-invalid', 'true'); form.nome.focus(); }
  else if (isNaN(preco)) { msg = 'Preço inválido. Use o formato 6,00.'; form.preco.setAttribute('aria-invalid', 'true'); form.preco.focus(); }
  if (msg) { erro.textContent = msg; erro.hidden = false; return; }
  const id = form.dataset.id;
  const atual = id ? estado.admin.produtos.find((x) => x.id === id) : null;
  const produto = atual
    ? Object.assign({}, atual, { nome, categoria: form.categoria.value, preco_centavos: preco })
    : { nome, categoria: form.categoria.value, preco_centavos: preco, ativo: true };
  const btn = form.querySelector('button[type=submit]');
  salvarProduto(produto, btn, btn.textContent);
}

function alternarAtivo(id, btn) {
  const p = estado.admin.produtos.find((x) => x.id === id);
  salvarProduto(Object.assign({}, p, { ativo: !p.ativo }), btn, btn.textContent);
}

async function moverProduto(id, dir) {
  const ps = estado.admin.produtos.slice();
  const p = ps.find((x) => x.id === id);
  const mesmaCat = ps.filter((x) => x.categoria === p.categoria);
  const vizinho = mesmaCat[mesmaCat.indexOf(p) + dir];
  if (!vizinho) return;
  const i = ps.indexOf(p), j = ps.indexOf(vizinho);
  [ps[i], ps[j]] = [ps[j], ps[i]];
  estado.admin.produtos = ps;
  renderProdutos();
  try {
    await apiAdmin('produtos_ordenar', { ids: ps.map((x) => x.id) });
    estado.ultimoCatalogo = 0;
    await carregarAbaAdmin(true);
  } catch (e) {
    if (e.codigo !== 'sessao') toast(e.message, 'erro');
  }
}

/* ---------- Aparelhos ---------- */

function renderAparelhos() {
  const meu = LS.get('aparelho', null);
  const lista = estado.admin.aparelhos.slice().sort((a, b) => (b.ativo - a.ativo) || a.id.localeCompare(b.id));
  $('#admin-conteudo').innerHTML = `
    ${lista.length ? '' : '<p class="vazio">Nenhum aparelho autorizado ainda.</p>'}
    ${lista.map((a) => `
      <div class="cartao" style="${a.ativo ? '' : 'opacity:.7'}">
        <div class="linha" style="padding-top:0"><span><b style="font-size:18px">${a.letra ? 'Aparelho ' + esc(a.letra) : esc(a.nome)}</b>
          <span class="sutil">${a.letra ? esc(a.nome) : ''}</span>
          ${meu && meu.id === a.id ? ' <span class="tag ok">Este aparelho</span>' : ''}</span>
          ${a.ativo ? '' : '<span class="tag cancelada">Revogado</span>'}</div>
        <div class="sutil">${a.ativo
          ? `Último envio: ${dataHora(a.ultima_sincronizacao)} · ${a.pendentes} pendente(s)${a.ponto ? ' · último ponto: ' + esc(a.ponto) : ''}`
          : 'Não consegue mais enviar vendas.' + (a.letra ? ' A letra ' + esc(a.letra) + ' não será usada de novo.' : '')}</div>
        ${a.ativo ? `<button class="btn contorno-perigo" style="margin-top:10px" data-acao="revogar" data-id="${esc(a.id)}" data-nome="${esc(a.letra ? 'Aparelho ' + a.letra : a.nome)}">Revogar acesso…</button>` : ''}
      </div>`).join('')}
    <button class="btn w100" data-acao="autorizar-este">${meu ? 'Autorizar este aparelho de novo' : 'Autorizar este aparelho'}</button>`;
}

function revogarAparelho(id, nome) {
  confirmar({
    titulo: 'Revogar o acesso do ' + nome + '?',
    texto: 'Ele não conseguirá mais enviar vendas. Para voltar a usá-lo, será preciso autorizá-lo de novo.',
    botao: 'Revogar ' + nome,
    onOk: async () => {
      try {
        await apiAdmin('aparelho_revogar', { id });
        toast('Acesso do ' + nome + ' revogado.', 'ok');
        await carregarAbaAdmin(true);
      } catch (e) {
        if (e.codigo !== 'sessao') toast(e.message, 'erro');
      }
    }
  });
}

/* ---------- Administradores ---------- */

function renderAdmins() {
  const eu = estado.sessao.usuario.toLowerCase();
  $('#admin-conteudo').innerHTML = `
    <section class="cartao">
      <h3>Administradores</h3>
      ${estado.admin.admins.map((a) => {
        const voce = a.usuario.toLowerCase() === eu;
        return `<div class="linha" style="flex-wrap:wrap">
          <span style="flex:1;min-width:120px"><b style="${a.ativo ? '' : 'color:var(--tx2)'}">${esc(a.usuario)}</b>
            ${voce ? '<span class="sutil">(você)</span>' : ''} ${a.ativo ? '' : '<span class="tag cancelada">Desativado</span>'}</span>
          ${voce ? '<span class="tag ok">Ativo</span>' : (a.ativo
            ? `<button class="btn peq" data-acao="admin-senha" data-usuario="${esc(a.usuario)}">Redefinir senha…</button>
               <button class="btn peq contorno-perigo" data-acao="admin-desativar" data-usuario="${esc(a.usuario)}">Desativar…</button>`
            : `<button class="btn peq" data-acao="admin-reativar" data-usuario="${esc(a.usuario)}">Reativar</button>`)}
        </div>`;
      }).join('')}
    </section>
    <form class="cartao" data-form="admin-novo" style="display:flex;flex-direction:column;gap:10px" novalidate>
      <h3 style="margin:0">Novo administrador</h3>
      <label class="campo">Usuário <input name="usuario" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="Ex.: joana…"></label>
      <label class="campo">Senha (mínimo 6 caracteres) <input name="senha" type="password" autocomplete="new-password"></label>
      <p class="erro-form" role="alert" hidden></p>
      <button class="btn prim w100" type="submit">Criar administrador</button>
    </form>
    <form class="cartao" data-form="trocar-senha" style="display:flex;flex-direction:column;gap:10px" novalidate>
      <h3 style="margin:0">Trocar minha senha</h3>
      <label class="campo">Senha atual <input name="atual" type="password" autocomplete="current-password"></label>
      <label class="campo">Senha nova (mínimo 6 caracteres) <input name="nova" type="password" autocomplete="new-password"></label>
      <p class="erro-form" role="alert" hidden></p>
      <button class="btn prim w100" type="submit">Trocar senha</button>
    </form>`;
}

function erroNoForm(form, msg, campo) {
  const erro = form.querySelector('.erro-form');
  erro.textContent = msg;
  erro.hidden = false;
  if (campo) { campo.setAttribute('aria-invalid', 'true'); campo.focus(); }
}

async function enviarForm(form, acao, dados, okMsg) {
  const btn = form.querySelector('button[type=submit]');
  const rotulo = btn.textContent;
  form.querySelector('.erro-form').hidden = true;
  form.querySelectorAll('[aria-invalid]').forEach((i) => i.removeAttribute('aria-invalid'));
  btn.disabled = true;
  btn.textContent = 'Salvando…';
  try {
    await apiAdmin(acao, dados);
    toast(okMsg, 'ok');
    return true;
  } catch (e) {
    if (e.codigo !== 'sessao') erroNoForm(form, e.message);
    btn.disabled = false;
    btn.textContent = rotulo;
    return false;
  }
}

async function criarAdmin(form) {
  const usuario = form.usuario.value.trim();
  const senha = form.senha.value;
  if (!usuario) return erroNoForm(form, 'Informe o usuário.', form.usuario);
  if ((estado.admin.admins || []).some((a) => a.usuario.toLowerCase() === usuario.toLowerCase())) {
    return erroNoForm(form, 'Esse usuário já existe. Para trocar a senha dele, use “Redefinir senha…” na lista.', form.usuario);
  }
  if (senha.length < 6) return erroNoForm(form, 'A senha precisa ter pelo menos 6 caracteres.', form.senha);
  if (await enviarForm(form, 'admin_salvar', { usuario, senha, ativo: true }, 'Administrador ' + usuario + ' criado.')) {
    await carregarAbaAdmin(true);
  }
}

async function trocarSenha(form) {
  if (!form.atual.value) return erroNoForm(form, 'Informe a senha atual.', form.atual);
  if (form.nova.value.length < 6) return erroNoForm(form, 'A senha nova precisa ter pelo menos 6 caracteres.', form.nova);
  if (await enviarForm(form, 'trocar_senha', { senha_atual: form.atual.value, senha_nova: form.nova.value }, 'Senha trocada.')) {
    form.reset();
    form.querySelector('button[type=submit]').disabled = false;
    form.querySelector('button[type=submit]').textContent = 'Trocar senha';
  }
}

function formRedefinirSenha(usuario) {
  estado.folhaOk = null;
  abrirFolha(`
    <form data-form="redefinir" data-usuario="${esc(usuario)}" style="display:flex;flex-direction:column;gap:12px" novalidate>
      <h2 id="folha-titulo">Nova senha para ${esc(usuario)}</h2>
      <label class="campo">Senha nova (mínimo 6 caracteres) <input name="senha" type="password" autocomplete="new-password"></label>
      <p class="erro-form" role="alert" hidden></p>
      <button class="btn prim grande w100" type="submit">Salvar senha</button>
      <button class="btn w100" type="button" data-acao="fechar-folha">Voltar</button>
    </form>`);
}

async function redefinirSenha(form) {
  const usuario = form.dataset.usuario;
  if (form.senha.value.length < 6) return erroNoForm(form, 'A senha precisa ter pelo menos 6 caracteres.', form.senha);
  if (await enviarForm(form, 'admin_salvar', { usuario, senha: form.senha.value, ativo: true }, 'Senha de ' + usuario + ' redefinida.')) {
    fecharFolha();
  }
}

async function mudarAtivoAdmin(usuario, ativo) {
  try {
    await apiAdmin('admin_salvar', { usuario, ativo });
    toast(usuario + (ativo ? ' reativado.' : ' desativado.'), 'ok');
    await carregarAbaAdmin(true);
  } catch (e) {
    if (e.codigo !== 'sessao') toast(e.message, 'erro');
  }
}

/* =========================================================================
 * Eventos
 * ========================================================================= */

const ACOES = {
  'configurar-aparelho': () => {
    estado.aposLogin = 'configurar';
    if (estado.sessao) mostrar('autorizar'); else mostrar('login');
  },
  'abrir-admin': () => {
    estado.aposLogin = 'admin';
    mostrar(estado.sessao ? 'admin' : 'login');
  },
  'ir-config': () => mostrar('config'),
  'ir-admin': () => mostrar('admin'),
  'ir-venda': () => sairComCuidado(() => {
    if (!LS.get('aparelho', null)) mostrar('config');
    else if (!estado.operador || !estado.ponto) mostrar('turno');
    else mostrar('venda');
  }),
  menu: () => {
    estado.folhaOk = null;
    abrirFolha(`
      <h2 id="folha-titulo">Menu</h2>
      <div class="menu-lista">
        <button class="btn grande w100" data-acao="menu-turno">Trocar atendente ou ponto</button>
        <button class="btn grande w100" data-acao="menu-admin">Administração</button>
        <button class="btn w100" data-acao="fechar-folha">Fechar</button>
      </div>`);
  },
  'menu-turno': () => { fecharFolha(); mostrar('turno'); },
  'menu-admin': () => { fecharFolha(); ACOES['abrir-admin'](); },
  'fechar-folha': () => fecharFolha(),
  tema: () => {
    const novo = temaAtual() === 'escuro' ? 'claro' : 'escuro';
    try { LS.set('tema', novo); } catch (e) { /* vale só até fechar o app */ }
    aplicarTema(novo);
  },
  'folha-ok': () => { const f = estado.folhaOk; fecharFolha(); if (f) f(); },
  'toast-acao': () => {
    const f = estado.toastAcao;
    estado.toastAcao = null;
    $('#toast').hidden = true;
    if (f) f();
  },
  'operador-recente': (el) => {
    const form = el.closest('form');
    form.nome.value = el.dataset.nome;
    form.nome.removeAttribute('aria-invalid');
    $('#erro-turno').hidden = true;
    atualizarBotaoTurno(form);
  },
  sincronizar: () => { estado.ultimoCatalogo = 0; sincronizar(true); },
  modo: (el) => {
    estado.modo = el.dataset.modo;
    estado.busca = '';
    renderVenda();
    if (estado.modo === 'ficha_resgate') carregarReservas();
  },
  'abrir-reserva': (el) => abrirReserva(el.dataset.id),
  'confirmar-resgate': () => enviarResgate('ja_pago'),
  'atualizar-reservas': () => carregarReservas(),
  'voltar-lista': () => {
    fecharFolha();
    estado.reserva = null;
    estado.envio = null;
    estado.modo = 'ficha_resgate';
    mostrar('venda');
    carregarReservas();
  },
  adicionar: (el) => adicionar(el.dataset.id),
  remover: (el) => remover(el.dataset.id),
  limpar: () => limparPedido(),
  pagamento: () => {
    if (!estado.carrinho.length) return;
    estado.forma = null;
    estado.entregue = '';
    estado.cliente = '';
    estado.envio = null;
    mostrar('pagamento');
    if (estado.modo === 'ficha_venda') { const c = $('#campo-cliente'); if (c) c.focus(); }
  },
  forma: (el) => {
    estado.forma = el.dataset.forma;
    renderPagamento();
    const sel = $('#tela-pagamento .forma.sel');
    if (sel) sel.focus();
  },
  entregue: (el) => {
    estado.entregue = centavosParaCampo(Number(el.dataset.valor));
    $('#campo-entregue').value = estado.entregue;
    atualizarPagamentoUI();
  },
  confirmar: () => { fecharFolha(); confirmarVenda(); },
  'nova-venda': () => { estado.modo = 'normal'; mostrar('venda'); },
  historico: () => {
    mostrar('historico');
    carregarReservas();
  },
  cancelar: (el) => pedirCancelamento(el.dataset.id),
  logout: () => sairComCuidado(async () => {
    try { await api('logout', {}, { sessao: estado.sessao && estado.sessao.sessao }); } catch (e) { /* ignora */ }
    estado.sessao = null;
    gravarSessao(null);
    estado.admin = { produtos: null, categorias: null, aparelhos: null, admins: null, resumo: null, dataResumo: null, fech: null, dataFech: null, sujos: {} };
    if (!LS.get('aparelho', null)) mostrar('config');
    else if (!estado.operador || !estado.ponto) mostrar('turno');
    else mostrar('venda');
  }),
  aba: (el) => sairComCuidado(() => { estado.abaAdmin = el.dataset.aba; renderAdmin(); }),
  'recarregar-aba': () => { carregando(); carregarAbaAdmin(true); },
  dia: (el) => {
    const qual = el.dataset.qual === 'resumo' ? 'dataResumo' : 'dataFech';
    const nova = somarDias(estado.admin[qual] || hoje(), Number(el.dataset.delta));
    if (nova > hoje()) return;
    estado.admin[qual] = nova;
    carregando();
    carregarAbaAdmin(true);
  },
  'salvar-fechamento': () => salvarFechamento(),
  'produto-novo': () => formProduto(null),
  'categoria-nova': () => formCategoria(null),
  'categoria-renomear': (el) => formCategoria(el.dataset.id),
  'categoria-ativo': (el) => alternarCategoria(el.dataset.id),
  'categoria-mover': (el) => moverCategoria(el.dataset.id, Number(el.dataset.dir)),
  'produto-editar': (el) => formProduto(el.dataset.id),
  'produto-ativo': (el) => alternarAtivo(el.dataset.id, el),
  'preco-salvar': (el) => salvarPreco(el.dataset.id, el),
  'preco-desfazer': (el) => {
    const id = el.dataset.id;
    delete estado.admin.sujos[id];
    const p = estado.admin.produtos.find((x) => x.id === id);
    document.querySelector(`[data-preco="${CSS.escape(id)}"]`).value = centavosParaCampo(p.preco_centavos);
    atualizarLinhaProduto(id);
  },
  mover: (el) => moverProduto(el.dataset.id, Number(el.dataset.dir)),
  'autorizar-este': () => { estado.aposLogin = 'admin'; mostrar('autorizar'); },
  revogar: (el) => revogarAparelho(el.dataset.id, el.dataset.nome),
  'admin-senha': (el) => formRedefinirSenha(el.dataset.usuario),
  'admin-desativar': (el) => {
    const u = el.dataset.usuario;
    confirmar({
      titulo: 'Desativar ' + u + '?',
      texto: 'Essa pessoa não conseguirá mais entrar na administração. Dá para reativar depois.',
      botao: 'Desativar ' + u,
      onOk: () => mudarAtivoAdmin(u, false)
    });
  },
  'admin-reativar': (el) => mudarAtivoAdmin(el.dataset.usuario, true)
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-acao]');
  if (!el || el.disabled) return;
  e.preventDefault();
  ACOES[el.dataset.acao](el, e);
});

document.addEventListener('submit', (e) => {
  const form = e.target;
  const tipo = form.dataset.form;
  if (!tipo) return;
  e.preventDefault();
  if (tipo === 'login') enviarLogin(form);
  else if (tipo === 'autorizar') enviarAutorizar(form);
  else if (tipo === 'turno') {
    const nome = form.nome.value.trim();
    const ponto = form.querySelector('input[name=ponto]:checked');
    if (!nome) {
      $('#erro-turno').hidden = false;
      form.nome.setAttribute('aria-invalid', 'true');
      form.nome.focus();
      return;
    }
    if (!ponto) return;
    comecarTurno(nome, ponto.value);
  } else if (tipo === 'cancelar') enviarCancelamento(form);
  else if (tipo === 'produto') enviarFormProduto(form);
  else if (tipo === 'categoria') enviarFormCategoria(form);
  else if (tipo === 'admin-novo') criarAdmin(form);
  else if (tipo === 'trocar-senha') trocarSenha(form);
  else if (tipo === 'redefinir') redefinirSenha(form);
});

document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.id === 'campo-entregue') {
    estado.entregue = el.value;
    atualizarPagamentoUI();
  } else if (el.id === 'campo-cliente') {
    estado.cliente = el.value;
    atualizarPagamentoUI();
  } else if (el.id === 'busca-reservas') {
    estado.busca = el.value;
    atualizarListaReservas();
  } else if (el.name === 'nome' && el.closest('form[data-form="turno"]')) {
    $('#erro-turno').hidden = true;
    el.removeAttribute('aria-invalid');
    atualizarBotaoTurno(el.closest('form'));
  } else if (el.dataset.fech) {
    const f = estado.admin.fech;
    f.campos[el.dataset.fech] = el.value;
    if (f.erros[el.dataset.fech]) {
      delete f.erros[el.dataset.fech];
      el.removeAttribute('aria-invalid');
      const msg = document.getElementById('erro-' + el.dataset.fech.replace('.', '-'));
      if (msg) msg.remove();
    }
    if (el.dataset.fech !== 'observacao') atualizarFechamentoUI();
  } else if (el.dataset.preco) {
    precoDigitado(el);
  } else if (el.closest('form[data-form="cancelar"]')) {
    atualizarFormCancelar(el.closest('form'));
  }
});

document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset.data === 'resumo' || el.dataset.data === 'fechamento') {
    const qual = el.dataset.data === 'resumo' ? 'dataResumo' : 'dataFech';
    estado.admin[qual] = el.value && el.value <= hoje() ? el.value : hoje();
    carregando();
    carregarAbaAdmin(true);
  } else if (el.name === 'ponto' && el.closest('form[data-form="turno"]')) {
    atualizarBotaoTurno(el.closest('form'));
  } else if (el.closest('form[data-form="cancelar"]')) {
    atualizarFormCancelar(el.closest('form'));
  }
});

// Toque fora da folha (no fundo escuro) fecha a folha.
$('#folha').addEventListener('click', (e) => { if (e.target === e.currentTarget) fecharFolha(); });

window.addEventListener('beforeunload', (e) => {
  if (estado.tela === 'admin' && precosNaoSalvos()) { e.preventDefault(); e.returnValue = ''; }
});

window.addEventListener('online', () => sincronizar(true));
document.addEventListener('visibilitychange', () => { if (!document.hidden) sincronizar(); });

/* =========================================================================
 * Início
 * ========================================================================= */

// Seguindo o celular (sem escolha salva): se o tema do celular mudar, o botão acompanha.
if (window.matchMedia) {
  const mq = matchMedia('(prefers-color-scheme: dark)');
  const seguir = () => { if (!LS.get('tema', null)) aplicarTema(null); };
  if (mq.addEventListener) mq.addEventListener('change', seguir); else if (mq.addListener) mq.addListener(seguir);
}

function iniciar() {
  aplicarTema(LS.get('tema', null));
  // No computador (localhost) o cache offline só liga com ?sw=1, para as mudanças aparecerem na hora.
  const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  if ('serviceWorker' in navigator && (!local || /[?&]sw=1/.test(location.search))) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* sem cache offline */ });
  }
  if (navigator.storage && navigator.storage.persist && !LS.get('persist_pedido', false)) {
    navigator.storage.persist().catch(() => {});
    try { LS.set('persist_pedido', true); } catch (e) { /* ignora */ }
  }
  // Mantém só o histórico de hoje.
  const h = LS.get('historico', null);
  if (h && h.data !== hoje()) salvarHistorico({ data: hoje(), vendas: [] });

  if (!LS.get('aparelho', null)) mostrar('config');
  else mostrar('turno');

  sincronizar(true);
  setInterval(() => sincronizar(), INTERVALO_SYNC);
}

iniciar();
