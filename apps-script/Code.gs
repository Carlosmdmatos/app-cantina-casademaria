/**
 * App de Vendas da Cantina — back end (Google Apps Script)
 *
 * Cole este arquivo em Extensões → Apps Script da planilha "Cantina - Vendas".
 * Passo a passo completo no README.md do projeto.
 *
 * Funções para executar à mão no editor (uma vez):
 *   configurarPlanilha()   cria as abas, os cabeçalhos, as categorias e o cardápio inicial
 *                          (a aba "categorias" também é criada sozinha se faltar)
 *   criarPrimeiroAdmin()   cria o primeiro administrador a partir das Propriedades do script
 */

const FUSO = 'America/Sao_Paulo';
const SESSAO_SEGUNDOS = 6 * 60 * 60;   // 6 horas (é o máximo do CacheService)
const MAX_FALHAS_LOGIN = 5;
const BLOQUEIO_SEGUNDOS = 15 * 60;
const PONTOS = ['P1', 'P2'];
const TIPOS = ['normal', 'ficha_venda', 'ficha_resgate'];
const FORMAS_PAGAS = ['dinheiro', 'debito', 'credito', 'pix'];

const ESQUEMA = {
  categorias: ['id', 'nome', 'ativo', 'ordem', 'atualizado_em', 'atualizado_por'],
  produtos:['id', 'nome', 'categoria', 'preco_centavos', 'ativo', 'ordem', 'atualizado_em', 'atualizado_por'],
  // aparelhos.ponto = último ponto em que o aparelho atendeu (o ponto é escolhido a cada turno).
  aparelhos: ['id', 'nome', 'ponto', 'token_hash', 'ativo', 'criado_em', 'ultima_sincronizacao', 'pendentes', 'letra'],
  // vendas.cliente = nome de quem reservou a ficha (no resgate, copiado da reserva).
  // reserva_id = no resgate, a venda de ficha (reserva) que foi retirada.
  // ficha_paga_id = só em vendas antigas (antes da lista de reservas): ficha "a pagar" quitada no resgate.
  vendas: ['id', 'numero_pedido', 'criado_em', 'recebido_em', 'data', 'ponto', 'aparelho_id', 'operador', 'tipo',
    'forma_pagamento', 'total_centavos', 'valor_recebido_centavos', 'dinheiro_entregue_centavos', 'troco_centavos',
    'status', 'cancelada_em', 'motivo_cancelamento', 'cliente', 'ficha_paga_id', 'reserva_id'],
  itens_venda: ['venda_id', 'produto_id', 'produto_nome', 'categoria', 'quantidade', 'preco_unitario_centavos', 'subtotal_centavos'],
  fechamentos: ['id', 'data', 'ponto', 'credito_app_centavos', 'debito_app_centavos', 'pix_app_centavos',
    'credito_maquininha_centavos', 'debito_maquininha_centavos', 'pix_maquininha_centavos',
    'dif_credito_centavos', 'dif_debito_centavos', 'dif_pix_centavos', 'dif_total_centavos',
    'responsavel', 'observacao', 'fechado_em'],
  caixa_dinheiro: ['data', 'fundo_troco_centavos', 'dinheiro_app_p1_centavos', 'dinheiro_app_p2_centavos',
    'dinheiro_contado_centavos', 'diferenca_centavos', 'responsavel', 'observacao', 'fechado_em'],
  admins: ['usuario', 'senha_hash', 'salt', 'ativo', 'criado_em'],
  log_admin: ['data_hora', 'usuario', 'acao', 'detalhe']
};

// Categorias iniciais (id, nome). Novas categorias são criadas pela área de administrador.
const CATEGORIAS_INICIAIS = [['comida', 'Comidas'], ['bebida', 'Bebidas'], ['doce', 'Doces']];

// Cardápio inicial (preços genéricos, em centavos). Mude depois pela área de administrador.
const CARDAPIO_INICIAL = [
  ['Salgado', 'comida', 600],
  ['Sanduíche natural', 'comida', 1000],
  ['Guaravita', 'bebida', 250],
  ['Refrigerante', 'bebida', 500],
  ['Ice Tea', 'bebida', 600],
  ['Mate Leão', 'bebida', 500],
  ['Dose de café', 'bebida', 300],
  ['Bala', 'doce', 50],
  ['Brownie normal', 'doce', 600],
  ['Brownie recheado', 'doce', 800]
];

/* =========================================================================
 * Funções de configuração (executar no editor)
 * ========================================================================= */

function configurarPlanilha() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(ESQUEMA).forEach(function (nome) {
    let sh = ss.getSheetByName(nome);
    if (!sh) sh = ss.insertSheet(nome);
    prepararAba(sh, nome);
  });
  ['Página1', 'Planilha1', 'Sheet1'].forEach(function (n) {
    const sh = ss.getSheetByName(n);
    if (sh && sh.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(sh);
  });
  carregarCategoriasIniciais();
  carregarCardapioInicial();
  PropertiesService.getScriptProperties().setProperty('versao_esquema', VERSAO_ESQUEMA);
  Logger.log('Planilha configurada.');
}

function prepararAba(sh, nome) {
  const cab = ESQUEMA[nome];
  sh.getRange(1, 1, 1, cab.length).setValues([cab]).setFontWeight('bold');
  sh.setFrozenRows(1);
  // Colunas de texto como "texto simples", para o Planilhas não transformar datas e códigos.
  cab.forEach(function (col, i) {
    if (!ehNumerica(col) && !ehBooleana(col)) {
      sh.getRange(1, i + 1, sh.getMaxRows(), 1).setNumberFormat('@');
    }
  });
}

// Planilhas criadas com uma versão anterior do app são atualizadas sozinhas na primeira chamada:
// abas e colunas novas e a letra de cada aparelho. Roda uma vez por versão do esquema.
const VERSAO_ESQUEMA = '3';

function migrarSeNecessario() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('versao_esquema') === VERSAO_ESQUEMA) return;
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  garantirCategorias();
  Object.keys(ESQUEMA).forEach(function (nome) {
    const sh = ss.getSheetByName(nome);
    if (!sh) { prepararAba(ss.insertSheet(nome), nome); return; }
    const cab = ESQUEMA[nome];
    const atual = sh.getRange(1, 1, 1, cab.length).getValues()[0];
    if (atual.join('|') !== cab.join('|')) prepararAba(sh, nome);
  });
  lerTabela('aparelhos').forEach(function (a, i) {
    if (!a.letra) { a.letra = letraDoIndice(i); gravarLinha('aparelhos', a); }
  });
  props.setProperty('versao_esquema', VERSAO_ESQUEMA);
}

// 0 → A, 25 → Z, 26 → AA… A letra de um aparelho nunca é reaproveitada.
function letraDoIndice(i) {
  let n = i + 1, s = '';
  while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

// Planilhas criadas antes da aba "categorias" ganham a aba sozinhas, na primeira chamada.
function garantirCategorias() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (ss.getSheetByName('categorias')) return;
  prepararAba(ss.insertSheet('categorias'), 'categorias');
  carregarCategoriasIniciais();
}

