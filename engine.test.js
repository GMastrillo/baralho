'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  Game,
  makeDeck,
  manilhaRankOf,
  cardStrength,
  maxHandSizeFor,
  START_LIVES,
} = require('./engine');

test('baralho de truco tem 40 cartas únicas', () => {
  const deck = makeDeck();
  assert.equal(deck.length, 40);
  assert.equal(new Set(deck.map((c) => c.id)).size, 40);
  assert.ok(deck.every((c) => ![8, 9].includes(c.rank)));
});

test('manilha é o valor seguinte no ciclo, inclusive voltando do 7 para o 10 e do 12 para o 1', () => {
  assert.equal(manilhaRankOf(3), 4);
  assert.equal(manilhaRankOf(7), 10);
  assert.equal(manilhaRankOf(12), 1);
  assert.equal(manilhaRankOf(1), 2);
  assert.equal(manilhaRankOf(2), 3);
  assert.equal(manilhaRankOf(4), 5);
});

test('força das cartas: manilhas por naipe e depois 3 > 2 > 1 > 12 > 11 > 10 > 7 > 6 > 5 > 4', () => {
  const m = 4; // vira 3 -> manilha 4
  const c = (rank, suit) => ({ rank, suit });
  assert.ok(cardStrength(c(4, 'paus'), m) > cardStrength(c(4, 'copas'), m));
  assert.ok(cardStrength(c(4, 'copas'), m) > cardStrength(c(4, 'espadas'), m));
  assert.ok(cardStrength(c(4, 'espadas'), m) > cardStrength(c(4, 'ouro'), m));
  assert.ok(cardStrength(c(4, 'ouro'), m) > cardStrength(c(3, 'paus'), m));
  const order = [3, 2, 1, 12, 11, 10, 7, 6, 5, 4].filter((r) => r !== m);
  for (let i = 0; i < order.length - 1; i++) {
    assert.ok(cardStrength(c(order[i], 'ouro'), m) > cardStrength(c(order[i + 1], 'paus'), m));
  }
});

test('primeira rodada: carta escondida para o dono e visível para os outros; declaração secreta', () => {
  const g = new Game([
    { id: 'a', name: 'Ana' },
    { id: 'b', name: 'Bia' },
  ]);
  g.start();
  assert.equal(g.phase, 'declaring');
  assert.equal(g.roundNumber, 1);
  assert.equal(g.handSize, 1);
  assert.equal(g.hands.get('a').length, 1);
  assert.equal(g.hands.get('b').length, 1);
  assert.ok(g.vira && g.vira.rank);

  const sa = g.getStateFor('a');
  assert.equal(sa.hand.length, 1);
  assert.equal(sa.hand[0].hidden, true);
  assert.equal(sa.hand[0].rank, undefined);
  const bStateInA = sa.players.find((p) => p.id === 'b');
  assert.equal(bStateInA.revealedHand.length, 1);
  assert.ok(bStateInA.revealedHand[0].rank);

  // Declaração de B não aparece para A antes de todos declararem.
  g.declare('a', 1);
  const sa2 = g.getStateFor('a');
  assert.equal(sa2.players.find((p) => p.id === 'a').declaration, 1);
  assert.equal(sa2.players.find((p) => p.id === 'b').declaration, null);
  assert.equal(sa2.players.find((p) => p.id === 'b').declared, false);

  g.declare('b', 0);
  assert.equal(g.phase, 'playing');
  const sa3 = g.getStateFor('a');
  assert.equal(sa3.players.find((p) => p.id === 'b').declaration, 0);
  assert.equal(g.leaderId, 'a');
  assert.equal(g.turn, 'a');

  // A joga a carta escondida; agora ela aparece na mesa.
  const cardA = g.hands.get('a')[0];
  const cardB = g.hands.get('b')[0];
  g.playCard('a', sa3.hand[0].id);
  // A carta escondida foi revelada na mesa.
  assert.equal(g.getStateFor('a').table[0].card.rank, cardA.rank);
  assert.equal(g.turn, 'b');
  assert.throws(() => g.playCard('a', 'x'), /Espere a sua vez/);
  g.playCard('b', cardB.id);

  assert.equal(g.phase, 'roundEnd');
  const rows = g.roundResult.rows;
  const aWonTrick = cardStrength(cardA, g.manilhaRank) > cardStrength(cardB, g.manilhaRank);
  const aRow = rows.find((r) => r.playerId === 'a');
  const bRow = rows.find((r) => r.playerId === 'b');
  assert.equal(aRow.tricksWon, aWonTrick ? 1 : 0);
  assert.equal(bRow.tricksWon, aWonTrick ? 0 : 1);
  // A disse 1 e B disse 0.
  assert.equal(aRow.hit, aWonTrick);
  assert.equal(bRow.hit, aWonTrick);
  assert.equal(aRow.lives, aWonTrick ? START_LIVES : START_LIVES - 1);
  assert.equal(bRow.lives, aWonTrick ? START_LIVES : START_LIVES - 1);
});

