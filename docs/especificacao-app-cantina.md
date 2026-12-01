# Especificação — App de Vendas da Cantina

> Versão 1.0 · 29/11/2026
> Documento único para construir o app com o Claude Code. Tudo o que foi decidido está aqui; o que ainda falta definir está na seção 13.

---

## 1. Objetivo

Hoje o P1 e o P2 somam os pedidos com calculadora e uma tabela de preços plastificada. O pagamento passa na maquininha, mas depois não dá para saber quais produtos cada comprovante representa.

A versão 1 do app deve:

1. Mostrar o total do pedido na hora, a partir dos produtos tocados na tela.
2. Registrar cada venda com itens, valores e forma de pagamento.
3. Registrar a venda e o resgate das fichas de reserva.
4. Permitir, no fim do dia, conferir o que foi lançado com o relatório de cada maquininha e com o dinheiro do caixa.
5. Ter uma área de administrador, com login e senha, para mudar preços, cadastrar produtos, autorizar aparelhos e fazer o fechamento.

**Fora da v1:** controle de estoque. Como cada venda já grava os itens, o histórico do que foi vendido existe desde o primeiro dia e o estoque pode ser acrescentado depois (seção 12).

---

## 2. Como a cantina funciona hoje

| Item | Situação |
|---|---|
| Pontos de venda | **P1:** médiuns. **P2:** público de fora. |
| Pessoas por ponto | 1 atendente (P1 ou P2), que informa preços, soma e cobra; 1 distribuidor, que entrega os produtos. |
| Maquininhas | 2, uma por ponto. Ambas aceitam crédito, débito e Pix. |
| Dinheiro | Um único caixa para os dois pontos, inclusive para o troco. |
| Reservas | Fichas impressas genéricas ("RESERVA DE SALGADO", "RESERVA DE REFRI", "RESERVA DE SUCO", "RESERVA DE BALA"). |
| Pagamento das reservas | **P2 (público):** sempre paga antes. **P1 (médiuns):** pode pagar na hora ou na retirada, sempre no mesmo dia. Quem fica "a pagar" tem o nome anotado (antes no caderno, agora no app). |
| Volume no dia de pico | Cerca de 12 vendas no P1 e 25 no P2. |
| Estoque | Único para os dois pontos (fora da v1). |
| Fechamento | Uma vez por dia, no fim do dia. |

---

## 3. Decisões tomadas

| Tema | Decisão |
|---|---|
| Catálogo das maquininhas | Não será usado. O app é separado da maquininha, e a conferência é feita por totais, não por comprovante. |
| Aparelhos | Celulares ou tablets da cantina, não o celular pessoal do atendente. Qualquer aparelho autorizado pode atender no P1 ou no P2: o ponto é escolhido a cada início de turno. Cada aparelho tem uma letra (A, B, C…) que aparece no número do pedido. |
| Internet | O app precisa funcionar sem internet e enviar as vendas quando a conexão voltar. |
| Base de dados | Uma só para os dois pontos. Cada venda registra o ponto e quem lançou. |
| Fichas | Continuam exatamente como estão. O app registra a venda e o resgate de cada ficha. |
| Fichas no P2 | Sempre pagas antes. |
| Fichas no P1 | Podem ser "a pagar", com o nome do médium (obrigatório). O pagamento é feito no mesmo dia, na retirada; o atendente escolhe na lista de quem está pagando. |
| Fechamento | Diário. Cartão e Pix conferidos por ponto, com a maquininha do ponto. Dinheiro conferido uma vez, para os dois pontos juntos. |
| Administração | Área com login e senha para produtos, preços, aparelhos, administradores e fechamento. |
| Estoque | Fica para uma versão futura. |

---

## 4. Arquitetura

```mermaid
flowchart LR
    A["Celular P1 (PWA)"] -->|fila local| C["Google Apps Script (API)"]
    B["Celular P2 (PWA)"] -->|fila local| C
    D["Área admin (login e senha)"] --> C
    C --> E[("Google Planilhas")]
```

- **Back end:** uma Google Planilha como banco de dados e o Google Apps Script como API, publicado como "App da Web".
- **Front end:** uma PWA estática, ou seja, uma página que se instala na tela inicial do celular como um aplicativo. Feita em HTML, CSS e JavaScript puros, sem etapa de build, e hospedada no GitHub Pages. O GitHub Pages fornece HTTPS, que o service worker exige.
- **Por que essa escolha:** não custa nada, aguenta com folga cerca de 40 vendas por dia, a coordenação consegue ver os dados direto na planilha, e é simples de manter para quem tem noções de programação.

