'use strict';

/* =========================================================================
 * Constantes
 * ========================================================================= */

const FORMAS = { dinheiro: 'Dinheiro', debito: 'Débito', credito: 'Crédito', pix: 'Pix', a_pagar: 'A pagar', ja_pago: 'Já pago' };
const FORMAS_PAGAS = ['dinheiro', 'debito', 'credito', 'pix'];
const MODOS = { normal: 'Venda', ficha_venda: 'Vender ficha', ficha_resgate: 'Resgatar ficha' };
const CATEGORIAS = [['bebida', 'Bebidas'], ['comida', 'Comidas'], ['doce', 'Doces']];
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
  pontoEscolhido: null,
  sincronizando: false,
  erroSync: '',
  semConexao: false,
  ultimoStatus: 0,
  ultimoCatalogo: 0,
  abaAdmin: 'resumo',
  admin: { produtos: null, aparelhos: null, admins: null, resumo: null, dataResumo: null, fech: null, dataFech: null }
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

function dataBR(aaaammdd) {
  const [a, m, d] = String(aaaammdd).split('-');
  return d + '/' + m + '/' + a;
}

function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
}

let toastTimer = null;
function toast(msg, tipo) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'toast ' + (tipo || '');
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, tipo === 'erro' ? 6000 : 3000);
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

function proximoNumero(ponto) {
  const c = LS.get('contador', null);
  const n = (c && c.data === hoje()) ? c.n + 1 : 1;
  return { numero: ponto + '-' + String(n).padStart(3, '0'), contador: { data: hoje(), n } };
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
      await apiAparelho('status', { pendentes: LS.get('fila_vendas', []).length });
      estado.ultimoStatus = Date.now();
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
  let texto, classe;
  if (estado.erroSync) {
    texto = '⚠ ' + estado.erroSync;
    classe = 'erro';
  } else if (rejeitadas) {
    texto = '⚠ ' + rejeitadas + (rejeitadas === 1 ? ' venda recusada' : ' vendas recusadas') + ' pelo servidor';
    classe = 'erro';
  } else if (fila.length) {
    texto = fila.length + (fila.length === 1 ? ' venda aguardando internet' : ' vendas aguardando internet');
    classe = 'pendente';
  } else if (canc.length) {
    texto = canc.length + (canc.length === 1 ? ' cancelamento aguardando internet' : ' cancelamentos aguardando internet');
    classe = 'pendente';
  } else if (estado.semConexao) {
    texto = 'Sem internet · nada pendente';
    classe = 'ok';
  } else {
    texto = 'Tudo sincronizado';
    classe = 'ok';
  }
  if (estado.sincronizando) texto += ' ⟳';
  document.querySelectorAll('.aviso-sync').forEach((el) => {
    el.textContent = texto;
    el.className = 'aviso-sync ' + classe;
  });
}

/* =========================================================================
 * Navegação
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

function topoAtendente() {
  const ap = LS.get('aparelho', {});
  return `
    <header class="topo">
      <span class="selo-ponto">${esc(ap.ponto)}</span>
      <button class="operador" data-acao="trocar-operador" title="Trocar atendente">${esc(estado.operador)} ✎</button>
      <button class="aviso-sync" data-acao="sincronizar"></button>
      <button class="secundario pequeno" data-acao="historico">Histórico</button>
      <button class="discreto" data-acao="abrir-admin" aria-label="Administração">⚙</button>
    </header>`;
}

/* =========================================================================
 * Tela 0: configurar aparelho
 * ========================================================================= */

function renderConfig() {
  $('#tela-config').innerHTML = `
    <div class="caixa-central">
      <h1>Cantina</h1>
      <p>Este aparelho ainda não está autorizado para registrar vendas.</p>
      <button class="primario grande" data-acao="configurar-aparelho">Configurar aparelho</button>
      <button class="secundario" data-acao="abrir-admin">Entrar como administrador</button>
    </div>`;
}

function renderLogin() {
  const titulo = estado.aposLogin === 'configurar' ? 'Configurar aparelho' : 'Administração';
  const ap = LS.get('aparelho', null);
  $('#tela-login').innerHTML = `
    <form class="caixa-central" data-form="login">
      <h1>${titulo}</h1>
      <p>Login de administrador</p>
      <label>Usuário <input name="usuario" autocomplete="username" autocapitalize="none" required></label>
      <label>Senha <input name="senha" type="password" autocomplete="current-password" required></label>
      <button class="primario grande" type="submit">Entrar</button>
      <button class="secundario" type="button" data-acao="${ap ? 'ir-venda' : 'ir-config'}">Voltar</button>
    </form>`;
  setTimeout(() => { const i = $('#tela-login input'); if (i) i.focus(); }, 50);
}

async function enviarLogin(form) {
  const btn = form.querySelector('button[type=submit]');
  btn.disabled = true;
  try {
    const r = await api('login', { usuario: form.usuario.value.trim(), senha: form.senha.value });
    estado.sessao = { sessao: r.sessao, usuario: r.usuario };
    gravarSessao(estado.sessao);
    mostrar(estado.aposLogin === 'configurar' ? 'autorizar' : 'admin');
  } catch (e) {
    toast(e.message, 'erro');
    btn.disabled = false;
  }
}

function renderAutorizar() {
  const ap = LS.get('aparelho', null);
  const fila = LS.get('fila_vendas', []);
  const p = estado.pontoEscolhido;
  $('#tela-autorizar').innerHTML = `
    <form class="caixa-central" data-form="autorizar">
      <h1>Autorizar este aparelho</h1>
      ${ap ? `<p class="alerta">Este aparelho já está autorizado como <b>${esc(ap.nome)} (${esc(ap.ponto)})</b>.
        Autorizar de novo substitui essa configuração.</p>` : ''}
      ${fila.length ? `<p class="alerta erro">Há ${fila.length} venda(s) não enviadas. Sincronize antes de reautorizar.</p>` : ''}
      <label>Nome do aparelho <input name="nome" required placeholder="Ex.: Celular P1" value="${p ? 'Celular ' + p : ''}"></label>
      <p>Ponto de venda (fica fixo neste aparelho)</p>
      <div class="linha-botoes">
        <button type="button" class="opcao ${p === 'P1' ? 'sel' : ''}" data-acao="escolher-ponto" data-ponto="P1">P1<small>Membros</small></button>
        <button type="button" class="opcao ${p === 'P2' ? 'sel' : ''}" data-acao="escolher-ponto" data-ponto="P2">P2<small>Público</small></button>
      </div>
      <button class="primario grande" type="submit" ${p && !fila.length ? '' : 'disabled'}>Autorizar</button>
      <button class="secundario" type="button" data-acao="${estado.sessao ? 'ir-admin' : 'ir-config'}">Voltar</button>
    </form>`;
}

