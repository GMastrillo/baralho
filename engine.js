'use strict';

/**
 * Motor de regras do jogo de baralho (estilo truco, com vidas e declaração).
 * Sem dependências: pode rodar no servidor e em testes.
 */

const START_LIVES = 5;
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 12;
const DECK_SIZE = 40;

// Força dos naipes entre as manilhas (e desempate entre cartas de mesmo valor).
const SUITS = ['ouro', 'espadas', 'copas', 'paus'];
const SUIT_STRENGTH = { ouro: 1, espadas: 2, copas: 3, paus: 4 };

const RANKS = [1, 2, 3, 4, 5, 6, 7, 10, 11, 12];

// Sequência da vira: a manilha é o valor seguinte no ciclo.
// 4 -> 5 -> 6 -> 7 -> 10 -> 11 -> 12 -> 1 -> 2 -> 3 -> 4
const RANK_CYCLE = [4, 5, 6, 7, 10, 11, 12, 1, 2, 3];

// Força das cartas normais (sem ser manilha): 3 > 2 > 1 > 12 > 11 > 10 > 7 > 6 > 5 > 4
const RANK_POWER = { 3: 10, 2: 9, 1: 8, 12: 7, 11: 6, 10: 5, 7: 4, 6: 3, 5: 2, 4: 1 };

class GameError extends Error {}

function makeDeck() {
  const deck = [];
  for (let s = 0; s < SUITS.length; s++) {
    for (let r = 0; r < RANKS.length; r++) {
      const rank = RANKS[r];
      const suit = SUITS[s];
      deck.push({ id: `${rank}-${suit}`, rank, suit });
    }
  }
  return deck;
}

function shuffle(list, rng = Math.random) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function manilhaRankOf(viraRank) {
  const i = RANK_CYCLE.indexOf(viraRank);
  if (i === -1) throw new Error(`Valor de vira inválido: ${viraRank}`);
  return RANK_CYCLE[(i + 1) % RANK_CYCLE.length];
}

function cardStrength(card, manilhaRank) {
  if (card.rank === manilhaRank) return 1000 + SUIT_STRENGTH[card.suit];
  return RANK_POWER[card.rank] * 10 + SUIT_STRENGTH[card.suit];
}

function cardLabel(card) {
  return `${card.rank} de ${card.suit}`;
}

function maxHandSizeFor(aliveCount) {
  return Math.floor((DECK_SIZE - 1) / Math.max(1, aliveCount));
}

class Game {
  /**
   * @param {{id: string, name: string}[]} players Ordem dos assentos.
   */
  constructor(players) {
    if (!Array.isArray(players) || players.length < MIN_PLAYERS) {
      throw new GameError(`São necessários pelo menos ${MIN_PLAYERS} jogadores.`);
    }
    if (players.length > MAX_PLAYERS) {
      throw new GameError(`O máximo é ${MAX_PLAYERS} jogadores.`);
    }
    this.players = players.map((p) => ({ id: p.id, name: p.name, lives: START_LIVES }));
    this.log = [];
    this.phase = 'lobby';
    this.roundNumber = 0;
    this.handSize = 0;
    this.nextHandSize = 1;
    this.deck = [];
    this.vira = null;
    this.manilhaRank = null;
    this.hands = new Map();
    this.declarations = new Map();
    this.tricksWon = new Map();
    this.table = [];
    this.trickResolved = false;
    this.trickWinnerId = null;
    this.leaderId = null;
    this.turn = null;
    this.roundResult = null;
    this.winnerId = null;
  }

  _log(text) {
    this.log.push(text);
    if (this.log.length > 80) this.log.shift();
  }

  nameOf(id) {
    const p = this.players.find((x) => x.id === id);
    return p ? p.name : '?';
  }

  alivePlayers() {
    return this.players.filter((p) => p.lives > 0);
  }

  start() {
    if (this.phase !== 'lobby') throw new GameError('A partida já começou.');
    this.roundNumber = 1;
    this.nextHandSize = 1;
    this.winnerId = null;
    this.roundResult = null;
    this._startRound();
  }