### 4.1 Cuidados técnicos (para quem for programar)

1. **CORS:** enviar todo POST com `Content-Type: text/plain;charset=utf-8` e o corpo como JSON em texto. No Apps Script, ler o corpo com `JSON.parse(e.postData.contents)`. Com `application/json`, o navegador faz uma requisição de verificação prévia (preflight) que o Apps Script não responde, e a chamada falha.
2. **Resposta:** sempre `ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON)`.
3. **Escrita concorrente:** usar `LockService.getScriptLock()` em toda ação que grava na planilha.
4. **Dinheiro em centavos:** guardar e calcular todos os valores como inteiros em centavos (R$ 4,50 = `450`). Isso evita os erros de arredondamento de números com vírgula. O formato R$ é aplicado só na hora de mostrar.
5. **Fuso horário:** configurar o projeto do Apps Script para `America/Sao_Paulo`. O campo `data` (AAAA-MM-DD) de cada venda é calculado no servidor a partir de `criado_em`, nesse fuso.
6. **Implantação:** cada alteração no código do Apps Script exige uma nova versão da implantação (Implantar → Gerenciar implantações → Editar → Nova versão). Sem isso, a URL continua rodando o código antigo.
7. **Aparelho vem do token; ponto vem da venda:** o servidor descobre o aparelho pelo token. O ponto (P1/P2) vem de cada venda, porque é escolhido no início do turno; o servidor aceita só `P1` ou `P2` e aplica as regras de cada ponto (R7).

---

## 5. Modelo de dados (abas da planilha)

Todas as colunas terminadas em `_centavos` são números inteiros. Datas e horas usam o formato ISO 8601.

### 5.1 `produtos`

| Coluna | Tipo | Descrição |
|---|---|---|
| id | texto | Ex.: `p001`. Nunca muda. |
| nome | texto | Ex.: `Salgado` |
| categoria | texto | `id` de uma linha da aba `categorias` (ex.: `comida`, `bebida`, `doce`, `kits`) |
| preco_centavos | inteiro | Preço atual |
| ativo | booleano | Produto inativo não aparece na tela de venda |
| ordem | inteiro | Posição na tela de venda |
| atualizado_em | data/hora | |
| atualizado_por | texto | Usuário administrador |

### 5.1.1 `categorias` (acrescentada depois da v1)

Criadas, renomeadas, ordenadas e tiradas da venda pela área de administrador. Não são apagadas, para não perder o histórico. A aba é criada sozinha, com Comidas, Bebidas e Doces, se a planilha ainda não a tiver.

| Coluna | Tipo | Descrição |
|---|---|---|
| id | texto | Gerado a partir do nome na criação (ex.: `kits`). Nunca muda. |
| nome | texto | Nome mostrado nas telas (ex.: `Kits`) |
| ativo | booleano | Categoria inativa esconde todos os produtos dela na tela de venda |
| ordem | inteiro | Posição na tela de venda |
| atualizado_em | data/hora | |
| atualizado_por | texto | Usuário administrador |

### 5.2 `aparelhos`

| Coluna | Tipo | Descrição |
|---|---|---|
| id | texto | Ex.: `a01` |
| nome | texto | Ex.: `Celular P1` |
| ponto | texto | Último ponto em que o aparelho atendeu (`P1` ou `P2`) |
| token_hash | texto | SHA-256 do token do aparelho. O token em si nunca fica gravado. |
| ativo | booleano | Aparelho revogado não consegue enviar nada |
| criado_em | data/hora | |
| ultima_sincronizacao | data/hora | Atualizada a cada chamada do aparelho |
| pendentes | inteiro | Quantas vendas o aparelho informou ter na fila |
| letra | texto | `A`, `B`, `C`… na ordem de autorização. Nunca muda nem é reaproveitada. |

### 5.3 `vendas`