test('rodada 2: mão com 2 cartas visíveis, jogadas em ordem e quem vence abre a próxima', () => {
  const g = new Game([
    { id: 'a', name: 'Ana' },
    { id: 'b', name: 'Bia' },
    { id: 'c', name: 'Caio' },
  ]);
  g.start();
  assert.equal(g.handSize, 1);
  // Todos declaram 0: quem vencer a jogada perde 1 vida.
  for (const id of ['a', 'b', 'c']) g.declare(id, 0);
  assert.equal(g.phase, 'playing');
  for (const id of ['a', 'b', 'c']) {
    const card = g.hands.get(id)[0];
    if (id === 'a') assert.equal(g.turn, 'a');
    g.playCard(id, card.id);
  }
  assert.equal(g.phase, 'roundEnd');
  const losers = g.roundResult.rows.filter((r) => !r.hit);
  assert.equal(losers.length, 1);
  assert.equal(losers[0].lives, START_LIVES - 1);
  assert.equal(g.roundResult.handSize, 1);

  g.nextRound();
  assert.equal(g.phase, 'declaring');
  assert.equal(g.roundNumber, 2);
  assert.equal(g.handSize, 2);
  const state = g.getStateFor('a');
  assert.equal(state.hand.length, 2);
  assert.ok(state.hand.every((c) => !c.hidden && c.rank));
  // Cartas dos outros não são reveladas a partir da rodada 2.
  assert.equal(state.players.find((p) => p.id === 'b').revealedHand, null);
  assert.equal(state.players.find((p) => p.id === 'b').cardsLeft, 2);

  // Declarações inválidas.
  assert.throws(() => g.declare('a', 3), /de 0 a 2/);
  assert.throws(() => g.declare('a', -1), /de 0 a 2/);
  g.declare('a', 2); g.declare('b', 0); g.declare('c', 1);
  assert.equal(g.phase, 'playing');

  // Jogadas: o líder abre; a vez passa na ordem dos assentos.
  const totalTricks = 2;
  for (let trick = 0; trick < totalTricks; trick++) {
    const leader = g.turn;
    const order = [];
    let cur = leader;
    for (let i = 0; i < 3; i++) {
      order.push(cur);
      cur = g._nextAlive(cur);
    }
    for (const id of order) {
      assert.equal(g.turn, id);
      g.playCard(id, g.hands.get(id)[0].id);
    }
    assert.equal(g.trickResolved, true);
  }
  assert.equal(g.phase, 'roundEnd');
  const sum = g.roundResult.rows.reduce((acc, r) => acc + r.tricksWon, 0);
  assert.equal(sum, 2);
});

test('partida termina quando um jogador chega a 0 vidas', () => {
  const g = new Game([
    { id: 'a', name: 'Ana' },
    { id: 'b', name: 'Bia' },
  ]);
  g.start();
  let guard = 0;
  while (g.phase !== 'gameover' && guard++ < 40) {
    assert.equal(g.phase, 'declaring');
    // Todos dizem 0: quem vencer pelo menos uma jogada perde 1 vida.
    for (const p of g.alivePlayers()) g.declare(p.id, 0);
    while (g.phase === 'playing') {
      const p = g.alivePlayers().find((x) => x.id === g.turn);
      g.playCard(p.id, g.hands.get(p.id)[0].id);
    }
    assert.ok(g.phase === 'roundEnd' || g.phase === 'gameover');
    if (g.phase === 'gameover') break;
    g.nextRound();
  }
  assert.equal(g.phase, 'gameover');
  assert.ok(guard < 40);
  const alive = g.alivePlayers();
  assert.ok(alive.length <= 1 || (alive.length === 0));
  if (alive.length === 1) assert.equal(g.winnerId, alive[0].id);
});

test('autoActionFor joga e declara por jogador desconectado', () => {
  const g = new Game([
    { id: 'a', name: 'Ana' },
    { id: 'b', name: 'Bia' },
  ]);
  g.start();
  assert.equal(g.autoActionFor('a'), 'declare');
  assert.equal(g.declarations.get('a'), 0);
  assert.equal(g.autoActionFor('a'), null);
  assert.equal(g.autoActionFor('b'), 'declare');
  assert.equal(g.phase, 'playing');
  // Na rodada 1 quem abre é o assento 0 (A).
  assert.equal(g.autoActionFor('b'), null);
  assert.equal(g.autoActionFor('a'), 'play');
  assert.equal(g.autoActionFor('b'), 'play');
  assert.ok(['roundEnd', 'gameover'].includes(g.phase));
});

test('limite de cartas por mão considera a vira e o número de vivos', () => {
  assert.equal(maxHandSizeFor(2), 19);
  assert.equal(maxHandSizeFor(3), 13);
  assert.equal(maxHandSizeFor(5), 7);
});
