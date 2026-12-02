# Live Diagram – diagrama vivo de infraestrutura

Diagrama de arrastar e soltar (estilo Miro / React Flow) com backend em Python que
**testa as conexões de verdade** (PING, porta TCP, HTTP) e pinta as linhas ao vivo:

| Cor da linha | Significado |
|---|---|
| 🟢 verde animada | online (ping respondeu, porta aberta, HTTP 2xx/3xx) |
| 🟠 laranja | atenção (HTTP 4xx: 400, 401, 404…) |
| 🔴 vermelha tracejada | offline (sem resposta, timeout, porta fechada, HTTP 5xx) |
| ⚪ cinza | conexão sem monitoramento |

## Como rodar

```bash
python -m venv .venv
.venv\Scripts\activate          # Windows
# source .venv/bin/activate     # Linux / macOS
pip install -r requirements.txt
python app.py
```

Abra **http://127.0.0.1:8000**. No primeiro acesso a tela de login pede para **criar a primeira conta** — ela vira o
administrador. As demais contas são criadas por um administrador no menu do usuário (canto da barra superior → *Usuários*). Para ver um exemplo pronto, clique em **Importar** e escolha `exemplo.json`.

> O frontend carrega React e React Flow por CDN (esm.sh / jsdelivr), então o navegador precisa de internet.
> Não é preciso instalar Node.js.

## Como usar

1. **Arraste** um ícone da barra lateral para a tela (ou dê duplo clique nele).
2. **Clique no ícone** para configurar: SO, IP, hostname, engine do banco, URL da API, camada do Data Lake, cluster do Databricks…
3. **Passe o mouse** sobre um ícone, puxe uma das bolinhas das bordas e solte em outro ícone para **conectar**.
4. **Clique na linha** → marque *Ativar teste contínuo* e escolha o tipo:
   - **ping** – usa o IP/host do ícone de destino
   - **tcp** – testa se a porta está aberta (ex.: 5432 do Postgres, 22 do SSH)
   - **http** – faz a requisição real e mostra o código (`200 OK`, `404 Not Found`, `500 Internal Error`…)
   - **cURL – checagem leve** – só confirma que a API está no ar (DNS + TCP + TLS, ou um `HEAD` sem token).
     Não envia body nem token e não chama o endpoint de verdade: ideal para o teste contínuo.
     O botão **Ver comando cURL** mostra/copia o comando equivalente.
   - **executar** – roda o código Python ou a query PostgreSQL do nó de destino

   Se o campo de host/URL ficar vazio, ele usa o que está configurado no ícone de destino.
   Em *Status esperado* você pode informar `200`, `200,204` ou `2xx`.
5. `Delete` apaga o que estiver selecionado. Tudo é salvo automaticamente em `diagram.json`.

## Token de uma API para a próxima (login → chamada autenticada)

Exemplo: `API - Autenticação` devolve o token e `API - Envio de Mensagem` precisa dele.

1. Ligue as duas com uma seta: **Autenticação → Envio**.
2. No nó **Envio** (ou na conexão), em *Requisição → Autenticação*, escolha **Bearer** e
   *Origem do token* = **Usar token de um nó anterior**.
3. Pronto: antes de chamar o Envio o app faz o login (se ainda não tiver token), guarda o token
   e reutiliza por 300 s (configurável no nó de autenticação). Se a API responder 401/403, o login é refeito no próximo teste.

O token é encontrado sozinho quando a resposta tem `access_token`, `token`, `jwt`… (em qualquer nível do JSON)
e o nome ou a URL do nó tem "auth", "login", "token" ou "autenticação". Caso contrário, no nó de autenticação use
**Extrair campo da resposta** (ex.: nome `token`, caminho `data.accessToken` ou `header:Authorization`).

Também dá para usar variáveis em qualquer campo (URL, headers, body, query):

| Escrita | Valor |
|---|---|
| `{{token}}` | variável do nó anterior mais próximo |
| `{{API - Autenticação.token}}` | variável de um nó específico (pelo nome) |
| `{{env.MINHA_SENHA}}` | variável de ambiente do Windows/Linux — use para **não gravar senhas** no `diagram.json` |