function carregarCategoriasIniciais() {
  if (lerTabela('categorias').length > 0) return;
  const agora = agoraISO();
  anexarLinhas(aba('categorias'), CATEGORIAS_INICIAIS.map(function (c, i) {
    return paraLinha('categorias', {
      id: c[0], nome: c[1], ativo: true, ordem: (i + 1) * 10, atualizado_em: agora, atualizado_por: 'sistema'
    });
  }));
}

function carregarCardapioInicial() {
  if (lerTabela('produtos').length > 0) {
    Logger.log('A aba produtos já tem itens; o cardápio inicial não foi carregado.');
    return;
  }
  const agora = agoraISO();
  const linhas = CARDAPIO_INICIAL.map(function (p, i) {
    return paraLinha('produtos', {
      id: 'p' + String(i + 1).padStart(3, '0'), nome: p[0], categoria: p[1], preco_centavos: p[2],
      ativo: true, ordem: (i + 1) * 10, atualizado_em: agora, atualizado_por: 'sistema'
    });
  });
  anexarLinhas(aba('produtos'), linhas);
  Logger.log('Cardápio inicial carregado: ' + linhas.length + ' produtos.');
}

function criarPrimeiroAdmin() {
  const props = PropertiesService.getScriptProperties();
  const usuario = String(props.getProperty('NOVO_ADMIN_USUARIO') || '').trim();
  const senha = String(props.getProperty('NOVO_ADMIN_SENHA') || '');
  if (!usuario || !senha) {
    throw new Error('Crie as propriedades NOVO_ADMIN_USUARIO e NOVO_ADMIN_SENHA antes de executar.');
  }
  if (senha.length < 6) throw new Error('A senha precisa ter pelo menos 6 caracteres.');
  if (acharAdmin(usuario)) {
    props.deleteProperty('NOVO_ADMIN_USUARIO');
    props.deleteProperty('NOVO_ADMIN_SENHA');
    throw new Error('O usuário "' + usuario + '" já existe. As propriedades foram apagadas.');
  }
  criarAdmin(usuario, senha);
  props.deleteProperty('NOVO_ADMIN_USUARIO');
  props.deleteProperty('NOVO_ADMIN_SENHA');
  registrarLog(usuario, 'admin_criar', 'primeiro administrador');
  Logger.log('Administrador "' + usuario + '" criado. As propriedades foram apagadas.');
}

/* =========================================================================
 * Entrada da API
 * ========================================================================= */

function doGet() {
  return resposta({ ok: true, dados: { servico: 'cantina', hora_servidor: agoraISO() } });
}

function doPost(e) {
  let corpo;
  try {
    corpo = JSON.parse(e.postData.contents);
  } catch (err) {
    return resposta({ ok: false, erro: 'Requisição inválida.' });
  }
  const lock = LockService.getScriptLock();
  try {
    if (!lock.tryLock(30000)) return resposta({ ok: false, erro: 'Servidor ocupado. Tente de novo.' });
    const dados = executar(corpo);
    return resposta({ ok: true, dados: dados || {} });
  } catch (err) {
    if (err.app) return resposta({ ok: false, erro: err.message, codigo: err.codigo || undefined });
    console.error(err);
    return resposta({ ok: false, erro: 'Erro interno: ' + err.message });
  } finally {
    lock.releaseLock();
  }
}

const ACOES_APARELHO = {
  status: acaoStatus,
  catalogo: acaoCatalogo,
  registrar_vendas: acaoRegistrarVendas,
  cancelar_venda: acaoCancelarVenda,
  fichas_a_pagar: acaoFichasAPagar,   // usada por versões antigas do app
  reservas: acaoReservas,
  registrar_ficha: acaoRegistrarFicha,
  resgatar_reserva: acaoResgatarReserva
};

const ACOES_ADMIN = {
  logout: acaoLogout,
  produtos_listar: acaoProdutosListar,
  produto_salvar: acaoProdutoSalvar,
  produtos_ordenar: acaoProdutosOrdenar,
  categorias_listar: acaoCategoriasListar,
  categoria_salvar: acaoCategoriaSalvar,
  categorias_ordenar: acaoCategoriasOrdenar,
  aparelhos_listar: acaoAparelhosListar,
  aparelho_autorizar: acaoAparelhoAutorizar,
  aparelho_revogar: acaoAparelhoRevogar,
  admins_listar: acaoAdminsListar,
  admin_salvar: acaoAdminSalvar,
  trocar_senha: acaoTrocarSenha,
  resumo_dia: acaoResumoDia,
  fechamento_salvar: acaoFechamentoSalvar
};

function executar(corpo) {
  const acao = String(corpo.acao || '');
  const dados = corpo.dados || {};
  migrarSeNecessario();
  if (acao === 'login') return acaoLogin(dados);
  if (ACOES_APARELHO[acao]) {
    const ap = autenticarAparelho(corpo.token);
    const r = ACOES_APARELHO[acao](ap, dados);
    // Toda chamada do aparelho atualiza a última sincronização (relê a linha, a ação pode tê-la mudado).
    const atual = lerTabela('aparelhos').filter(function (a) { return a.id === ap.id; })[0];
    if (atual) {
      atual.ultima_sincronizacao = agoraISO();
      if (Number.isInteger(dados.pendentes) && dados.pendentes >= 0) atual.pendentes = dados.pendentes;
      if (PONTOS.indexOf(dados.ponto) >= 0) atual.ponto = dados.ponto;
      gravarLinha('aparelhos', atual);
    }
    return r;
  }
  if (ACOES_ADMIN[acao]) {
    const usuario = autenticarAdmin(corpo.sessao);
    return ACOES_ADMIN[acao](dados, usuario, corpo.sessao);
  }
  falhar('Ação desconhecida: ' + acao);
}

/* =========================================================================
 * Autenticação
 * ========================================================================= */

function autenticarAparelho(token) {
  if (!token) falhar('Aparelho não autorizado.', 'aparelho');
  const hash = sha256(String(token));
  const ap = lerTabela('aparelhos').filter(function (a) { return a.token_hash === hash; })[0];
  if (!ap || !ap.ativo) falhar('Aparelho não autorizado ou revogado.', 'aparelho');
  return ap;
}

function autenticarAdmin(sessao) {
  if (!sessao) falhar('Faça login de administrador.', 'sessao');
  const usuario = CacheService.getScriptCache().get('sessao_' + sessao);
  if (!usuario) falhar('Sessão expirada. Faça login de novo.', 'sessao');
  const adm = acharAdmin(usuario);
  if (!adm || !adm.ativo) falhar('Usuário desativado.', 'sessao');
  return adm.usuario;
}