async function enviarAutorizar(form) {
  const btn = form.querySelector('button[type=submit]');
  btn.disabled = true;
  try {
    const r = await apiAdmin('aparelho_autorizar', { nome: form.nome.value.trim(), ponto: estado.pontoEscolhido });
    LS.set('aparelho', { id: r.aparelho_id, nome: r.nome, ponto: r.ponto, token: r.token });
    estado.pontoEscolhido = null;
    estado.admin.aparelhos = null;
    toast('Aparelho autorizado: ' + r.nome + ' (' + r.ponto + ')', 'ok');
    try { await atualizarCatalogo(); } catch (e) { toast('Autorizado, mas o catálogo não carregou: ' + e.message, 'erro'); }
    mostrar('turno');
  } catch (e) {
    toast(e.message, 'erro');
    btn.disabled = false;
  }
}

/* =========================================================================
 * Tela 1: início do turno
 * ========================================================================= */

function renderTurno() {
  const ap = LS.get('aparelho', {});
  $('#tela-turno').innerHTML = `
    <form class="caixa-central" data-form="turno">
      <div class="selo-ponto grande">${esc(ap.ponto)}</div>
      <p class="sutil">${esc(ap.nome)}</p>
      <h1>Início do turno</h1>
      <label>Seu nome <input name="nome" required autocomplete="off" value="${esc(LS.get('operador', ''))}"></label>
      <button class="primario grande" type="submit">Começar</button>
      <button class="aviso-sync" type="button" data-acao="sincronizar"></button>
    </form>`;
}

/* =========================================================================
 * Tela 2: venda
 * ========================================================================= */

function renderVenda() {
  const prods = catalogo().produtos || [];
  const grupos = CATEGORIAS.map(([cat, titulo]) => {
    const itens = prods.filter((p) => p.categoria === cat);
    if (!itens.length) return '';
    return `<h2 class="categoria">${titulo}</h2>
      <div class="grade">${itens.map((p) => `
        <button class="produto" data-acao="adicionar" data-id="${esc(p.id)}">
          <span class="nome">${esc(p.nome)}</span>
          <span class="preco">${reais(p.preco_centavos)}</span>
          <span class="qtd" data-qtd="${esc(p.id)}" hidden></span>
        </button>`).join('')}
      </div>`;
  }).join('');

  const faixa = {
    normal: '',
    ficha_venda: '<div class="faixa faixa-ficha_venda">VENDENDO FICHA · entregar fichas impressas</div>',
    ficha_resgate: '<div class="faixa faixa-ficha_resgate">RESGATANDO FICHA · recolher as fichas</div>'
  }[estado.modo];

  $('#tela-venda').className = 'tela modo-' + estado.modo;
  $('#tela-venda').innerHTML = `
    ${topoAtendente()}
    <nav class="modos">
      ${Object.keys(MODOS).map((m) => `<button class="modo-${m} ${estado.modo === m ? 'sel' : ''}" data-acao="modo" data-modo="${m}">${MODOS[m]}</button>`).join('')}
    </nav>
    ${faixa}
    <main class="produtos">
      ${grupos || '<p class="vazio">Nenhum produto carregado. Conecte à internet e toque no aviso de sincronização.</p>'}
      <button class="link" data-acao="historico">Histórico do dia</button>
    </main>
    <footer class="barra">
      <div class="itens-pedido" id="barra-itens"></div>
      <div class="linha-total">
        <div class="total"><small>Total</small><strong id="barra-total">R$ 0,00</strong></div>
        <button id="btn-pagamento" class="primario" data-acao="pagamento" disabled>Pagamento</button>
      </div>
    </footer>`;
  atualizarCarrinhoUI();
  atualizarAviso();
}

function totalCarrinho() {
  return estado.carrinho.reduce((s, i) => s + i.qtd * i.produto.preco_centavos, 0);
}