  _startRound() {
    const alive = this.alivePlayers();
    const maxHand = maxHandSizeFor(alive.length);
    let handSize = this.nextHandSize;
    if (handSize > maxHand) handSize = 1;
    this.handSize = handSize;
    this.nextHandSize = handSize + 1;

    this.deck = shuffle(makeDeck());
    this.vira = this.deck.pop();
    this.manilhaRank = manilhaRankOf(this.vira.rank);

    this.hands = new Map();
    for (const p of alive) {
      this.hands.set(p.id, this.deck.splice(0, handSize));
    }
    this.declarations = new Map(alive.map((p) => [p.id, null]));
    this.tricksWon = new Map(alive.map((p) => [p.id, 0]));
    this.table = [];
    this.trickResolved = false;
    this.trickWinnerId = null;
    this.leaderId = null;
    this.turn = null;
    this.roundResult = null;
    this.phase = 'declaring';

    this._log(
      `Rodada ${this.roundNumber}: ${handSize} ${handSize === 1 ? 'carta' : 'cartas'} para cada um. ` +
      `Vira: ${cardLabel(this.vira)}. Manilha: ${this.manilhaRank}.`
    );
    if (this.roundNumber === 1) {
      this._log('Primeira rodada: você não vê a sua carta. Os outros jogadores veem.');
    }
  }

  declare(playerId, count) {
    if (this.phase !== 'declaring') throw new GameError('Agora não é hora de declarar.');
    if (!this.declarations.has(playerId)) throw new GameError('Você não está nesta rodada.');
    if (this.declarations.get(playerId) !== null) throw new GameError('Você já declarou.');
    const n = Number(count);
    if (!Number.isInteger(n) || n < 0 || n > this.handSize) {
      throw new GameError(`A declaração deve ser de 0 a ${this.handSize}.`);
    }
    this.declarations.set(playerId, n);
    const all = [...this.declarations.values()].every((v) => v !== null);
    if (all) this._beginPlay();
  }

  _beginPlay() {
    const alive = this.alivePlayers();
    this.phase = 'playing';
    this.leaderId = alive[(this.roundNumber - 1) % alive.length].id;
    this.turn = this.leaderId;
    for (const p of alive) {
      this._log(`${p.name} declarou ${this.declarations.get(p.id)}.`);
    }
    this._log(`${this.nameOf(this.leaderId)} começa a primeira jogada.`);
  }

  _nextAlive(playerId) {
    const alive = this.alivePlayers();
    const idx = alive.findIndex((p) => p.id === playerId);
    return alive[(idx + 1) % alive.length].id;
  }

  playCard(playerId, cardId) {
    if (this.phase !== 'playing') throw new GameError('Agora não é hora de jogar.');
    if (this.turn !== playerId) throw new GameError('Espere a sua vez.');
    const hand = this.hands.get(playerId) || [];
    const idx = hand.findIndex((c) => c.id === cardId);
    if (idx === -1) throw new GameError('Você não tem essa carta.');

    if (this.trickResolved) {
      // Nova jogada: limpa as cartas da jogada anterior.
      this.table = [];
      this.trickResolved = false;
      this.trickWinnerId = null;
    }

    const [card] = hand.splice(idx, 1);
    this.table.push({ playerId, card });
    this._log(`${this.nameOf(playerId)} jogou ${cardLabel(card)}.`);

    const alive = this.alivePlayers();
    if (this.table.length === alive.length) {
      this._resolveTrick();
    } else {
      this.turn = this._nextAlive(playerId);
    }
  }

  _resolveTrick() {
    let best = null;
    for (const play of this.table) {
      const strength = cardStrength(play.card, this.manilhaRank);
      if (!best || strength > best.strength) best = { playerId: play.playerId, strength };
    }
    this.tricksWon.set(best.playerId, (this.tricksWon.get(best.playerId) || 0) + 1);
    this.trickResolved = true;
    this.trickWinnerId = best.playerId;
    this._log(`${this.nameOf(best.playerId)} venceu a jogada.`);
    this.turn = best.playerId;

    const alive = this.alivePlayers();
    const empty = alive.every((p) => (this.hands.get(p.id) || []).length === 0);
    if (empty) this._endRound();
  }

  _endRound() {
    const alive = this.alivePlayers();
    const rows = [];
    for (const p of alive) {
      const declared = this.declarations.get(p.id);
      const won = this.tricksWon.get(p.id) || 0;
      const hit = declared === won;
      if (!hit) p.lives = Math.max(0, p.lives - 1);
      rows.push({
        playerId: p.id,
        name: p.name,
        declared,
        tricksWon: won,
        hit,
        livesLost: hit ? 0 : 1,
        lives: p.lives,
        eliminated: p.lives <= 0,
      });
    }
    this.roundResult = { roundNumber: this.roundNumber, handSize: this.handSize, rows };
    this._log(`Fim da rodada ${this.roundNumber}.`);
    for (const r of rows) {
      this._log(
        r.hit
          ? `${r.name} acertou a declaração e se salvou.`
          : `${r.name} errou (disse ${r.declared}, fez ${r.tricksWon}) e perdeu 1 vida.`
      );
    }

    const remaining = this.alivePlayers();
    this.turn = null;
    if (remaining.length <= 1) {
      this.phase = 'gameover';
      this.winnerId = remaining[0] ? remaining[0].id : null;
      this._log(
        remaining[0] ? `${remaining[0].name} venceu a partida!` : 'Todos perderam as vidas. Empate!'
      );
    } else {
      this.phase = 'roundEnd';
    }
  }