function acaoLogin(dados) {
  const usuario = String(dados.usuario || '').trim();
  const senha = String(dados.senha || '');
  if (!usuario || !senha) falhar('Informe usuário e senha.');
  const cache = CacheService.getScriptCache();
  const chave = usuario.toLowerCase();
  if (cache.get('bloqueio_' + chave)) {
    falhar('Login bloqueado por 15 minutos depois de ' + MAX_FALHAS_LOGIN + ' senhas erradas.');
  }
  const adm = acharAdmin(usuario);
  if (!adm || !adm.ativo || sha256(adm.salt + senha) !== adm.senha_hash) {
    const falhas = Number(cache.get('falhas_' + chave) || 0) + 1;
    cache.put('falhas_' + chave, String(falhas), BLOQUEIO_SEGUNDOS);
    registrarLog(usuario, 'login_falhou', 'tentativa ' + falhas);
    if (falhas >= MAX_FALHAS_LOGIN) {
      cache.put('bloqueio_' + chave, '1', BLOQUEIO_SEGUNDOS);
      cache.remove('falhas_' + chave);
      falhar('Senha errada. Login bloqueado por 15 minutos.');
    }
    falhar('Usuário ou senha incorretos.');
  }
  cache.remove('falhas_' + chave);
  const sessao = Utilities.getUuid();
  cache.put('sessao_' + sessao, adm.usuario, SESSAO_SEGUNDOS);
  registrarLog(adm.usuario, 'login', '');
  return { sessao: sessao, usuario: adm.usuario, expira_em: fmtISO(new Date(Date.now() + SESSAO_SEGUNDOS * 1000)) };
}

function acaoLogout(dados, usuario, sessao) {
  CacheService.getScriptCache().remove('sessao_' + sessao);
  return {};
}

/* =========================================================================
 * Ações do aparelho
 * ========================================================================= */

function acaoStatus(ap) {
  const atual = lerTabela('aparelhos').filter(function (a) { return a.id === ap.id; })[0] || ap;
  return { hora_servidor: agoraISO(), aparelho: { id: ap.id, nome: ap.nome, letra: atual.letra, ponto: ap.ponto } };
}

/* ---------- Reservas (fichas vendidas com nome) ---------- */

// Reservas do dia (fichas vendidas), de todos os aparelhos e pontos, com a situação de cada uma:
// retirada ou não, e paga ou "a pagar". Um resgate aponta para a reserva por reserva_id
// (ou ficha_paga_id, nas vendas feitas antes da lista de reservas).
function reservasDoDia(data, vendasOpc) {
  const vendas = (vendasOpc || lerTabela('vendas')).filter(function (v) { return v.data === data && v.status === 'confirmada'; });
  const resgates = {};
  vendas.forEach(function (v) {
    if (v.tipo !== 'ficha_resgate') return;
    const alvo = v.reserva_id || v.ficha_paga_id;
    if (alvo) resgates[alvo] = v;
  });
  const itens = itensPorVenda();
  return vendas.filter(function (v) { return v.tipo === 'ficha_venda'; })
    .map(function (v) {
      const rg = resgates[v.id];
      const aPagar = v.forma_pagamento === 'a_pagar';
      return {
        id: v.id, numero_pedido: v.numero_pedido, cliente: v.cliente, criado_em: v.criado_em, ponto: v.ponto,
        operador: v.operador, forma_pagamento: v.forma_pagamento, total_centavos: v.total_centavos,
        itens: itens[v.id] || [],
        a_pagar: aPagar,
        paga: !aPagar || !!(rg && FORMAS_PAGAS.indexOf(rg.forma_pagamento) >= 0),
        retirada: !!rg,
        resgate: rg ? { id: rg.id, numero_pedido: rg.numero_pedido, criado_em: rg.criado_em, ponto: rg.ponto, forma_pagamento: rg.forma_pagamento } : null
      };
    })
    .sort(function (a, b) { return a.criado_em < b.criado_em ? -1 : 1; });
}

function itensPorVenda() {
  const mapa = {};
  lerTabela('itens_venda').forEach(function (it) {
    (mapa[it.venda_id] = mapa[it.venda_id] || []).push({
      produto_id: it.produto_id, produto_nome: it.produto_nome, categoria: it.categoria,
      quantidade: it.quantidade, preco_unitario_centavos: it.preco_unitario_centavos
    });
  });
  return mapa;
}

// Formato antigo (só as fichas "a pagar"), mantido para o resumo e para versões antigas do app.
function fichasAPagar(data, vendasOpc) {
  return reservasDoDia(data, vendasOpc).filter(function (r) { return r.a_pagar; }).map(function (r) {
    const rg = r.resgate;
    const pagaNoResgate = !!(rg && FORMAS_PAGAS.indexOf(rg.forma_pagamento) >= 0);
    return {
      id: r.id, numero_pedido: r.numero_pedido, cliente: r.cliente, criado_em: r.criado_em, ponto: r.ponto,
      total_centavos: r.total_centavos, itens: r.itens,
      paga: pagaNoResgate, paga_forma: pagaNoResgate ? rg.forma_pagamento : '', paga_em: pagaNoResgate ? rg.criado_em : ''
    };
  });
}

function acaoFichasAPagar() {
  return { fichas: fichasAPagar(fmtData(new Date())) };
}

function acaoReservas() {
  return { reservas: reservasDoDia(fmtData(new Date())) };
}

function limparNome(s) {
  return String(s || '').trim().replace(/\s+/g, ' ').slice(0, 60);
}

// Venda de ficha: só com internet. O nome de quem reservou é obrigatório (P1 e P2).
function acaoRegistrarFicha(ap, dados) {
  const v = dados.venda || {};
  const id = String(v.id || '');
  if (!id) falhar('Reserva sem id.');
  if (lerColuna('vendas', 'id').indexOf(id) >= 0) return { duplicada: true, id: id };
  if (v.tipo !== 'ficha_venda') falhar('Tipo inválido para reserva.');
  const ponto = v.ponto;
  if (PONTOS.indexOf(ponto) < 0) falhar('Escolha o ponto (P1 ou P2).');
  const cliente = limparNome(v.cliente);
  if (!cliente) falhar('Informe o nome de quem está reservando.');
  const r = validarVenda(Object.assign({}, v, { cliente: cliente }), ponto);
  if (r.erro) falhar(r.erro);
  if (r.data !== fmtData(new Date())) falhar('A data do celular está errada. Acerte a data e a hora e tente de novo.');
  gravarVenda(ap, id, v, ponto, r, { cliente: cliente });
  return { id: id };
}

