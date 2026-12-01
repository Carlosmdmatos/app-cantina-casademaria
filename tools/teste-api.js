// Testes automáticos da API contra o servidor de teste local.
//   1) node tools/servidor-teste.js
//   2) node tools/teste-api.js
// Usa PORT (padrão 8080). Cada execução precisa de um servidor recém-iniciado.

const BASE = `http://localhost:${process.env.PORT || 8080}/api`;
let falhas = 0;

async function chamar(acao, dados, auth = {}) {
  const r = await fetch(BASE, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ acao, dados, ...auth })
  });
  return r.json();
}

function confere(nome, cond, extra) {
  if (cond) console.log('  ok  ', nome);
  else { falhas++; console.log('  FALHOU', nome, extra !== undefined ? JSON.stringify(extra) : ''); }
}

function hojeSP() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
}

function venda(over) {
  return Object.assign({
    id: crypto.randomUUID(), numero_pedido: 'P1-001', criado_em: new Date().toISOString(), operador: 'Teste',
    tipo: 'normal', forma_pagamento: 'pix', total_centavos: 1700, valor_recebido_centavos: 1700,
    itens: [
      { produto_id: 'p001', produto_nome: 'Salgado', categoria: 'comida', quantidade: 2, preco_unitario_centavos: 600 },
      { produto_id: 'p004', produto_nome: 'Refrigerante', categoria: 'bebida', quantidade: 1, preco_unitario_centavos: 500 }
    ]
  }, over);
}