Os tokens ficam só na memória do servidor, nunca no `diagram.json`.

## Automação: Python e PostgreSQL

- **Python** (ícone *Python* em Linguagens): clique no nó e escreva o código. `ctx` traz as variáveis dos nós anteriores
  (`ctx["token"]`) e o que você colocar em `output = {...}` fica disponível para os próximos nós como `{{nome}}`.
  O código roda com o mesmo Python (e os mesmos pacotes) do `app.py`. **Executar código** ou `Ctrl+Enter`.
- **PostgreSQL**: no nó do banco preencha host, porta, database, usuário e senha (pode ser `{{env.PG_SENHA}}`),
  escreva a query e clique em **Executar query**. Por padrão roda em **somente leitura** (INSERT/UPDATE/DELETE bloqueados);
  desmarque para permitir alterações. A 1ª linha do resultado vira variável (`{{coluna}}`).
- Para encadear tudo, ligue os nós com setas usando o tipo **executar** e clique em **Executar fluxo**.

## Executar fluxo

O botão **▶ Executar fluxo** percorre o diagrama no sentido das setas e, para cada nó:

1. roda os testes das conexões que chegam nele (ping, TCP, cURL leve, HTTP);
2. executa o que está configurado **dentro do nó**: a requisição da API (método/body/token), o código Python ou a query PostgreSQL.

No painel de cada nó, *No "Executar fluxo"* permite escolher **Automático**, **Sempre executar** ou **Não executar**.
A bolinha do nó mostra o pior resultado entre as conexões e a requisição do próprio nó (ex.: login com 401 → amarela).

## Condição (SE) – mostrar imagem ou texto conforme o resultado

Arraste **Condição (SE)** (seção *Lógica*) para a tela, posicione em cima do nó (ex.: um ícone de WhatsApp sobre a API de envio)
e configure a regra: *nó*, *campo* (código HTTP, status, resposta, resultado), *operador* e *valor*.

| Operador | Exemplo |
|---|---|
| igual / diferente | `200`, `200,201`, `2xx`, `4xx` |
| maior, maior ou igual, menor, menor ou igual | `400` |
| like / not like | ignora maiúsculas e acentos; `%` e `_` são curingas (`%enviad%`) |

Várias regras podem ser combinadas com **E** ou **OU**. Em *Mostrar quando a regra for* escolha
**VERDADEIRA** (ex.: `código igual 200` → ícone de sucesso) ou **FALSA** (mesma regra → ícone de falha). O elemento fica tracejado no modo de edição e
**só aparece de verdade durante o Executar fluxo, se a regra for verdadeira**.

## Nó testado e de onde parte o teste

Em cada conexão, *Nó testado* escolhe se o teste usa o IP/URL do **destino** (padrão) ou da **origem** da ligação.
Todos os testes partem do computador onde o `python app.py` está rodando — não do servidor de origem.
Na checagem leve (cURL), um nó sem URL é testado por ping (ou pela porta TCP, se houver).

## Desfazer, refazer e comentários

- `Ctrl+Z` desfaz e `Ctrl+Y` (ou `Ctrl+Shift+Z`) refaz — também pelos botões abaixo da barra de ferramentas.
- Comentário: botão de balão na barra de ferramentas (ou tecla `C`) e clique onde quer comentar. Dá para responder,
  marcar como resolvido e ocultar todos pelo botão de balão no topo. Os comentários ficam salvos no `diagram.json`.

## Login e contas

- Senhas ficam só como hash (PBKDF2) em `users.json`; sessões em `sessions.json`. Os dois ficam fora do Git.
- Menu do usuário (avatar na barra superior): *Usuários* (administrador cria/exclui contas), *Alterar senha* e *Sair*.
- Esqueceu a senha do único administrador? Pare o app, apague o `users.json` e crie a conta de novo.

## Tela inicial e quadros