// Resgate: só com internet. Os itens e o valor vêm da reserva; uma reserva só pode ser retirada uma vez.
function acaoResgatarReserva(ap, dados) {
  const id = String(dados.id || '');
  if (!id) falhar('Resgate sem id.');
  const vendas = lerTabela('vendas');
  const existente = vendas.filter(function (x) { return x.id === id; })[0];
  if (existente) return { duplicada: true, id: id };
  const ponto = dados.ponto;
  if (PONTOS.indexOf(ponto) < 0) falhar('Escolha o ponto (P1 ou P2).');
  const hoje = fmtData(new Date());
  const reserva = vendas.filter(function (x) { return x.id === String(dados.reserva_id || '') && x.tipo === 'ficha_venda'; })[0];
  if (!reserva) falhar('Reserva não encontrada.');
  if (reserva.status === 'cancelada') falhar('Esta reserva foi cancelada.');
  if (reserva.data !== hoje) falhar('Esta reserva não é de hoje.');
  const atual = reservasDoDia(hoje, vendas).filter(function (x) { return x.id === reserva.id; })[0];
  if (atual.retirada) {
    falhar('Esta reserva já foi retirada às ' + Utilities.formatDate(new Date(atual.resgate.criado_em), FUSO, 'HH:mm') +
      ' (pedido ' + atual.resgate.numero_pedido + ', ' + atual.resgate.ponto + ').');
  }
  const forma = String(dados.forma_pagamento || '');
  if (atual.paga && forma !== 'ja_pago') falhar('Esta reserva já foi paga. Não cobre de novo.');
  if (!atual.paga && FORMAS_PAGAS.indexOf(forma) < 0) falhar('Esta reserva está a pagar: escolha a forma de pagamento.');
  const venda = {
    numero_pedido: dados.numero_pedido, criado_em: dados.criado_em, operador: dados.operador,
    tipo: 'ficha_resgate', forma_pagamento: forma, total_centavos: atual.total_centavos,
    dinheiro_entregue_centavos: dados.dinheiro_entregue_centavos, itens: atual.itens
  };
  // A regra de formas por ponto (R7) vale para a venda; no resgate quem manda é a situação da reserva.
  const r = validarVenda(venda, ponto, true);
  if (r.erro) falhar(r.erro);
  gravarVenda(ap, id, venda, ponto, r, { cliente: reserva.cliente, reserva_id: reserva.id });
  return {
    id: id, cliente: reserva.cliente, itens: atual.itens, total_centavos: r.total,
    valor_recebido_centavos: r.valor_recebido, troco_centavos: r.troco
  };
}

function gravarVenda(ap, id, v, ponto, r, extra) {
  anexarLinhas(aba('vendas'), [paraLinha('vendas', Object.assign({
    id: id, numero_pedido: String(v.numero_pedido || ''), criado_em: r.criado_em, recebido_em: agoraISO(),
    data: r.data, ponto: ponto, aparelho_id: ap.id, operador: String(v.operador || '').slice(0, 60),
    tipo: v.tipo, forma_pagamento: v.forma_pagamento, total_centavos: r.total,
    valor_recebido_centavos: r.valor_recebido, dinheiro_entregue_centavos: r.entregue,
    troco_centavos: r.troco, status: 'confirmada', cancelada_em: '', motivo_cancelamento: '',
    cliente: r.cliente, ficha_paga_id: '', reserva_id: ''
  }, extra || {}))]);
  anexarLinhas(aba('itens_venda'), r.itens.map(function (it) {
    return paraLinha('itens_venda', {
      venda_id: id, produto_id: it.produto_id, produto_nome: it.produto_nome, categoria: it.categoria,
      quantidade: it.quantidade, preco_unitario_centavos: it.preco_unitario_centavos, subtotal_centavos: it.subtotal
    });
  }));
}

function acaoCatalogo() {
  const produtos = lerTabela('produtos');
  const categorias = lerTabela('categorias').sort(porOrdem);
  const ativas = {};
  categorias.forEach(function (c) { if (c.ativo) ativas[c.id] = true; });
  let atualizado = '';
  produtos.concat(categorias).forEach(function (p) { if (p.atualizado_em > atualizado) atualizado = p.atualizado_em; });
  return {
    // Produto de categoria "fora da venda" também fica fora da tela de venda.
    produtos: produtos.filter(function (p) { return p.ativo && ativas[p.categoria]; }).sort(porOrdem).map(produtoPublico),
    categorias: categorias.filter(function (c) { return c.ativo; }).map(function (c) {
      return { id: c.id, nome: c.nome, ordem: c.ordem };
    }),
    atualizado_em: atualizado
  };
}

function acaoRegistrarVendas(ap, dados) {
  const lista = Array.isArray(dados.vendas) ? dados.vendas : [];
  if (lista.length > 200) falhar('Envie no máximo 200 vendas por vez.');
  const ids = {};
  lerColuna('vendas', 'id').forEach(function (id) { ids[id] = true; });
  const recebido = agoraISO();
  const aceitas = [], duplicadas = [], rejeitadas = [], linhasV = [], linhasI = [];

  lista.forEach(function (v) {
    const id = String((v && v.id) || '');
    if (!id) { rejeitadas.push({ id: '', erro: 'Venda sem id.' }); return; }
    if (ids[id]) { duplicadas.push(id); return; }
    // O ponto vem da venda (escolhido no turno). Vendas antigas, sem ponto, usam o ponto do aparelho.
    const ponto = PONTOS.indexOf(v.ponto) >= 0 ? v.ponto : ap.ponto;
    if (PONTOS.indexOf(ponto) < 0) { rejeitadas.push({ id: id, erro: 'Venda sem ponto (P1 ou P2).' }); return; }
    const r = validarVenda(v, ponto);
    if (r.erro) { rejeitadas.push({ id: id, erro: r.erro }); return; }
    linhasV.push(paraLinha('vendas', {
      id: id, numero_pedido: String(v.numero_pedido || ''), criado_em: r.criado_em, recebido_em: recebido,
      data: r.data, ponto: ponto, aparelho_id: ap.id, operador: String(v.operador || '').slice(0, 60),
      tipo: v.tipo, forma_pagamento: v.forma_pagamento, total_centavos: r.total,
      valor_recebido_centavos: r.valor_recebido, dinheiro_entregue_centavos: r.entregue,
      troco_centavos: r.troco, status: 'confirmada', cancelada_em: '', motivo_cancelamento: '',
      cliente: r.cliente, ficha_paga_id: r.ficha_paga_id
    }));
    r.itens.forEach(function (it) {
      linhasI.push(paraLinha('itens_venda', {
        venda_id: id, produto_id: it.produto_id, produto_nome: it.produto_nome, categoria: it.categoria,
        quantidade: it.quantidade, preco_unitario_centavos: it.preco_unitario_centavos, subtotal_centavos: it.subtotal
      }));
    });
    ids[id] = true;
    aceitas.push(id);
  });

  anexarLinhas(aba('vendas'), linhasV);
  anexarLinhas(aba('itens_venda'), linhasI);
  return { aceitas: aceitas, duplicadas: duplicadas, rejeitadas: rejeitadas };
}

function formasPermitidas(tipo, ponto) {
  if (tipo === 'normal') return FORMAS_PAGAS.slice();
  if (tipo === 'ficha_venda') return ponto === 'P1' ? FORMAS_PAGAS.concat(['a_pagar']) : FORMAS_PAGAS.slice();
  if (tipo === 'ficha_resgate') return ponto === 'P1' ? ['ja_pago'].concat(FORMAS_PAGAS) : ['ja_pago'];
  return [];
}