| Coluna | Tipo | Descrição |
|---|---|---|
| id | texto | UUID gerado no aparelho, no momento da confirmação |
| numero_pedido | texto | Ex.: `P1-A007` (ponto + letra do aparelho + contador do dia do aparelho). Serve só para o distribuidor; para análises use `id`, `ponto`, `aparelho_id` e `data`. |
| criado_em | data/hora | Hora do aparelho |
| recebido_em | data/hora | Hora do servidor |
| data | texto | AAAA-MM-DD no fuso de São Paulo |
| ponto | texto | `P1` ou `P2`, vindo do token |
| aparelho_id | texto | |
| operador | texto | Nome digitado na abertura do turno |
| tipo | texto | `normal`, `ficha_venda` ou `ficha_resgate` |
| forma_pagamento | texto | `dinheiro`, `debito`, `credito`, `pix`, `a_pagar` ou `ja_pago` |
| total_centavos | inteiro | Soma dos itens |
| valor_recebido_centavos | inteiro | Dinheiro que entrou de fato nesta operação. É `0` para `a_pagar` e `ja_pago`. |
| dinheiro_entregue_centavos | inteiro | Só para pagamento em dinheiro: quanto o cliente entregou |
| troco_centavos | inteiro | Só para pagamento em dinheiro |
| status | texto | `confirmada` ou `cancelada` |
| cancelada_em | data/hora | |
| motivo_cancelamento | texto | |
| cliente | texto | Médium da ficha `a_pagar` (obrigatório) ou quem pagou no resgate |
| ficha_paga_id | texto | No resgate pago na hora: `id` da ficha `a_pagar` que foi quitada |

### 5.4 `itens_venda`

| Coluna | Tipo | Descrição |
|---|---|---|
| venda_id | texto | |
| produto_id | texto | |
| produto_nome | texto | Cópia do nome no momento da venda |
| categoria | texto | Cópia |
| quantidade | inteiro | |
| preco_unitario_centavos | inteiro | Cópia do preço no momento da venda |
| subtotal_centavos | inteiro | quantidade × preço unitário |

### 5.5 `fechamentos` (um por ponto por dia)

| Coluna | Tipo | Descrição |
|---|---|---|
| id | texto | `AAAA-MM-DD-P1` |
| data | texto | |
| ponto | texto | |
| credito_app_centavos | inteiro | Calculado pelo app |
| debito_app_centavos | inteiro | Calculado pelo app |
| pix_app_centavos | inteiro | Calculado pelo app |
| credito_maquininha_centavos | inteiro | Digitado a partir do relatório da maquininha |
| debito_maquininha_centavos | inteiro | Digitado |
| pix_maquininha_centavos | inteiro | Digitado |
| dif_credito_centavos | inteiro | Maquininha − app |
| dif_debito_centavos | inteiro | |
| dif_pix_centavos | inteiro | |
| dif_total_centavos | inteiro | Soma das três diferenças |
| responsavel | texto | Usuário administrador |
| observacao | texto | |
| fechado_em | data/hora | |

### 5.6 `caixa_dinheiro` (um por dia, compartilhado pelos dois pontos)

| Coluna | Tipo | Descrição |
|---|---|---|
| data | texto | |
| fundo_troco_centavos | inteiro | Dinheiro colocado no caixa no início do dia |
| dinheiro_app_p1_centavos | inteiro | Calculado |
| dinheiro_app_p2_centavos | inteiro | Calculado |
| dinheiro_contado_centavos | inteiro | Contado no fim do dia |
| diferenca_centavos | inteiro | contado − fundo − P1 − P2 |
| responsavel | texto | |
| observacao | texto | |
| fechado_em | data/hora | |

### 5.7 `admins`

| Coluna | Tipo | Descrição |
|---|---|---|
| usuario | texto | Login |
| senha_hash | texto | SHA-256 de (salt + senha) |
| salt | texto | Valor aleatório por usuário |
| ativo | booleano | |
| criado_em | data/hora | |

### 5.8 `log_admin`

| Coluna | Tipo | Descrição |
|---|---|---|
| data_hora | data/hora | |
| usuario | texto | |
| acao | texto | Ex.: `produto_salvar`, `aparelho_autorizar`, `fechamento_salvar`, `login_falhou` |
| detalhe | texto | Ex.: `Refrigerante: 500 → 600` |

**Acesso à planilha:** compartilhada só com a coordenação. Os atendentes usam apenas o app.

---

## 6. Regras de negócio