  nextRound() {
    if (this.phase !== 'roundEnd') throw new GameError('A rodada ainda não terminou.');
    this.roundNumber += 1;
    this._startRound();
  }

  /**
   * Faz uma ação automática para um jogador desconectado.
   * Retorna 'declare', 'play' ou null.
   */
  autoActionFor(playerId) {
    if (this.phase === 'declaring' && this.declarations.has(playerId) && this.declarations.get(playerId) === null) {
      this.declare(playerId, 0);
      return 'declare';
    }
    if (this.phase === 'playing' && this.turn === playerId) {
      const hand = this.hands.get(playerId) || [];
      if (hand.length) {
        let weakest = hand[0];
        for (const c of hand) {
          if (cardStrength(c, this.manilhaRank) < cardStrength(weakest, this.manilhaRank)) weakest = c;
        }
        this.playCard(playerId, weakest.id);
        return 'play';
      }
    }
    return null;
  }

  /**
   * Estado visível para um jogador. Nunca inclui cartas que ele não pode ver.
   */
  getStateFor(playerId, extra = {}) {
    const firstRound = this.roundNumber === 1;
    const revealOthers = firstRound && this.phase !== 'lobby';
    const revealDeclarations = this.phase !== 'declaring';
    const inRound = (id) => this.declarations.has(id);

    const players = this.players.map((p) => {
      const isAliveThisRound = inRound(p.id);
      const decl = isAliveThisRound ? this.declarations.get(p.id) : null;
      const hand = this.hands.get(p.id) || [];
      const showDecl = decl !== null && (revealDeclarations || p.id === playerId);
      return {
        id: p.id,
        name: p.name,
        lives: p.lives,
        alive: p.lives > 0,
        isTurn: this.turn === p.id,
        declared: decl !== null,
        declaration: showDecl ? decl : null,
        tricksWon: isAliveThisRound ? this.tricksWon.get(p.id) || 0 : null,
        cardsLeft: hand.length,
        revealedHand:
          p.id !== playerId && revealOthers && this.phase !== 'roundEnd' && this.phase !== 'gameover'
            ? hand.map((c) => ({ id: c.id, rank: c.rank, suit: c.suit }))
            : null,
      };
    });

    let hand = [];
    if (this.hands.has(playerId)) {
      const raw = this.hands.get(playerId) || [];
      if (firstRound && (this.phase === 'declaring' || this.phase === 'playing')) {
        hand = raw.map((c) => ({ id: c.id, hidden: true }));
      } else {
        hand = raw.map((c) => ({ id: c.id, rank: c.rank, suit: c.suit }));
      }
    }

    const alive = this.alivePlayers();
    return {
      phase: this.phase,
      roundNumber: this.roundNumber,
      handSize: this.handSize,
      maxHandSize: maxHandSizeFor(alive.length),
      vira: this.vira ? { id: this.vira.id, rank: this.vira.rank, suit: this.vira.suit } : null,
      manilhaRank: this.manilhaRank,
      players,
      hand,
      table: this.table.map((t) => ({
        playerId: t.playerId,
        card: { id: t.card.id, rank: t.card.rank, suit: t.card.suit },
      })),
      trickResolved: this.trickResolved,
      trickWinnerId: this.trickWinnerId,
      turn: this.turn,
      leaderId: this.leaderId,
      roundResult: this.roundResult,
      winnerId: this.winnerId,
      log: this.log.slice(-40),
      ...extra,
    };
  }
}

module.exports = {
  Game,
  GameError,
  makeDeck,
  shuffle,
  manilhaRankOf,
  cardStrength,
  cardLabel,
  maxHandSizeFor,
  START_LIVES,
  MIN_PLAYERS,
  MAX_PLAYERS,
  DECK_SIZE,
  SUITS,
  SUIT_STRENGTH,
  RANKS,
  RANK_CYCLE,
  RANK_POWER,
};