function validarVenda(v, ponto, formaJaConferida) {
  if (TIPOS.indexOf(v.tipo) < 0) return { erro: 'Tipo de venda inválido.' };
  if (!formaJaConferida && formasPermitidas(v.tipo, ponto).indexOf(v.forma_pagamento) < 0) {
    return { erro: 'Forma de pagamento "' + v.forma_pagamento + '" não é permitida para ' + v.tipo + ' no ' + ponto + '.' };
  }
  const criado = new Date(v.criado_em);
  if (!v.criado_em || isNaN(criado.getTime())) return { erro: 'Data da venda inválida.' };
  if (!Array.isArray(v.itens) || v.itens.length === 0) return { erro: 'A venda não tem itens.' };
  const itens = [];
  let soma = 0;
  for (let i = 0; i < v.itens.length; i++) {
    const it = v.itens[i] || {};
    const q = it.quantidade, p = it.preco_unitario_centavos;
    if (!it.produto_id) return { erro: 'Item sem produto.' };
    if (!Number.isInteger(q) || q < 1) return { erro: 'Quantidade inválida em ' + it.produto_nome + '.' };
    if (!Number.isInteger(p) || p < 0) return { erro: 'Preço inválido em ' + it.produto_nome + '.' };
    const sub = q * p;
    soma += sub;
    itens.push({
      produto_id: String(it.produto_id), produto_nome: String(it.produto_nome || ''),
      categoria: String(it.categoria || ''), quantidade: q, preco_unitario_centavos: p, subtotal: sub
    });
  }
  if (v.total_centavos !== soma) {
    return { erro: 'O total (' + v.total_centavos + ') não confere com a soma dos itens (' + soma + ').' };
  }
  let entregue = '', troco = '';
  if (v.forma_pagamento === 'dinheiro') {
    entregue = v.dinheiro_entregue_centavos;
    if (!Number.isInteger(entregue) || entregue < soma) return { erro: 'Valor entregue menor que o total.' };
    troco = entregue - soma;
  }
  const semReceber = v.forma_pagamento === 'a_pagar' || v.forma_pagamento === 'ja_pago';
  let cliente = String(v.cliente || '').trim().replace(/\s+/g, ' ').slice(0, 60);
  // Ficha "a pagar" sempre tem nome. Vendas que ficaram na fila de uma versão antiga do app chegam sem nome.
  if (v.forma_pagamento === 'a_pagar' && !cliente) cliente = '(sem nome)';
  const pagaNaRetirada = v.tipo === 'ficha_resgate' && FORMAS_PAGAS.indexOf(v.forma_pagamento) >= 0;
  return {
    itens: itens, total: soma, valor_recebido: semReceber ? 0 : soma, entregue: entregue, troco: troco,
    criado_em: String(v.criado_em), data: fmtData(criado),
    cliente: cliente, ficha_paga_id: pagaNaRetirada && v.ficha_paga_id ? String(v.ficha_paga_id).slice(0, 64) : ''
  };
}

function acaoCancelarVenda(ap, dados) {
  const motivo = String(dados.motivo || '').trim();
  if (!motivo) falhar('Informe o motivo do cancelamento.');
  const venda = lerTabela('vendas').filter(function (v) { return v.id === String(dados.id || ''); })[0];
  if (!venda) falhar('Venda não encontrada no servidor.');
  if (venda.aparelho_id !== ap.id) falhar('Só é possível cancelar vendas feitas neste aparelho.');
  if (venda.status === 'cancelada') return {};
  if (venda.data !== fmtData(new Date())) falhar('Só é possível cancelar vendas do dia.');
  if (venda.tipo === 'ficha_venda') {
    const res = reservasDoDia(venda.data).filter(function (x) { return x.id === venda.id; })[0];
    if (res && res.retirada) falhar('Esta reserva já foi retirada (pedido ' + res.resgate.numero_pedido + '). Cancele primeiro o resgate.');
  }
  venda.status = 'cancelada';
  venda.cancelada_em = agoraISO();
  venda.motivo_cancelamento = motivo.slice(0, 200);
  gravarLinha('vendas', venda);
  return {};
}

/* =========================================================================
 * Ações de administrador
 * ========================================================================= */

function acaoProdutosListar() {
  return { produtos: lerTabela('produtos').sort(porOrdem).map(produtoPublico), categorias: categoriasComContagem() };
}

function acaoProdutoSalvar(dados, usuario) {
  const p = dados.produto || {};
  const nome = String(p.nome || '').trim();
  if (!nome) falhar('Informe o nome do produto.');
  if (!lerTabela('categorias').some(function (c) { return c.id === p.categoria; })) falhar('Categoria inválida.');
  if (!Number.isInteger(p.preco_centavos) || p.preco_centavos < 0) falhar('Preço inválido.');
  const todos = lerTabela('produtos');
  const agora = agoraISO();
  if (p.id) {
    const atual = todos.filter(function (x) { return x.id === p.id; })[0];
    if (!atual) falhar('Produto não encontrado.');
    const mudancas = [];
    if (atual.nome !== nome) mudancas.push('nome: ' + atual.nome + ' → ' + nome);
    if (atual.categoria !== p.categoria) mudancas.push('categoria: ' + atual.categoria + ' → ' + p.categoria);
    if (atual.preco_centavos !== p.preco_centavos) mudancas.push('preço: ' + atual.preco_centavos + ' → ' + p.preco_centavos);
    const ativo = p.ativo !== false;
    if (atual.ativo !== ativo) mudancas.push(ativo ? 'ativado' : 'desativado');
    atual.nome = nome;
    atual.categoria = p.categoria;
    atual.preco_centavos = p.preco_centavos;
    atual.ativo = ativo;
    if (Number.isInteger(p.ordem)) atual.ordem = p.ordem;
    atual.atualizado_em = agora;
    atual.atualizado_por = usuario;
    gravarLinha('produtos', atual);
    registrarLog(usuario, 'produto_salvar', nome + ': ' + (mudancas.join('; ') || 'sem mudanças'));
    return { produto: produtoPublico(atual) };
  }
  let maiorNum = 0, maiorOrdem = 0;
  todos.forEach(function (x) {
    const n = parseInt(String(x.id).replace(/\D/g, ''), 10) || 0;
    if (n > maiorNum) maiorNum = n;
    if (x.ordem > maiorOrdem) maiorOrdem = x.ordem;
  });
  const novo = {
    id: 'p' + String(maiorNum + 1).padStart(3, '0'), nome: nome, categoria: p.categoria,
    preco_centavos: p.preco_centavos, ativo: p.ativo !== false,
    ordem: Number.isInteger(p.ordem) ? p.ordem : maiorOrdem + 10, atualizado_em: agora, atualizado_por: usuario
  };
  anexarLinhas(aba('produtos'), [paraLinha('produtos', novo)]);
  registrarLog(usuario, 'produto_salvar', 'novo: ' + nome + ' (' + novo.preco_centavos + ')');
  return { produto: produtoPublico(novo) };
}

function acaoProdutosOrdenar(dados, usuario) {
  const ids = Array.isArray(dados.ids) ? dados.ids : [];
  const todos = lerTabela('produtos');
  ids.forEach(function (id, i) {
    const p = todos.filter(function (x) { return x.id === id; })[0];
    if (p && p.ordem !== (i + 1) * 10) {
      p.ordem = (i + 1) * 10;
      gravarLinha('produtos', p);
    }
  });
  registrarLog(usuario, 'produtos_ordenar', ids.join(', '));
  return {};
}

