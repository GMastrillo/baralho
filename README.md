# Baralho · Truco de vidas online

Jogo de cartas online para 2 ou mais amigos, feito com Node.js, WebSocket (`ws`) e HTML/CSS/JS puro.

## Regras

- Baralho de truco (40 cartas). Cada jogador começa com **5 vidas**.
- A **vira** define a manilha (o valor seguinte: vira 3 → vale 4, em ciclo 4→5→6→7→10→11→12→1→2→3→4). Entre as manilhas: paus > copas > espadas > ouro. As outras cartas: 3 > 2 > 1 > 12 > 11 > 10 > 7 > 6 > 5 > 4.
- **Rodada 1:** cada um recebe 1 carta que não pode ver; os adversários veem. Da rodada 2 em diante, todos veem as próprias cartas.
- **Declaração:** depois da vira, todos dizem ao mesmo tempo quantas jogadas acham que vão vencer.
- **Jogadas:** a carta mais alta vence a jogada e abre a próxima. A mão cresce 1, 2, 3… cartas por rodada.
- **Vidas:** quem acerta a declaração se salva; quem erra perde 1 vida. Quem chega a 0 sai, e o último que ficar ganha.

## Rodar localmente

```bash
npm install
npm start
# abra http://127.0.0.1:3000
```

Testes das regras: `npm test`.

## Publicar

### Render

O repositório tem o arquivo `render.yaml` (Blueprint). Na Render, use **New → Blueprint**, aponte para este repositório e confirme. A Render cria o serviço web com:

- Build: `npm ci`
- Start: `npm start`
- Variáveis: `HOST=0.0.0.0` e `NODE_ENV=production`
- Health check: `/health`

Link direto do Blueprint: `https://render.com/deploy?repo=https://github.com/GMastrillo/baralho`

No plano gratuito, o serviço dorme depois de um tempo sem visitas; a primeira conexão depois disso demora alguns segundos.

### Railway

1. Crie um projeto a partir deste repositório GitHub.
2. Em **Variables**, adicione `HOST=0.0.0.0` (e `NODE_ENV=production`).
3. O Railway usa o `railway.json`: start `npm start`, health check `/health`.

### Outros servidores

Funciona em qualquer serviço que rode Node.js 20+ com WebSocket e defina `PORT`. Use `HOST=0.0.0.0` para aceitar conexões externas.

## Observação

As salas e partidas ficam na memória do servidor. Quando o serviço reinicia ou dorme, as partidas em andamento terminam.