- **R1.** Uma venda só pode ser confirmada com pelo menos 1 item e com a forma de pagamento escolhida.
- **R2.** O preço do produto é copiado para o item no momento da venda. Mudar o preço depois não altera vendas passadas.
- **R3.** Nenhuma venda é apagada. Ela é cancelada, com motivo obrigatório. Vendas canceladas não entram em nenhum total.
- **R4.** O id da venda é gerado no aparelho. Se o servidor receber um id que já existe, ele responde "duplicada" e não grava de novo. Isso permite reenviar a fila com segurança.
- **R5.** O servidor confere se `total_centavos` é igual à soma dos itens. Se não for, rejeita a venda e informa o erro.
- **R6.** Os totais por forma de pagamento somam `valor_recebido_centavos` das vendas `confirmada`, agrupados por `forma_pagamento`.
- **R7. Formas de pagamento permitidas por tipo e ponto:**

| Tipo | P1 | P2 |
|---|---|---|
| `normal` | dinheiro, débito, crédito, Pix | dinheiro, débito, crédito, Pix |
| `ficha_venda` | dinheiro, débito, crédito, Pix, **a pagar** | dinheiro, débito, crédito, Pix |
| `ficha_resgate` | **já pago**, dinheiro, débito, crédito, Pix | **já pago** (única opção) |

- **R8.** Todos os produtos de um mesmo tipo têm o mesmo preço (todo salgado custa igual, todo refrigerante custa igual, seja Coca-Cola ou Guaraná). Por isso o cardápio da v1 é por tipo (Salgado, Refrigerante, Suco, Bala...), sem sabores, e cada ficha impressa corresponde a um produto do cardápio: ficha de salgado = produto "Salgado". Na venda de ficha, o atendente lança esse produto e, depois do pagamento, entrega as fichas impressas. No resgate, lança o mesmo produto. Sabores podem ser acrescentados quando o estoque entrar, sem mudar preços.
- **R9. Indicador de fichas a pagar (P1):** valor total das `ficha_venda` com `a_pagar` − valor total dos `ficha_resgate` pagos na hora. Além do indicador, o resumo e o fechamento listam as fichas `a_pagar` do dia com o nome do médium e a situação (pendente ou paga na retirada, pela ligação `ficha_paga_id`). É só informativo e não bloqueia nada.
- **R14. Mais vendidos:** cada venda e cada ficha contam uma vez; a ficha conta quando é vendida, e o resgate fica de fora (aparece só como "itens de fichas resgatadas").
- **R10. Dinheiro:** troco = valor entregue − total. Não é possível confirmar se o valor entregue for menor que o total.
- **R11. Cancelamento:** o atendente pode cancelar vendas do próprio aparelho feitas no mesmo dia, informando o motivo. Os cancelamentos aparecem no fechamento.
- **R12. Fechamento:** só um administrador pode fazer. Antes de salvar, o app avisa se algum aparelho ativo tem vendas pendentes ou ficou sem sincronizar depois da última venda conhecida. O fechamento pode ser refeito; a versão anterior fica registrada no `log_admin`.
- **R13.** Depois de cada venda confirmada, a tela volta para o modo "Venda", para ninguém lançar por engano uma venda comum como ficha.

---

## 7. API (Apps Script)

**Uma única URL.** Toda requisição é um POST com `Content-Type: text/plain;charset=utf-8` e este corpo:

```json
{ "acao": "nome_da_acao", "token": "TOKEN_DO_APARELHO", "sessao": "SESSAO_ADMIN", "dados": {} }
```

Use `token` nas ações de aparelho e `sessao` nas ações de admin.

**Resposta:**

```json
{ "ok": true, "dados": {} }
{ "ok": false, "erro": "mensagem legível" }
```

### 7.1 Ações do aparelho (exigem `token` válido de aparelho ativo)

| Ação | Dados enviados | Retorno |
|---|---|---|
| `status` | `{ pendentes, ponto }` | `{ hora_servidor, aparelho: { id, nome, letra, ponto } }` |
| `catalogo` | — | `{ produtos: [...], atualizado_em }` (só os ativos, por `ordem`) |
| `registrar_vendas` | `{ vendas: [ ... ] }` | `{ aceitas: [id], duplicadas: [id], rejeitadas: [{ id, erro }] }` |
| `cancelar_venda` | `{ id, motivo }` | `{}` |
| `fichas_a_pagar` | — | `{ fichas: [{ id, numero_pedido, cliente, itens, total_centavos, paga, paga_forma }] }` (de hoje, todos os aparelhos) |