/* ---------- Categorias ---------- */

function categoriasComContagem() {
  const qtd = {};
  lerTabela('produtos').forEach(function (p) { qtd[p.categoria] = (qtd[p.categoria] || 0) + 1; });
  return lerTabela('categorias').sort(porOrdem).map(function (c) {
    return { id: c.id, nome: c.nome, ativo: c.ativo, ordem: c.ordem, qtd_produtos: qtd[c.id] || 0 };
  });
}

function acaoCategoriasListar() {
  return { categorias: categoriasComContagem() };
}

function idDeNome(nome, usados) {
  const base = nome.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30) || 'categoria';
  let id = base, n = 2;
  while (usados[id]) id = base + '_' + n++;
  return id;
}

function acaoCategoriaSalvar(dados, usuario) {
  const c = dados.categoria || {};
  const nome = String(c.nome || '').trim().replace(/\s+/g, ' ');
  if (!nome) falhar('Informe o nome da categoria.');
  if (nome.length > 40) falhar('Use um nome com até 40 letras.');
  const todas = lerTabela('categorias');
  const repetida = todas.filter(function (x) { return x.nome.toLowerCase() === nome.toLowerCase() && x.id !== c.id; })[0];
  if (repetida) falhar('Já existe a categoria "' + repetida.nome + '".');
  const agora = agoraISO();
  if (c.id) {
    const atual = todas.filter(function (x) { return x.id === c.id; })[0];
    if (!atual) falhar('Categoria não encontrada.');
    const mudancas = [];
    if (atual.nome !== nome) mudancas.push('nome: ' + atual.nome + ' → ' + nome);
    const ativo = c.ativo !== false;
    if (atual.ativo !== ativo) mudancas.push(ativo ? 'na venda' : 'fora da venda');
    atual.nome = nome;
    atual.ativo = ativo;
    atual.atualizado_em = agora;
    atual.atualizado_por = usuario;
    gravarLinha('categorias', atual);
    registrarLog(usuario, 'categoria_salvar', atual.id + ': ' + (mudancas.join('; ') || 'sem mudanças'));
    return { categoria: { id: atual.id, nome: atual.nome, ativo: atual.ativo, ordem: atual.ordem } };
  }
  const usados = {};
  let maiorOrdem = 0;
  todas.forEach(function (x) { usados[x.id] = true; if (x.ordem > maiorOrdem) maiorOrdem = x.ordem; });
  const nova = {
    id: idDeNome(nome, usados), nome: nome, ativo: c.ativo !== false, ordem: maiorOrdem + 10,
    atualizado_em: agora, atualizado_por: usuario
  };
  anexarLinhas(aba('categorias'), [paraLinha('categorias', nova)]);
  registrarLog(usuario, 'categoria_salvar', 'nova: ' + nome + ' (' + nova.id + ')');
  return { categoria: { id: nova.id, nome: nova.nome, ativo: nova.ativo, ordem: nova.ordem } };
}

function acaoCategoriasOrdenar(dados, usuario) {
  const ids = Array.isArray(dados.ids) ? dados.ids : [];
  const todas = lerTabela('categorias');
  ids.forEach(function (id, i) {
    const c = todas.filter(function (x) { return x.id === id; })[0];
    if (c && c.ordem !== (i + 1) * 10) {
      c.ordem = (i + 1) * 10;
      gravarLinha('categorias', c);
    }
  });
  registrarLog(usuario, 'categorias_ordenar', ids.join(', '));
  return {};
}

function acaoAparelhosListar() {
  return {
    aparelhos: lerTabela('aparelhos').map(function (a) {
      return {
        id: a.id, nome: a.nome, letra: a.letra, ponto: a.ponto, ativo: a.ativo, criado_em: a.criado_em,
        ultima_sincronizacao: a.ultima_sincronizacao, pendentes: a.pendentes
      };
    })
  };
}

function acaoAparelhoAutorizar(dados, usuario) {
  const nome = String(dados.nome || '').trim();
  if (!nome) falhar('Informe o nome do aparelho.');
  const todos = lerTabela('aparelhos');
  // A letra segue a ordem de autorização e nunca é reaproveitada (aparelhos revogados também contam).
  const letra = letraDoIndice(todos.length);
  let maior = 0;
  todos.forEach(function (a) {
    const n = parseInt(String(a.id).replace(/\D/g, ''), 10) || 0;
    if (n > maior) maior = n;
  });
  const id = 'a' + String(maior + 1).padStart(2, '0');
  const token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  const agora = agoraISO();
  anexarLinhas(aba('aparelhos'), [paraLinha('aparelhos', {
    id: id, nome: nome, ponto: '', token_hash: sha256(token), ativo: true,
    criado_em: agora, ultima_sincronizacao: '', pendentes: 0, letra: letra
  })]);
  registrarLog(usuario, 'aparelho_autorizar', id + ' ' + nome + ' (aparelho ' + letra + ')');
  return { aparelho_id: id, token: token, nome: nome, letra: letra };
}

function acaoAparelhoRevogar(dados, usuario) {
  const ap = lerTabela('aparelhos').filter(function (a) { return a.id === dados.id; })[0];
  if (!ap) falhar('Aparelho não encontrado.');
  ap.ativo = false;
  gravarLinha('aparelhos', ap);
  registrarLog(usuario, 'aparelho_revogar', ap.id + ' ' + ap.nome);
  return {};
}

function acaoAdminsListar() {
  return { admins: lerTabela('admins').map(function (a) { return { usuario: a.usuario, ativo: a.ativo }; }) };
}

function acaoAdminSalvar(dados, usuario) {
  const alvo = String(dados.usuario || '').trim();
  const senha = dados.senha ? String(dados.senha) : '';
  const ativo = dados.ativo !== false;
  if (!alvo) falhar('Informe o usuário.');
  if (senha && senha.length < 6) falhar('A senha precisa ter pelo menos 6 caracteres.');
  const adm = acharAdmin(alvo);
  if (!adm) {
    if (!senha) falhar('Informe a senha do novo administrador.');
    criarAdmin(alvo, senha, ativo);
    registrarLog(usuario, 'admin_criar', alvo);
    return {};
  }
  if (!ativo && adm.ativo) {
    const ativos = lerTabela('admins').filter(function (a) { return a.ativo; }).length;
    if (ativos <= 1) falhar('Não é possível desativar o último administrador ativo.');
    if (adm.usuario.toLowerCase() === usuario.toLowerCase()) falhar('Você não pode desativar o próprio usuário.');
  }
  const mudancas = [];
  if (adm.ativo !== ativo) mudancas.push(ativo ? 'ativado' : 'desativado');
  adm.ativo = ativo;
  if (senha) {
    adm.salt = Utilities.getUuid();
    adm.senha_hash = sha256(adm.salt + senha);
    mudancas.push('senha redefinida');
  }
  gravarLinha('admins', adm);
  registrarLog(usuario, 'admin_salvar', adm.usuario + ': ' + (mudancas.join('; ') || 'sem mudanças'));
  return {};
}