Depois do login abre a **tela inicial** (no estilo do Miro): saudação, busca, *Começar algo novo* (quadro em branco ou
modelos prontos) e *Voltar aos recentes* (lista ou grade, com favoritos ★, renomear, duplicar e excluir).
Cada quadro é um diagrama separado, salvo em `boards/` (fora do Git). Na primeira execução desta versão o antigo
`diagram.json` vira o quadro **"Meu primeiro quadro"** (o arquivo original fica como backup).

Dentro do quadro: nome e menu (⋮) no canto superior esquerdo, status + comentários + **▶ Executar fluxo** + conta no
canto superior direito, ferramentas na lateral e zoom/minimapa embaixo. O botão **Ferramentas** (chave inglesa, abaixo
de Formas) abre todos os componentes: Infraestrutura, Aplicações & APIs, Dados, Linguagens, Lógica e Pessoas.

## Agendador (nó)

Em *Ferramentas → Lógica → Agendador*. Configure *a cada X minutos/horas*, *todo dia às HH:MM* ou *dias da semana*,
ative e ligue o nó com uma seta ao primeiro passo. Ao disparar ele executa **os nós ligados depois dele** (ou o quadro
inteiro). O painel mostra a próxima execução, *Executar agora* e o histórico. Roda no servidor enquanto o
`python app.py` estiver aberto, mesmo com o navegador fechado.

O agendador mostra no quadro **a mesma animação do ▶ Executar fluxo**: quem estiver com o quadro aberto vê as setas
acendendo passo a passo e o painel de execução ("Disparado pelo agendador"), que fecha sozinho 8 s depois de terminar
(clique em um passo para ele ficar aberto). Sem ninguém com o quadro aberto, ele continua rodando em segundo plano.

## Repositório de arquivos e Armazenamento (nós)

Os dois ficam em *Ferramentas → Dados* e usam o mesmo painel. Eles guardam os arquivos que um nó anterior
exportou e mostram a lista para **baixar pelo navegador**.
- **Repositório de arquivos**: o caminho é opcional (vazio = `repositorio/<nome do nó>` dentro da pasta do app).
- **Armazenamento**: o **caminho é obrigatório**. Sem caminho ele é só um desenho e não executa (os quadros antigos continuam iguais).

**Tipo e caminho**

| Tipo | Caminho | Credencial |
|---|---|---|
| Pasta local, Pasta de rede (SMB/NFS), NAS, SAN, Backup | `C:\Exportacoes\Equipe` ou `\\servidor\relatorios` | — |
| Azure Blob Storage | `https://<conta>.blob.core.windows.net/<container>/<pasta>` | Token SAS do container (ler, adicionar, criar, gravar, excluir, listar) |
| AWS S3 | `s3://<bucket>/<pasta>` | Access Key / Secret (vazio = credenciais do ambiente) + região |
| S3 compatível (Google Cloud Storage, MinIO, R2) | `s3://<bucket>/<pasta>` + endpoint, ou `gs://<bucket>/<pasta>` | Chave HMAC |

S3 precisa de `pip install boto3`. Caminho e credenciais aceitam variáveis, ex. `{{env.AZURE_SAS}}`
(assim a senha não fica salva no quadro).

**Arquivos de**: escolha de onde vem o arquivo:
- *Nó anterior (automático)*: o nó mais próximo, antes na seta, que informou um arquivo;
- um nó específico (ex.: *Python Vendas*). Se ele ainda não executou, executa antes;
- *Nenhum*: não recebe nada, só lista o que já está no caminho.

No Python, informe o arquivo em `output`:
```python
output = {"arquivo": arquivo, "total": len(valores)}   # ou "arquivos": [arq1, arq2]
```

Outras opções: copiar ou mover (na nuvem: enviar cópia ou enviar e apagar o local), nome repetido (manter os dois
com data/hora ou substituir), filtro (`*.txt; *.csv`), *Manter os últimos N* e subpastas por data. Para os próximos nós ficam
`{{arquivo}}`, `{{arquivos}}`, `{{pasta}}` e `{{total_arquivos}}`.