Exemplo de `registrar_vendas`:

```json
{
  "acao": "registrar_vendas",
  "token": "TOKEN_DO_APARELHO",
  "dados": {
    "vendas": [
      {
        "id": "3f1c2b9e-7a41-4c1e-9b0e-2d5f6a8c1e00",
        "numero_pedido": "P1-007",
        "criado_em": "2026-11-29T10:42:13-03:00",
        "operador": "Ana",
        "tipo": "normal",
        "forma_pagamento": "dinheiro",
        "total_centavos": 1200,
        "valor_recebido_centavos": 1200,
        "dinheiro_entregue_centavos": 2000,
        "troco_centavos": 800,
        "itens": [
          { "produto_id": "p001", "produto_nome": "Salgado", "categoria": "comida", "quantidade": 2, "preco_unitario_centavos": 400 },
          { "produto_id": "p010", "produto_nome": "Refrigerante", "categoria": "bebida", "quantidade": 1, "preco_unitario_centavos": 400 }
        ]
      }
    ]
  }
}
```

### 7.2 Ações de administrador (exigem `sessao` válida, exceto `login`)

| Ação | Dados enviados | Retorno |
|---|---|---|
| `login` | `{ usuario, senha }` | `{ sessao, expira_em }` |
| `logout` | — | `{}` |
| `produtos_listar` | — | `{ produtos: [...] }` (inclui inativos) |
| `produto_salvar` | `{ produto }` (sem `id` = novo) | `{ produto }` |
| `produtos_ordenar` | `{ ids }` | `{}` |
| `categorias_listar` | — | `{ categorias: [{ id, nome, ativo, ordem, qtd_produtos }] }` |
| `categoria_salvar` | `{ categoria: { id?, nome, ativo } }` (sem `id` = nova) | `{ categoria }` |
| `categorias_ordenar` | `{ ids }` | `{}` |
| `aparelhos_listar` | — | `{ aparelhos: [...] }` |
| `aparelho_autorizar` | `{ nome }` | `{ aparelho_id, letra, token }`. O token aparece só nesta resposta e fica guardado no próprio aparelho. |
| `aparelho_revogar` | `{ id }` | `{}` |
| `admins_listar` | — | `{ admins: [{ usuario, ativo }] }` |
| `admin_salvar` | `{ usuario, senha?, ativo }` | `{}` |
| `trocar_senha` | `{ senha_atual, senha_nova }` | `{}` |
| `resumo_dia` | `{ data }` | Ver 7.3 |
| `fechamento_salvar` | `{ data, pontos: [{ ponto, credito_maquininha_centavos, debito_maquininha_centavos, pix_maquininha_centavos }], dinheiro: { fundo_troco_centavos, dinheiro_contado_centavos }, observacao }` | `{ fechamentos, caixa_dinheiro }` |

### 7.3 Retorno de `resumo_dia`

```json
{
  "data": "2026-11-29",
  "aparelhos": [{ "nome": "Celular P1", "ponto": "P1", "ultima_sincronizacao": "...", "pendentes": 0 }],
  "pontos": {
    "P1": {
      "qtd_vendas": 12,
      "por_forma": { "dinheiro": 0, "debito": 0, "credito": 0, "pix": 0 },
      "fichas_a_pagar_dia_centavos": 0,
      "resgates_pagos_na_hora_dia_centavos": 0,
      "cancelamentos": [{ "numero_pedido": "P1-004", "total_centavos": 800, "motivo": "..." }]
    },
    "P2": { "...": "mesma estrutura" }
  },
  "fichas_a_pagar_acumulado_centavos": 0,
  "por_produto": [{ "produto_nome": "Salgado", "quantidade": 30, "total_centavos": 12000 }],
  "fechamento_existente": null
}
```

### 7.4 Segurança

