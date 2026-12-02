# App de Vendas da Cantina

PWA (aplicativo que se instala pela página) para registrar vendas, fichas de reserva e o fechamento diário da cantina.
Funciona sem internet e envia as vendas quando a conexão volta.

- **Especificação completa:** [docs/especificacao-app-cantina.md](docs/especificacao-app-cantina.md)
- **Front end:** HTML, CSS e JS puros, publicado no GitHub Pages.
- **Back end:** Google Apps Script ([apps-script/Code.gs](apps-script/Code.gs)) gravando numa Google Planilha.

## Estrutura

```
index.html, styles.css, app.js   telas, carrinho, fila sem internet e área de administrador
config.js                         URL do Apps Script
sw.js                             service worker (cache para uso sem internet)
manifest.webmanifest, icones/     instalação na tela inicial
apps-script/Code.gs               back end (copiar para o Apps Script)
tools/servidor-teste.js           servidor local que simula o Google, para testar no computador
tools/teste-api.js                testes automáticos da API
docs/                             especificação
```

## Implantação do back end (Google)

Faça com a conta Google que vai ser dona dos dados.

1. Crie uma Google Planilha chamada **Cantina - Vendas**.
2. Na planilha: **Extensões → Apps Script**. Apague o conteúdo do arquivo `Código.gs` e cole todo o conteúdo de
   [apps-script/Code.gs](apps-script/Code.gs). Salve (ícone de disquete).
3. No Apps Script, **Configurações do projeto** (engrenagem à esquerda) → **Fuso horário** → `(GMT-03:00) São Paulo`.
4. Volte ao **Editor** (`< >`), escolha a função `configurarPlanilha` na lista ao lado de **Executar** e clique em **Executar**.
   O Google vai pedir autorização: **Revisar permissões** → escolha sua conta → **Avançado** → **Acessar (não seguro)** → **Permitir**.
   (O aviso aparece porque o script é seu e não foi publicado na loja do Google.)
   Isso cria as abas e o cardápio inicial.
5. **Configurações do projeto → Propriedades do script → Adicionar propriedade de script**:
   - `NOVO_ADMIN_USUARIO` = o usuário do primeiro administrador
   - `NOVO_ADMIN_SENHA` = a senha dele (mínimo 6 caracteres)

   Salve, volte ao Editor e execute `criarPrimeiroAdmin`. As duas propriedades são apagadas sozinhas.
6. **Implantar → Nova implantação** → engrenagem → **App da Web**:
   - Executar como: **Eu**
   - Quem pode acessar: **Qualquer pessoa**

   Clique em **Implantar** e copie a **URL do app da Web** (termina em `/exec`).
7. Cole a URL em [config.js](config.js), no lugar de `COLE_AQUI_A_URL_DO_APPS_SCRIPT`, aumente `VERSAO` em [sw.js](sw.js)
   (ex.: `cantina-v2`) e publique (commit + push).

Para testar a URL, abra-a no navegador: deve aparecer `{"ok":true,"dados":{"servico":"cantina",...}}`.

**Ao mudar o `Code.gs` depois:** cole o código novo, salve e faça **Implantar → Gerenciar implantações → lápis (Editar) →
Versão: Nova versão → Implantar**. A URL continua a mesma. Sem isso, a URL continua rodando o código antigo.

## Instalação nos celulares

1. Abra o endereço do GitHub Pages no **Chrome** do celular.
2. Menu ⋮ → **Adicionar à tela inicial** (ou **Instalar app**).
3. Abra o app pelo ícone → **Configurar aparelho** → login de administrador → nome do aparelho → **Autorizar**.
   O aparelho recebe uma letra (A, B, C…), que aparece no número dos pedidos (ex.: P1-A007).

Em cada início de turno, o atendente informa o nome e escolhe o ponto: **P1 (médiuns)** ou **P2 (público)**.
Qualquer aparelho pode atender em qualquer ponto. Para trocar: **Menu → Trocar atendente ou ponto**.

Para trocar um celular perdido: na área de administrador, aba **Aparelhos**, toque em **Revogar acesso**.
A letra dele não é reaproveitada.

## Fichas de reserva

Desenho aprovado no [croqui V3](croqui/croqui-v3.html).

- **Só com internet:** vender e resgatar ficha exigem internet. Sem internet o app avisa e não registra
  (não entregue o vale card nem os produtos). A venda comum continua funcionando sem internet.
- **Venda de ficha = reserva com nome:** o nome de quem reserva é obrigatório, no P1 e no P2.
  P2 paga na hora; P1 pode pagar na hora ou ficar **"A pagar"** (paga no mesmo dia, na retirada).
  O vale card impresso continua sendo entregue.
- **Resgatar ficha:** mostra a lista de reservas do dia dos dois pontos (com busca por nome ou pedido).
  Reserva paga: toque no cartão → **Confirmar resgate**. Reserva a pagar: toque no cartão → forma de pagamento,
  cobrada na maquininha do ponto onde a retirada acontece. A reserva sai inteira, de uma vez, e só uma vez.
- **Cancelar:** uma reserva já retirada só pode ser cancelada depois de cancelar o resgate.
- O **Resumo** e o **Fechamento** mostram as reservas do dia, as não retiradas e as fichas a pagar pendentes.

## Categorias e produtos

Na área de administrador:

- **Categorias → + Nova categoria** cria uma categoria (ex.: Kits, Sabonetes). "Subir/Descer" muda a ordem na tela de venda,
  "Renomear" muda o nome e a chave "Aparece na venda / Fora da venda" esconde a categoria e todos os produtos dela.
  Categorias não são apagadas, para não perder o histórico.
- **Produtos → + Novo produto** cadastra um produto em qualquer categoria. O preço muda na própria linha.

Os celulares recebem as mudanças em até 10 minutos, ou na hora ao tocar em "Enviar agora" / reabrir o app.

## Publicando mudanças no app

O service worker busca os arquivos primeiro na internet (até 3 segundos) e só usa a cópia guardada sem internet.
Por isso os celulares pegam a versão nova sozinhos, assim que o GitHub Pages a entregar (o CDN pode levar até
~10 minutos depois do push). Mesmo assim, aumente `VERSAO` em `sw.js` a cada publicação: isso renova a cópia
guardada para uso sem internet.

## Testar no computador

Precisa do Node.js.

```
node tools/servidor-teste.js
```

Abra http://localhost:8080. Usuário de teste: `admin`, senha `admin123` (só existe nesse servidor local; os dados somem ao fechar).
Em outro terminal, `node tools/teste-api.js` roda os testes automáticos da API (com o servidor recém-iniciado).
A planilha simulada pode ser vista em http://localhost:8080/planilha.
