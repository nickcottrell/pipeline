// cue-pair.js -- THE STANDARD pairing dialog, lifted from cue-vault. Drop this one file into any op's SPA
// and it gets: a header pill (🔗 Pair / 🍣 Paired) + the real pairing modal (Server + 4 code boxes + Connect).
// It writes localStorage (cue-token, cue-node) and reloads -- the op's loadSubstrate() reads the token and
// flips from the sample fixture to the live relay. Dumb on purpose: no framework, no deps, no per-op wiring.
(function () {
  'use strict';
  var LS_TOKEN = 'cue-token', LS_NODE = 'cue-node', LS_CODE = 'cue-code';
  function node() { return (localStorage.getItem(LS_NODE) || 'http://localhost:8200').replace(/\/+$/, ''); }
  function token() { return localStorage.getItem(LS_TOKEN) || ''; }

  // ---- styles (self-contained; mirrors the cue-vault dialog) ----
  var css = document.createElement('style');
  css.textContent = [
    '#cuepair-pill{position:fixed;top:14px;right:14px;z-index:9000;font:600 13px/1 ui-sans-serif,system-ui,sans-serif;',
    ' padding:.5rem .85rem;border-radius:999px;cursor:pointer;border:1px solid;transition:filter .12s;user-select:none}',
    '#cuepair-pill:hover{filter:brightness(1.06)}',
    '#cuepair-pill.paired{color:#157a52;background:#e7f6ee;border-color:#9adcbd}',
    '#cuepair-pill.unpaired{color:#2f55a8;background:#eaf0fb;border-color:#aec4ee}',
    '#cuepair-ov{position:fixed;inset:0;z-index:9001;display:none;align-items:center;justify-content:center;',
    ' background:rgba(10,14,20,.42);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);padding:5vh 5vw}',
    '#cuepair-ov.show{display:flex}',
    '.cuepair-modal{background:#fff;border-radius:22px;box-shadow:0 30px 80px rgba(0,0,0,.4);max-width:460px;width:100%;',
    ' padding:1.8rem 2rem;font:400 15px/1.5 ui-sans-serif,system-ui,sans-serif;color:#1a1f26;text-align:center}',
    '.cuepair-hero{font-size:2.4rem;line-height:1}',
    '.cuepair-modal h2{font-size:1.4rem;font-weight:700;margin:.5rem 0 .4rem;color:#0e1512}',
    '.cuepair-modal p{color:#4a5560;margin:0 0 1.2rem}',
    '.cuepair-field{text-align:left;margin:0 0 1rem}',
    '.cuepair-field label{display:block;font:600 11px/1 ui-monospace,monospace;letter-spacing:.1em;color:#5a7a6a;text-transform:uppercase;margin:0 0 .5rem}',
    '.cuepair-field input{width:100%;box-sizing:border-box;font:400 1.05rem/1 ui-monospace,monospace;color:#157a52;',
    ' background:#f1faf4;border:1px solid #bfe6cf;border-radius:14px;padding:.85rem 1rem;outline:none}',
    '.cuepair-code{display:flex;gap:.6rem;justify-content:space-between}',
    '.cuepair-code input{width:100%;text-align:center;font:700 1.6rem/1 ui-monospace,monospace;color:#157a52;text-transform:uppercase;',
    ' background:#eaf6ef;border:1px solid #bfe6cf;border-radius:16px;padding:1rem 0;outline:none}',
    '.cuepair-code input:focus{border-color:#51c08d;background:#e3f4ea}',
    '.cuepair-code.paired input{background:#e7f6ee;color:#157a52}',
    '.cuepair-err{color:#c0392b;font-size:.85rem;min-height:1.1em;margin:.2rem 0 .8rem;text-align:left}',
    '.cuepair-foot{display:flex;gap:.6rem;justify-content:flex-end;margin-top:1rem}',
    '.cuepair-btn{font:600 14px/1 ui-sans-serif,system-ui,sans-serif;padding:.7rem 1.2rem;border-radius:14px;cursor:pointer;border:1px solid}',
    '.cuepair-btn.go{color:#2f55a8;background:#eaf0fb;border-color:#aec4ee}',
    '.cuepair-btn.red{color:#c0392b;background:#fdecea;border-color:#f0b7af}',
    '.cuepair-btn.ghost{color:#5a6570;background:#f2f4f6;border-color:#dfe3e7}'
  ].join('');
  document.head.appendChild(css);

  // ---- markup ----
  var pill = document.createElement('div');
  pill.id = 'cuepair-pill';
  document.body.appendChild(pill);

  var ov = document.createElement('div');
  ov.id = 'cuepair-ov';
  ov.innerHTML =
    '<div class="cuepair-modal">' +
      '<div class="cuepair-hero" id="cp-icon">🔗</div>' +
      '<h2 id="cp-title">Pair this tool</h2>' +
      '<p id="cp-pitch"></p>' +
      '<div class="cuepair-field"><label>Server</label><input id="cp-server" spellcheck="false" autocomplete="off"></div>' +
      '<div class="cuepair-field"><label>Pairing code 🔑</label>' +
        '<div class="cuepair-code" id="cp-code">' +
          '<input maxlength="1" autocomplete="off"><input maxlength="1" autocomplete="off">' +
          '<input maxlength="1" autocomplete="off"><input maxlength="1" autocomplete="off"></div></div>' +
      '<div class="cuepair-err" id="cp-err"></div>' +
      '<div class="cuepair-foot">' +
        '<button class="cuepair-btn red" id="cp-unpair" hidden>Unpair</button>' +
        '<button class="cuepair-btn ghost" id="cp-cancel">Cancel</button>' +
        '<button class="cuepair-btn go" id="cp-go">🔗 Connect</button>' +
      '</div>' +
    '</div>';
  document.body.appendChild(ov);

  var $ = function (id) { return document.getElementById(id); };
  var boxes = function () { return [].slice.call($('cp-code').children); };

  function renderPill() {
    if (token()) { pill.className = 'paired'; pill.textContent = '🍣 Paired'; }
    else { pill.className = 'unpaired'; pill.textContent = '🔗 Pair'; }
  }

  function open() {
    var code = $('cp-code');
    if (token()) {
      // PAIRED trophy -- the code is spent; the origin-bound link is the moat (never an empty form).
      $('cp-icon').textContent = '🍣'; $('cp-title').textContent = 'Paired.';
      $('cp-pitch').innerHTML = 'Your key is <b>locked to this window</b>. The pairing code is spent; the origin-bound link is what holds now.';
      var saved = (localStorage.getItem(LS_CODE) || '').toUpperCase();
      boxes().forEach(function (b, i) { b.value = saved[i] || '•'; b.readOnly = true; });
      code.classList.add('paired');
      $('cp-server').value = node().replace(/^https?:\/\//, ''); $('cp-server').readOnly = true;
      $('cp-go').textContent = 'Done'; $('cp-cancel').hidden = true; $('cp-unpair').hidden = false;
    } else {
      $('cp-icon').textContent = '🔗'; $('cp-title').textContent = 'Pair this tool';
      $('cp-pitch').innerHTML = 'This is a sample view. Pair it to <b>your relay</b> to plug in your own data — run your node, then enter its <b>Server</b> + the pairing code 🔑. Your data stays on your machine.';
      code.classList.remove('paired');
      boxes().forEach(function (b) { b.value = ''; b.readOnly = false; });
      $('cp-server').value = node().replace(/^https?:\/\//, ''); $('cp-server').readOnly = false;
      $('cp-go').textContent = '🔗 Connect'; $('cp-cancel').hidden = false; $('cp-unpair').hidden = true;
      setTimeout(function () { boxes()[0].focus(); }, 50);
    }
    $('cp-err').textContent = '';
    ov.classList.add('show');
  }
  function close() { ov.classList.remove('show'); }

  // code-box auto-advance / backspace / paste
  boxes().forEach(function (b, i) {
    b.addEventListener('input', function () {
      b.value = b.value.toUpperCase().slice(0, 1);
      if (b.value && i < 3) boxes()[i + 1].focus();
    });
    b.addEventListener('keydown', function (e) {
      if (e.key === 'Backspace' && !b.value && i > 0) boxes()[i - 1].focus();
      if (e.key === 'Enter') connect();
    });
    b.addEventListener('paste', function (e) {
      e.preventDefault();
      var t = (e.clipboardData || window.clipboardData).getData('text').toUpperCase().replace(/[^A-Z0-9]/g, '');
      boxes().forEach(function (bb, k) { bb.value = t[k] || ''; });
      if (t.length >= 4) connect();
    });
  });

  function connect() {
    if (token()) { close(); return; }                       // Done
    var code = boxes().map(function (b) { return b.value; }).join('').toUpperCase();
    if (code.length < 4) { $('cp-err').textContent = 'Enter the 4-character code from your node.'; return; }
    var srv = $('cp-server').value.trim();
    if (!/^https?:\/\//.test(srv)) srv = (/^(localhost|127\.|\[?::1)/.test(srv) ? 'http://' : 'https://') + srv;  // localhost = http; a tunnel host = https
    srv = srv.replace(/\/+$/, '');
    $('cp-go').textContent = '…';
    // Declare this surface's APP identity at pair, so the node's cap records WHICH tool connected.
    // The terminal reads that back as a named session and lights the matching connector. Generic:
    // each host sets window.CUE_APP (Pipeline sets "pipeline"); default to the hostname.
    var app = (window.CUE_APP || location.hostname || 'surface');
    fetch(srv + '/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: code, name: app }) })
      .then(function (r) { return r.json().catch(function () { return {}; }); })
      .then(function (d) {
        if (d && d.token) {
          localStorage.setItem(LS_TOKEN, d.token); localStorage.setItem(LS_NODE, srv); localStorage.setItem(LS_CODE, code);
          renderPill(); close();
          window.dispatchEvent(new Event('cue:paired'));      // the op re-renders LIVE, in place -- no reload (the magic)
        } else {
          $('cp-go').textContent = '🔗 Connect';
          $('cp-err').textContent = (d && d.error) || 'Pairing failed — the code may be spent. Re-pair on your node for a fresh one.';
        }
      })
      .catch(function () { $('cp-go').textContent = '🔗 Connect'; $('cp-err').textContent = 'Can’t reach your node. Is it running at ' + srv + '?'; });
  }
  function unpair() { localStorage.removeItem(LS_TOKEN); renderPill(); close(); window.dispatchEvent(new Event('cue:unpaired')); }

  pill.addEventListener('click', open);
  $('cp-go').addEventListener('click', connect);
  $('cp-cancel').addEventListener('click', close);
  $('cp-unpair').addEventListener('click', unpair);
  ov.addEventListener('click', function (e) { if (e.target === ov) close(); });
  renderPill();

  // Launcher support (mirrors cue-vault): a ?node=<host> or ?pair param pops the dialog on load,
  // but ONLY when this window isn't already paired. The node host prefills the Server field; a
  // paired window just loads -- the origin-bound token already holds, no need to re-enter a code.
  try {
    var qs = new URLSearchParams(location.search);
    var qnode = qs.get('node');
    if ((qnode || qs.has('pair')) && !token()) {
      open();
      if (qnode) $('cp-server').value = qnode.replace(/^https?:\/\//, '');
    }
  } catch (e) {}
})();