function atualizarCarrinhoUI() {
  document.querySelectorAll('[data-qtd]').forEach((el) => {
    const item = estado.carrinho.find((i) => i.produto.id === el.dataset.qtd);
    el.hidden = !item;
    el.textContent = item ? item.qtd : '';
    el.closest('.produto').classList.toggle('com-qtd', !!item);
  });
  const itens = $('#barra-itens');
  if (!itens) return;
  itens.innerHTML = estado.carrinho.length
    ? estado.carrinho.map((i) => `
        <span class="chip">${i.qtd}× ${esc(i.produto.nome)}
          <button data-acao="remover" data-id="${esc(i.produto.id)}" aria-label="Tirar um">−</button></span>`).join('') +
      '<button class="chip limpar" data-acao="limpar">Limpar</button>'
    : '<span class="sutil">Toque nos produtos para montar o pedido</span>';
  $('#barra-total').textContent = reais(totalCarrinho());
  $('#btn-pagamento').disabled = estado.carrinho.length === 0;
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

/* =========================================================================
 * Tela 3: pagamento
 * ========================================================================= */

function renderPagamento() {
  const ap = LS.get('aparelho', {});
  const formas = formasPermitidas(estado.modo, ap.ponto);
  if (formas.indexOf(estado.forma) < 0) estado.forma = formas.length === 1 ? formas[0] : null;
  const total = totalCarrinho();
  const atalhos = [1000, 2000, 5000, 10000].filter((v) => v > total);

  $('#tela-pagamento').className = 'tela modo-' + estado.modo;
  $('#tela-pagamento').innerHTML = `
    <header class="topo">
      <button class="secundario" data-acao="ir-venda">← Voltar</button>
      <span class="titulo-modo modo-${estado.modo}">${MODOS[estado.modo]}</span>
      <span class="aviso-sync"></span>
    </header>
    <div class="conteudo">
      <ul class="resumo-itens">
        ${estado.carrinho.map((i) => `<li><span>${i.qtd}× ${esc(i.produto.nome)}</span><span>${reais(i.qtd * i.produto.preco_centavos)}</span></li>`).join('')}
      </ul>
      <div class="total-grande"><small>Total</small>${reais(total)}</div>
      <div class="formas">
        ${formas.map((f) => `<button class="forma ${estado.forma === f ? 'sel' : ''} forma-${f}" data-acao="forma" data-forma="${f}">${FORMAS[f]}</button>`).join('')}
      </div>
      ${estado.forma === 'a_pagar' ? '<p class="alerta">Fichas entregues sem pagamento agora. O membro paga depois.</p>' : ''}
      ${estado.forma === 'ja_pago' ? '<p class="alerta">O cliente já pagou a ficha. Nada a cobrar.</p>' : ''}
      ${['debito', 'credito', 'pix'].indexOf(estado.forma) >= 0 ? '<p class="alerta">Cobre ' + reais(total) + ' na maquininha deste ponto.</p>' : ''}
      ${estado.forma === 'dinheiro' ? `
        <div class="dinheiro">
          <label>Valor recebido
            <input id="campo-entregue" inputmode="decimal" autocomplete="off" placeholder="0,00" value="${esc(estado.entregue)}">
          </label>
          <div class="atalhos">
            <button data-acao="entregue" data-valor="${total}">Exato</button>
            ${atalhos.map((v) => `<button data-acao="entregue" data-valor="${v}">${reais(v).replace(',00', '')}</button>`).join('')}
          </div>
          <div class="troco"><small>Troco</small><strong id="valor-troco">—</strong></div>
        </div>` : ''}
      <button id="btn-confirmar" class="primario grande" data-acao="confirmar" disabled>Confirmar</button>
    </div>`;
  atualizarPagamentoUI();
  atualizarAviso();
}

function atualizarPagamentoUI() {
  const total = totalCarrinho();
  let ok = !!estado.forma && estado.carrinho.length > 0;
  if (estado.forma === 'dinheiro') {
    const entregue = lerReais(estado.entregue);
    const troco = $('#valor-troco');
    if (isNaN(entregue)) {
      troco.textContent = '—';
      troco.className = '';
      ok = false;
    } else if (entregue < total) {
      troco.textContent = 'Faltam ' + reais(total - entregue);
      troco.className = 'falta';
      ok = false;
    } else {
      troco.textContent = reais(entregue - total);
      troco.className = '';
    }
  }
  const btn = $('#btn-confirmar');
  if (btn) btn.disabled = !ok;
}

function confirmarVenda() {
  const ap = LS.get('aparelho', null);
  if (!ap || !estado.forma || !estado.carrinho.length) return;
  const total = totalCarrinho();
  const dinheiro = estado.forma === 'dinheiro';
  const entregue = dinheiro ? lerReais(estado.entregue) : null;
  if (dinheiro && (isNaN(entregue) || entregue < total)) return;
  const semReceber = estado.forma === 'a_pagar' || estado.forma === 'ja_pago';
  const num = proximoNumero(ap.ponto);
  const venda = {
    id: uuid(),
    numero_pedido: num.numero,
    criado_em: agoraISO(),
    operador: estado.operador,
    tipo: estado.modo,
    forma_pagamento: estado.forma,
    total_centavos: total,
    valor_recebido_centavos: semReceber ? 0 : total,
    dinheiro_entregue_centavos: dinheiro ? entregue : null,
    troco_centavos: dinheiro ? entregue - total : null,
    itens: estado.carrinho.map((i) => ({
      produto_id: i.produto.id,
      produto_nome: i.produto.nome,
      categoria: i.produto.categoria,
      quantidade: i.qtd,
      preco_unitario_centavos: i.produto.preco_centavos
    }))
  };
  // A venda vai para a fila local ANTES de qualquer envio.
  try {
    const fila = LS.get('fila_vendas', []);
    fila.push(venda);
    LS.set('fila_vendas', fila);
  } catch (e) {
    alert('ERRO: não foi possível salvar a venda neste aparelho. A venda NÃO foi registrada. Tente de novo.');
    return;
  }
  try { LS.set('contador', num.contador); } catch (e) { /* ignora */ }
  const h = historico();
  h.vendas.push(Object.assign({ status: 'confirmada' }, venda));
  salvarHistorico(h);

  estado.ultimaVenda = venda;
  estado.carrinho = [];
  estado.forma = null;
  estado.entregue = '';
  estado.modo = 'normal';  // R13: volta para o modo Venda
  mostrar('confirmado');
  sincronizar();
}

/* =========================================================================
 * Tela 4: pedido confirmado
 * ========================================================================= */

function renderConfirmado() {
  const v = estado.ultimaVenda;
  if (!v) { mostrar('venda'); return; }
  const lista = v.itens.map((i) => `<li><b>${i.quantidade}×</b> ${esc(i.produto_nome)}</li>`).join('');
  let extra = '';
  if (v.tipo === 'ficha_venda') {
    extra = `<div class="faixa faixa-ficha_venda grande">Entregar fichas: ${v.itens.map((i) => i.quantidade + ' ' + esc(i.produto_nome.toLowerCase())).join(', ')}</div>`;
  } else if (v.tipo === 'ficha_resgate') {
    extra = '<div class="faixa faixa-ficha_resgate grande">Recolher as fichas e entregar os produtos</div>';
  }
  $('#tela-confirmado').className = 'tela';
  $('#tela-confirmado').innerHTML = `
    <div class="conteudo confirmado">
      <p class="sutil">Pedido</p>
      <div class="numero-pedido">${esc(v.numero_pedido)}</div>
      ${extra}
      <ul class="itens-grandes">${lista}</ul>
      <p class="linha-pagto">${reais(v.total_centavos)} · ${FORMAS[v.forma_pagamento]}
        ${v.forma_pagamento === 'dinheiro' ? `<br><span class="troco-final">Troco: ${reais(v.troco_centavos)}</span>` : ''}</p>
      <button class="primario grande" data-acao="nova-venda">Nova venda</button>
      <span class="aviso-sync"></span>
    </div>`;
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

  $('#tela-historico').className = 'tela';
  $('#tela-historico').innerHTML = `
    <header class="topo">
      <button class="secundario" data-acao="ir-venda">← Venda</button>
      <span class="titulo-modo">Histórico de hoje</span>
      <button class="aviso-sync" data-acao="sincronizar"></button>
    </header>
    <div class="conteudo">
      <p class="sutil">${conf.length} venda(s) · recebido neste aparelho: <b>${reais(totalDia)}</b></p>
      ${vendas.length ? '' : '<p class="vazio">Nenhuma venda hoje neste aparelho.</p>'}
      <ul class="historico">
        ${vendas.map((v) => {
          const fila = naFila.get(v.id);
          let situacao;
          if (v.status === 'cancelada') situacao = '<span class="tag cancelada">Cancelada' + (cancPend.has(v.id) ? ' · envio pendente' : '') + '</span>';
          else if (fila && fila.erro) situacao = '<span class="tag erro">Recusada: ' + esc(fila.erro) + '</span>';
          else if (fila) situacao = '<span class="tag pendente">Pendente</span>';
          else situacao = '<span class="tag ok">Enviada</span>';
          return `
          <li class="${v.status === 'cancelada' ? 'riscada' : ''}">
            <div class="h-linha1"><b>${esc(v.numero_pedido)}</b> <span>${hora(v.criado_em)}</span>
              ${v.tipo !== 'normal' ? `<span class="tag modo-${v.tipo}">${MODOS[v.tipo]}</span>` : ''}
              <b class="h-total">${reais(v.total_centavos)}</b></div>
            <div class="h-linha2">${v.itens.map((i) => i.quantidade + '× ' + esc(i.produto_nome)).join(', ')}</div>
            <div class="h-linha3">${FORMAS[v.forma_pagamento]} · ${esc(v.operador)} · ${situacao}
              ${v.motivo_cancelamento ? '<br>Motivo: ' + esc(v.motivo_cancelamento) : ''}
              ${v.erro_cancelamento ? '<br><span class="tag erro">Cancelamento recusado: ' + esc(v.erro_cancelamento) + '</span>' : ''}
            </div>
            ${v.status !== 'cancelada' ? `<button class="perigo pequeno" data-acao="cancelar" data-id="${esc(v.id)}">Cancelar</button>` : ''}
          </li>`;
        }).join('')}
      </ul>
    </div>`;
  atualizarAviso();
}

function pedirCancelamento(id) {
  const h = historico();
  const v = h.vendas.find((x) => x.id === id);
  if (!v) return;
  const dlg = $('#dlg-cancelar');
  $('#dlg-cancelar-num').textContent = v.numero_pedido;
  const campo = $('#dlg-cancelar-motivo');
  campo.value = '';
  dlg.onclose = () => {
    if (dlg.returnValue !== 'ok') return;
    const motivo = campo.value.trim();
    if (!motivo) { toast('Informe o motivo.', 'erro'); return; }
    const h2 = historico();
    const v2 = h2.vendas.find((x) => x.id === id);
    if (!v2) return;
    v2.status = 'cancelada';
    v2.motivo_cancelamento = motivo;
    delete v2.erro_cancelamento;
    salvarHistorico(h2);
    try {
      const fila = LS.get('fila_cancelamentos', []).filter((c) => c.id !== id);
      fila.push({ id, motivo });
      LS.set('fila_cancelamentos', fila);
    } catch (e) {
      alert('Não foi possível salvar o cancelamento neste aparelho.');
      return;
    }
    renderHistorico();
    sincronizar();
  };
  dlg.returnValue = '';
  dlg.showModal();
}

/* =========================================================================
 * Área de administrador
 * ========================================================================= */

const ABAS_ADMIN = [
  ['resumo', 'Resumo do dia'],
  ['fechamento', 'Fechamento'],
  ['produtos', 'Produtos'],
  ['aparelhos', 'Aparelhos'],
  ['admins', 'Administradores']
];

function renderAdmin() {
  if (!estado.sessao) { estado.aposLogin = 'admin'; mostrar('login'); return; }
  const ap = LS.get('aparelho', null);
  $('#tela-admin').className = 'tela admin';
  $('#tela-admin').innerHTML = `
    <header class="topo">
      <span class="titulo-modo">Administração · ${esc(estado.sessao.usuario)}</span>
      ${ap ? '<button class="secundario" data-acao="ir-venda">Vendas</button>' : ''}
      <button class="secundario" data-acao="logout">Sair</button>
    </header>
    <nav class="abas">
      ${ABAS_ADMIN.map(([id, t]) => `<button class="${estado.abaAdmin === id ? 'sel' : ''}" data-acao="aba" data-aba="${id}">${t}</button>`).join('')}
    </nav>
    <div class="conteudo" id="admin-conteudo"><p class="sutil">Carregando…</p></div>`;
  carregarAbaAdmin();
}

async function carregarAbaAdmin(forcar) {
  const a = estado.admin;
  const aba = estado.abaAdmin;
  try {
    if (aba === 'produtos' && (forcar || !a.produtos)) a.produtos = (await apiAdmin('produtos_listar')).produtos;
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
    if (estado.tela !== 'admin') return;
    $('#admin-conteudo').innerHTML = `<p class="alerta erro">${esc(e.message)}</p>
      <button class="secundario" data-acao="recarregar-aba">Tentar de novo</button>`;
    return;
  }
  if (estado.tela !== 'admin' || estado.abaAdmin !== aba) return;
  ({ produtos: renderProdutos, aparelhos: renderAparelhos, admins: renderAdmins, resumo: renderResumo, fechamento: renderFechamento })[aba]();
}

/* ---------- Produtos ---------- */

function opcoesCategoria(sel) {
  return CATEGORIAS.map(([c, t]) => `<option value="${c}" ${c === sel ? 'selected' : ''}>${t}</option>`).join('');
}

function renderProdutos() {
  const ps = estado.admin.produtos;
  $('#admin-conteudo').innerHTML = `
    <form class="cartao novo-produto" data-form="produto-novo">
      <h3>Novo produto</h3>
      <div class="campos-produto">
        <input name="nome" placeholder="Nome" required>
        <select name="categoria">${opcoesCategoria('comida')}</select>
        <input name="preco" inputmode="decimal" placeholder="Preço (ex.: 6,00)" required>
      </div>
      <button class="primario" type="submit">Criar produto</button>
    </form>
    <p class="sutil">Mude o que precisar na linha e toque em Salvar. Produto inativo não aparece na tela de venda.</p>
    ${ps.map((p, i) => `
      <div class="cartao produto-adm ${p.ativo ? '' : 'inativo'}" data-produto="${esc(p.id)}">
        <div class="ordem">
          <button data-acao="mover" data-id="${esc(p.id)}" data-dir="-1" ${i === 0 ? 'disabled' : ''} aria-label="Subir">▲</button>
          <button data-acao="mover" data-id="${esc(p.id)}" data-dir="1" ${i === ps.length - 1 ? 'disabled' : ''} aria-label="Descer">▼</button>
        </div>
        <div class="campos-produto">
          <input data-campo="nome" value="${esc(p.nome)}">
          <select data-campo="categoria">${opcoesCategoria(p.categoria)}</select>
          <input data-campo="preco" inputmode="decimal" value="${centavosParaCampo(p.preco_centavos)}">
          <label class="check"><input type="checkbox" data-campo="ativo" ${p.ativo ? 'checked' : ''}> Ativo</label>
        </div>
        <button class="primario pequeno" data-acao="produto-salvar" data-id="${esc(p.id)}">Salvar</button>
      </div>`).join('')}`;
}

async function salvarProduto(id) {
  const linha = document.querySelector(`[data-produto="${CSS.escape(id)}"]`);
  const preco = lerReais(linha.querySelector('[data-campo=preco]').value);
  if (isNaN(preco)) { toast('Preço inválido.', 'erro'); return; }
  const atual = estado.admin.produtos.find((p) => p.id === id);
  const produto = {
    id,
    nome: linha.querySelector('[data-campo=nome]').value.trim(),
    categoria: linha.querySelector('[data-campo=categoria]').value,
    preco_centavos: preco,
    ativo: linha.querySelector('[data-campo=ativo]').checked,
    ordem: atual ? atual.ordem : undefined
  };
  try {
    await apiAdmin('produto_salvar', { produto });
    toast('Produto salvo: ' + produto.nome, 'ok');
    estado.ultimoCatalogo = 0;
    await carregarAbaAdmin(true);
  } catch (e) {
    if (e.codigo !== 'sessao') toast(e.message, 'erro');
  }
}

async function criarProduto(form) {
  const preco = lerReais(form.preco.value);
  if (isNaN(preco)) { toast('Preço inválido.', 'erro'); return; }
  try {
    await apiAdmin('produto_salvar', { produto: { nome: form.nome.value.trim(), categoria: form.categoria.value, preco_centavos: preco, ativo: true } });
    toast('Produto criado.', 'ok');
    estado.ultimoCatalogo = 0;
    await carregarAbaAdmin(true);
  } catch (e) {
    if (e.codigo !== 'sessao') toast(e.message, 'erro');
  }
}

async function moverProduto(id, dir) {
  const ps = estado.admin.produtos.slice();
  const i = ps.findIndex((p) => p.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= ps.length) return;
  [ps[i], ps[j]] = [ps[j], ps[i]];
  estado.admin.produtos = ps;
  renderProdutos();
  try {
    await apiAdmin('produtos_ordenar', { ids: ps.map((p) => p.id) });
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
    <button class="primario" data-acao="autorizar-este">Autorizar este aparelho</button>
    ${lista.length ? '' : '<p class="vazio">Nenhum aparelho autorizado ainda.</p>'}
    ${lista.map((a) => `
      <div class="cartao ${a.ativo ? '' : 'inativo'}">
        <div><b>${esc(a.nome)}</b> <span class="selo-ponto">${esc(a.ponto)}</span>
          ${meu && meu.id === a.id ? '<span class="tag ok">este aparelho</span>' : ''}
          ${a.ativo ? '' : '<span class="tag cancelada">revogado</span>'}</div>
        <div class="sutil">Última sincronização: ${dataHora(a.ultima_sincronizacao)} · Pendentes: ${a.pendentes}</div>
        ${a.ativo ? `<button class="perigo pequeno" data-acao="revogar" data-id="${esc(a.id)}" data-nome="${esc(a.nome)}">Revogar</button>` : ''}
      </div>`).join('')}`;
}

async function revogarAparelho(id, nome) {
  if (!confirm('Revogar o aparelho "' + nome + '"? Ele não conseguirá mais enviar vendas.')) return;
  try {
    await apiAdmin('aparelho_revogar', { id });
    toast('Aparelho revogado.', 'ok');
    await carregarAbaAdmin(true);
  } catch (e) {
    if (e.codigo !== 'sessao') toast(e.message, 'erro');
  }
}

/* ---------- Administradores ---------- */

function renderAdmins() {
  $('#admin-conteudo').innerHTML = `
    ${estado.admin.admins.map((a) => `
      <div class="cartao ${a.ativo ? '' : 'inativo'}">
        <b>${esc(a.usuario)}</b> ${a.ativo ? '<span class="tag ok">ativo</span>' : '<span class="tag cancelada">desativado</span>'}
        ${a.usuario.toLowerCase() === estado.sessao.usuario.toLowerCase() ? '<span class="sutil">(você)</span>'
          : `<button class="${a.ativo ? 'perigo' : 'secundario'} pequeno" data-acao="admin-ativo" data-usuario="${esc(a.usuario)}" data-ativo="${a.ativo ? '0' : '1'}">${a.ativo ? 'Desativar' : 'Ativar'}</button>`}
      </div>`).join('')}
    <form class="cartao" data-form="admin-novo">
      <h3>Novo administrador</h3>
      <p class="sutil">Se o usuário já existir, a senha dele será redefinida.</p>
      <label>Usuário <input name="usuario" autocapitalize="none" required></label>
      <label>Senha (mín. 6) <input name="senha" type="password" autocomplete="new-password" minlength="6" required></label>
      <button class="primario" type="submit">Salvar administrador</button>
    </form>
    <form class="cartao" data-form="trocar-senha">
      <h3>Trocar minha senha</h3>
      <label>Senha atual <input name="atual" type="password" autocomplete="current-password" required></label>
      <label>Senha nova (mín. 6) <input name="nova" type="password" autocomplete="new-password" minlength="6" required></label>
      <button class="primario" type="submit">Trocar senha</button>
    </form>`;
}

async function salvarAdmin(form) {
  try {
    const usuario = form.usuario.value.trim();
    const existente = (estado.admin.admins || []).find((a) => a.usuario.toLowerCase() === usuario.toLowerCase());
    await apiAdmin('admin_salvar', { usuario, senha: form.senha.value, ativo: existente ? existente.ativo : true });
    toast('Administrador salvo.', 'ok');
    await carregarAbaAdmin(true);
  } catch (e) {
    if (e.codigo !== 'sessao') toast(e.message, 'erro');
  }
}

async function mudarAtivoAdmin(usuario, ativo) {
  try {
    await apiAdmin('admin_salvar', { usuario, ativo });
    await carregarAbaAdmin(true);
  } catch (e) {
    if (e.codigo !== 'sessao') toast(e.message, 'erro');
  }
}

async function trocarSenha(form) {
  try {
    await apiAdmin('trocar_senha', { senha_atual: form.atual.value, senha_nova: form.nova.value });
    toast('Senha trocada.', 'ok');
    form.reset();
  } catch (e) {
    if (e.codigo !== 'sessao') toast(e.message, 'erro');
  }
}

/* ---------- Resumo do dia ---------- */

function seletorData(valor, acao) {
  return `<div class="seletor-data">
    <input type="date" value="${valor}" data-data="${acao}">
    <button class="secundario pequeno" data-acao="recarregar-aba">Atualizar</button>
  </div>`;
}

function blocoAparelhos(r) {
  if (!r.aparelhos.length) return '';
  return `<div class="cartao"><h3>Aparelhos</h3>${r.aparelhos.map((a) => {
    const alerta = alertaAparelho(a, r);
    return `<div class="${alerta ? 'alerta erro' : ''}"><b>${esc(a.nome)}</b> (${esc(a.ponto)}) · última sincronização ${dataHora(a.ultima_sincronizacao)}
      · pendentes: ${a.pendentes}${alerta ? '<br>⚠ ' + alerta : ''}</div>`;
  }).join('')}</div>`;
}

// R12: avisa se o aparelho informou vendas pendentes ou está sem contato há muito tempo no dia do fechamento.
function alertaAparelho(a, r) {
  if (a.pendentes > 0) return a.pendentes + ' venda(s) pendente(s) neste aparelho. Conecte-o à internet antes de fechar.';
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
  const blocoPonto = (p) => {
    const d = r.pontos[p];
    const totalForma = FORMAS_PAGAS.reduce((s, f) => s + d.por_forma[f], 0);
    return `<div class="cartao">
      <h3>${p} · ${d.qtd_vendas} venda(s)</h3>
      <p class="sutil">Vendas: ${d.por_tipo.normal} · Fichas vendidas: ${d.por_tipo.ficha_venda} · Fichas resgatadas: ${d.por_tipo.ficha_resgate}</p>
      <table class="tabela">
        ${FORMAS_PAGAS.map((f) => `<tr><td>${FORMAS[f]}</td><td class="num">${reais(d.por_forma[f])}</td></tr>`).join('')}
        <tr class="soma"><td>Total recebido</td><td class="num">${reais(totalForma)}</td></tr>
      </table>
      ${p === 'P1' ? `<p>Fichas a pagar no dia: <b>${reais(d.fichas_a_pagar_dia_centavos)}</b> · Resgates pagos na hora: <b>${reais(d.resgates_pagos_na_hora_dia_centavos)}</b></p>` : ''}
      ${blocoCancelamentos(d.cancelamentos)}
    </div>`;
  };
  $('#admin-conteudo').innerHTML = `
    ${seletorData(estado.admin.dataResumo, 'resumo')}
    ${blocoAparelhos(r)}
    ${blocoPonto('P1')}
    ${blocoPonto('P2')}
    <div class="cartao"><h3>Fichas a pagar (P1, acumulado)</h3>
      <p class="numero-destaque ${r.fichas_a_pagar_acumulado_centavos > 0 ? 'falta' : ''}">${reais(r.fichas_a_pagar_acumulado_centavos)}</p>
      <p class="sutil">Fichas entregues “a pagar” menos resgates pagos na hora. Positivo = há fichas ainda não pagas.</p></div>
    <div class="cartao"><h3>Por produto</h3>
      ${r.por_produto.length ? `<table class="tabela">
        <tr><th>Produto</th><th class="num">Qtd</th><th class="num">Total</th></tr>
        ${r.por_produto.map((p) => `<tr><td>${esc(p.produto_nome)}</td><td class="num">${p.quantidade}</td><td class="num">${reais(p.total_centavos)}</td></tr>`).join('')}
      </table>
      <p class="sutil">Inclui vendas comuns, fichas vendidas e fichas resgatadas.</p>` : '<p class="vazio">Sem vendas.</p>'}
    </div>`;
}

function blocoCancelamentos(lista) {
  if (!lista.length) return '<p class="sutil">Nenhum cancelamento.</p>';
  return `<p><b>Cancelamentos (${lista.length})</b></p><ul class="lista-simples">${lista.map((c) =>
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
  estado.admin.fech = { resumo, campos };
}

function valorCampo(chave) {
  const v = lerReais(estado.admin.fech.campos[chave]);
  return isNaN(v) ? null : v;
}

function renderFechamento() {
  const { resumo: r, campos } = estado.admin.fech;
  const ex = r.fechamento_existente;
  const alertas = r.aparelhos.map((a) => alertaAparelho(a, r)).filter(Boolean);
  const tabelaPonto = (p) => {
    const app = r.pontos[p].por_forma;
    return `<div class="cartao"><h3>${p} · maquininha do ${p}</h3>
      <table class="tabela fech">
        <tr><th class="col-forma">Forma</th><th class="num">App</th><th>Máquina</th><th class="num">Diferença</th></tr>
        ${['credito', 'debito', 'pix'].map((f) => `
          <tr><td>${FORMAS[f]}</td><td class="num">${reais(app[f])}</td>
            <td><input inputmode="decimal" placeholder="0,00" data-fech="${p}.${f}" value="${esc(campos[p + '.' + f])}"></td>
            <td class="num" id="dif-${p}-${f}"></td></tr>`).join('')}
        <tr class="soma"><td>Total</td><td class="num">${reais(app.credito + app.debito + app.pix)}</td>
          <td class="num" id="maq-${p}-total"></td><td class="num" id="dif-${p}-total"></td></tr>
      </table>
      ${blocoCancelamentos(r.pontos[p].cancelamentos)}
    </div>`;
  };
  $('#admin-conteudo').innerHTML = `
    ${seletorData(estado.admin.dataFech, 'fechamento')}
    ${ex ? `<p class="alerta">Este dia já foi fechado. Salvar de novo substitui o fechamento (a versão anterior fica no log).</p>` : ''}
    ${blocoAparelhos(r)}
    ${alertas.length ? '' : '<p class="alerta ok">Todos os aparelhos ativos estão sincronizados.</p>'}
    ${tabelaPonto('P1')}
    ${tabelaPonto('P2')}
    <p class="dica">💡 Se a diferença de crédito e a de débito se anulam, provavelmente a forma foi escolhida errada; não é falta de dinheiro.</p>
    <div class="cartao"><h3>Dinheiro (caixa único dos dois pontos)</h3>
      <table class="tabela fech">
        <tr><td>Fundo de troco (início do dia)</td><td><input inputmode="decimal" placeholder="0,00" data-fech="fundo" value="${esc(campos.fundo)}"></td></tr>
        <tr><td>Dinheiro lançado no P1</td><td class="num">${reais(r.pontos.P1.por_forma.dinheiro)}</td></tr>
        <tr><td>Dinheiro lançado no P2</td><td class="num">${reais(r.pontos.P2.por_forma.dinheiro)}</td></tr>
        <tr><td>Esperado no caixa</td><td class="num" id="din-esperado"></td></tr>
        <tr><td>Contado no fim do dia</td><td><input inputmode="decimal" placeholder="0,00" data-fech="contado" value="${esc(campos.contado)}"></td></tr>
        <tr class="soma"><td>Diferença</td><td class="num" id="din-dif"></td></tr>
      </table>
    </div>
    <div class="cartao"><h3>Fichas a pagar (P1)</h3>
      <p>No dia: <b>${reais(r.pontos.P1.fichas_a_pagar_dia_centavos - r.pontos.P1.resgates_pagos_na_hora_dia_centavos)}</b>
        · Acumulado: <b class="${r.fichas_a_pagar_acumulado_centavos > 0 ? 'falta' : ''}">${reais(r.fichas_a_pagar_acumulado_centavos)}</b></p>
      <p class="sutil">Só informativo.</p></div>
    <div class="cartao"><label>Observação
      <textarea rows="3" data-fech="observacao">${esc(campos.observacao)}</textarea></label></div>
    <button class="primario grande" data-acao="salvar-fechamento">Salvar fechamento</button>
    ${ex ? `<p class="sutil">Último fechamento por ${esc((ex.caixa_dinheiro || Object.values(ex.pontos)[0] || {}).responsavel)} em ${dataHora((ex.caixa_dinheiro || Object.values(ex.pontos)[0] || {}).fechado_em)}.</p>` : ''}`;
  atualizarFechamentoUI();
}

function celulaDif(id, valor) {
  const el = $('#' + id);
  if (!el) return;
  if (valor === null) { el.textContent = '—'; el.className = 'num'; return; }
  el.textContent = reaisSinal(valor);
  el.className = 'num ' + (valor === 0 ? 'certo' : 'falta');
}

function atualizarFechamentoUI() {
  const { resumo: r } = estado.admin.fech;
  ['P1', 'P2'].forEach((p) => {
    const app = r.pontos[p].por_forma;
    let somaMaq = 0, somaDif = 0, completo = true;
    ['credito', 'debito', 'pix'].forEach((f) => {
      const m = valorCampo(p + '.' + f);
      if (m === null) { completo = false; celulaDif(`dif-${p}-${f}`, null); return; }
      somaMaq += m;
      somaDif += m - app[f];
      celulaDif(`dif-${p}-${f}`, m - app[f]);
    });
    $(`#maq-${p}-total`).textContent = completo ? reais(somaMaq) : '—';
    celulaDif(`dif-${p}-total`, completo ? somaDif : null);
  });
  const fundo = valorCampo('fundo');
  const contado = valorCampo('contado');
  const lancado = r.pontos.P1.por_forma.dinheiro + r.pontos.P2.por_forma.dinheiro;
  $('#din-esperado').textContent = fundo === null ? '—' : reais(fundo + lancado);
  celulaDif('din-dif', fundo === null || contado === null ? null : contado - fundo - lancado);
}

async function salvarFechamento(btn) {
  const { resumo: r } = estado.admin.fech;
  const faltando = [];
  const pontos = ['P1', 'P2'].map((p) => {
    const v = {};
    ['credito', 'debito', 'pix'].forEach((f) => {
      const x = valorCampo(p + '.' + f);
      if (x === null) faltando.push(FORMAS[f] + ' ' + p);
      v[f] = x;
    });
    return { ponto: p, credito_maquininha_centavos: v.credito, debito_maquininha_centavos: v.debito, pix_maquininha_centavos: v.pix };
  });
  const fundo = valorCampo('fundo');
  const contado = valorCampo('contado');
  if (fundo === null) faltando.push('fundo de troco');
  if (contado === null) faltando.push('dinheiro contado');
  if (faltando.length) {
    toast('Preencha (use 0 se não houve): ' + faltando.join(', '), 'erro');
    return;
  }
  const alertas = r.aparelhos.map((a) => alertaAparelho(a, r)).filter(Boolean);
  if (alertas.length && !confirm('Atenção:\n\n' + alertas.join('\n') + '\n\nSalvar o fechamento mesmo assim?')) return;
  btn.disabled = true;
  try {
    await apiAdmin('fechamento_salvar', {
      data: r.data,
      pontos,
      dinheiro: { fundo_troco_centavos: fundo, dinheiro_contado_centavos: contado },
      observacao: estado.admin.fech.campos.observacao || ''
    });
    toast('Fechamento de ' + dataBR(r.data) + ' salvo.', 'ok');
    await carregarAbaAdmin(true);
  } catch (e) {
    if (e.codigo !== 'sessao') toast(e.message, 'erro');
    btn.disabled = false;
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
  'ir-venda': () => {
    if (!LS.get('aparelho', null)) mostrar('config');
    else if (!estado.operador) mostrar('turno');
    else mostrar('venda');
  },
  'escolher-ponto': (el) => {
    const nome = $('#tela-autorizar [name=nome]');
    const nomeAtual = nome ? nome.value : '';
    estado.pontoEscolhido = el.dataset.ponto;
    renderAutorizar();
    const novo = $('#tela-autorizar [name=nome]');
    if (nomeAtual && !/^Celular P[12]$/.test(nomeAtual)) novo.value = nomeAtual;
  },
  'trocar-operador': () => mostrar('turno'),
  sincronizar: () => { estado.ultimoCatalogo = 0; sincronizar(true); },
  modo: (el) => { estado.modo = el.dataset.modo; renderVenda(); },
  adicionar: (el) => adicionar(el.dataset.id),
  remover: (el) => remover(el.dataset.id),
  limpar: () => { estado.carrinho = []; atualizarCarrinhoUI(); },
  pagamento: () => { if (estado.carrinho.length) { estado.forma = null; estado.entregue = ''; mostrar('pagamento'); } },
  forma: (el) => { estado.forma = el.dataset.forma; renderPagamento(); if (estado.forma === 'dinheiro') { const c = $('#campo-entregue'); if (c) c.focus(); } },
  entregue: (el) => {
    estado.entregue = centavosParaCampo(Number(el.dataset.valor));
    $('#campo-entregue').value = estado.entregue;
    atualizarPagamentoUI();
  },
  confirmar: () => confirmarVenda(),
  'nova-venda': () => { estado.modo = 'normal'; mostrar('venda'); },
  historico: () => mostrar('historico'),
  cancelar: (el) => pedirCancelamento(el.dataset.id),
  logout: async () => {
    try { await api('logout', {}, { sessao: estado.sessao && estado.sessao.sessao }); } catch (e) { /* ignora */ }
    estado.sessao = null;
    gravarSessao(null);
    estado.admin = { produtos: null, aparelhos: null, admins: null, resumo: null, dataResumo: null, fech: null, dataFech: null };
    ACOES['ir-venda']();
  },
  aba: (el) => { estado.abaAdmin = el.dataset.aba; renderAdmin(); },
  'recarregar-aba': () => { $('#admin-conteudo').innerHTML = '<p class="sutil">Carregando…</p>'; carregarAbaAdmin(true); },
  'produto-salvar': (el) => salvarProduto(el.dataset.id),
  mover: (el) => moverProduto(el.dataset.id, Number(el.dataset.dir)),
  'autorizar-este': () => { estado.aposLogin = 'configurar'; mostrar('autorizar'); },
  revogar: (el) => revogarAparelho(el.dataset.id, el.dataset.nome),
  'admin-ativo': (el) => mudarAtivoAdmin(el.dataset.usuario, el.dataset.ativo === '1'),
  'salvar-fechamento': (el) => salvarFechamento(el)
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
  if (!tipo) return; // o <dialog> usa o comportamento padrão
  e.preventDefault();
  if (tipo === 'login') enviarLogin(form);
  else if (tipo === 'autorizar') enviarAutorizar(form);
  else if (tipo === 'turno') {
    estado.operador = form.nome.value.trim();
    if (!estado.operador) return;
    try { LS.set('operador', estado.operador); } catch (err) { /* ignora */ }
    mostrar('venda');
  } else if (tipo === 'produto-novo') criarProduto(form);
  else if (tipo === 'admin-novo') salvarAdmin(form);
  else if (tipo === 'trocar-senha') trocarSenha(form);
});

document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.id === 'campo-entregue') {
    estado.entregue = el.value;
    atualizarPagamentoUI();
  } else if (el.dataset.fech) {
    estado.admin.fech.campos[el.dataset.fech] = el.value;
    if (el.dataset.fech !== 'observacao') atualizarFechamentoUI();
  }
});

document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset.data === 'resumo') { estado.admin.dataResumo = el.value || hoje(); carregarAbaAdmin(true); }
  if (el.dataset.data === 'fechamento') { estado.admin.dataFech = el.value || hoje(); carregarAbaAdmin(true); }
});

window.addEventListener('online', () => sincronizar(true));
document.addEventListener('visibilitychange', () => { if (!document.hidden) sincronizar(); });

/* =========================================================================
 * Início
 * ========================================================================= */

function iniciar() {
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