## Barra lateral (como no Miro)

- **No quadro:** o ☰ do cartão do topo abre a barra lateral e o ícone ▯ dela esconde de novo.
  - Ela traz Início, Favoritos, Buscar, Meus projetos, Projetos compartilhados e os Espaços com os quadros de cada um. O quadro atual fica destacado.
  - O **+** cria um quadro novo.
  - Com a barra aberta, o cartão do topo mostra só o nome do quadro.
- **Na tela inicial:** o ícone ▯ ao lado do logo esconde a barra e o ☰ traz de volta.
- O app lembra se você deixou a barra aberta ou fechada.

## Espaços e grupos (como no Miro)

Na barra lateral da tela inicial, em **Espaços → +**:
- **Espaço em branco** cria um espaço para juntar quadros;
- **Grupo** cria um grupo que junta vários espaços (clique no nome para abrir ou fechar).

Para colocar um quadro num espaço, **arraste o quadro da lista para o espaço** ou use ⋯ → *Mover para espaço*.
Um quadro criado com o espaço aberto já nasce dentro dele. Cada pessoa organiza os próprios espaços.
Excluir um espaço não apaga os quadros, e excluir um grupo não apaga os espaços.

## Licenças

- O total fica em `licencas.json`. Na primeira execução ele é criado com 10 licenças, ou com o número de usuários que já existem, se for maior.
- Cada usuário com licença usa 1. O painel **Usuários** mostra `8/10 licenças em uso`, as disponíveis e o link *Alterar total*.
- **Criar conta:** usa uma licença. Se acabarem, a conta só pode ser criada sem licença.
- **Tirar a licença** (clique em *Com licença*): a pessoa é desconectada na hora e, ao tentar entrar, vê
  *"Não há licença disponível para o seu perfil. Fale com um administrador."* Clique em *Sem licença* para devolver.
- **Excluir uma conta** libera a licença dela.
- Não dá para tirar a própria licença, nem reduzir o total abaixo do número de licenças em uso.

## Barrinha de distância (como no Miro)

Ao arrastar um elemento, quando o espaço até o vizinho fica igual a outro espaço da mesma linha ou coluna,
ele encaixa e aparecem as barrinhas azuis |——| em cada espaço igual. Isso também funciona para centralizar entre dois elementos.
Segure **Alt** para arrastar livre.

## Compartilhar e editar junto (como no Miro)

- Na tela inicial, a seção **Pastas** separa **Meus projetos** (quadros que você criou) e
  **Projetos compartilhados** (quadros que outras pessoas compartilharam com você). Administradores têm também *Todos (admin)*.
- Botão azul **Compartilhar** no quadro (ou ⋯ → *Compartilhar* na lista): escolha a pessoa (precisa ter conta — o
  administrador cria em *Usuários*) e a permissão:
  - **Pode editar** – mexe no quadro ao mesmo tempo que você, executa o fluxo e pode compartilhar;
  - **Pode visualizar** – vê o quadro e os status ao vivo, sem alterar nem executar (aparece *Somente visualização*).
  Dá para trocar a permissão ou remover o acesso a qualquer momento (a pessoa sai do quadro na hora).
- **Tempo real**: cada alteração é enviada em ~0,1 s para quem está com o quadro aberto. Aparecem os avatares de quem
  está online, o **cursor** de cada pessoa com o nome e uma etiqueta no nó que ela selecionou.
  Duas pessoas mexendo em nós diferentes não se atrapalham; no mesmo nó vale a última alteração.
- `Ctrl+Z` desfaz só as **suas** alterações (não desfaz o que outra pessoa fez).
- Quem recebe o quadro pode *Duplicar para Meus projetos* (cópia própria) ou *Sair do quadro*.
- Só o dono (ou um administrador) exclui o quadro.

> Para outras pessoas acessarem, o app precisa estar acessível na rede: troque para `host="0.0.0.0"` no final do
> `app.py` e acessem `http://<IP-do-seu-PC>:8000`.