function acaoTrocarSenha(dados, usuario) {
  const adm = acharAdmin(usuario);
  if (sha256(adm.salt + String(dados.senha_atual || '')) !== adm.senha_hash) falhar('A senha atual está errada.');
  const nova = String(dados.senha_nova || '');
  if (nova.length < 6) falhar('A senha nova precisa ter pelo menos 6 caracteres.');
  adm.salt = Utilities.getUuid();
  adm.senha_hash = sha256(adm.salt + nova);
  gravarLinha('admins', adm);
  registrarLog(usuario, 'trocar_senha', '');
  return {};
}

function acaoResumoDia(dados) {
  return resumoDia(validarData(dados.data));
}

function resumoDia(data) {
  const vendas = lerTabela('vendas');
  const pontos = {};
  PONTOS.forEach(function (p) {
    pontos[p] = {
      qtd_vendas: 0,
      por_tipo: { normal: 0, ficha_venda: 0, ficha_resgate: 0 },
      por_forma: { dinheiro: 0, debito: 0, credito: 0, pix: 0 },
      total_itens_centavos: 0,
      fichas_a_pagar_dia_centavos: 0,
      resgates_pagos_na_hora_dia_centavos: 0,
      cancelamentos: []
    };
  });
  const confirmadasDoDia = {};
  const resgatesDoDia = {};
  const ultimaVendaPorAparelho = {};
  const porOperador = {};
  let acumulado = 0;

  vendas.forEach(function (v) {
    // Fichas "a pagar" (só existem no P1) menos resgates pagos na hora, em qualquer ponto
    // (uma reserva do P1 pode ser retirada e paga no P2).
    if (v.status === 'confirmada') {
      if (v.tipo === 'ficha_venda' && v.forma_pagamento === 'a_pagar') acumulado += v.total_centavos;
      if (v.tipo === 'ficha_resgate' && FORMAS_PAGAS.indexOf(v.forma_pagamento) >= 0) acumulado -= v.total_centavos;
    }
    if (v.criado_em > (ultimaVendaPorAparelho[v.aparelho_id] || '')) ultimaVendaPorAparelho[v.aparelho_id] = v.criado_em;
    if (v.data !== data) return;
    const p = pontos[v.ponto];
    if (!p) return;
    if (v.status === 'cancelada') {
      p.cancelamentos.push({
        numero_pedido: v.numero_pedido, total_centavos: v.total_centavos, motivo: v.motivo_cancelamento,
        tipo: v.tipo, forma_pagamento: v.forma_pagamento, operador: v.operador, cancelada_em: v.cancelada_em
      });
      return;
    }
    confirmadasDoDia[v.id] = true;
    if (v.tipo === 'ficha_resgate') resgatesDoDia[v.id] = true;
    const op = (v.operador || '(sem nome)') + '|' + v.ponto;
    porOperador[op] = (porOperador[op] || 0) + 1;
    p.qtd_vendas++;
    if (p.por_tipo[v.tipo] !== undefined) p.por_tipo[v.tipo]++;
    if (p.por_forma[v.forma_pagamento] !== undefined) p.por_forma[v.forma_pagamento] += v.valor_recebido_centavos;
    p.total_itens_centavos += v.total_centavos;
    if (v.tipo === 'ficha_venda' && v.forma_pagamento === 'a_pagar') p.fichas_a_pagar_dia_centavos += v.total_centavos;
    if (v.tipo === 'ficha_resgate' && FORMAS_PAGAS.indexOf(v.forma_pagamento) >= 0) {
      p.resgates_pagos_na_hora_dia_centavos += v.total_centavos;
    }
  });

  // Cada venda e cada ficha contam uma vez: a ficha conta quando é vendida, não quando é resgatada.
  const porProduto = {};
  let itensResgatados = 0;
  lerTabela('itens_venda').forEach(function (it) {
    if (!confirmadasDoDia[it.venda_id]) return;
    if (resgatesDoDia[it.venda_id]) { itensResgatados += it.quantidade; return; }
    const k = it.produto_nome;
    if (!porProduto[k]) porProduto[k] = { produto_nome: k, quantidade: 0, total_centavos: 0 };
    porProduto[k].quantidade += it.quantidade;
    porProduto[k].total_centavos += it.subtotal_centavos;
  });

  return {
    data: data,
    hora_servidor: agoraISO(),
    aparelhos: lerTabela('aparelhos').filter(function (a) { return a.ativo; }).map(function (a) {
      return {
        id: a.id, nome: a.nome, letra: a.letra, ponto: a.ponto, ultima_sincronizacao: a.ultima_sincronizacao,
        pendentes: a.pendentes, ultima_venda: ultimaVendaPorAparelho[a.id] || ''
      };
    }),
    pontos: pontos,
    fichas_a_pagar_acumulado_centavos: acumulado,
    fichas_a_pagar: fichasAPagar(data, vendas),
    reservas: reservasDoDia(data, vendas),
    por_produto: Object.keys(porProduto).map(function (k) { return porProduto[k]; })
      .sort(function (a, b) { return b.quantidade - a.quantidade; }),
    itens_resgatados: itensResgatados,
    por_operador: Object.keys(porOperador).map(function (k) {
      const partes = k.split('|');
      return { operador: partes[0], ponto: partes[1], qtd_vendas: porOperador[k] };
    }).sort(function (a, b) { return b.qtd_vendas - a.qtd_vendas; }),
    fechamento_existente: fechamentoExistente(data)
  };
}

function fechamentoExistente(data) {
  const fechs = lerTabela('fechamentos').filter(function (f) { return f.data === data; });
  const caixa = lerTabela('caixa_dinheiro').filter(function (c) { return c.data === data; })[0];
  if (!fechs.length && !caixa) return null;
  const pontos = {};
  fechs.forEach(function (f) { pontos[f.ponto] = semLinha(f); });
  return { pontos: pontos, caixa_dinheiro: caixa ? semLinha(caixa) : null };
}