- **Senhas:** SHA-256 de (salt + senha) com `Utilities.computeDigest`. O salt é aleatório e diferente para cada usuário.
- **Primeiro administrador:** a função `criarPrimeiroAdmin()`, executada uma vez no editor do Apps Script, lê as Propriedades do script `NOVO_ADMIN_USUARIO` e `NOVO_ADMIN_SENHA`, cria o usuário na aba `admins` e apaga as duas propriedades.
- **Sessão de admin:** um UUID guardado no `CacheService`, que expira em 6 horas.
- **Tentativas de login:** depois de 5 senhas erradas para o mesmo usuário, o login fica bloqueado por 15 minutos. Cada falha é registrada no `log_admin`.
- **Token de aparelho:** gerado na autorização e guardado no servidor só como hash. Um aparelho perdido é revogado na área admin.
- **URL pública:** a URL do Apps Script é acessível por qualquer pessoa, mas nenhuma ação funciona sem um token de aparelho ou uma sessão de admin válidos.

---

## 8. Front end

### 8.1 Arquivos

```
/index.html             telas (seções mostradas e escondidas por JS)
/styles.css
/app.js                 lógica das telas, carrinho, fila e sincronização
/config.js              URL do Apps Script
/sw.js                  service worker (guarda os arquivos do app para uso sem internet)
/manifest.webmanifest   nome, ícones, cores; permite instalar na tela inicial
/icones/                ícones 192 px e 512 px
```

### 8.2 Funcionamento sem internet

- O `sw.js` guarda os arquivos do app no aparelho e os serve primeiro do cache. As chamadas à API não passam pelo cache.
- **Catálogo:** salvo no `localStorage` a cada `catalogo` bem-sucedido. Sem internet, o app usa a última versão salva.
- **Fila de vendas:** toda venda confirmada é gravada no `localStorage` (chave `fila_vendas`) **antes** de qualquer envio. Ela só sai da fila quando o servidor responde "aceita" ou "duplicada".
- **Quando reenviar:** logo após confirmar uma venda, no evento `online`, a cada 30 segundos e ao abrir o app.
- Chamar `navigator.storage.persist()` na primeira abertura, para o navegador não apagar os dados.
- **Histórico do dia:** as vendas do dia ficam guardadas no aparelho, para a tela de histórico funcionar sem internet.
- **Número do pedido:** contador diário no `localStorage`, com o prefixo do ponto e a letra do aparelho (ex.: `P1-A007`).
- **Aviso fixo no topo:** "3 vendas aguardando internet" ou "Tudo sincronizado".

### 8.3 Telas do atendente

0. **Configurar aparelho** (só na primeira vez): login de administrador → nome do aparelho → "Autorizar". O token e a letra ficam salvos no aparelho.
1. **Início do turno:** nome do atendente (o último já vem preenchido, com atalhos dos nomes usados) e o ponto, P1 ou P2, que **nunca vem marcado**. Trocar atendente ou ponto: Menu → "Trocar atendente ou ponto".
2. **Venda:**
   - Seletor de modo no topo: **Venda** | **Vender ficha** | **Resgatar ficha**. Os modos de ficha têm uma faixa colorida bem visível.
   - Os produtos aparecem agrupados por categoria (Bebidas, Comidas, Doces) numa tela só, com botões grandes. Cada toque soma 1 unidade, e o botão mostra a quantidade.
   - Barra fixa embaixo: lista resumida do pedido, com um botão "−" por item, o **total em letra grande** e o botão "Pagamento".
3. **Pagamento:**
   - Mostra os botões grandes de forma de pagamento permitidos pela regra R7.
   - **Dinheiro:** campo "Valor recebido" com atalhos (Exato, R$ 10, R$ 20, R$ 50, R$ 100). O troco aparece em letra grande.
   - Botão "Confirmar", que só fica ativo com uma forma escolhida e, no dinheiro, com valor suficiente.
4. **Pedido confirmado:** número do pedido e lista de itens em letra grande, para o distribuidor. Na venda de ficha, mostra "Entregar fichas: 2 salgado, 1 refri". Botão "Nova venda", que volta ao modo Venda.
5. **Histórico do dia:** vendas deste aparelho com número, horário, total, forma e situação (enviada ou pendente). Botão "Cancelar", que pede o motivo.

### 8.4 Telas de administrador (ícone discreto, pede login e senha)

1. **Login:** usuário e senha.
2. **Produtos:** lista com nome, categoria, preço e ativo. Permite editar o preço na própria linha, criar produto, ativar ou desativar e mudar a ordem.
   **Categorias:** criar, renomear, mudar a ordem e tirar da venda (a ação `catalogo` devolve também as categorias ativas, e o aparelho as guarda junto com o cardápio).