(async () => {
  console.log('Login');
  let r = await chamar('login', { usuario: 'admin', senha: 'admin123' });
  confere('login de admin', r.ok, r);
  const sessao = r.dados.sessao;
  const adm = { sessao };

  r = await chamar('produtos_listar', {}, { sessao: 'invalida' });
  confere('sessão inválida é recusada', !r.ok && r.codigo === 'sessao', r);

  console.log('Aparelhos');
  const p1 = (await chamar('aparelho_autorizar', { nome: 'Celular P1', ponto: 'P1' }, adm)).dados;
  const p2 = (await chamar('aparelho_autorizar', { nome: 'Celular P2', ponto: 'P2' }, adm)).dados;
  confere('autoriza P1 e P2', p1.token && p2.token);
  const t1 = { token: p1.token }, t2 = { token: p2.token };

  r = await chamar('catalogo', {}, t1);
  confere('catálogo com 10 produtos', r.ok && r.dados.produtos.length === 10, r);

  console.log('Vendas');
  const v1 = venda();
  r = await chamar('registrar_vendas', { vendas: [v1] }, t1);
  confere('venda aceita', r.ok && r.dados.aceitas[0] === v1.id, r);
  r = await chamar('registrar_vendas', { vendas: [v1] }, t1);
  confere('reenvio responde duplicada (R4)', r.ok && r.dados.duplicadas[0] === v1.id && r.dados.aceitas.length === 0, r);

  r = await chamar('registrar_vendas', { vendas: [venda({ total_centavos: 1600 })] }, t1);
  confere('total errado é rejeitado (R5)', r.dados.rejeitadas.length === 1, r);

  r = await chamar('registrar_vendas', { vendas: [venda({ forma_pagamento: 'dinheiro', dinheiro_entregue_centavos: 1000 })] }, t1);
  confere('dinheiro menor que o total é rejeitado (R10)', r.dados.rejeitadas.length === 1, r);

  r = await chamar('registrar_vendas', { vendas: [venda({ tipo: 'ficha_venda', forma_pagamento: 'a_pagar', valor_recebido_centavos: 0 })] }, t2);
  confere('P2 não aceita ficha "a pagar" (R7)', r.dados.rejeitadas.length === 1, r);
  r = await chamar('registrar_vendas', { vendas: [venda({ tipo: 'ficha_resgate', forma_pagamento: 'pix' })] }, t2);
  confere('P2 resgate só aceita "já pago" (R7)', r.dados.rejeitadas.length === 1, r);
  r = await chamar('registrar_vendas', { vendas: [venda({ tipo: 'ficha_resgate', forma_pagamento: 'ja_pago', valor_recebido_centavos: 0, numero_pedido: 'P2-001' })] }, t2);
  confere('P2 resgate "já pago" aceito', r.dados.aceitas.length === 1, r);

  const vDin = venda({ forma_pagamento: 'dinheiro', dinheiro_entregue_centavos: 2000, troco_centavos: 300, numero_pedido: 'P1-002' });
  r = await chamar('registrar_vendas', { vendas: [vDin] }, t1);
  confere('dinheiro com troco aceito', r.dados.aceitas.length === 1, r);

  console.log('Fichas a pagar (R9)');
  const ficha = venda({ tipo: 'ficha_venda', forma_pagamento: 'a_pagar', valor_recebido_centavos: 0, numero_pedido: 'P1-003' });
  await chamar('registrar_vendas', { vendas: [ficha] }, t1);
  r = await chamar('resumo_dia', { data: hojeSP() }, adm);
  confere('indicador sobe para 17,00', r.dados.fichas_a_pagar_acumulado_centavos === 1700, r.dados.fichas_a_pagar_acumulado_centavos);
  await chamar('registrar_vendas', { vendas: [venda({ tipo: 'ficha_resgate', forma_pagamento: 'pix', numero_pedido: 'P1-004' })] }, t1);
  r = await chamar('resumo_dia', { data: hojeSP() }, adm);
  confere('resgate pago com Pix zera o indicador', r.dados.fichas_a_pagar_acumulado_centavos === 0, r.dados.fichas_a_pagar_acumulado_centavos);

  console.log('Cancelamento');
  r = await chamar('cancelar_venda', { id: v1.id, motivo: '' }, t1);
  confere('motivo obrigatório', !r.ok, r);
  r = await chamar('cancelar_venda', { id: v1.id, motivo: 'teste' }, t2);
  confere('outro aparelho não cancela', !r.ok, r);
  r = await chamar('cancelar_venda', { id: v1.id, motivo: 'lançada errado' }, t1);
  confere('cancela venda do próprio aparelho', r.ok, r);
  r = await chamar('resumo_dia', { data: hojeSP() }, adm);
  const P1 = r.dados.pontos.P1;
  confere('cancelada sai dos totais (Pix P1 = 17,00 do resgate)', P1.por_forma.pix === 1700, P1.por_forma);
  confere('cancelada aparece na lista', P1.cancelamentos.length === 1 && P1.cancelamentos[0].motivo === 'lançada errado', P1.cancelamentos);
  confere('dinheiro P1 = 17,00', P1.por_forma.dinheiro === 1700, P1.por_forma);

  console.log('Preço muda só para vendas novas (R2)');
  const prods = (await chamar('produtos_listar', {}, adm)).dados.produtos;
  const sal = prods.find((p) => p.id === 'p001');
  r = await chamar('produto_salvar', { produto: Object.assign({}, sal, { preco_centavos: 700 }) }, adm);
  confere('preço do salgado alterado', r.ok && r.dados.produto.preco_centavos === 700, r);
  const planilha = await (await fetch(BASE.replace('/api', '/planilha'))).json();
  const itensSal = planilha.itens_venda.slice(1).filter((l) => l[1] === 'p001');
  confere('itens antigos continuam com 600', itensSal.every((l) => l[5] === 600), itensSal.map((l) => l[5]));

  console.log('Categorias');
  r = await chamar('categorias_listar', {}, adm);
  confere('3 categorias iniciais', r.ok && r.dados.categorias.map((c) => c.id).join() === 'comida,bebida,doce', r);
  confere('contagem de produtos por categoria', r.dados.categorias.find((c) => c.id === 'bebida').qtd_produtos === 5, r.dados.categorias);
  r = await chamar('categoria_salvar', { categoria: { nome: 'Kits' } }, adm);
  confere('cria "Kits"', r.ok && r.dados.categoria.id === 'kits', r);
  r = await chamar('categoria_salvar', { categoria: { nome: ' kits ' } }, adm);
  confere('não deixa repetir o nome', !r.ok && /Já existe/.test(r.erro), r);
  r = await chamar('categoria_salvar', { categoria: { nome: 'Sabonetes' } }, adm);
  confere('cria "Sabonetes"', r.ok && r.dados.categoria.id === 'sabonetes', r);
  r = await chamar('produto_salvar', { produto: { nome: 'Kit lanche', categoria: 'kits', preco_centavos: 1200, ativo: true } }, adm);
  confere('produto na categoria nova', r.ok && r.dados.produto.categoria === 'kits', r);
  const kit = r.dados.produto;
  r = await chamar('produto_salvar', { produto: { nome: 'X', categoria: 'nao_existe', preco_centavos: 100 } }, adm);
  confere('recusa categoria inexistente', !r.ok, r);
  r = await chamar('catalogo', {}, t1);
  confere('catálogo traz as 5 categorias', r.dados.categorias.length === 5, r.dados.categorias);
  confere('catálogo traz o produto novo', r.dados.produtos.some((p) => p.id === kit.id));
  await chamar('categoria_salvar', { categoria: { id: 'kits', nome: 'Kits', ativo: false } }, adm);
  r = await chamar('catalogo', {}, t1);
  confere('categoria fora da venda some do catálogo', !r.dados.categorias.some((c) => c.id === 'kits'), r.dados.categorias);
  confere('...e leva os produtos dela junto', !r.dados.produtos.some((p) => p.id === kit.id));
  await chamar('categoria_salvar', { categoria: { id: 'kits', nome: 'Kits e cestas', ativo: true } }, adm);
  await chamar('categorias_ordenar', { ids: ['sabonetes', 'comida', 'bebida', 'doce', 'kits'] }, adm);
  r = await chamar('catalogo', {}, t1);
  confere('renomear e reordenar', r.dados.categorias[0].id === 'sabonetes' && r.dados.categorias[4].nome === 'Kits e cestas', r.dados.categorias);

  console.log('Fechamento');
  r = await chamar('fechamento_salvar', {
    data: hojeSP(),
    pontos: [
      { ponto: 'P1', credito_maquininha_centavos: 0, debito_maquininha_centavos: 500, pix_maquininha_centavos: 1700 },
      { ponto: 'P2', credito_maquininha_centavos: 0, debito_maquininha_centavos: 0, pix_maquininha_centavos: 0 }
    ],
    dinheiro: { fundo_troco_centavos: 5000, dinheiro_contado_centavos: 6600 },
    observacao: 'teste'
  }, adm);
  confere('fechamento salvo', r.ok, r);
  const fP1 = r.dados.fechamentos.find((f) => f.ponto === 'P1');
  confere('diferença débito P1 = +5,00', fP1.dif_debito_centavos === 500, fP1);
  confere('diferença total P1 = +5,00', fP1.dif_total_centavos === 500, fP1);
  confere('diferença do dinheiro = 6600 − 5000 − 1700 = −100', r.dados.caixa_dinheiro.diferenca_centavos === -100, r.dados.caixa_dinheiro);
  r = await chamar('fechamento_salvar', {
    data: hojeSP(),
    pontos: [{ ponto: 'P1', credito_maquininha_centavos: 0, debito_maquininha_centavos: 0, pix_maquininha_centavos: 1700 }],
    dinheiro: { fundo_troco_centavos: 5000, dinheiro_contado_centavos: 6700 }
  }, adm);
  const planilha2 = await (await fetch(BASE.replace('/api', '/planilha'))).json();
  confere('refazer substitui (uma linha por ponto/dia)', planilha2.fechamentos.length === 3 && planilha2.caixa_dinheiro.length === 2, planilha2.fechamentos.length);
  confere('versão anterior registrada no log', planilha2.log_admin.some((l) => l[2] === 'fechamento_refeito'));

  console.log('Revogação');
  await chamar('aparelho_revogar', { id: p2.aparelho_id }, adm);
  r = await chamar('registrar_vendas', { vendas: [venda()] }, t2);
  confere('aparelho revogado é recusado', !r.ok && r.codigo === 'aparelho', r);

  console.log('Bloqueio de login');
  for (let i = 0; i < 5; i++) r = await chamar('login', { usuario: 'admin', senha: 'errada' });
  confere('5ª senha errada bloqueia', !r.ok && /bloqueado/.test(r.erro), r);
  r = await chamar('login', { usuario: 'admin', senha: 'admin123' });
  confere('senha certa também bloqueada por 15 min', !r.ok && /bloqueado/.test(r.erro), r);

  console.log(falhas ? `\n${falhas} teste(s) falharam.` : '\nTodos os testes passaram.');
  process.exit(falhas ? 1 : 0);
})();