function acaoFechamentoSalvar(dados, usuario) {
  const data = validarData(dados.data);
  const r = resumoDia(data);
  const agora = agoraISO();
  const obs = String(dados.observacao || '').slice(0, 1000);
  const anterior = r.fechamento_existente;
  if (anterior) registrarLog(usuario, 'fechamento_refeito', 'versão anterior: ' + JSON.stringify(anterior));

  const fechs = lerTabela('fechamentos');
  const salvos = [];
  (Array.isArray(dados.pontos) ? dados.pontos : []).forEach(function (dp) {
    const ponto = dp.ponto;
    if (PONTOS.indexOf(ponto) < 0) falhar('Ponto inválido no fechamento.');
    const app = r.pontos[ponto].por_forma;
    const maq = {
      credito: centavos(dp.credito_maquininha_centavos, 'crédito ' + ponto),
      debito: centavos(dp.debito_maquininha_centavos, 'débito ' + ponto),
      pix: centavos(dp.pix_maquininha_centavos, 'Pix ' + ponto)
    };
    const f = {
      id: data + '-' + ponto, data: data, ponto: ponto,
      credito_app_centavos: app.credito, debito_app_centavos: app.debito, pix_app_centavos: app.pix,
      credito_maquininha_centavos: maq.credito, debito_maquininha_centavos: maq.debito, pix_maquininha_centavos: maq.pix,
      dif_credito_centavos: maq.credito - app.credito,
      dif_debito_centavos: maq.debito - app.debito,
      dif_pix_centavos: maq.pix - app.pix,
      responsavel: usuario, observacao: obs, fechado_em: agora
    };
    f.dif_total_centavos = f.dif_credito_centavos + f.dif_debito_centavos + f.dif_pix_centavos;
    const existente = fechs.filter(function (x) { return x.id === f.id; })[0];
    if (existente) {
      f._linha = existente._linha;
      gravarLinha('fechamentos', f);
    } else {
      anexarLinhas(aba('fechamentos'), [paraLinha('fechamentos', f)]);
    }
    salvos.push(semLinha(f));
  });

  let caixa = null;
  if (dados.dinheiro) {
    const fundo = centavos(dados.dinheiro.fundo_troco_centavos, 'fundo de troco');
    const contado = centavos(dados.dinheiro.dinheiro_contado_centavos, 'dinheiro contado');
    const p1 = r.pontos.P1.por_forma.dinheiro, p2 = r.pontos.P2.por_forma.dinheiro;
    caixa = {
      data: data, fundo_troco_centavos: fundo, dinheiro_app_p1_centavos: p1, dinheiro_app_p2_centavos: p2,
      dinheiro_contado_centavos: contado, diferenca_centavos: contado - fundo - p1 - p2,
      responsavel: usuario, observacao: obs, fechado_em: agora
    };
    const existente = lerTabela('caixa_dinheiro').filter(function (c) { return c.data === data; })[0];
    if (existente) {
      caixa._linha = existente._linha;
      gravarLinha('caixa_dinheiro', caixa);
    } else {
      anexarLinhas(aba('caixa_dinheiro'), [paraLinha('caixa_dinheiro', caixa)]);
    }
    caixa = semLinha(caixa);
  }

  registrarLog(usuario, 'fechamento_salvar', data + ' — ' + salvos.map(function (f) {
    return f.ponto + ' dif ' + f.dif_total_centavos;
  }).join(', ') + (caixa ? ', dinheiro dif ' + caixa.diferenca_centavos : ''));
  return { fechamentos: salvos, caixa_dinheiro: caixa };
}

/* =========================================================================
 * Planilha: leitura e escrita
 * ========================================================================= */

function aba(nome) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(nome);
  if (!sh) throw new Error('Aba "' + nome + '" não existe. Execute configurarPlanilha().');
  return sh;
}

function ehNumerica(col) { return /(_centavos|^quantidade$|^ordem$|^pendentes$)/.test(col); }
function ehBooleana(col) { return col === 'ativo'; }

function normalizar(col, v) {
  if (ehBooleana(col)) return v === true || String(v).toUpperCase() === 'TRUE';
  if (ehNumerica(col)) return (v === '' || v === null || v === undefined) ? 0 : Math.round(Number(v));
  if (v instanceof Date) return col === 'data' ? fmtData(v) : fmtISO(v);
  return (v === null || v === undefined) ? '' : String(v);
}

function lerTabela(nome) {
  const sh = aba(nome);
  const cab = ESQUEMA[nome];
  const ultima = sh.getLastRow();
  if (ultima < 2) return [];
  return sh.getRange(2, 1, ultima - 1, cab.length).getValues().map(function (linha, i) {
    const o = { _linha: i + 2 };
    cab.forEach(function (c, j) { o[c] = normalizar(c, linha[j]); });
    return o;
  });
}

function lerColuna(nome, col) {
  const sh = aba(nome);
  const ultima = sh.getLastRow();
  if (ultima < 2) return [];
  const j = ESQUEMA[nome].indexOf(col) + 1;
  return sh.getRange(2, j, ultima - 1, 1).getValues().map(function (l) { return normalizar(col, l[0]); });
}

function paraLinha(nome, obj) {
  return ESQUEMA[nome].map(function (c) { return (obj[c] === undefined || obj[c] === null) ? '' : obj[c]; });
}

function gravarLinha(nome, obj) {
  const cab = ESQUEMA[nome];
  aba(nome).getRange(obj._linha, 1, 1, cab.length).setValues([paraLinha(nome, obj)]);
}

function anexarLinhas(sh, linhas) {
  if (!linhas.length) return;
  const inicio = sh.getLastRow() + 1;
  const falta = inicio + linhas.length - 1 - sh.getMaxRows();
  if (falta > 0) sh.insertRowsAfter(sh.getMaxRows(), falta);
  sh.getRange(inicio, 1, linhas.length, linhas[0].length).setValues(linhas);
}

function semLinha(o) {
  const c = {};
  Object.keys(o).forEach(function (k) { if (k !== '_linha') c[k] = o[k]; });
  return c;
}

function acharAdmin(usuario) {
  const u = String(usuario || '').trim().toLowerCase();
  return lerTabela('admins').filter(function (a) { return a.usuario.toLowerCase() === u; })[0] || null;
}

function criarAdmin(usuario, senha, ativo) {
  const salt = Utilities.getUuid();
  anexarLinhas(aba('admins'), [paraLinha('admins', {
    usuario: usuario, senha_hash: sha256(salt + senha), salt: salt,
    ativo: ativo !== false, criado_em: agoraISO()
  })]);
}

function registrarLog(usuario, acao, detalhe) {
  anexarLinhas(aba('log_admin'), [paraLinha('log_admin', {
    data_hora: agoraISO(), usuario: usuario, acao: acao, detalhe: String(detalhe || '').slice(0, 45000)
  })]);
}

function produtoPublico(p) {
  return {
    id: p.id, nome: p.nome, categoria: p.categoria, preco_centavos: p.preco_centavos,
    ativo: p.ativo, ordem: p.ordem, atualizado_em: p.atualizado_em
  };
}

function porOrdem(a, b) { return a.ordem - b.ordem; }

/* =========================================================================
 * Utilitários
 * ========================================================================= */

function falhar(mensagem, codigo) {
  const e = new Error(mensagem);
  e.app = true;
  e.codigo = codigo;
  throw e;
}

function resposta(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function sha256(texto) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, texto, Utilities.Charset.UTF_8);
  return bytes.map(function (b) { return ((b + 256) % 256).toString(16).padStart(2, '0'); }).join('');
}

function fmtData(d) { return Utilities.formatDate(d, FUSO, 'yyyy-MM-dd'); }
function fmtISO(d) { return Utilities.formatDate(d, FUSO, "yyyy-MM-dd'T'HH:mm:ssXXX"); }
function agoraISO() { return fmtISO(new Date()); }

function validarData(data) {
  if (!data) return fmtData(new Date());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(data))) falhar('Data inválida.');
  return String(data);
}

function centavos(v, nome) {
  if (!Number.isInteger(v) || v < 0) falhar('Valor inválido em ' + nome + '.');
  return v;
}