3. **Aparelhos:** lista com última sincronização e pendentes. Permite revogar e "Autorizar este aparelho".
4. **Administradores:** criar, desativar e trocar a própria senha.
5. **Resumo do dia:** vendas por ponto, por forma de pagamento e por produto, fichas a pagar e cancelamentos.
6. **Fechamento do dia:**
   - Data (padrão: hoje) e situação de sincronização de cada aparelho, com alerta (R12).
   - Para cada ponto, uma tabela com as colunas forma | app | maquininha (campo) | diferença, com linhas para crédito, débito e Pix e uma linha de **total**.
   - **Dinheiro:** fundo de troco (campo), contado (campo), dinheiro lançado no P1 + no P2, diferença.
   - **Dica na tela:** "Se a diferença de crédito e a de débito se anulam, provavelmente a forma foi escolhida errada; não é falta de dinheiro."
   - Lista de cancelamentos, indicador de fichas a pagar, observação e o botão "Salvar fechamento".

### 8.5 Diretrizes visuais

- Botões com pelo menos 64 px de altura, fonte grande e alto contraste. O app deve funcionar bem em pé, com uma mão só.
- O total fica sempre visível na tela.
- Sem animações nem confirmações desnecessárias: a meta é uma venda comum em cerca de 10 segundos.

---

## 9. Fluxos

### 9.1 Venda, venda de ficha e resgate de ficha

```mermaid
flowchart TD
    A([Cliente chega ao ponto]) --> B{Trouxe ficha de reserva?}
    B -- Não --> C{Quer reservar?}
    C -- Não --> D["Modo Venda: seleciona produtos"]
    C -- Sim --> E["Modo Vender ficha: seleciona produtos"]
    B -- Sim --> F["Modo Resgatar ficha: seleciona produtos entregues"]
    D --> G["Mostra total, escolhe dinheiro, débito, crédito ou Pix"]
    E --> H{Ponto?}
    H -- P2 --> G
    H -- P1 --> I{Médium paga agora?}
    I -- Sim --> G
    I -- Não --> X["Forma: a pagar"]
    F --> J{Ponto?}
    J -- P2 --> K["Forma: já pago"]
    J -- P1 --> L{Médium diz que já pagou?}
    L -- Sim --> K
    L -- Não --> G
    G --> M{Dinheiro?}
    M -- Sim --> N["Digita valor recebido, app mostra troco"]
    M -- Não --> O["Cobra na maquininha do ponto"]
    N --> P["Confirmar"]
    O --> P
    K --> P
    X --> P
    P --> Q["Grava na fila local e tenta enviar"]
    Q --> R["Tela com nº do pedido e itens"]
    R --> T{Modo?}
    T -- Vender ficha --> U([Atendente entrega as fichas impressas])
    T -- Venda ou resgate --> S([Distribuidor entrega os produtos])
```

### 9.2 Fechamento do dia

```mermaid
flowchart TD
    A([Fim do dia]) --> B["Administrador faz login"]
    B --> C{Todos os aparelhos sincronizados?}
    C -- Não --> D["Conectar o aparelho pendente e aguardar o envio"]
    D --> C
    C -- Sim --> E["Para cada ponto: digita crédito, débito e Pix do relatório da maquininha"]
    E --> F["App mostra a diferença por forma e no total"]
    F --> G["Dinheiro: digita fundo de troco e valor contado"]
    G --> H["App mostra a diferença do caixa"]
    H --> I{Há diferença?}
    I -- Sim --> J["Consulta histórico e cancelamentos, anota observação"]
    J --> K["Salvar fechamento"]
    I -- Não --> K
```

---

## 10. Implantação passo a passo

1. Criar uma Google Planilha chamada "Cantina - Vendas".
2. Na planilha, abrir **Extensões → Apps Script** e colar o código (`Code.gs`).
3. Em **Configurações do projeto**, definir o fuso horário `America/Sao_Paulo`.
4. Executar `configurarPlanilha()` uma vez, para criar as abas e os cabeçalhos, e autorizar o acesso quando o Google pedir.
5. Em **Configurações do projeto → Propriedades do script**, criar `NOVO_ADMIN_USUARIO` e `NOVO_ADMIN_SENHA` e executar `criarPrimeiroAdmin()`. As duas propriedades são apagadas automaticamente.
6. **Implantar → Nova implantação →** tipo "App da Web" → Executar como: **Eu** → Quem pode acessar: **Qualquer pessoa** → copiar a URL.
7. Colar a URL em `config.js`.
8. Publicar a pasta do front end no GitHub Pages.
9. Em cada celular: abrir o endereço no Chrome → menu → **Adicionar à tela inicial** → abrir o app → **Configurar aparelho** → login de administrador → nome e ponto → Autorizar.
10. Cadastrar os produtos e preços na área de administrador.
11. Fazer os testes da seção 11 antes do primeiro dia de uso.

