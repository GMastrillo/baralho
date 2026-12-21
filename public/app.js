'use strict';

(() => {
  const $app = document.getElementById('app');
  const $toast = document.getElementById('toast');

  const SUIT_ICON = { paus: '♣', copas: '♥', espadas: '♠', ouro: '♦' };
  const SUIT_LABEL = { paus: 'paus', copas: 'copas', espadas: 'espadas', ouro: 'ouro' };
  const REDUCED = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  // ------------------------------------------------------------ Estado local

  /** @type {WebSocket|null} */
  let ws = null;
  let outbox = [];
  /** @type {object|null} Estado enviado pelo servidor. */
  let view = null;
  /** @type {{code: string, playerId: string, token: string, name: string}|null} */
  let session = null;
  let busy = false;
  let actionLockUntil = 0;
  let toastTimer = null;
  const home = { code: '', name: '' };

  // ------------------------------------------------------------ Utilidades

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toast(message) {
    if (!$toast) return;
    $toast.textContent = message;
    $toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => $toast.classList.remove('show'), 3200);
  }

  function initial(name) {
    const trimmed = String(name || '?').trim();
    return trimmed ? trimmed[0].toUpperCase() : '?';
  }

  function hueFor(name) {
    let h = 0;
    const s = String(name || '?');
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
    return h;
  }

  function playerName(v, id) {
    const p = v.players.find((x) => x.id === id);
    return p ? p.name : '?';
  }

  function updateUrl(code) {
    try {
      const url = new URL(location.href);
      if (code) url.searchParams.set('sala', code);
      else url.searchParams.delete('sala');
      history.replaceState(null, '', url);
    } catch { /* ignora */ }
  }

  async function copyText(text, okMessage) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      toast(okMessage || 'Copiado!');
    } catch {
      toast('Não foi possível copiar. Copie manualmente.');
    }
  }

  // ------------------------------------------------------------ WebSocket

  function wsUrl() {
    return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
  }

  function connectWs() {
    if (ws && ws.readyState <= 1) return;
    const sock = new WebSocket(wsUrl());
    ws = sock;
    sock.onopen = () => {
      if (ws !== sock) return;
      const queue = outbox.splice(0);
      for (const msg of queue) sock.send(JSON.stringify(msg));
    };
    sock.onmessage = (event) => {
      if (ws !== sock) return;
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      handleMessage(msg);
    };
    sock.onclose = () => {
      if (ws !== sock) return;
      ws = null;
      if (session) {
        setTimeout(() => {
          if (session) send({ type: 'join', code: session.code, name: session.name, token: session.token });
        }, 1500);
      }
    };
    sock.onerror = () => { /* o fechamento cuida da reconexão */ };
  }

  function send(msg) {
    if (!ws || ws.readyState > 1) connectWs();
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
    else outbox.push(msg);
  }

  function handleMessage(msg) {
    switch (msg.type) {
      case 'joined': {
        busy = false;
        actionLockUntil = 0;
        view = msg.state;
        const me = view.players.find((p) => p.id === msg.playerId);
        const name = me ? me.name : home.name.trim().slice(0, 16);
        session = { code: msg.code, playerId: msg.playerId, token: msg.token, name };
        try { localStorage.setItem('baralho:token:' + msg.code, msg.token); } catch { /* ignora */ }
        home.name = name;
        updateUrl(msg.code);
        render(null);
        break;
      }
      case 'state': {
        const prev = view;
        view = msg.state;
        render(prev);
        break;
      }
      case 'left': {
        busy = false;
        actionLockUntil = 0;
        session = null;
        view = null;
        home.code = '';
        updateUrl(null);
        renderHome();
        break;
      }
      case 'error': {
        busy = false;
        actionLockUntil = 0;
        toast(msg.message || 'Algo deu errado.');
        if (!view && session) {
          // Reconexão falhou (sala apagada, por exemplo).
          try { localStorage.removeItem('baralho:token:' + session.code); } catch { /* ignora */ }
          session = null;
          if (!home.code) renderHome();
        }
        break;
      }
      default:
        break;
    }
  }

  // ------------------------------------------------------------ Componentes

  function rulesHtml(open) {
    return `
      <details class="rules"${open ? ' open' : ''}>
        <summary>Como jogar</summary>
        <ul>
          <li><b>Baralho de truco:</b> 40 cartas. Cada jogador começa com <b>5 vidas</b>.</li>
          <li><b>Vira e manilha:</b> a manilha é o valor seguinte da vira (vira 3 → vale o 4). Entre as manilhas: paus &gt; copas &gt; espadas &gt; ouro. As outras cartas seguem 3 &gt; 2 &gt; 1 &gt; 12 &gt; 11 &gt; 10 &gt; 7 &gt; 6 &gt; 5 &gt; 4. As manilhas aparecem com uma <b>coroa dourada</b> na carta.</li>
          <li><b>Primeira rodada:</b> você recebe 1 carta, mas não pode ver a sua. Os adversários veem. Da segunda rodada em diante, todos veem as próprias cartas.</li>
          <li><b>Declaração:</b> depois da vira, todos dizem ao mesmo tempo quantas jogadas acham que vão vencer.</li>
          <li><b>Jogadas:</b> uma carta por vez. A carta mais alta vence a jogada e abre a próxima. A mão cresce a cada rodada (1, 2, 3… cartas) até o baralho não comportar.</li>
          <li><b>Vidas:</b> quem acerta a declaração se salva. Quem erra perde 1 vida. Quem chega a 0 vidas sai, e o último que ficar ganha a partida.</li>
        </ul>
      </details>`;
  }

  function heartsHtml(lives, prevLives) {
    const n = Math.max(0, Math.min(5, Number(lives) || 0));
    const p = prevLives == null ? null : Math.max(0, Math.min(5, Number(prevLives) || 0));
    let out = `<span class="hearts" aria-label="${n} de 5 vidas" title="${n} de 5 vidas">`;
    for (let i = 0; i < 5; i++) {
      const on = i < n;
      const justLost = !on && p != null && i < p;
      out += `<span class="heart ${on ? 'on' : 'off'}${justLost ? ' just-lost' : ''}" aria-hidden="true">${on ? '♥' : '♡'}</span>`;
    }
    return out + '</span>';
  }

  function cardHtml(card, extraClass = '', attrs = '', manilhaRank = null) {
    if (!card || card.hidden) {
      const isUnknown = extraClass.includes('unknown');
      return `<div class="card back ${extraClass}"${attrs ? ' ' + attrs : ''}><span class="back-mark" aria-hidden="true">${isUnknown ? '?' : '✦'}</span></div>`;
    }
    const icon = SUIT_ICON[card.suit] || '?';
    const label = `${card.rank} de ${SUIT_LABEL[card.suit] || card.suit}`;
    const isManilha = manilhaRank != null && Number(card.rank) === Number(manilhaRank);
    const cls = `card suit-${esc(card.suit)}${isManilha ? ' is-manilha' : ''}${extraClass ? ' ' + extraClass : ''}`;
    return `<div class="${cls}" role="img" aria-label="${label}${isManilha ? ' (manilha)' : ''}"${attrs ? ' ' + attrs : ''}>
      ${isManilha ? '<span class="crown" aria-hidden="true">♛</span>' : ''}
      <span class="corner tl"><b>${card.rank}</b><i>${icon}</i></span>
      <span class="card-center" aria-hidden="true"><b>${card.rank}</b><i class="suit-big">${icon}</i></span>
      <span class="corner br"><b>${card.rank}</b><i>${icon}</i></span>
    </div>`;
  }

  // ------------------------------------------------------------ Tela inicial

  function renderHome() {
    $app.innerHTML = `
      <main class="screen screen-home">
        <header class="hero">
          <div class="hero-fan" aria-hidden="true">
            ${cardHtml({ rank: 1, suit: 'copas' }, 'hero-card hc1')}
            ${cardHtml({ rank: 3, suit: 'paus' }, 'hero-card hc2')}
            ${cardHtml({ rank: 12, suit: 'ouro' }, 'hero-card hc3')}
          </div>
          <div class="logo-suits" aria-hidden="true">
            <span class="s-paus">♣</span><span class="s-copas">♥</span><span class="s-espadas">♠</span><span class="s-ouro">♦</span>
          </div>
          <h1>Baralho</h1>
          <p class="tagline">Truco de vidas para 2 ou mais amigos, online.</p>
        </header>
        <section class="panel home-panel">
          <form data-form="enter" autocomplete="off" novalidate>
            <label class="field">
              <span>Seu nome</span>
              <input id="input-name" name="name" maxlength="16" placeholder="Ex.: Ana" value="${esc(home.name)}" autocomplete="nickname" enterkeyhint="next">
            </label>
            <button type="submit" class="btn primary big" data-submit="create">Criar sala</button>
            <div class="divider"><span>ou entre com um código</span></div>
            <div class="join-row">
              <label class="field code-field">
                <span>Código da sala</span>
                <input id="input-code" name="code" maxlength="4" placeholder="ABCD" autocapitalize="characters" autocomplete="off" spellcheck="false" enterkeyhint="go" value="${esc(home.code)}">
              </label>
              <button type="submit" class="btn gold" data-submit="join">Entrar</button>
            </div>
          </form>
        </section>
        <section class="panel rules-panel">
          ${rulesHtml(true)}
        </section>
      </main>`;
  }

  // ------------------------------------------------------------ Lobby

  function renderLobby() {
    const v = view;
    const connected = v.players.filter((p) => p.connected).length;
    const inviteLink = `${location.origin}${location.pathname}?sala=${v.code}`;
    const players = v.players.map((p, i) => `
      <li class="lobby-player${p.connected ? '' : ' off'}" style="--i:${i}">
        <span class="avatar" style="--hue:${hueFor(p.name)}" aria-hidden="true">${esc(initial(p.name))}</span>
        <span class="lp-name">${esc(p.name)}</span>
        <span class="lp-tags">
          ${p.id === v.yourId ? '<span class="tag you">você</span>' : ''}
          ${p.isHost ? '<span class="tag gold">anfitrião</span>' : ''}
          ${p.connected ? '' : '<span class="tag warn">offline</span>'}
        </span>
      </li>`).join('');

    let action;
    if (v.isHost) {
      action = `
        <button class="btn primary big" data-action="start"${connected < 2 ? ' disabled' : ''}>Iniciar partida${connected < 2 ? ' (falta 1 jogador)' : ''}</button>
        ${connected < 2 ? '<p class="hint center">Compartilhe o link para alguém entrar.</p>' : ''}`;
    } else {
      action = '<div class="lobby-wait">Aguardando o anfitrião iniciar a partida…</div>';
    }

    $app.innerHTML = `
      <main class="screen screen-lobby">
        <header class="lobby-head">
          <p class="eyebrow">Sala de espera</p>
          <h1>Baralho</h1>
        </header>
        <section class="panel">
          <div class="code-card">
            <span class="eyebrow">Código da sala</span>
            <div class="code-display">${esc(v.code)}</div>
            <div class="code-actions">
              <button class="btn gold tiny" data-action="copy-link" data-link="${esc(inviteLink)}">Copiar link de convite</button>
              <button class="btn ghost tiny" data-action="copy-code">Copiar código</button>
            </div>
          </div>
          <div class="lobby-list-title"><span>Jogadores</span><span>${connected} na sala</span></div>
          <ul class="lobby-players">${players}</ul>
          <div class="lobby-actions">
            ${action}
            <button class="btn ghost" data-action="leave">Sair da sala</button>
          </div>
        </section>
        <section class="panel rules-panel">
          ${rulesHtml(false)}
        </section>
      </main>`;
  }

  // ------------------------------------------------------------ Jogo

  function viraHtml(v) {
    if (!v.vira) return '';
    return `
      <div class="vira-left">
        <span class="vira-lbl">Vira</span>
        <div class="vira-card">${cardHtml(v.vira, 'sm', 'data-fkey="vira"', v.manilhaRank)}</div>
      </div>
      <div class="vira-info">
        <span class="chip gold manilha-chip"><span class="mc-star" aria-hidden="true">★</span> Manilha <b>${v.manilhaRank}</b></span>
        <span class="vira-order" title="Força entre as manilhas"><i>♣</i> &gt; <i class="red">♥</i> &gt; <i>♠</i> &gt; <i class="gold">♦</i></span>
      </div>
      <div class="deck-pile" data-fkey="deck" aria-hidden="true">
        <span class="card back mini"></span><span class="card back mini"></span><span class="card back mini"></span>
      </div>`;
  }

  function playerChipHtml(p, v, prev) {
    const prevP = prev && prev.players ? prev.players.find((x) => x.id === p.id) : null;
    const prevLives = prevP ? prevP.lives : null;

    let decl = '';
    if (!p.alive && v.phase !== 'gameover' && v.phase !== 'roundEnd') {
      decl = '<span class="chip bad">eliminado</span>';
    } else if (v.phase === 'declaring') {
      if (p.declaration !== null) decl = `<span class="chip good">disse ${p.declaration}</span>`;
      else if (p.declared) decl = '<span class="chip">já disse</span>';
      else decl = '<span class="chip muted">pensando…</span>';
    } else if (v.phase === 'playing') {
      decl = `<span class="chip">disse ${p.declaration} · fez ${p.tricksWon}</span>`;
    } else if (v.roundResult) {
      const row = v.roundResult.rows.find((r) => r.playerId === p.id);
      if (row) decl = `<span class="chip ${row.hit ? 'good' : 'bad'}">disse ${row.declared} · fez ${row.tricksWon}</span>`;
      else if (!p.alive) decl = '<span class="chip bad">eliminado</span>';
    }
    if (p.declaration === null && v.phase === 'playing' && !p.alive) {
      decl = '<span class="chip bad">eliminado</span>';
    }

    let cards = '';
    if (p.revealedHand && p.revealedHand.length) {
      cards = p.revealedHand.map((c, i) => cardHtml(c, 'mini pc-card', `data-fkey="c:${esc(c.id)}" data-i="${i}" style="--i:${i}"`, v.manilhaRank)).join('');
    } else if (p.cardsLeft > 0 && p.alive && (v.phase === 'declaring' || v.phase === 'playing')) {
      cards = Array.from({ length: p.cardsLeft }, (_, i) => cardHtml({ hidden: true }, 'mini pc-card', `data-fkey="back:${v.roundNumber}:${esc(p.id)}:${i}" data-i="${i}" style="--i:${i}"`)).join('');
    }

    const classes = ['player-chip'];
    if (p.isTurn && (v.phase === 'playing' || v.phase === 'declaring')) classes.push('is-turn');
    if (!p.alive) classes.push('is-out');
    if (!p.connected) classes.push('is-off');

    return `
      <article class="${classes.join(' ')}" data-fkey="p:${esc(p.id)}" style="--hue:${hueFor(p.name)}">
        <div class="pc-top">
          <span class="pc-avatar" aria-hidden="true">${esc(initial(p.name))}</span>
          <div class="pc-meta">
            <span class="pc-name" title="${esc(p.name)}">${esc(p.name)}</span>
            ${p.isHost ? '<span class="tag gold">anfitrião</span>' : ''}
          </div>
          ${cards ? `<div class="pc-cards">${cards}</div>` : ''}
        </div>
        <div class="pc-tags">
          ${heartsHtml(p.lives, prevLives)}
          ${decl}
          ${p.connected ? '' : '<span class="chip warn">offline</span>'}
        </div>
      </article>`;
  }

  function bannerInfo(v) {
    const me = v.players.find((p) => p.id === v.yourId);
    if (v.phase === 'declaring') {
      if (me && me.alive && !me.declared) return { you: true, text: 'Sua vez de declarar' };
      const waiting = v.players.filter((p) => p.alive && !p.declared);
      if (me && me.alive && me.declared) {
        return { you: false, text: waiting.length ? `Aguardando: ${waiting.map((p) => p.name).join(', ')}` : 'Todos declararam…' };
      }
      if (waiting.length) return { you: false, text: `Aguardando: ${waiting.map((p) => p.name).join(', ')}` };
      return { you: false, text: 'Todos declararam…' };
    }
    if (v.phase === 'playing') {
      const prefix = v.trickResolved ? `${playerName(v, v.trickWinnerId)} venceu a jogada. ` : '';
      if (v.turn === v.yourId) return { you: true, text: `${prefix}Sua vez de jogar` };
      return { you: false, text: `${prefix}Vez de ${playerName(v, v.turn)}` };
    }
    return { you: false, text: '' };
  }

  function playAreaHtml(v) {
    const info = bannerInfo(v);
    let trick;
    if (v.table.length) {
      trick = v.table.map((t) => {
        const won = v.trickResolved && v.trickWinnerId === t.playerId;
        const mine = t.playerId === v.yourId;
        const owner = mine ? 'Você' : playerName(v, t.playerId);
        return `<div class="play${won ? ' winner' : ''}${mine ? ' mine' : ''}" data-pid="${esc(t.playerId)}">
          <div class="play-card-wrap">
            ${cardHtml(t.card, 'md', `data-fkey="c:${esc(t.card.id)}"`, v.manilhaRank)}
            ${won ? '<span class="win-badge" aria-hidden="true">★</span>' : ''}
          </div>
          <span class="play-owner">${esc(owner)}${won ? ' ✓' : ''}</span>
        </div>`;
      }).join('');
    } else {
      trick = `<div class="trick-empty">${v.phase === 'declaring' ? 'Faça sua declaração para começar a rodada.' : 'A mesa está pronta para a primeira jogada.'}</div>`;
    }

    let actions = '';
    const me = v.players.find((p) => p.id === v.yourId);
    if (v.phase === 'declaring') {
      if (me && me.alive && !me.declared) {
        let buttons = '';
        for (let i = 0; i <= v.handSize; i++) {
          const sub = i === 0 ? 'nenhuma' : i === 1 ? 'uma' : `${i} jogadas`;
          buttons += `<button class="decl-btn" data-action="declare" data-count="${i}"><b>${i}</b><span>${sub}</span></button>`;
        }
        actions = `<div class="declare-box">
          <p class="declare-q">Quantas jogadas você acha que vai fazer?</p>
          <div class="decl-row">${buttons}</div>
          <p class="hint center">${v.roundNumber === 1 ? 'Você não vê a sua carta. Escolha pensando nas cartas dos outros.' : 'Você se salva se fizer exatamente esse número.'}</p>
        </div>`;
      } else if (me && me.declared) {
        actions = `<p class="hint center">Você declarou <b>${me.declaration}</b>. Aguardando os outros jogadores…</p>`;
      } else if (me && !me.alive) {
        actions = '<p class="hint center">Você foi eliminado. Está assistindo à partida.</p>';
      }
    } else if (v.phase === 'playing') {
      if (v.turn === v.yourId) {
        actions = `<p class="hint center">${v.trickResolved && v.table.length ? 'Você venceu a jogada. Escolha uma carta para abrir a próxima.' : 'Clique em uma carta da sua mão para jogar.'}</p>`;
      } else if (me && !me.alive) {
        actions = '<p class="hint center">Você foi eliminado. Está assistindo à partida.</p>';
      }
    }

    // Na declaração a mesa ainda está vazia: não reserva espaço à toa.
    const trickHtml = v.phase === 'declaring' && !v.table.length ? '' : `<div class="trick-zone">${trick}</div>`;

    return `
      ${trickHtml}
      <div class="banner${info.you ? ' is-you' : ''}" role="status">${esc(info.text)}</div>
      ${actions}`;
  }

  function myAreaHtml(v, prev) {
    const me = v.players.find((p) => p.id === v.yourId) || { name: 'Você', lives: 0, alive: false, declaration: null, declared: false };
    const prevMe = prev && prev.players ? prev.players.find((p) => p.id === v.yourId) : null;
    const myTurn = v.phase === 'playing' && v.turn === v.yourId && me.alive;
    const canPlay = myTurn;

    let status = '';
    if (v.phase === 'declaring') {
      if (me.alive && me.declaration !== null) status = `<span class="chip good">disse ${me.declaration}</span>`;
      else if (me.alive) status = '<span class="chip muted">falta declarar</span>';
    } else if (v.phase === 'playing') {
      status = `<span class="chip">disse ${me.declaration} · fez ${me.tricksWon}</span>`;
    }
    if (!me.alive) status += '<span class="chip bad">eliminado</span>';

    let handHtml;
    if (!me.alive) {
      handHtml = '<p class="hint center">Você perdeu todas as vidas e está fora desta rodada.</p>';
    } else if (!v.hand.length) {
      handHtml = '<p class="hint center">Suas cartas desta rodada acabaram.</p>';
    } else {
      const n = v.hand.length;
      const tier = n > 11 ? ' ultra' : n > 6 ? ' dense' : '';
      const mid = (n - 1) / 2;
      const spread = n <= 5 ? 7 : n <= 8 ? 5 : n <= 12 ? 4 : 3;
      const cards = v.hand.map((c, i) => {
        const k = mid === 0 ? 0 : (i - mid) / mid;
        const tilt = Math.round(k * spread * 10) / 10;
        const dy = Math.round(k * k * (n <= 8 ? 8 : 5));
        const attrs = canPlay ? `data-action="play" data-card="${esc(c.id)}" role="button" tabindex="0"` : '';
        const extra = 'hand-card' + (canPlay ? ' playable' : '') + (c.hidden ? ' unknown' : '');
        return cardHtml(c, extra, `data-fkey="c:${esc(c.id)}" data-i="${i}" style="--tilt:${tilt}deg; --dy:${dy}px; --i:${i}; z-index:${i + 1}"${attrs ? ' ' + attrs : ''}`, v.manilhaRank);
      }).join('');
      handHtml = `<div class="hand${tier}" aria-label="Suas cartas">${cards}</div>`;
      if (v.phase === 'declaring' && v.roundNumber === 1) {
        handHtml += '<p class="hint center">Sua carta está escondida de você. Os outros jogadores conseguem vê-la.</p>';
      }
    }

    return `
      <section class="my-area${myTurn ? ' my-turn' : ''}">
        <div class="me-head">
          <div class="me-id">
            <span class="me-name">Você</span>
            ${heartsHtml(me.lives, prevMe ? prevMe.lives : null)}
          </div>
          <div class="me-status">${status}</div>
        </div>
        ${handHtml}
      </section>`;
  }

  function roundResultHtml(v) {
    const rr = v.roundResult;
    if (!rr) return '';
    const rows = rr.rows.map((r, i) => `
      <div class="rt-row ${r.hit ? 'hit' : 'miss'}" style="--i:${i}">
        <span class="rt-name">${esc(r.name)}${r.eliminated ? ' <span class="chip bad">eliminado</span>' : ''}</span>
        <span>${r.declared}</span>
        <span>${r.tricksWon}</span>
        <span class="rt-res">${r.hit ? 'Acertou ✓' : '−1 vida'}</span>
      </div>`).join('');
    return `
      <div class="result-panel">
        <div>
          <p class="eyebrow">Fim da rodada</p>
          <h2>Rodada ${rr.roundNumber} · ${rr.handSize} ${rr.handSize === 1 ? 'carta' : 'cartas'}</h2>
        </div>
        <div class="result-table" role="table">
          <div class="rt-head"><span>Jogador</span><span>Disse</span><span>Fez</span><span>Resultado</span></div>
          ${rows}
        </div>
        <p class="hint center">A próxima rodada tem mais cartas e começa em instantes…</p>
        <button class="btn primary big" data-action="next">Próxima rodada</button>
      </div>`;
  }

  function gameOverHtml(v) {
    const winner = v.winnerId ? v.players.find((p) => p.id === v.winnerId) : null;
    const standings = v.players
      .slice()
      .sort((a, b) => (b.lives - a.lives) || ((b.id === v.winnerId ? 1 : 0) - (a.id === v.winnerId ? 1 : 0)))
      .map((p, i) => `
        <li class="${p.id === v.winnerId ? 'champ' : ''}${p.lives <= 0 ? ' out' : ''}" style="--i:${i}">
          <span class="st-name">${esc(p.name)}${p.id === v.winnerId ? ' <span class="tag gold">campeão</span>' : ''}</span>
          ${heartsHtml(p.lives)}
        </li>`).join('');
    const confetti = Array.from({ length: 26 }, (_, i) => {
      const x = (i * 37 + 11) % 100;
      const d = ((i % 7) * 0.24).toFixed(2);
      const dur = (2.2 + (i % 5) * 0.4).toFixed(2);
      const r = (i * 53) % 360;
      const hue = (i * 47) % 360;
      const w = 6 + (i % 3) * 3;
      const h = 9 + (i % 4) * 3;
      return `<i style="--x:${x}%; --d:${d}s; --dur:${dur}s; --r:${r}deg; --hue:${hue}; --w:${w}px; --h:${h}px"></i>`;
    }).join('');
    return `
      <div class="result-panel gameover">
        <div class="confetti" aria-hidden="true">${confetti}</div>
        <div class="emblem" aria-hidden="true">♠</div>
        <div>
          <p class="eyebrow">Fim da partida</p>
          <h2>${winner ? `${esc(winner.name)} venceu!` : 'Empate!'}</h2>
        </div>
        <p class="hint center">${winner ? 'Foi o último jogador com vidas.' : 'Todos perderam as vidas na mesma rodada.'}</p>
        <ul class="standings">${standings}</ul>
        <button class="btn primary big" data-action="rematch">Voltar ao lobby</button>
      </div>`;
  }

  function renderGame(prev) {
    const v = view;
    const prevRects = captureRects();
    const others = v.players.filter((p) => p.id !== v.yourId);
    const finished = v.phase === 'gameover';
    const roundOver = v.phase === 'roundEnd' || finished;
    const myTurn = v.phase === 'playing' && v.turn === v.yourId;
    const me = v.players.find((p) => p.id === v.yourId);
    const iAmPlaying = v.phase === 'playing' && me && me.alive;

    let center;
    if (finished) center = gameOverHtml(v);
    else if (v.phase === 'roundEnd') center = roundResultHtml(v);
    else center = playAreaHtml(v);

    const logItems = (v.log || []).slice().reverse().map((line) => `<li>${esc(line)}</li>`).join('');

    $app.innerHTML = `
      <main class="screen screen-game">
        <header class="topbar">
          <span class="room-pill" title="Código da sala">Sala <b>${esc(v.code)}</b></span>
          <span class="round-pill">Rodada <b>${v.roundNumber}</b> · <b>${v.handSize}</b> ${v.handSize === 1 ? 'carta' : 'cartas'}</span>
          <button class="btn tiny ghost" data-action="leave">Sair</button>
        </header>
        <section class="opponents" aria-label="Adversários">
          ${others.map((p) => playerChipHtml(p, v, prev)).join('')}
        </section>
        <section class="table-area${myTurn || iAmPlaying ? ' my-turn' : ''}">
          <div class="vira-bar">${viraHtml(v)}</div>
          ${center}
        </section>
        ${roundOver ? '' : myAreaHtml(v, prev)}
        <details class="log">
          <summary>Histórico</summary>
          <ol>${logItems}</ol>
        </details>
      </main>`;

    if (!REDUCED) runGameAnimations(prev, prevRects);
  }

  function render(prev) {
    if (!view) {
      renderHome();
      return;
    }
    if (view.phase === 'lobby') renderLobby();
    else renderGame(prev);
  }

  // ------------------------------------------------------------ Animações

  function captureRects() {
    const map = new Map();
    $app.querySelectorAll('[data-fkey]').forEach((el) => {
      map.set(el.dataset.fkey, el.getBoundingClientRect());
    });
    return map;
  }

  function runGameAnimations(prev, prevRects) {
    const v = view;
    const sameGame = !!(prev && prev.phase && prev.phase !== 'lobby');
    const deckEl = $app.querySelector('[data-fkey="deck"]');
    const deckRect = deckEl ? deckEl.getBoundingClientRect() : null;
    const flyEase = 'cubic-bezier(0.2, 0.85, 0.25, 1)';

    // Cartas: voam da posição antiga (FLIP) ou entram do monte / da cadeira do dono.
    const cardEls = Array.from($app.querySelectorAll('[data-fkey]')).filter((el) => {
      const k = el.dataset.fkey || '';
      return k.startsWith('c:') || k.startsWith('back:');
    });
    for (const el of cardEls) {
      const key = el.dataset.fkey;
      const now = el.getBoundingClientRect();
      const before = prevRects.get(key);
      if (before) {
        const moved = Math.abs(before.left - now.left) > 2 || Math.abs(before.top - now.top) > 2 || Math.abs(before.width - now.width) > 2;
        if (!moved) continue;
        const dx = (before.left + before.width / 2) - (now.left + now.width / 2);
        const dy = (before.top + before.height / 2) - (now.top + now.height / 2);
        const s = before.width / now.width;
        el.animate(
          [{ translate: `${dx}px ${dy}px`, scale: String(s) }, { translate: '0 0', scale: '1' }],
          { duration: 460, easing: flyEase }
        );
        continue;
      }

      // Carta nova.
      let source = deckRect;
      let delay = 0;
      const play = el.closest('.play');
      if (play) {
        const chip = $app.querySelector(`[data-fkey="p:${play.dataset.pid}"]`);
        if (chip) source = chip.getBoundingClientRect();
        delay = 40;
      } else {
        delay = (Number(el.dataset.i) || 0) * 55;
      }
      if (!source) continue;
      const dx = (source.left + source.width / 2) - (now.left + now.width / 2);
      const dy = (source.top + source.height / 2) - (now.top + now.height / 2);
      const s = Math.max(0.25, Math.min(1, source.width / now.width));
      el.animate(
        [
          { translate: `${dx}px ${dy}px`, scale: String(s), rotate: '-18deg', opacity: 0 },
          { translate: '0 0', scale: '1', rotate: '0deg', opacity: 1 }
        ],
        { duration: 480, delay, easing: flyEase, fill: 'backwards' }
      );
    }

    // Rodada nova: a vira vira de lado e o contador pulsa.
    if (sameGame && prev.roundNumber !== v.roundNumber) {
      const vira = $app.querySelector('.vira-card');
      if (vira) {
        vira.animate(
          [
            { transform: 'rotateY(90deg) scale(0.7)', opacity: 0.2 },
            { transform: 'rotateY(0deg) scale(1.14)', opacity: 1, offset: 0.7 },
            { transform: 'rotateY(0deg) scale(1)', opacity: 1 }
          ],
          { duration: 650, easing: flyEase }
        );
      }
      const rp = $app.querySelector('.round-pill');
      if (rp) rp.animate([{ scale: '1' }, { scale: '1.16', offset: 0.5 }, { scale: '1' }], { duration: 420, easing: 'ease-out' });
    }

    // Declarações reveladas: os chips pulam.
    if (sameGame && prev.phase === 'declaring' && v.phase === 'playing') {
      $app.querySelectorAll('.pc-tags .chip, .me-status .chip').forEach((el, i) => {
        el.animate(
          [{ scale: '0.3', opacity: 0 }, { scale: '1.18', opacity: 1, offset: 0.65 }, { scale: '1', opacity: 1 }],
          { duration: 420, delay: 40 + i * 35, easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)', fill: 'backwards' }
        );
      });
    }

    // Carta vencedora da jogada: pulso dourado.
    if (sameGame && v.phase === 'playing' && v.trickResolved && v.trickWinnerId && prev.trickWinnerId !== v.trickWinnerId) {
      const wc = $app.querySelector('.play.winner .card');
      if (wc) wc.animate([{ scale: '1' }, { scale: '1.16', offset: 0.45 }, { scale: '1' }], { duration: 520, delay: 120, easing: 'ease-out' });
    }

    // Quem perdeu vida: o cartão treme.
    if (sameGame && prev.players) {
      for (const p of v.players) {
        const beforeP = prev.players.find((x) => x.id === p.id);
        if (beforeP && beforeP.lives > p.lives) {
          const target = p.id === v.yourId ? $app.querySelector('.my-area') : $app.querySelector(`[data-fkey="p:${p.id}"]`);
          if (target) {
            target.animate(
              [{ translate: '0 0' }, { translate: '-6px 0' }, { translate: '6px 0' }, { translate: '-3px 0' }, { translate: '0 0' }],
              { duration: 420, delay: 220, easing: 'ease-in-out' }
            );
          }
        }
      }
    }
  }

  // ------------------------------------------------------------ Eventos

  $app.addEventListener('submit', (event) => {
    const form = event.target.closest('form[data-form="enter"]');
    if (!form) return;
    event.preventDefault();
    const action = event.submitter ? event.submitter.dataset.submit : 'create';
    const nameInput = form.querySelector('#input-name');
    const codeInput = form.querySelector('#input-code');
    const name = nameInput.value.replace(/\s+/g, ' ').trim().slice(0, 16);
    home.name = name;
    if (codeInput) home.code = codeInput.value.trim().toUpperCase().slice(0, 4);

    if (!name) {
      toast('Digite seu nome para continuar.');
      nameInput.focus();
      return;
    }
    try { localStorage.setItem('baralho:nome', name); } catch { /* ignora */ }

    if (action === 'create') {
      if (busy) return;
      busy = true;
      send({ type: 'create', name });
    } else {
      const code = (codeInput.value || '').trim().toUpperCase();
      if (!/^[A-Z]{4}$/.test(code)) {
        toast('Digite o código de 4 letras da sala.');
        codeInput.focus();
        return;
      }
      if (busy) return;
      busy = true;
      let token;
      try { token = localStorage.getItem('baralho:token:' + code) || undefined; } catch { token = undefined; }
      send({ type: 'join', code, name, token });
    }
  });

  $app.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target && event.target.id === 'input-code') {
      event.preventDefault();
      const joinBtn = $app.querySelector('[data-submit="join"]');
      if (joinBtn) joinBtn.click();
      return;
    }
    if ((event.key === 'Enter' || event.key === ' ') && event.target && event.target.matches && event.target.matches('[data-action="play"]')) {
      event.preventDefault();
      event.target.click();
    }
  });

  $app.addEventListener('click', (event) => {
    const el = event.target.closest('[data-action]');
    if (!el) return;
    const action = el.dataset.action;

    if (action === 'copy-link') {
      copyText(el.dataset.link || location.href, 'Link de convite copiado!');
      return;
    }
    if (action === 'copy-code') {
      const code = view ? view.code : '';
      copyText(code, 'Código copiado!');
      return;
    }
    if (action === 'start') {
      if (busy || el.disabled) return;
      busy = true;
      send({ type: 'start' });
      setTimeout(() => { busy = false; }, 900);
      return;
    }
    if (action === 'declare') {
      if (Date.now() < actionLockUntil) return;
      actionLockUntil = Date.now() + 450;
      send({ type: 'declare', count: Number(el.dataset.count) });
      return;
    }
    if (action === 'play') {
      if (Date.now() < actionLockUntil) return;
      actionLockUntil = Date.now() + 450;
      send({ type: 'play', cardId: el.dataset.card });
      return;
    }
    if (action === 'next') {
      if (Date.now() < actionLockUntil) return;
      actionLockUntil = Date.now() + 600;
      send({ type: 'next' });
      return;
    }
    if (action === 'rematch') {
      if (busy) return;
      busy = true;
      send({ type: 'rematch' });
      setTimeout(() => { busy = false; }, 900);
      return;
    }
    if (action === 'leave') {
      send({ type: 'leave' });
    }
  });

  // ------------------------------------------------------------ Início

  (function boot() {
    let codeParam = '';
    try {
      const params = new URLSearchParams(location.search);
      codeParam = (params.get('sala') || '').trim().toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
    } catch { codeParam = ''; }
    try { home.name = localStorage.getItem('baralho:nome') || ''; } catch { home.name = ''; }
    home.code = codeParam;
    renderHome();

    if (codeParam.length === 4 && home.name) {
      let token;
      try { token = localStorage.getItem('baralho:token:' + codeParam) || undefined; } catch { token = undefined; }
      if (token) {
        busy = true;
        send({ type: 'join', code: codeParam, name: home.name, token });
      }
    }
  })();
})();