## Webhook (nó)

Em *Ferramentas → Aplicações & APIs → Webhook*. Cada webhook tem uma URL própria (`/hook/<código>`) que outros sistemas
chamam com GET/POST/PUT/PATCH. Os dados recebidos viram variáveis (`{{cliente}}`, `{{body}}`, `{{query}}`; no código
`ctx["body"]`) e o fluxo ligado depois dele é executado. Opção de responder só depois de executar (devolve o resultado).
A URL usa o endereço do computador onde o app roda: para receber chamadas de fora, deixe o app acessível na rede
(`host="0.0.0.0"`) ou use um túnel (ngrok, Cloudflare Tunnel).

## JavaScript

O nó **JavaScript** (seção Linguagens) executa código com o Node.js instalado na máquina (https://nodejs.org).
Igual ao Python: `ctx.token`, `ctx.rows`… trazem as variáveis dos nós anteriores e `output = {...}` passa valores adiante.
Pode usar `await` (ex.: `await fetch(url)`) e `require`.

## Guias de alinhamento e tamanho

Ao arrastar um elemento aparecem **linhas tracejadas** quando as bordas ou o centro ficam alinhados com outro elemento,
e ele encaixa na posição (como no Miro). Segure `Alt` para soltar livre; o botão de guias na barra de zoom liga/desliga.
Imagens, condições, stickies e formas têm alças nos cantos para redimensionar; no painel da Condição há também
largura/altura, tamanhos P/M/G e *Original* (proporção da imagem).

## Seleção

Arraste no espaço vazio para selecionar vários elementos (ou `Shift`+clique) e mova todos juntos.
Para mover a tela: `Espaço`+arrastar ou botão direito/do meio do mouse.

## Estrutura

```
app.py           FastAPI: salva o diagrama, roda o monitor em segundo plano e envia status por WebSocket
checks.py        Testes de rede: ping (comando do SO), TCP, HTTP (httpx), checagem leve e geração de cURL
variables.py     {{variáveis}} entre nós e extração do token da resposta
runner.py        Execução do código Python/JavaScript e das queries PostgreSQL (pg8000)
auth.py          Login: usuários, senhas (hash) e sessões
scheduler.py     Agendador: cálculo da próxima execução
boards.py        Quadros (vários diagramas), migração e modelos
repository.py    Nós Repositório / Armazenamento: pasta local, Azure Blob e S3; retenção e download
spaces.py        Espaços e grupos da tela inicial (spaces.json)
static/login.*   Tela de login
static/home.*    Tela inicial (quadros)
static/account.js  Menu da conta, usuários e senha
static/
  index.html     Carrega React + React Flow via import map
  app.js         Canvas, barra lateral, painel de propriedades, linhas com status
  catalog.js     Tipos de ícone e seus campos  ← edite aqui para criar novos tipos
  styles.css
```

### Adicionar um novo tipo de ícone

Em `static/catalog.js`, adicione um item em `KINDS` (nome, ícone do [lucide](https://lucide.dev/icons), cor e campos)
e coloque-o em uma seção do `SIDEBAR`. Exemplo:

```js
sftp: {
  name: 'Servidor SFTP', icon: FolderUp, color: '#0d9488',
  fields: [IP, PORT, { key: 'user', label: 'Usuário' }],
  subtitle: (d) => d.ip || '',
},
```

## Observações

- O ping é feito pelo **servidor Python**, não pelo navegador, então ele enxerga a mesma rede da máquina onde o `app.py` roda.
- Por segurança o servidor escuta só em `127.0.0.1`. Para acessar de outra máquina, troque para `host="0.0.0.0"` no final do `app.py`
  (e coloque autenticação antes de expor na rede).
- O nó Python executa código de verdade na máquina do servidor. Mantenha o app em `127.0.0.1` (padrão).
- Se o comando `ping` não existir (ex.: container mínimo), o teste cai automaticamente para TCP nas portas 443/80.