**Ao mudar o código do Apps Script:** Implantar → Gerenciar implantações → Editar → **Nova versão**. A URL continua a mesma.

---

## 11. Testes antes de usar

- [ ] Com o celular em modo avião, fazer 3 vendas. O aviso mostra "3 vendas aguardando internet".
- [ ] Ao religar a internet, as 3 vendas aparecem na planilha uma vez só.
- [ ] Forçar um reenvio da mesma venda: o servidor responde "duplicada" e não cria outra linha.
- [ ] Mudar um preço: as vendas antigas continuam com o preço antigo; as novas usam o novo.
- [ ] No P2, "a pagar" não aparece na venda de ficha, e o resgate só oferece "já pago".
- [ ] No P1, uma ficha "a pagar" e depois resgatada com Pix: o indicador de fichas a pagar volta a zero.
- [ ] Pagamento em dinheiro: o troco está certo, e não dá para confirmar com valor menor que o total.
- [ ] Cancelar uma venda: ela some dos totais e aparece na lista de cancelamentos.
- [ ] Fechamento com valores de teste: as diferenças por forma, a do total e a do dinheiro estão corretas.
- [ ] 5 senhas erradas bloqueiam o login por 15 minutos.
- [ ] Revogar um aparelho: as vendas que ele tentar enviar depois são rejeitadas.
- [ ] Depois de cada venda confirmada, o modo volta para "Venda".

---

## 12. Fora do escopo da v1 (próximas versões)

- **Estoque:** contagem de abertura e de fechamento, saldo calculado (abertura + entradas − vendas − perdas), aviso de estoque baixo e registro de sobras (salgado descartado ou doado; bebidas e balas passam para o dia seguinte). O estoque será único para os dois pontos.
- Relatórios com gráficos (vendas por dia, produtos mais vendidos).
- Exportar o fechamento em PDF.
- Reservas com nome do cliente, se as fichas genéricas deixarem de bastar.

---

## 13. Pendências antes de construir

1. **Cardápio com preços** (preencher):

| Produto | Categoria | Preço |
|---|---|---|
| Salgado | comida | R$ ? |
| Refrigerante | bebida | R$ ? |
| Suco | bebida | R$ ? |
| Bala | doce | R$ ? |
| ... | ... | ... |

2. **Confirmado:**
   - O dinheiro dos dois pontos fica num único caixa.
   - O fechamento é feito no login de administrador, junto com o P1 e o P2.
   - Todos os produtos de um mesmo tipo têm o mesmo preço, e cada ficha vale o preço do seu tipo (regra R8).
3. **Definir** quais celulares ou tablets ficarão em cada ponto e quem serão os primeiros administradores.

---

## 14. Como construir com o Claude Code (etapas sugeridas)

Construa em etapas e teste cada uma antes de passar para a próxima. Em cada etapa, comece pedindo ao Claude Code para ler este arquivo.

1. **Back end:** "Leia `especificacao-app-cantina.md`. Crie o `Code.gs` do Apps Script com `configurarPlanilha`, `criarPrimeiroAdmin`, `doPost` e as ações das seções 7.1 e 7.2, seguindo as regras da seção 6 e os cuidados da seção 4.1."
2. **Front end de venda (sem admin):** "Crie a PWA da seção 8 com as telas 8.3, incluindo a fila sem internet (8.2) e os três modos de venda. Use HTML, CSS e JS puros, sem build."
3. **Área de administrador:** "Acrescente as telas 8.4 (login, produtos, aparelhos e administradores) e a tela 0 de configuração do aparelho."
4. **Fechamento e resumo:** "Implemente `resumo_dia`, `fechamento_salvar` e os itens 5 e 6 da seção 8.4."
5. **Revisão:** "Percorra o checklist da seção 11 e corrija o que falhar."
