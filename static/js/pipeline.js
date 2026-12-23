// Pipeline UI for the maestro-js.
//
// Lift of tools/pipeline/web/static/pipeline.js with /api/* network calls
// replaced by in-memory substrate mutations. The substrate is fetched once
// from ./data/substrate.json, held in module-local state, and re-rendered
// on every interaction. Demo persistence model: no persistence past reload.
//
// /api/* endpoints stubbed in this file (every fetch in the original file):
//   POST /api/tracks/<tag>/completion        -> mutate substrate.projects[tag].completion
//   POST /api/tracks/<tag>/rename            -> mutate substrate.projects[tag].name
//   POST /api/tracks/reorder                 -> reorder substrate.projects (active subset)
//   POST /api/routines/reorder               -> reorder substrate.routines
//   POST /api/notes                          -> append note to node (project or routine)
//   DELETE /api/notes/<id>                   -> remove note by id
//   PATCH /api/routines/<id>/entries/<date>  -> update routine.days[date].state
//   POST /api/pipeline/snapshot              -> no-op in demo (logs)
//
// Custom event handled (Ninja B fires this from drawer-chat):
//   cue:field-round-trip { name, hex }       -> append new active project tile
//
// No framework. Vanilla DOM. Mirrors the structure of the lifted JS so the
// scale-model contract holds: same primitives, same hooks.

(function () {
    'use strict';

    // Cache-bust against the build version (set by the inline banner) so the
    // pipeline window never serves a stale fixture after a deploy.
    var _ver = (window.MAESTRO_JS && window.MAESTRO_JS.version) || 'dev';
    var SUBSTRATE_URL = './data/substrate.json?v=' + _ver;
    var state = {
        substrate: null
    };

    // Branded logger (lazy-bound — pipeline.js is a classic deferred script;
    // log.js installs window.SpectraLog as a module).
    var _log = null;
    function log() {
        if (_log) return _log;
        if (typeof window !== 'undefined' && window.SpectraLog) {
            _log = window.SpectraLog.make('pipeline');
        } else {
            _log = {
                boot: function (m) { console.log('[pipeline] ▶', m); },
                info: function (m, x) { console.log('[pipeline] ·', m, x !== undefined ? x : ''); },
                beat: function (m, x) { console.log('[pipeline] ◆', m, x !== undefined ? x : ''); },
                warn: function (m, x) { console.warn('[pipeline] ⚠', m, x !== undefined ? x : ''); },
                error: function (m, x) { console.error('[pipeline] ✕', m, x !== undefined ? x : ''); },
                group: function (m) { console.group('[pipeline] ▼', m); },
                groupEnd: function () { console.groupEnd(); },
            };
        }
        return _log;
    }

    // ---- Substrate load -----------------------------------------------------

    // ---- cue-vault pairing (LIVE substrate over the wire) -------------------
    // Paired to a cue-vault node -> GET <node>/substrate (the real state, pushed there by the sandbox).
    // Unpaired or node unreachable -> fall back to the demo fixture. Same dual-mode as the sandbox itself.
    // Pair from the console:  cuePair('BPG7', 'http://localhost:8200')   (code from the node TUI)
    var NODE_URL = (localStorage.getItem('cue-node') || 'http://localhost:8200').replace(/\/+$/, '');
    function cueToken() { return localStorage.getItem('cue-token') || ''; }

    // PING THE RUNTIME LIKE A MODEL. Pairing IS the model access -- no in-browser model, no "load neural"
    // click. Paired -> POST our node's OpenAI-compatible endpoint (which fans out to the cascade: Claude-rung
    // / local model / hub). Unpaired -> '' (no runtime = no brain); the deterministic floor stands.
    window.CUE_MODELPASS = function (prompt, temp) {
        if (!cueToken()) return Promise.resolve('');
        return fetch(NODE_URL + '/v1/chat/completions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + cueToken() },
            body: JSON.stringify({ messages: [{ role: 'user', content: String(prompt || '') }], temperature: (typeof temp === 'number' ? temp : 0.6), max_tokens: 160 })
        }).then(function (r) { if (!r.ok) { console.warn('[cue modelpass] /v1/chat/completions HTTP ' + r.status); return null; } return r.json(); })
          .then(function (d) {
              var c = d && d.choices && d.choices[0];
              var out = (c && ((c.message && c.message.content) || c.text)) || (d && (d.reply || d.content)) || '';
              if (!window._mpLogged) { window._mpLogged = true; console.log('[cue modelpass] content <<<' + out + '>>> (len ' + out.length + ')'); }
              return out;
          })
          .catch(function (e) { console.warn('[cue modelpass] ping failed:', e && e.message); return ''; });
    };
    function cuePair(code, nodeUrl) {
        if (nodeUrl) { NODE_URL = nodeUrl.replace(/\/+$/, ''); localStorage.setItem('cue-node', NODE_URL); }
        return fetch(NODE_URL + '/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: String(code || '').trim(), name: 'pipeline' }) })
            .then(function (r) { return r.json(); })
            .then(function (d) {
                if (d && d.token) { localStorage.setItem('cue-token', d.token); console.log('[cue] paired -> live substrate (reload to see it)'); pollWave(); return true; }
                console.warn('[cue] pair failed', d); return false;
            });
    }
    function cueUnpair() { localStorage.removeItem('cue-token'); _takeBank = []; try { renderVpool(); updatePushVisibility(); } catch (e) {} console.log('[cue] unpaired -> demo fixture (pool not banked)'); }
    window.cuePair = cuePair; window.cueUnpair = cueUnpair;

    // LIVE vs public. The real work -- inference + banking -- runs ONLY while LIVE: paired to a card. Unpaired
    // is bogus SAMPLE data for showing the machinery in public; it stays inert (no inference, no banking). A
    // developer can treat the sample as a stand-in DB to watch the machinery WORK, without a real card:
    //   cueDevSample(true)   (persists; cueDevSample(false) to turn it off).
    var _devSample = false;
    try { _devSample = localStorage.getItem('pipeline-dev-sample') === '1'; } catch (e) {}
    function _live() { return !!cueToken() || _devSample; }
    window.cueDevSample = function (on) {
        _devSample = (on !== false);
        try { localStorage.setItem('pipeline-dev-sample', _devSample ? '1' : '0'); } catch (e) {}
        try { _loadBank(); renderVpool(); updatePushVisibility(); updateBandState(); } catch (e) {}
        console.log('[cue] dev sample mode ' + (_devSample ? 'ON -- machinery runs on the sample DB' : 'OFF'));
    };

    // Why isn't the form filling?  cueDiag() in the console reports which of the two gates is closed.
    // "what changed?" -> ONLY the runtime answers. It holds the takes; GET /diff diffs the two latest.
    // No local fallback: unpaired means no runtime means no answer. There is no other way.
    window.cueChanged = function () {
        if (!cueToken()) { console.log('[cue] what changed? -- not paired. Only the runtime answers; pair to ask.'); return Promise.resolve(null); }
        return fetch(NODE_URL + '/diff?surface=pipeline', { headers: { 'Authorization': 'Bearer ' + cueToken() } })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (d) { console.log('[cue] what changed (runtime /diff):', d); return d; })
            .catch(function (e) { console.warn('[cue] /diff failed:', e && e.message); return null; });
    };
    window.cueDiag = function () {
        var d = {
            model: 'runtime ping (/v1/chat/completions)',   // the model IS the paired runtime -- no in-browser model
            paired: !!cueToken(),                           // paired -> can reach the runtime/model
            live: _live(),                                  // paired OR cueDevSample(true)
            dev_sample: _devSample,
            temp: window.CUE_TEMP,
            notes: (typeof allNotes === 'function') ? allNotes().length : '?',
            beat: _beat,
            draining: _draining
        };
        console.log('[cue diag]', d);
        if (!d.paired) console.log('  -> NOT paired. The model is the RUNTIME -- pair to the node for inference. (dev_sample runs the deterministic machinery only.)');
        else if (!d.live) console.log('  -> paired but not live (loop/card). It fills once the loop is closed.');
        else console.log('  -> live. If fields stay "…", the runtime returned empty -- check the node (/v1/chat/completions + the cascade).');
        return d;
    };

    // ---- WAVE TAKEOVER (the kit) --------------------------------------------
    // After pairing, this surface waits for the owner to wave back from the terminal. We poll /health;
    // while this surface is authed but not yet `waved`, a full-screen takeover holds the stage (hero
    // emoji + fat headline). The instant the owner waves (OUR cap.waved flips), it clears. Per-surface,
    // read from our OWN cap -- no broadcast, nothing shared to wedge. Matches the MR-ready spatial modal.
    var CUE_WIN = 'pipeline-' + Math.random().toString(36).slice(2, 8);   // stable-per-tab window id
    function _waveEl() {
        var el = document.getElementById('cue-wave');
        if (el) return el;
        el = document.createElement('div');
        el.id = 'cue-wave';
        el.setAttribute('role', 'dialog');
        el.style.cssText = 'position:fixed;inset:0;z-index:99999;display:none;flex-direction:column;'
            + 'align-items:center;justify-content:center;text-align:center;opacity:0;transition:opacity .4s ease;'
            + 'background:rgba(10,12,16,.92);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);'
            + 'color:#eaf0f6;font:inherit;padding:24px;';
        el.innerHTML = '<div style="font-size:92px;line-height:1">👋</div>'
            + '<div style="font-size:34px;font-weight:800;margin-top:20px;letter-spacing:-.01em">Wave back from your terminal</div>'
            + '<div style="font-size:16px;opacity:.68;margin-top:12px;max-width:34ch">Press ↵ in your Cue Vault terminal to finish pairing this window.</div>';
        document.body.appendChild(el);
        return el;
    }
    function _showWave(on) {
        var el = _waveEl();
        if (on) { el.style.display = 'flex'; requestAnimationFrame(function () { el.style.opacity = '1'; }); }
        else { el.style.opacity = '0'; setTimeout(function () { el.style.display = 'none'; }, 420); }
    }
    var _waveNeeded = false;
    function pollWave() {
        if (!cueToken()) { _showWave(false); _waveNeeded = false; return; }
        fetch(NODE_URL + '/health', { headers: { 'Authorization': 'Bearer ' + cueToken(), 'X-Cue-Window': CUE_WIN } })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (h) {
                if (!h) { _showWave(false); _waveNeeded = false; return; }
                var need = !!h.authed && !h.waved;   // authed here, owner hasn't waved this surface yet
                _showWave(need);
                if (_waveNeeded && !need) { try { window.dispatchEvent(new CustomEvent('cue:paired')); } catch (e) {} }  // just got waved -> resync live
                _waveNeeded = need;
            })
            .catch(function () { _showWave(false); _waveNeeded = false; });
    }
    setInterval(pollWave, 2500);
    document.addEventListener('DOMContentLoaded', pollWave);

    // Capillaries are a RUNTIME construct -- they live on the in-memory notes, not in the node's substrate.
    // So any substrate RELOAD (resync, re-anchor, fixture fallback) must carry them across, or the live form
    // fills get wiped and the heartbeat has to re-fill -- that is the "values flash off" bug. Graft by note id.
    function _carryCaps(data) {
        var old = state.substrate;
        if (!old || !data) return data;
        var byId = {};
        function harvest(nodes) { (nodes || []).forEach(function (x) { (x.notes || []).forEach(function (n) { if (n.id && (n.capillaries || n._capSig)) byId[n.id] = n; }); }); }
        harvest(old.projects); harvest(old.routines);
        function graft(nodes) { (nodes || []).forEach(function (x) { (x.notes || []).forEach(function (n) { var o = byId[n.id]; if (o) { n.capillaries = o.capillaries; n._capSig = o._capSig; } }); }); }
        graft(data.projects); graft(data.routines);
        return data;
    }

    function loadFixture() {
        return fetch(SUBSTRATE_URL)
            .then(function (r) {
                if (!r.ok) throw new Error('substrate fetch failed: ' + r.status);
                return r.json();
            })
            .then(function (data) {
                // Re-anchor the synthetic week to today so the fixture never reads stale.
                if (window.reanchorSubstrate) data = window.reanchorSubstrate(data);
                state.substrate = _carryCaps(data);
                return state.substrate;
            });
    }

    function loadSubstrate() {
        // LIVE first when paired; the node's substrate carries REAL dates, so it is NOT re-anchored.
        if (cueToken()) {
            return fetch(NODE_URL + '/substrate', { headers: { 'Authorization': 'Bearer ' + cueToken() } })
                .then(function (r) {
                    if (r.status === 401) { cueUnpair(); throw new Error('reauth'); }
                    if (!r.ok) throw new Error('substrate ' + r.status);
                    return r.json();
                })
                .then(function (data) {
                    if (data && (data.youre_holding || data.bands)) { state.substrate = _carryCaps(data); return state.substrate; }
                    throw new Error('empty substrate (push one from the sandbox first)');
                })
                .catch(function (e) { console.warn('[cue] live substrate unavailable, using fixture:', e.message); return loadFixture(); });
        }
        return loadFixture();
    }

    // ---- Helpers ------------------------------------------------------------

    function findProject(tag) {
        if (!state.substrate || !state.substrate.projects) return null;
        for (var i = 0; i < state.substrate.projects.length; i++) {
            if (state.substrate.projects[i].tag === tag) return state.substrate.projects[i];
        }
        return null;
    }

    function findRoutine(id) {
        if (!state.substrate || !state.substrate.routines) return null;
        for (var i = 0; i < state.substrate.routines.length; i++) {
            if (state.substrate.routines[i].id === id) return state.substrate.routines[i];
        }
        return null;
    }

    function escapeHTML(s) {
        if (s === null || s === undefined) return '';
        return String(s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function newHexId(len) {
        var n = len || 16;
        var chars = '0123456789abcdef';
        var out = '';
        for (var i = 0; i < n; i++) {
            out += chars.charAt(Math.floor(Math.random() * 16));
        }
        return out;
    }

    function slugify(s) {
        return String(s || '')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .substring(0, 32);
    }

    function nowISO() {
        return new Date().toISOString();
    }

    // ---- Renderers ----------------------------------------------------------

    function renderTodayHeader() {
        var s = state.substrate;
        if (!s) return;

        var todayLabel = document.querySelector('[data-today-label]');
        if (todayLabel) todayLabel.textContent = s.today_label || s.today || '';

        var ambient = document.querySelector('[data-ambient-line]');
        if (ambient) ambient.textContent = s.ambient || '';

        var dateNotes = document.querySelector('.pipeline-today__date-notes');
        if (dateNotes) dateNotes.setAttribute('data-node-id', s.today || '');

        var weatherAside = document.querySelector('[data-today-weather]');
        if (weatherAside && s.weather_today) {
            weatherAside.hidden = false;
            var glyph = weatherAside.querySelector('[data-weather-glyph]');
            var temp = weatherAside.querySelector('[data-weather-temp]');
            var desc = weatherAside.querySelector('[data-weather-desc]');
            if (glyph) glyph.textContent = weatherEmoji(s.weather_today.desc);
            if (temp) temp.textContent = s.weather_today.high_f + '°/' + s.weather_today.low_f + '°F';
            if (desc) desc.textContent = s.weather_today.desc || '';
        }

        // Today's date-notes -- nodes attached to (date, today). In the
        // synthetic substrate there are typically none, but we still wire
        // the form so visitors can add one and watch it land locally.
        var dateNotesPanel = document.querySelector('.pipeline-today__date-notes');
        if (dateNotesPanel) {
            var list = dateNotesPanel.querySelector('[data-notes-list]');
            if (list) list.innerHTML = '';
        }
    }

    // A re-render wipes the note <input> you're typing in and resets it. Skip the destructive rebuild of a
    // note-bearing list while a note field is focused; it re-renders on the next tick after you blur (and
    // save-on-blur commits what you typed first). Lets you compose for as long as you want.
    function _isEditingNotes() {
        var a = document.activeElement;
        return !!(a && a.classList && a.classList.contains('pipeline-notes__input'));
    }
    function renderActiveTracks() {
        var s = state.substrate;
        var list = document.querySelector('[data-active-tracks-list]');
        var empty = document.querySelector('[data-active-tracks-empty]');
        if (!list) return;
        if (_isEditingNotes()) return;   // don't clobber a note the user is composing
        list.innerHTML = '';

        var active = (s.projects || []).filter(function (p) { return !p.muted; });
        if (active.length === 0) {
            if (empty) empty.hidden = false;
            return;
        }
        if (empty) empty.hidden = true;

        for (var i = 0; i < active.length; i++) {
            list.appendChild(renderTrackLi(active[i]));
        }
    }

    function renderTrackLi(track) {
        var li = document.createElement('li');
        li.className = 'pipeline-track';
        li.style.setProperty('--track-color', track.hex || '#888');
        li.setAttribute('data-track-tag', track.tag);
        li.setAttribute('data-track-name', track.name);

        var row = document.createElement('div');
        row.className = 'pipeline-track__row';
        row.innerHTML = ''
            + '<span class="pipeline-track__dot pipeline-track__drag-handle" title="Drag to reorder" draggable="true" aria-hidden="true"></span>'
            + '<span class="pipeline-track__name"><span data-track-name-display></span>'
            +   '<button type="button" class="pipeline-rename-btn" data-track-rename title="Rename">&#x270F;&#xFE0F;</button></span>'
            + '<span class="semantic-only text-tertiary font-sm" data-track-semantic></span>'
            + '<span class="pipeline-track__sparkline-slot" data-sparkline-slot></span>'
            + '<label class="slider pipeline-track__slider">'
            +   '<input class="slider__input pipeline-track__input" type="range" min="0" max="100" step="5">'
            + '</label>'
            + '<span class="pipeline-row__actions">'
            +   '<span class="pipeline-reorder" aria-hidden="false">'
            +     '<button type="button" class="pipeline-reorder__btn" data-reorder-up title="Move up">&#x25B2;</button>'
            +     '<button type="button" class="pipeline-reorder__btn" data-reorder-down title="Move down">&#x25BC;</button>'
            +   '</span>'
            +   '<span class="pipeline-track__notes-count text-tertiary font-sm" data-notes-count>'
            +     '<span aria-hidden="true">&#x1F4DD;</span> 0'
            +   '</span>'
            +   '<button type="button" class="pipeline-track__edit pipeline-icon-btn" data-track-edit><span aria-hidden="true">&#x270F;&#xFE0F;</span></button>'
            +   '<button type="button" class="pipeline-track__delete-link pipeline-icon-btn" data-track-delete><span aria-hidden="true">&#x1F5D1;</span></button>'
            + '</span>';

        row.querySelector('[data-track-name-display]').textContent = track.name;
        // raw identity moves OUT of the row into a semantic <dl> appended to the panel below (see li build)

        var input = row.querySelector('.pipeline-track__input');
        input.value = track.completion;
        input.setAttribute('data-track-tag', track.tag);
        // The slider is a FLEXIBLE ontology -- relative movement through the CURRENT cycle (a non-binary
        // checklist), NOT total project completion. The histogram carries heat/movement over time.
        input.setAttribute('aria-label', 'Cycle movement for ' + track.name);

        var sparkSlot = row.querySelector('[data-sparkline-slot]');
        if (track.heat_histogram && track.heat_histogram.length) {
            sparkSlot.appendChild(buildSparkline(track.heat_histogram, track.hex));
        }

        var notesCount = row.querySelector('[data-notes-count]');
        var noteLen = (track.notes && track.notes.length) || 0;
        notesCount.innerHTML = '<span aria-hidden="true">&#x1F4DD;</span> ' + noteLen;

        li.appendChild(row);

        var ttok = trackToken(track), tax = ttok.axes || {};
        li.appendChild(renderSubstratePanel('substrate.json · projects', [
            ['tag', track.tag], ['kind', ttok.kind], ['body', ttok.body], ['value', ttok.value],
            ['heat', tax.heat], ['recency', tax.recency], ['salience', tax.salience],
            ['id', String(ttok.id || '').slice(0, 8) + '…'],
            ['ttl', (ttok.ttl === null ? 'salted' : ttok.ttl)], ['author', ttok.author]
        ]));

        // Notes panel (data-node-type=project, data-node-id=<tag>).
        var notesPanel = document.createElement('div');
        notesPanel.className = 'pipeline-notes pipeline-track__notes';
        notesPanel.setAttribute('data-node-type', 'project');
        notesPanel.setAttribute('data-node-id', track.tag);

        var notesList = document.createElement('ul');
        notesList.className = 'pipeline-notes__list';
        notesList.setAttribute('data-notes-list', '');
        var notes = track.notes || [];
        for (var i = 0; i < notes.length; i++) {
            notesList.appendChild(renderNote(notes[i]));
        }
        notesPanel.appendChild(notesList);

        var notesForm = document.createElement('form');
        notesForm.className = 'pipeline-notes__form';
        notesForm.setAttribute('data-notes-form', '');
        notesForm.innerHTML = ''
            + '<span class="pipeline-notes__bullet" aria-hidden="true">+</span>'
            + '<input type="text" name="body" class="pipeline-notes__input" placeholder="note" aria-label="New note" required>';
        notesPanel.appendChild(notesForm);

        li.appendChild(notesPanel);
        return li;
    }

    function buildSparkline(bars, hex) {
        var svgNS = 'http://www.w3.org/2000/svg';
        var svg = document.createElementNS(svgNS, 'svg');
        svg.setAttribute('class', 'pipeline-track__sparkline pipeline-track__heatbars');
        svg.setAttribute('viewBox', '0 0 100 24');
        svg.setAttribute('preserveAspectRatio', 'none');
        svg.setAttribute('aria-hidden', 'true');

        var baseline = document.createElementNS(svgNS, 'line');
        baseline.setAttribute('x1', '0');
        baseline.setAttribute('y1', '23.5');
        baseline.setAttribute('x2', '100');
        baseline.setAttribute('y2', '23.5');
        baseline.setAttribute('stroke', 'currentColor');
        baseline.setAttribute('stroke-opacity', '0.18');
        baseline.setAttribute('stroke-width', '0.5');
        svg.appendChild(baseline);

        var maxHeat = 1;
        for (var i = 0; i < bars.length; i++) {
            if (bars[i].heat > maxHeat) maxHeat = bars[i].heat;
        }
        var barW = 8;
        var slotW = 100 / bars.length;
        for (var j = 0; j < bars.length; j++) {
            var b = bars[j];
            var ratio = (b.heat > 0 && maxHeat > 0) ? (b.heat / maxHeat) : 0;
            var h = ratio > 0 ? ratio * 21 : 1;
            var x = (j * slotW) + ((slotW - barW) / 2);
            var rect = document.createElementNS(svgNS, 'rect');
            rect.setAttribute('x', String(x));
            rect.setAttribute('y', String(23 - h));
            rect.setAttribute('width', String(barW));
            rect.setAttribute('height', String(h));
            rect.setAttribute('fill', hex || '#888');
            rect.setAttribute('fill-opacity', b.is_today ? '0.95' : '0.65');
            if (b.is_today) {
                rect.setAttribute('stroke', hex || '#888');
                rect.setAttribute('stroke-width', '1');
            }
            var title = document.createElementNS(svgNS, 'title');
            title.textContent = b.weekday + ' ' + b.iso + ' — depth ' + Math.round(b.heat)
                + (b.is_today ? ' (today)' : '');
            rect.appendChild(title);
            svg.appendChild(rect);
        }
        return svg;
    }

    function renderNote(note) {
        var li = document.createElement('li');
        li.className = 'pipeline-notes__item';
        li.setAttribute('data-note-id', note.id);
        li.innerHTML = ''
            + '<span class="pipeline-notes__bullet" aria-hidden="true">&boxur;</span>'
            + '<span class="pipeline-notes__body text-primary"></span>'
            + '<span class="pipeline-notes__author-tag text-tertiary font-sm"></span>'
            + '<button type="button" class="pipeline-notes__delete" data-note-delete title="Delete note" aria-label="Delete note">&times;</button>';
        li.querySelector('.pipeline-notes__body').textContent = note.body;
        li.querySelector('.pipeline-notes__author-tag').textContent = '(' + note.author + ')';
        if (note.capillaries && note.capillaries.length) {
            li.appendChild(renderCapStack(note));
        }
        return li;
    }

    // The entry's `track` token -- the magnet -- shown in backstage: the fact, the color read out as its
    // heat/recency/salience axes, the content id, ttl, author. Minted engine-side (bake_capillaries.py),
    // rendered here. Provenance is the seam made uniform: which substrate array fed this slot.
    // Semantic key/value block: a real <dl> of raw substrate fields. One place so every backstage panel
    // (track/routine identity, the token) renders its fields the same correct way. [[k,v],...] -> dl.
    function renderFields(pairs) {
        var dl = document.createElement('dl');
        dl.className = 'pipeline-fields';
        for (var i = 0; i < pairs.length; i++) {
            var dt = document.createElement('dt'); dt.textContent = pairs[i][0];
            var dd = document.createElement('dd');
            var v = pairs[i][1];
            dd.textContent = (v === null || v === undefined || v === '') ? '—' : String(v);
            dl.appendChild(dt); dl.appendChild(dd);
        }
        return dl;
    }
    // ONE complete, un-emphasized substrate panel per item (backstage-only): a <figure> whose
    // <figcaption> is the provenance and whose <dl> lists every raw field. Replaces the separate
    // identity + token blocks (they overlapped and the token was over-emphasized).
    function renderSubstratePanel(provenance, pairs) {
        var fig = document.createElement('figure');
        fig.className = 'pipeline-substrate';
        var cap = document.createElement('figcaption');
        cap.className = 'pipeline-substrate__prov';
        cap.textContent = '‹ ' + provenance + ' ›';
        fig.appendChild(cap);
        fig.appendChild(renderFields(pairs));
        return fig;
    }

    function renderCapStack(note) {
        var ul = document.createElement('ul');
        ul.className = 'pipeline-caps';
        ul.setAttribute('data-caps', note.id || '');
        var caps = note.capillaries || [];
        for (var i = 0; i < caps.length; i++) {
            ul.appendChild(renderCapItem(note, caps[i]));
        }
        return ul;
    }

    // A capillary = derived metadata one layer deep off the seed. Tap [lock] to SALT it: it stops decaying,
    // flips to author=user (your correction), and drops out of regeneration -- the magnet re-polarizes
    // around what you locked on the next heartbeat. The true re-mint (a new content id, since author IS
    // content) happens engine-side; here we reflect the lock state the user set.
    function renderCapItem(note, cap) {
        var li = document.createElement('li');
        li.className = 'pipeline-cap' + (cap.lock ? ' is-locked' : (cap.hold ? ' is-held' : ''));

        // The facet is inline-editable. Editing an unlocked cap ADOPTS it (auto-lock): author -> user,
        // salted, out of regeneration -- the heartbeat will never wash your edit away. Unlock to throw it
        // back in the pool. (Mirrors lock_token in mint.py; the engine re-mints the real content id on push.)
        var facet = document.createElement('span');
        facet.className = 'pipeline-cap__facet';
        facet.textContent = cap.body;
        facet.setAttribute('contenteditable', 'true');
        facet.setAttribute('spellcheck', 'false');
        facet.addEventListener('keydown', function (e) {
            if (e.key === 'Enter') { e.preventDefault(); facet.blur(); }
        });
        facet.addEventListener('blur', function () {
            var v = (facet.textContent || '').trim();
            if (!v) { facet.textContent = cap.body; return; }      // empty edit -> revert, no-op
            cap.body = v;
            if (!cap.lock) { cap.lock = true; cap.ttl = null; cap.author = 'user'; }   // edit = adopt
            note._capSig = capSig(note.capillaries || []);         // keep the next tick from fighting the edit
            var fresh = renderCapItem(note, cap);
            if (li.parentNode) li.parentNode.replaceChild(fresh, li);
        });
        li.appendChild(facet);

        var refEdge = (cap.edges || []).filter(function (e) { return e.rel === 'ref'; })[0];
        if (refEdge) {                                   // a link / chain capillary -> draw the magnet wire
            var wire = document.createElement('span');
            wire.className = 'pipeline-cap__wire';
            wire.textContent = '──▶ ' + String(refEdge.to).slice(0, 12);
            li.appendChild(wire);
        }

        var meta = document.createElement('span');
        meta.className = 'pipeline-cap__meta';
        meta.textContent = cap.lock ? 'salted · yours'
            : cap.hold ? 'held · model'
            : 'ttl ' + (cap.ttl == null ? '∞' : cap.ttl) + ' · regenerates' + (cap.author === 'model' ? ' · model' : '');
        li.appendChild(meta);

        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pipeline-cap__lock';
        btn.textContent = cap.lock ? 'unlock' : 'lock';
        btn.addEventListener('click', function () {
            cap.lock = !cap.lock;
            if (cap.lock) { cap.ttl = null; cap.author = 'user'; cap.hold = false; }   // lock = salt + adopt (ratifies / supersedes a hold)
            else { cap.ttl = 8; cap.author = 'pipeline'; }                             // unlock = back to the regenerating pool
            note._capSig = capSig(note.capillaries || []);
            var fresh = renderCapItem(note, cap);
            if (li.parentNode) li.parentNode.replaceChild(fresh, li);
        });
        li.appendChild(btn);

        if (cap.hold && !cap.lock) {   // the MODEL is holding this -- the user can release it back to the churn
            var open = document.createElement('button');
            open.type = 'button';
            open.className = 'pipeline-cap__open';
            open.textContent = 'open';
            open.title = 'release the model hold -> let it regenerate';
            open.addEventListener('click', function () {
                cap.hold = false; cap._stab = 0; cap._held = 0;
                note._capSig = capSig(note.capillaries || []);
                var fresh = renderCapItem(note, cap);
                if (li.parentNode) li.parentNode.replaceChild(fresh, li);
            });
            li.appendChild(open);
        }
        return li;
    }

    // ---- runtime deriver + heartbeat --------------------------------------------------------------------
    // The inference runs in the RUNTIME, not the engine. The deterministic FLOOR below mirrors mint.py so
    // the heartbeat can regenerate unlocked capillaries live; the async model-pass UPGRADES the templated
    // questions when a runtime model is wired. Every X seconds: regen all unlocked caps, clamp the locked
    // ones, and only touch the DOM when content actually changed (content-addressing -> stable = no churn).
    var HEARTBEAT_MS = 30000;
    var CAP_TTL = 8;
    var HOLD_AT = 2;      // the model's value unchanged for this many beats -> it HOLDS (convergence = the call)
    var HOLD_TTL = 5;     // a held field re-opens after this many beats to re-verify (self-expiring -- no stale holds)
    var _beat = 0;
    var _nextAt = 0;
    var CAP_STOP = { The: 1, This: 1, That: 1, And: 1, But: 1, For: 1, You: 1, Our: 1, She: 1, Her: 1,
                     His: 1, They: 1, Them: 1, What: 1, When: 1, Where: 1, With: 1, How: 1, Why: 1,
                     Not: 1, Ties: 1 };

    function _capClip(n) { n = Math.round(Number(n) || 0); return n < 0 ? 0 : (n > 255 ? 255 : n); }
    function _capHex(r, g, b) {
        function h(x) { return ('0' + _capClip(x).toString(16)).slice(-2); }
        return ('#' + h(r) + h(g) + h(b)).toUpperCase();
    }
    function _capSlug(t) {
        return String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
    }
    function _capKindOf(b) {
        b = String(b || '').trim();
        if (b.slice(-1) === '?') return 'question';
        var m = b.match(/^([A-Za-z]{2,12}):/);
        return m ? m[1].toLowerCase() : 'note';
    }
    function _capLinks(b, tracks) {
        var low = String(b || '').toLowerCase(), out = [];
        Object.keys(tracks || {}).sort().forEach(function (name) {
            if (name && low.indexOf(name.toLowerCase()) >= 0) out.push([name, tracks[name]]);
        });
        return out;
    }
    function _capEntities(b) {
        var seen = [], m = String(b || '').match(/\b[A-Z][a-zA-Z]{2,}\b/g) || [];
        for (var i = 0; i < m.length; i++) {
            var w = m[i];
            if (CAP_STOP[w] || seen.indexOf(w) >= 0) continue;
            seen.push(w);
            if (seen.length >= 6) break;
        }
        return seen;
    }
    function _capDate(b) { var m = String(b || '').match(/\b(\d{4}-\d{2}-\d{2})\b/); return m ? m[1] : null; }
    function _capTok(body, ax, edges, author) {
        return {
            v: 1, kind: 'capillary', body: body, author: author || 'pipeline',
            value: _capHex(ax.heat, ax.recency, ax.salience),
            axes: { heat: _capClip(ax.heat), recency: _capClip(ax.recency), salience: _capClip(ax.salience) },
            edges: edges || [], lock: false, hold: false, ttl: CAP_TTL
        };
    }

    // THE RECALL SCHEMA -- the fields the model fills to INDEX a note for later RECALL from the pool. Anchors
    // (slug/entity/link/date) already catch the literal terms; these add the SEMANTIC BRIDGE so the token is
    // findable by words that aren't in the note: gist = essence; tags = implied categories/synonyms (EXPANSION
    // -- widen the net, don't summarize away); matters = significance for ranking. The {k, desc} pair is also
    // the prompt's source, so the schema is ONE evolvable data structure (evolving it is the learning layer; TBD).
    var FIELD_SCHEMA = [
        { k: 'gist', desc: 'the essence in a few words' },
        { k: 'tags', desc: '3 to 5 search terms, including implied categories/synonyms NOT written in the note' },
        { k: 'matters', desc: 'why it is worth keeping, in a few words' }
    ];

    // anchors (extraction) + the stable question schema. Deterministic, at-independent. No per-beat churn.
    function deriveFloor(seedBody, seedId, tracks) {
        var body = String(seedBody || '').trim();
        if (!body) return [];
        var base = [{ rel: 'derived-from', to: seedId || '' }];
        var links = _capLinks(body, tracks), ents = _capEntities(body), date = _capDate(body);
        var caps = [];
        var slug = _capSlug(body);
        if (slug) caps.push(_capTok('slug: ' + slug, { heat: 40, recency: 255, salience: 40 }, base.slice()));
        caps.push(_capTok('kind: ' + _capKindOf(body), { heat: 20, recency: 255, salience: 20 }, base.slice()));
        links.forEach(function (nt) {
            caps.push(_capTok('link: ' + nt[0], { heat: 120, recency: 255, salience: 150 },
                              base.concat([{ rel: 'ref', to: nt[1] }])));
        });
        ents.forEach(function (e) {
            caps.push(_capTok('entity: ' + e, { heat: 60, recency: 255, salience: 90 }, base.slice()));
        });
        if (date) caps.push(_capTok('date: ' + date, { heat: 150, recency: 255, salience: 150 }, base.slice()));
        // the RECALL FORM -- the same fields on every note (no churn). Unfilled here ("…"); the model fills them.
        FIELD_SCHEMA.forEach(function (f) {
            caps.push(_capTok(f.k + ' — …', { heat: 80, recency: 255, salience: 170 }, base.slice(), 'schema'));
        });
        return caps;
    }

    // A facet's slot key: single-slot facets (slug/kind/date) collide; multi facets (link/entity/ask) are
    // value-specific. A locked cap OWNS its slot -> the regen never re-adds a facet you've clamped.
    function facetKey(cap) {
        var b = String(cap.body || '');
        var dash = b.indexOf(' — ');
        if (dash > 0) return 'fill:' + b.slice(0, dash).trim().toLowerCase();   // a form field, keyed by its question (value swaps in place)
        var i = b.indexOf(':');
        var pre = (i >= 0 ? b.slice(0, i) : b).trim().toLowerCase();
        if (pre === 'link' || pre === 'entity') return pre + ':' + b.slice(i + 1).trim().toLowerCase();
        return pre;
    }
    function capSig(caps) {
        return (caps || []).map(function (c) {
            return (c.lock ? 'L' : (c.hold ? 'H' : 'u')) + '|' + c.body + '|' +
                   (c.edges || []).map(function (e) { return e.rel + e.to; }).join(',');
        }).join(';;');
    }
    // Clamp: keep every locked cap as-is, regenerate the rest from the floor (unlocked, disposable).
    function regenCaps(note, tracks) {
        var prev = {};
        (note.capillaries || []).forEach(function (c) { prev[facetKey(c)] = c; });   // index the previous caps
        var out = [], have = {};
        (note.capillaries || []).forEach(function (c) { if (c.lock) { out.push(c); have[facetKey(c)] = 1; } });   // locked clamp
        deriveFloor(note.body, note.id, tracks).forEach(function (c) {
            var k = facetKey(c);
            if (have[k]) return;
            var p = prev[k];
            // keep a prior MODEL fill (don't flash back to the unfilled "…"); the model updates it next
            out.push((p && p.author === 'model') ? p : c);
            have[k] = 1;
        });
        return out;
    }

    // ---- the runtime GENERATOR (the shipping model-pass) ----------------------------------------------
    // Inference runs in the runtime. This is the generative LAYER on top of the deterministic floor: it
    // produces rich orienting questions that VARY per heartbeat, scaled by temperature (window.CUE_TEMP, the
    // band slider). temp 0 -> one stable, safe question (no variation). Hotter -> more questions, pulled from
    // a wider bank, re-rolled every beat -> more variation between takes. Lock a good one to freeze it into
    // the spine. This occupies the SAME socket a neural model drops into (window.CUE_MODELPASS supersedes it).
    var QUESTION_FRAMES = [
        { t: "what's the one thing to decide first?", needs: null },
        { t: 'what breaks if this slips?', needs: null },
        { t: "what's the real blocker behind this?", needs: null },
        { t: 'what would make this matter more?', needs: null },
        { t: "what assumption does '{term}' rest on?", needs: 'term' },
        { t: 'what does {entity} actually need here?', needs: 'entity' },
        { t: 'who else should know about {entity}?', needs: 'entity' },
        { t: "what's the smallest next move on {track}?", needs: 'track' },
        { t: "what would 'done' look like for {track}?", needs: 'track' },
        { t: 'if {track} stalls, does this still hold?', needs: 'track' }
    ];
    function _hashStr(s) {
        s = String(s); var h = 2166136261;
        for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
        return h >>> 0;
    }
    function _mulberry32(a) {
        return function () {
            a |= 0; a = a + 0x6D2B79F5 | 0;
            var t = Math.imul(a ^ a >>> 15, 1 | a);
            t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
            return ((t ^ t >>> 14) >>> 0) / 4294967296;
        };
    }
    function _keyTerms(body) {
        var words = String(body || '').toLowerCase().match(/[a-z]{5,}/g) || [];
        var stop = { about: 1, there: 1, their: 1, which: 1, would: 1, could: 1, these: 1, those: 1, other: 1, after: 1, where: 1, being: 1, hours: 1 };
        var out = [];
        for (var i = 0; i < words.length; i++) { if (!stop[words[i]] && out.indexOf(words[i]) < 0) { out.push(words[i]); if (out.length >= 3) break; } }
        return out;
    }
    function _pick(arr, rnd) { return arr.length ? arr[Math.floor(rnd() * arr.length)] : null; }
    function _fillFrame(f, slots) {
        var t = f.t;
        if (f.needs === 'track') { if (!slots.track) return null; t = t.replace('{track}', slots.track); }
        if (f.needs === 'entity') { if (!slots.entity) return null; t = t.replace('{entity}', slots.entity); }
        if (f.needs === 'term') { if (!slots.term) return null; t = t.replace('{term}', slots.term); }
        return t;
    }
    // temp 0..1 -> how far into the (safe-first, richer-later) frame bank we sample.
    function _frameWindow(n, temp) { return Math.max(1, Math.round((0.35 + 0.65 * Math.max(0, Math.min(1, temp))) * n)); }

    function generativeCaps(note, tracks, beat, temp) {
        var body = String(note.body || '').trim();
        if (!body) return [];
        temp = Math.max(0, Math.min(1, temp || 0));
        var ents = _capEntities(body), links = _capLinks(body, tracks), terms = _keyTerms(body);
        var seed = _hashStr(note.id + '|' + (temp > 0 ? beat : 0));   // temp 0 -> stable seed (no variation)
        var rnd = _mulberry32(seed);
        var slotTrack = _pick(links, rnd);
        var slots = { entity: _pick(ents, rnd), term: _pick(terms, rnd), track: slotTrack ? slotTrack[0] : null, trackId: slotTrack ? slotTrack[1] : null };
        var count = temp <= 0 ? 1 : 1 + Math.round(temp * 2);          // 1..3 questions
        var win = _frameWindow(QUESTION_FRAMES.length, temp);
        var out = [], used = {}, guard = 0;
        while (out.length < count && guard++ < 24) {
            var f = QUESTION_FRAMES[Math.floor(rnd() * win)];
            var q = _fillFrame(f, slots);
            if (!q || used[q]) continue;
            used[q] = 1;
            var base = [{ rel: 'derived-from', to: note.id }];
            var edges = (f.needs === 'track' && slots.trackId) ? base.concat([{ rel: 'ref', to: slots.trackId }]) : base;
            out.push(_capTok('ask: ' + q, { heat: 100 + Math.round(temp * 40), recency: 255, salience: 150 + Math.round(temp * 35) }, edges, 'model'));
        }
        return out;
    }

    function allNotes() {
        var s = state.substrate || {}, out = [];
        (s.projects || []).forEach(function (p) { (p.notes || []).forEach(function (n) { out.push(n); }); });
        (s.routines || []).forEach(function (r) { (r.notes || []).forEach(function (n) { out.push(n); }); });
        return out;
    }
    function trackNameMap() {
        var s = state.substrate || {}, m = {};
        (s.projects || []).forEach(function (p) { if (p.name && p.tag) m[p.name] = p.tag; });
        (s.routines || []).forEach(function (r) { if (r.name && r.id) m[r.name] = r.id; });
        return m;
    }

    function _capEditing() {
        var a = document.activeElement;
        return !!(a && a.classList && a.classList.contains('pipeline-cap__facet'));
    }

    function refreshCapStacks() {
        var lis = document.querySelectorAll('[data-note-id]');
        var byId = {};
        allNotes().forEach(function (n) { byId[n.id] = n; });
        for (var i = 0; i < lis.length; i++) {
            var li = lis[i], n = byId[li.getAttribute('data-note-id')];
            if (!n) continue;
            var old = li.querySelector('.pipeline-caps');
            if (n.capillaries && n.capillaries.length) {
                var fresh = renderCapStack(n);
                if (old) li.replaceChild(fresh, old); else li.appendChild(fresh);
            } else if (old) { old.parentNode.removeChild(old); }
        }
    }

    // ---- the model FILLS THE FORM ---------------------------------------------------------------------
    // The schema questions are the FIELDS; the model's ANSWERS are the VALUES. The field (question) is stable
    // -- facetKey keys on it -- so the value swaps IN PLACE every heartbeat: the words pulse, vary more at
    // higher temperature, and refresh whenever the note text changes. Untrusted model, runtime owns the
    // fence: per answer, if it names a track the note doesn't name, it's blanked (never invents content).
    // Contract: window.CUE_MODELPASS(prompt, temp) -> Promise<string>, one answer per line, in field order.
    function buildFormPrompt(note) {
        // STEERING (light touch): the backstage headline (CUE_HEADLINE) rides in front as ONE short context
        // line -- no directive, so a dumber model can lean on it or ignore it without getting confused by it.
        var focus = (window.CUE_HEADLINE || '').trim();
        var lead = focus ? ('My current focus: ' + focus + '.\n\n') : '';
        // Mid models ECHO a fill-in template ("Fields:\n1...\nValues:") instead of filling it -- the
        // reply comes back as the schema, not values. So we DON'T hand it a template: crisp instruction,
        // then ONE worked example of the exact output (values only, one per line, in order), then the
        // note. The example is what stops the echo -- the model copies the shape it just saw.
        return lead + 'Label this work note so a search can find it later. Reply with EXACTLY three lines -- one '
            + 'value per line, in this order, nothing else (no labels, no numbers, no blank lines):\n'
            + 'line 1 = the gist (the essence, a few words)\n'
            + 'line 2 = tags (3-5 search terms, comma-separated; add obvious related terms the note does not state)\n'
            + 'line 3 = why it matters (worth keeping, a few words)\n\n'
            + 'Example note: "call Dana re Q3 budget"\n'
            + 'Q3 budget call with Dana\n'
            + 'Dana, Q3, budget, finance, planning, call\n'
            + 'lines up the Q3 financial plan\n\n'
            + 'Now do the same for this note:\n"' + String(note.body || '').trim() + '"';
    }
    function _cleanAnswer(line) { return String(line || '').replace(/^[\s\-*\d.)]+/, '').replace(/\s+/g, ' ').trim().slice(0, 80); }
    // The model often echoes the field label ("gist: X" / "tags -- Y"); strip it so the stored value is clean.
    function _stripFieldPrefix(a, field) {
        a = String(a || '').trim();
        var re = new RegExp('^' + field.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&') + '\\s*[:\\-—]+\\s*', 'i');
        return a.replace(re, '').trim();
    }
    var _neuralBusy = false;
    // Fill ONE note's form with the model. Returns whether its caps changed. The single in-browser engine
    // does one generation at a time, so runModelPass drives these SEQUENTIALLY -- firing them concurrently
    // only fills the first.
    function fillOne(n, tracks, temp) {
        var lockedKeys = {};
        (n.capillaries || []).forEach(function (c) { if (c.lock) lockedKeys[facetKey(c)] = 1; });
        var bodyLow = String(n.body || '').toLowerCase(), base = [{ rel: 'derived-from', to: n.id }];
        return Promise.resolve(window.CUE_MODELPASS(buildFormPrompt(n), temp)).then(function (text) {
            var answers = String(text || '').split('\n').map(_cleanAnswer).filter(Boolean);
            var priorByKey = {};
            (n.capillaries || []).forEach(function (c) { priorByKey[facetKey(c)] = c; });
            var filled = FIELD_SCHEMA.map(function (f, i) {          // the model's value fills each field, in order
                var prior = priorByKey['fill:' + f.k.toLowerCase()];
                // HELD (the model's soft commitment): carry the value, the model SKIPS it -- until it has been
                // held HOLD_TTL beats, then re-open to re-verify. (A locked field was already kept, above.)
                if (prior && prior.hold) {
                    var age = (prior._held || 0) + 1;
                    if (age < HOLD_TTL) { prior._held = age; return prior; }
                }
                var a = _stripFieldPrefix(answers[i] || '', f.k) || '…';
                var body = f.k + ' — ' + a;
                // convergence IS the hold call: a value unchanged from last beat is the model holding itself steady
                var stab = (prior && prior.body === body && a !== '…') ? ((prior._stab || 0) + 1) : 0;
                // EXPANSION is allowed in the text (tags add terms not in the note); only a CHAIN is fenced --
                // an edge forms only if the note AND the value name the same track, so no fabricated connections.
                var edges = base, low = a.toLowerCase();
                for (var name in tracks) { var ln = name.toLowerCase(); if (bodyLow.indexOf(ln) >= 0 && low.indexOf(ln) >= 0) { edges = base.concat([{ rel: 'ref', to: tracks[name] }]); break; } }
                var cap = _capTok(body, { heat: 120 + Math.round(temp * 40), recency: 255, salience: 170 }, edges, 'model');
                cap._stab = stab; cap.hold = stab >= HOLD_AT; cap._held = 0;
                return cap;
            });
            var byKey = {};
            (n.capillaries || []).forEach(function (c) {            // keep locked + non-model (anchors + unfilled fields)
                if (c.lock || c.author !== 'model') byKey[facetKey(c)] = c;
            });
            filled.forEach(function (c) { if (!lockedKeys[facetKey(c)]) byKey[facetKey(c)] = c; });   // the fill overrides its field
            var merged = Object.keys(byKey).map(function (k) { return byKey[k]; });
            var sig = capSig(merged);
            if (sig === n._capSig) return false;
            n.capillaries = merged; n._capSig = sig;
            return true;
        }).catch(function () { return false; });
    }
    // THE MODEL DRAIN -- a CONTINUOUS sequential churn through the op's query sequence. Every op is a series
    // of queries to run at all levels; the single engine works them ONE AT A TIME, back-to-back, and when it
    // reaches the end it rebuilds the sequence and churns again. The rate is EMERGENT: a short sequence (or a
    // fast model) churns fast, a long one churns slow -- that's fine, it self-paces. The heartbeat (the one
    // clock) just ENSURES the drain is running; it does NOT gate each query to a beat.
    var _draining = false, _queue = [], _qi = 0;
    function buildQueue() {
        // the op's query sequence. For now: every fillable note. (All levels -- track / horizon / other op
        // queries -- plug in here, in heat/priority order, and they ride the same drain.)
        return allNotes().filter(function (n) { return String(n.body || '').trim(); });
    }
    function startDrain() {
        if (_draining || !window.CUE_MODELPASS || !_live()) return;
        _draining = true;
        drainStep();
    }
    function drainStep() {
        if (!window.CUE_MODELPASS || !_live()) { _draining = false; return; }   // a gate closed -> stop draining
        if (_qi >= _queue.length) { _queue = buildQueue(); _qi = 0; }           // reached the end -> rebuild + churn again
        if (!_queue.length) { _draining = false; return; }
        var n = _queue[_qi++], tracks = trackNameMap();
        var temp = typeof window.CUE_TEMP === 'number' ? window.CUE_TEMP : 0;
        fillOne(n, tracks, temp).then(function (changed) {
            if (changed) { refreshCapStacks(); flashUnlocked(); renderVpool(); }   // render each as it fills -> the cloud churns
            setTimeout(drainStep, 0);                               // back-to-back; the generation time IS the pace
        });
    }

    function heartbeat() {
        if (_isEditingNotes() || _capEditing()) return;      // never regen under an active edit
        _beat++;
        _nextAt = Date.now() + HEARTBEAT_MS;
        var tracks = trackNameMap();
        allNotes().forEach(function (n) {                    // anchors + STABLE schema only -- questions hold still
            n.capillaries = regenCaps(n, tracks);
            n._capSig = capSig(n.capillaries);
        });
        refreshCapStacks();                                  // re-render every tick so the regen is VISIBLE
        renderHorizon();                                     // recompose the horizon from the live (potential) read
        flashHorizon();
        renderVpool();                                       // churn the living cloud (decay advances each beat)
        flashUnlocked();                                     // pulse the unlocked fields; locked stay still
        flashBand();
        paintBand('regen');
        startDrain();                                        // ensure the continuous model drain is running (self-paced)
        // ONE CLOCK: the live substrate pull rides the heartbeat (one pull per pulse), not a rogue 20s timer.
        // Carries caps across the reload (so fills never flash); the fresh substrate renders on the NEXT beat.
        if (cueToken()) loadSubstrate().catch(function () {});
    }

    var HB_MIN = 10000, HB_MAX = 90000;          // interval bounds: hot (fast) .. cool (slow)
    var _hbTimer = null;
    function intervalFromTemp(t) { t = Math.max(0, Math.min(100, t)); return Math.round(HB_MAX - (t / 100) * (HB_MAX - HB_MIN)); }
    function tempFromInterval(ms) { return Math.round((HB_MAX - ms) / (HB_MAX - HB_MIN) * 100); }

    // The header band: a 3-zone structure. LEFT (first-class) = two-tier heartbeat STATUS + the dial.
    // RIGHT (gated) = the pair pill + Push, adopted in via adoptHeaderControls (pill lives in cue-pair.js,
    // Push is static markup in the today section; both get relocated into .pph-right).
    function ensureHeartbeatBand() {
        var el = document.getElementById('pipeline-heartbeat');
        if (!el) {
            el = document.createElement('div');
            el.id = 'pipeline-heartbeat';
            el.className = 'pipeline-heartbeat';
            // LEFT -- first-class: status (two-tier) + dial
            var left = document.createElement('div'); left.className = 'pph-left';
            var status = document.createElement('div'); status.className = 'pph-status';
            var main = document.createElement('div'); main.className = 'pph-status__main';
            var heart = document.createElement('i'); heart.className = 'pph-status__heart'; heart.textContent = '♥';
            var time = document.createElement('span'); time.className = 'pph-status__time';
            main.appendChild(heart); main.appendChild(time);
            var sub = document.createElement('div'); sub.className = 'pph-status__sub';
            status.appendChild(main); status.appendChild(sub);
            var slider = document.createElement('input');
            slider.type = 'range';
            slider.className = 'pipeline-heartbeat__slider slider__input';   // Haberdash slider class + Spectra accent
            slider.min = '0'; slider.max = '100'; slider.step = '1';
            slider.value = String(tempFromInterval(HEARTBEAT_MS));
            slider.title = 'update rate / generative temperature -- slide down for fewer updates (cooler)';
            slider.setAttribute('aria-label', 'heartbeat rate / generative temperature');
            slider.addEventListener('input', function () { setTemp(Number(slider.value)); });
            left.appendChild(status); left.appendChild(slider);
            // RIGHT -- gated cluster: pill + push get adopted here
            var right = document.createElement('div'); right.className = 'pph-right';
            el.appendChild(left); el.appendChild(right);
            document.body.appendChild(el);
        }
        return el;
    }
    // Relocate the pair pill (cue-pair.js) and Push (today section) into the header's right zone. Idempotent
    // (appendChild on an already-adopted node is a no-op reparent), so it's safe to call on load, on pair, etc.
    // -- which also makes it load-order-proof: whichever created-later node is picked up on the next call.
    function adoptHeaderControls() {
        var el = ensureHeartbeatBand();
        var right = el.querySelector('.pph-right');
        if (!right) return;
        var pill = document.getElementById('cuepair-pill');
        if (pill && pill.parentNode !== right) right.appendChild(pill);
        var push = document.querySelector('[data-role="snapshot-push"]');
        if (push && push.parentNode !== right) right.appendChild(push);
    }
    function paintBand(tag) {
        var el = ensureHeartbeatBand();
        var time = el.querySelector('.pph-status__time');
        var sub = el.querySelector('.pph-status__sub');
        if (!_live()) {                                        // inert until paired -- no live pulse without the runtime
            // unpaired: "heartbeat on pair" wide; collapses to "HB" at the narrowest (no number to show)
            if (time) time.innerHTML = '<span class="pph-status__full">heartbeat on pair</span><span class="pph-status__short">hb</span>';
            if (sub) sub.textContent = 'pair your node to start the pulse';
            return;
        }
        var remain = Math.max(0, Math.ceil((_nextAt - Date.now()) / 1000));
        // paired: "next in Ns" wide; the "next in " prefix drops at the narrowest -> just "Ns"
        if (time) time.innerHTML = '<span class="pph-status__full">next in </span>' + remain + 's';
        if (sub) sub.textContent = 'regen #' + _beat + ' · every ' + Math.round(HEARTBEAT_MS / 1000) + 's · live'
            + (tag && tag !== 'regen' ? ' · ' + tag : '');
    }
    function flashBand() {
        var el = ensureHeartbeatBand();
        var heart = el.querySelector('.pph-status__heart');   // pulse the heart, not the whole bar
        if (!heart) return;
        heart.classList.remove('is-beat'); void heart.offsetWidth; heart.classList.add('is-beat');
    }
    // Pulse the unlocked caps so the regen is VISIBLE each tick (content may be identical -- the pulse IS the
    // signal that it ran). Locked caps do not pulse: frozen is still, alive is moving.
    function flashUnlocked() {
        var items = document.querySelectorAll('.pipeline-cap:not(.is-locked)');
        for (var i = 0; i < items.length; i++) {
            var el = items[i];
            el.classList.remove('is-fresh'); void el.offsetWidth; el.classList.add('is-fresh');
        }
    }
    function flashHorizon() {
        var t = document.querySelector('[data-horizon-text]');
        if (!t) return;
        t.classList.remove('is-fresh'); void t.offsetWidth; t.classList.add('is-fresh');
    }
    function stopHeartbeat() { if (_hbTimer) { clearInterval(_hbTimer); _hbTimer = null; } }
    function restartHeartbeat() {
        if (_hbTimer) clearInterval(_hbTimer);
        _hbTimer = _live() ? setInterval(heartbeat, HEARTBEAT_MS) : null;   // the pulse runs ONLY while live (the surface is animated by the runtime)
    }
    // Reflect pairing on the band: live -> running pulse + enabled dial; off -> stopped, dial disabled, "on pair" hint.
    function updateBandState() {
        var el = ensureHeartbeatBand();
        var live = _live();
        el.classList.toggle('is-off', !live);
        var slider = el.querySelector('.pipeline-heartbeat__slider');
        if (slider) {
            slider.disabled = !live;
            slider.title = live ? 'update rate / generative temperature -- slide down for fewer updates (cooler)'
                                : 'pair your node to start the heartbeat';
        }
        if (live) restartHeartbeat(); else stopHeartbeat();
        paintBand();
    }
    // The slider IS generative temperature: high = hot/frequent regen, low = cool/rare. window.CUE_TEMP
    // (0..1) is exposed so the runtime model-pass can read the same dial as its sampling temperature.
    function setTemp(t) {
        HEARTBEAT_MS = intervalFromTemp(t);
        window.CUE_TEMP = Math.max(0, Math.min(100, t)) / 100;
        try { localStorage.setItem('pipeline-hb-temp', String(t)); } catch (e) {}
        _nextAt = Date.now() + HEARTBEAT_MS;
        restartHeartbeat();
        paintBand('temp ' + Math.round(t));
    }

    function startHeartbeat() {
        var saved = null;
        try { saved = localStorage.getItem('pipeline-hb-temp'); } catch (e) {}
        if (saved !== null && saved !== '') HEARTBEAT_MS = intervalFromTemp(Number(saved));
        window.CUE_TEMP = tempFromInterval(HEARTBEAT_MS) / 100;
        _nextAt = Date.now() + HEARTBEAT_MS;
        ensureHeartbeatBand();
        adoptHeaderControls();                                // pull the pair pill + Push into the header's right zone
        updateBandState();                                   // start the pulse + enable the dial ONLY if live; else the "on pair" hint
        setInterval(function () { paintBand(); }, 1000);     // the persistent countdown (paints the hint when off)
        setInterval(function () { try { rotateVpool(); } catch (e) {} }, 1500);   // the word-cloud rotation (display churn)
        window.addEventListener('load', adoptHeaderControls); // load-order safety: catch the pill if cue-pair.js ran late
        window.addEventListener('cue:paired', function () { _loadBank(); renderVpool(); updatePushVisibility(); adoptHeaderControls(); updateBandState(); });   // swap demo -> live pool; keep Push homed; start the pulse
        window.addEventListener('cue:unpaired', function () { updatePushVisibility(); adoptHeaderControls(); updateBandState(); });   // card out -> Push hides, pulse stops, dial disables
        // Tap the narrow routine chip -> expand/collapse that row's week. Delegated (rows re-render each beat),
        // and the choice is remembered in _routineExpanded so a regen doesn't snap it shut.
        document.addEventListener('click', function (ev) {
            var ex = (ev.target && ev.target.closest) ? ev.target.closest('[data-routine-expand]') : null;
            if (!ex) return;
            var li = ex.closest('.pipeline-routine'); if (!li) return;
            var id = li.getAttribute('data-routine-id');
            var on = li.classList.toggle('is-expanded');
            if (id) _routineExpanded[id] = on ? 1 : 0;
        });
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startHeartbeat);
    else startHeartbeat();

    var _routineExpanded = {};   // routine id -> expanded? (the narrow collapse chip; persists across re-render in a session)
    function renderRoutines() {
        var s = state.substrate;
        var list = document.querySelector('[data-routines-list]');
        var empty = document.querySelector('[data-routines-empty]');
        if (!list) return;
        if (_isEditingNotes()) return;   // don't clobber a note the user is composing
        list.innerHTML = '';

        var routines = s.routines || [];
        if (routines.length === 0) {
            if (empty) empty.hidden = false;
            return;
        }
        if (empty) empty.hidden = true;

        // Day-of-week header strip from the first routine's days.
        list.appendChild(renderRoutineHeader(routines[0].days || []));

        for (var i = 0; i < routines.length; i++) {
            list.appendChild(renderRoutineRow(routines[i]));
        }
    }

    function renderRoutineHeader(days) {
        var li = document.createElement('li');
        li.className = 'pipeline-routine pipeline-routine--header';
        li.setAttribute('aria-hidden', 'true');
        var row = document.createElement('div');
        row.className = 'pipeline-routine__row';

        var dot = document.createElement('span');
        dot.className = 'pipeline-routine__color-dot';
        dot.style.visibility = 'hidden';
        row.appendChild(dot);

        row.appendChild(document.createElement('span')); // name slot empty

        var dots = document.createElement('div');
        dots.className = 'pipeline-routine__dots';
        for (var i = 0; i < days.length; i++) {
            var d = days[i];
            var head = document.createElement('span');
            head.className = 'pipeline-routine__dayhead text-tertiary font-sm'
                + (d.is_today ? ' pipeline-routine__dayhead--today' : '');
            head.innerHTML = '<span class="pipeline-routine__weekday">' + escapeHTML(d.weekday) + '</span>'
                + '<span class="pipeline-routine__daynum">' + escapeHTML(dayNum(d.iso)) + '</span>';
            dots.appendChild(head);
        }
        row.appendChild(dots);

        var actions = document.createElement('div');
        actions.className = 'pipeline-routine__actions';
        row.appendChild(actions);

        // the single narrow "today" header -- sits in the dot column (col 2), centered over the day-dots.
        var todayHead = document.createElement('span');
        todayHead.className = 'pipeline-routine__today-head';
        todayHead.textContent = 'today';
        row.appendChild(todayHead);

        li.appendChild(row);
        return li;
    }

    function dayNum(iso) {
        if (!iso) return '';
        var parts = iso.split('-');
        return parts.length === 3 ? parts[2] : '';
    }

    function renderRoutineRow(r) {
        var li = document.createElement('li');
        li.className = 'pipeline-routine';
        li.style.setProperty('--routine-color', r.hex || '#888');
        li.setAttribute('data-routine-id', r.id);

        var row = document.createElement('div');
        row.className = 'pipeline-routine__row';

        row.innerHTML = ''
            + '<span class="pipeline-routine__color-dot pipeline-routine__drag-handle" title="Drag to reorder" draggable="true" aria-hidden="true"></span>'
            + '<span class="pipeline-routine__name"></span>'
            + '<div class="pipeline-routine__dots" data-routine-dots></div>'
            + '<div class="pipeline-routine__actions">'
            +   '<span class="pipeline-reorder" aria-hidden="false">'
            +     '<button type="button" class="pipeline-reorder__btn" data-reorder-up title="Move up">&#x25B2;</button>'
            +     '<button type="button" class="pipeline-reorder__btn" data-reorder-down title="Move down">&#x25BC;</button>'
            +   '</span>'
            +   '<span class="pipeline-routine__notes-count text-tertiary font-sm" data-notes-count>'
            +     '<span aria-hidden="true">&#x1F4DD;</span> ' + ((r.notes && r.notes.length) || 0)
            +   '</span>'
            +   '<button type="button" class="pipeline-icon-btn" data-routine-edit><span aria-hidden="true">&#x270F;&#xFE0F;</span></button>'
            +   '<button type="button" class="pipeline-icon-btn" data-routine-delete><span aria-hidden="true">&#x1F5D1;</span></button>'
            + '</div>';

        var nameEl = row.querySelector('.pipeline-routine__name');
        var nameDisp = document.createElement('span');
        nameDisp.setAttribute('data-routine-name-display', '');
        nameDisp.textContent = r.name;
        nameEl.appendChild(nameDisp);
        var rrename = document.createElement('button');
        rrename.type = 'button'; rrename.className = 'pipeline-rename-btn';
        rrename.setAttribute('data-routine-rename', ''); rrename.title = 'Rename';
        rrename.innerHTML = '&#x270F;&#xFE0F;';
        nameEl.appendChild(rrename);
        li.setAttribute('data-routine-name', r.name);
        // raw identity moves OUT of the name into a semantic <dl> on the panel below (see li build)

        var dotsContainer = row.querySelector('[data-routine-dots]');
        var days = r.days || [];
        for (var i = 0; i < days.length; i++) {
            dotsContainer.appendChild(renderRoutineDay(r, days[i]));
        }
        // Narrow-collapse controls (CSS-hidden until --narrow 34rem):
        //   chip = today's dot -- tapping CYCLES today's state, exactly like any dot in the full strip
        //          (consistent metaphor; a dot toggles, it does not expand).
        //   frac = the done/committed count AND the week expander -- tapping it swaps the 7-day grid in.
        // The expand lives on the fraction, not the dot, so a tap on the dot never surprises with a sprite.
        var ts = r.today_state;
        var chipState = (ts === 'done' || ts === 'committed' || ts === 'potential') ? ts : '';
        var todayIso = '';
        for (var ti = 0; ti < days.length; ti++) { if (days[ti].is_today) { todayIso = days[ti].iso; break; } }
        var chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'pipeline-routine__chip pipeline-routine__dot pipeline-routine__dot--today';
        chip.setAttribute('data-routine-dot', '');
        chip.setAttribute('data-routine-id', r.id);
        chip.setAttribute('data-date', todayIso);
        chip.setAttribute('data-state', chipState);
        chip.setAttribute('aria-label', 'toggle today for ' + r.name);
        chip.innerHTML = '<span class="pipeline-routine__dot-inner" aria-hidden="true"></span>';
        var frac = document.createElement('button');
        frac.type = 'button';
        frac.className = 'pipeline-routine__frac';
        frac.setAttribute('data-routine-expand', '');
        // done / total-commitments, where commitments = fulfilled (done) + still-committed days.
        // (states are mutually exclusive, so committed_count excludes done -- sum them for the total.)
        var doneN = r.done_count || 0;
        var commitTotal = doneN + (r.committed_count || 0);
        frac.setAttribute('aria-label', doneN + ' of ' + commitTotal + ' committed days done for ' + r.name + ' -- tap to show the week');
        frac.innerHTML = doneN + '/' + commitTotal
            + ' <span class="pipeline-routine__frac-caret" aria-hidden="true">&#x2304;</span>';
        row.appendChild(chip); row.appendChild(frac);   // narrow: today-dot (col 2) + fraction/expander (col 3)
        if (_routineExpanded[r.id]) li.classList.add('is-expanded');

        li.appendChild(row);

        var rpairs = [['id', r.id], ['hex', r.hex], ['today', r.today_state || '(none)'],
            ['done', r.done_count], ['committed', r.committed_count], ['potential', r.potential_count]];
        if (r.token) {
            var rt = r.token, rax = rt.axes || {};
            rpairs = rpairs.concat([['kind', rt.kind], ['body', rt.body], ['value', rt.value],
                ['heat', rax.heat], ['recency', rax.recency], ['salience', rax.salience],
                ['ttl', (rt.ttl === null ? 'salted' : rt.ttl)], ['author', rt.author]]);
        }
        li.appendChild(renderSubstratePanel('substrate.json · routines', rpairs));

        // Notes panel
        var notesPanel = document.createElement('div');
        notesPanel.className = 'pipeline-notes pipeline-routine__notes';
        notesPanel.setAttribute('data-node-type', 'routine');
        notesPanel.setAttribute('data-node-id', r.id);
        var notesList = document.createElement('ul');
        notesList.className = 'pipeline-notes__list';
        notesList.setAttribute('data-notes-list', '');
        var notes = r.notes || [];
        for (var j = 0; j < notes.length; j++) {
            notesList.appendChild(renderNote(notes[j]));
        }
        notesPanel.appendChild(notesList);

        var notesForm = document.createElement('form');
        notesForm.className = 'pipeline-notes__form';
        notesForm.setAttribute('data-notes-form', '');
        notesForm.innerHTML = ''
            + '<span class="pipeline-notes__bullet" aria-hidden="true">+</span>'
            + '<input type="text" name="body" class="pipeline-notes__input" placeholder="note" aria-label="New note" required>';
        notesPanel.appendChild(notesForm);
        li.appendChild(notesPanel);

        return li;
    }

    function renderRoutineDay(r, day) {
        var cell = document.createElement('span');
        cell.className = 'pipeline-routine__day-cell';

        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pipeline-routine__dot' + (day.is_today ? ' pipeline-routine__dot--today' : '');
        btn.setAttribute('data-routine-dot', '');
        btn.setAttribute('data-routine-id', r.id);
        btn.setAttribute('data-date', day.iso);
        btn.setAttribute('data-state', day.state || '');
        btn.setAttribute('aria-label', r.name + ' on ' + day.weekday + ' ' + dayNum(day.iso)
            + (day.state ? ': ' + day.state : ''));
        btn.innerHTML = '<span class="pipeline-routine__dot-inner" aria-hidden="true"></span>';
        cell.appendChild(btn);

        var label = document.createElement('label');
        label.className = 'pipeline-routine__day-select-label';
        label.innerHTML = '<span class="semantic-only">' + escapeHTML(day.weekday + ' ' + dayNum(day.iso)) + '</span>';
        var sel = document.createElement('select');
        sel.className = 'pipeline-routine__day-select';
        sel.setAttribute('data-routine-select', '');
        sel.setAttribute('data-routine-id', r.id);
        sel.setAttribute('data-date', day.iso);
        sel.setAttribute('aria-label', r.name + ' on ' + day.weekday + ' ' + dayNum(day.iso));
        var states = [
            ['', '(none)'],
            ['potential', 'potential'],
            ['committed', 'committed'],
            ['done', 'done']
        ];
        for (var i = 0; i < states.length; i++) {
            var opt = document.createElement('option');
            opt.value = states[i][0];
            opt.textContent = states[i][1];
            if (states[i][0] === (day.state || '')) opt.selected = true;
            sel.appendChild(opt);
        }
        label.appendChild(sel);
        cell.appendChild(label);

        return cell;
    }

    function renderMutedRoutines() {
        var s = state.substrate;
        var section = document.querySelector('[data-muted-routines-section]');
        var list = document.querySelector('[data-muted-routines-list]');
        var count = document.querySelector('[data-muted-routines-count]');
        if (!section || !list) return;
        var muted = s.muted_routines || [];
        if (muted.length === 0) {
            section.hidden = true;
            return;
        }
        section.hidden = false;
        if (count) count.textContent = String(muted.length);
        list.innerHTML = '';
        for (var i = 0; i < muted.length; i++) {
            var li = document.createElement('li');
            li.className = 'pipeline-routine pipeline-routine--muted';
            li.setAttribute('data-routine-id', muted[i].id);
            li.innerHTML = ''
                + '<div class="pipeline-routine__row">'
                +   '<span class="pipeline-routine__name text-tertiary">' + escapeHTML(muted[i].name) + '</span>'
                +   '<span></span>'
                +   '<div class="pipeline-routine__actions"></div>'
                + '</div>';
            list.appendChild(li);
        }
    }

    function renderMutedTracks() {
        var s = state.substrate;
        var section = document.querySelector('[data-muted-tracks-section]');
        var list = document.querySelector('[data-muted-tracks-list]');
        if (!section || !list) return;
        var muted = (s.projects || []).filter(function (p) { return p.muted; });
        if (muted.length === 0) {
            section.hidden = true;
            return;
        }
        section.hidden = false;
        list.innerHTML = '';
        for (var i = 0; i < muted.length; i++) {
            var t = muted[i];
            var li = document.createElement('li');
            li.className = 'pipeline-muted-paragraph__item';
            li.style.setProperty('--track-color', t.hex || '#888');
            li.innerHTML = ''
                + '<span class="pipeline-track__dot" aria-hidden="true"></span>'
                + '<span class="pipeline-muted-paragraph__name"></span>'
                + '<span class="semantic-only text-tertiary font-sm"></span>';
            li.querySelector('.pipeline-muted-paragraph__name').textContent = t.name;
            li.querySelector('.semantic-only').textContent =
                '— tag: ' + t.tag + ', hex: ' + t.hex;
            list.appendChild(li);
        }
    }

    // A pool token -> a CLEAN short fact, or null if it's noise. Facts are short "key: value"; internal
    // delta/card chatter and prose blobs are not what you're "holding" -- they're pool exhaust, filtered out.
    function _holdClean(tok) {
        var label = String(tok.label || '').replace(/\*+/g, '').trim();
        var val = String(tok.value || '').trim();
        var sum = String(tok.summary || '').trim();
        if (/\[?card\]?|no baseline|pipeline surface|next \d+ days|delta/i.test(label + ' ' + sum)) return null;
        var text = val ? (label + ': ' + val) : (label || sum);
        text = text.replace(/\s+/g, ' ').trim();
        if (!text || text.length > 60) return null;   // a thing you're holding is a short fact, not a paragraph
        return text;
    }
    // "You're holding" removed entirely -- its facts live in the V-Pool cloud; _holdClean (above) still
    // feeds that cloud. No renderHolding.

    // Bands are folded into HORIZON (the near/mid/long narrative) now -- keep the container hidden.
    function renderBands() {
        var container = document.querySelector('[data-bands-container]');
        if (container) { container.innerHTML = ''; container.hidden = true; }
    }

    function renderBandSection(key, band) {
        var section = document.createElement('section');
        section.className = 'list-card mb-md';
        section.setAttribute('aria-label', band.label || key);

        var header = document.createElement('div');
        header.className = 'list-card__header pipeline-band__header';
        header.innerHTML = ''
            + '<h2 class="list-card__title font-sm text-tertiary"></h2>'
            + '<span class="pipeline-band__right"></span>';
        header.querySelector('h2').textContent = band.label || key;

        var right = header.querySelector('.pipeline-band__right');
        if (band.weather_aggregate) {
            var wa = band.weather_aggregate;
            var w = document.createElement('span');
            w.className = 'pipeline-band__weather';
            w.title = (wa.desc || '');
            w.innerHTML = ''
                + '<span class="pipeline-band__weather-glyph" aria-hidden="true"></span>'
                + '<span class="pipeline-band__weather-temp"></span>';
            w.querySelector('.pipeline-band__weather-glyph').textContent = weatherEmoji(wa.desc);
            w.querySelector('.pipeline-band__weather-temp').textContent = wa.high + '°/' + wa.low + '°F';
            right.appendChild(w);
        }
        section.appendChild(header);

        var list = document.createElement('ul');
        list.className = 'list-card__list';
        for (var i = 0; i < band.items.length; i++) {
            list.appendChild(renderBandItem(band.items[i]));
        }
        section.appendChild(list);
        return section;
    }

    function renderBandItem(item) {
        var li = document.createElement('li');
        li.className = 'list-card__item pipeline-row';
        li.style.setProperty('--item-color', proximityColor(item));
        li.setAttribute('data-band', item.bucket_label || 'dateless');

        var body = document.createElement('span');
        body.className = 'pipeline-row__body';
        var title = document.createElement('span');
        title.className = 'list-card__item-title';
        title.textContent = item.title || '';
        body.appendChild(title);

        var subtitle = document.createElement('span');
        subtitle.className = 'list-card__item-subtitle';
        var subParts = [];
        if (item.bucket_label) subParts.push(item.bucket_label);
        if (item.date) subParts.push(item.date);
        if (item.time) subParts.push(item.time);
        if (item.weather) {
            subParts.push(item.weather.high_f + '°/' + item.weather.low_f + '° ' + (item.weather.desc || ''));
        }
        subtitle.textContent = subParts.join(' · ');
        body.appendChild(subtitle);

        li.innerHTML = '<span class="pipeline-row__stripe" aria-hidden="true"></span>';
        li.appendChild(body);

        var meta = document.createElement('span');
        meta.className = 'pipeline-row__meta';
        if (item.project) {
            var chip = document.createElement('span');
            chip.className = 'pipeline-track__chip';
            var track = findProjectByName(item.project);
            if (track) {
                chip.style.setProperty('--track-color', track.hex || '#888');
                chip.title = 'Project: ' + track.name;
            }
            chip.innerHTML = '<span class="pipeline-track__dot" aria-hidden="true"></span>'
                + escapeHTML(item.project);
            meta.appendChild(chip);
        }
        li.appendChild(meta);
        return li;
    }

    function findProjectByName(name) {
        if (!state.substrate || !state.substrate.projects) return null;
        var ps = state.substrate.projects;
        for (var i = 0; i < ps.length; i++) {
            if (ps[i].name === name) return ps[i];
        }
        return null;
    }

    function proximityColor(item) {
        // Synthesize a color from days_out so the stripe carries a hint of
        // proximity. Same intent as the live --item-color injected by app.py.
        var d = (item && typeof item.days_out === 'number') ? item.days_out : 30;
        if (d <= 0) return '#D65A51';
        if (d <= 3) return '#D6A351';
        if (d <= 7) return '#D6CB51';
        if (d <= 14) return '#7CC242';
        if (d <= 30) return '#268FD8';
        return '#7951D6';
    }

    function weatherEmoji(desc) {
        if (!desc) return '☀️';
        desc = String(desc).toLowerCase();
        if (desc.indexOf('rain') !== -1) return '☔';
        if (desc.indexOf('snow') !== -1) return '❄️';
        if (desc.indexOf('storm') !== -1) return '⛈️';
        if (desc.indexOf('partly') !== -1) return '⛅';
        if (desc.indexOf('cloud') !== -1) return '☁️';
        if (desc.indexOf('clear') !== -1 || desc.indexOf('sunny') !== -1) return '☀️';
        return '☁️';
    }

    // HORIZON -- a description of your CURRENT POSITION in the world, as accurate as possible.
    // DETERMINISTIC BASE (always, instant): where you are in time + what's immediately around + the
    // near/mid/long shape + what you're working on. If the sandbox has composed a grounded prose pass
    // (substrate.position), PREFER it -- but that pass is async + optional, so a flaky/absent model just
    // leaves the base standing. Degrade by construction: the model only ever UPGRADES, never breaks.
    // ---- HORIZON, recomposed from the POOL ------------------------------------------------------------
    // The horizon is no longer a static field -- it is composed from the live token pool every heartbeat.
    // Dated tokens bucket into near/week/month; the hot magnets become "working on"; the stickiest open
    // questions (the chain-hooks) surface as "open", each resolving to the rich track it points at. Future-
    // focused, with a short recent-history intro. Deterministic base; the model-pass prose (s.position) wins.
    function trackNameById(id) {
        var s = state.substrate || {}, hit = null;
        (s.projects || []).forEach(function (p) { if (p.tag === id) hit = p.name; });
        (s.routines || []).forEach(function (r) { if (r.id === id) hit = r.name; });
        return hit;
    }
    function poolMagnets() {
        var s = state.substrate || {}, out = [];
        (s.projects || []).forEach(function (p) { if (p && p.name && !p.muted) out.push({ name: p.name, heat: trackToken(p).axes.heat }); });
        (s.routines || []).forEach(function (r) { if (r && r.name && r.token) out.push({ name: r.name, heat: (r.token.axes || {}).heat || 0 }); });
        return out.sort(function (a, b) { return b.heat - a.heat; });
    }
    function poolDated(now) {
        var s = state.substrate || {}, out = [], bands = s.bands || {};
        ['this_week', 'next_week', 'near', 'mid'].forEach(function (k) {
            (((bands[k] || {}).items) || []).forEach(function (it) {
                if (it && it.title) out.push({ title: it.title, date: it.date, time: it.time, days_out: (typeof it.days_out === 'number' ? it.days_out : null) });
            });
        });
        (s.horizon || []).forEach(function (h) { if (h && h.title) out.push({ title: h.title, date: h.date, days_out: 99 }); });
        allNotes().forEach(function (n) {               // the pool's OWN dated tokens (date: capillaries)
            (n.capillaries || []).forEach(function (c) {
                if (String(c.body || '').indexOf('date: ') === 0)
                    out.push({ title: (n.body || '').slice(0, 44), date: c.body.slice(6).trim(), days_out: null });
            });
        });
        out.forEach(function (e) {
            if (e.days_out == null) { var t = Date.parse((e.date || '') + 'T' + (e.time || '00:00')); e.days_out = isNaN(t) ? 99 : Math.round((t - now) / 86400000); }
        });
        return out;
    }
    function poolQuestions() {
        var out = [];
        allNotes().forEach(function (n) {
            (n.capillaries || []).forEach(function (c) {
                var b = String(c.body || ''), d = b.indexOf(' — ');
                if (d <= 0) return;                          // form fills only
                var a = b.slice(d + 3).trim(); if (!a || a === '…') return;   // skip unfilled fields
                var ref = (c.edges || []).filter(function (e) { return e.rel === 'ref'; })[0];
                if (!c.lock && !ref) return;                 // Horizon surfaces only LOCKED or CHAINED fills
                out.push({ q: a, lock: c.lock ? 1 : 0, sal: (c.axes || {}).salience || 0, ref: ref ? ref.to : null });
            });
        });
        // user-signal (locked) first, then chain-bearing, then stickiest
        return out.sort(function (a, b) { return (b.lock - a.lock) || ((b.ref ? 1 : 0) - (a.ref ? 1 : 0)) || (b.sal - a.sal); });
    }
    function composeHorizonFromPool(now) {
        var evs = poolDated(now), near = [], week = [], month = [];
        evs.forEach(function (e) { var d = e.days_out; if (d <= 0) near.push(e); else if (d <= 6) week.push(e); else if (d <= 31) month.push(e); });
        var mags = poolMagnets(), qs = poolQuestions();
        var nd = new Date(now), hr = nd.getHours();
        var part = hr < 5 ? 'Late night' : hr < 12 ? 'Morning' : hr < 17 ? 'Afternoon' : hr < 21 ? 'Evening' : 'Night';
        var lines = [];
        var notes = allNotes().filter(function (n) { return n.created_at; }).sort(function (a, b) { return a.created_at < b.created_at ? 1 : -1; });
        if (notes.length) lines.push('Lately — ' + (notes[0].body || '').slice(0, 60) + '.');     // recent intro
        lines.push(part + ', ' + nd.toLocaleDateString(undefined, { weekday: 'long' }) +
            (near.length ? ' — right now: ' + near.map(function (e) { return e.title; }).join(' · ')
                         : ' — nothing on the clock right now') + '.');
        if (week.length) lines.push('This week — ' + week.map(function (e) { return e.title; }).join(' · ') + '.');
        if (month.length) lines.push('This month — ' + month.map(function (e) { return e.title; }).join(' · ') + '.');
        if (mags.length) lines.push('Working on — ' + mags.slice(0, 6).map(function (m) { return m.name; }).join(' · ') + '.');
        if (qs.length) lines.push('Open — ' + qs.slice(0, 2).map(function (q) {
            var who = q.ref ? trackNameById(q.ref) : null;
            return q.q + (who ? ' → ' + who : '');
        }).join(' · '));
        return lines;
    }

    function renderHorizon() {
        var s = state.substrate || {};
        var section = document.querySelector('[data-horizon-section]');
        var text = document.querySelector('[data-horizon-text]');
        if (!section || !text) return;
        var prose = typeof s.position === 'string' ? s.position.trim() : '';   // model-pass prose still wins
        if (prose) { section.hidden = false; text.textContent = prose; return; }
        var lines = composeHorizonFromPool(Date.now());
        if (!lines.length) { section.hidden = true; return; }
        section.hidden = false;
        text.innerHTML = lines.map(function (l) {
            return String(l).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        }).join('<br>');
    }

    function formatShortDate(iso) {
        if (!iso) return '';
        var d = new Date(iso + 'T12:00:00');
        var months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
        return months[d.getMonth()] + ' ' + d.getDate();
    }

    function renderDateless() {
        var s = state.substrate;
        var section = document.querySelector('[data-dateless-section]');
        var list = document.querySelector('[data-dateless-list]');
        if (!section || !list) return;
        var items = s.dateless || [];
        if (items.length === 0) {
            section.hidden = true;
            return;
        }
        section.hidden = false;
        list.innerHTML = '';
        for (var i = 0; i < items.length; i++) {
            list.appendChild(renderBandItem(items[i]));
        }
    }

    function renderDayLanes() {
        var s = state.substrate;
        var grid = document.querySelector('[data-day-lanes-grid]');
        if (!grid) return;
        grid.innerHTML = '';

        // Build 14 lane buckets keyed by ISO date starting from substrate.today.
        var startIso = s.today;
        if (!startIso) return;
        // `today` is ISO (YYYY-MM-DD) from the fixture, but a GMT string ("Tue, 15 Dec 2026 00:00:00 GMT")
        // from the live engine. Parse either; a bare ISO date gets local-noon to dodge TZ edges. Guard the
        // result -- an unparseable date must SKIP the lanes, never throw and kill the whole renderAll.
        var startDate = new Date(/^\d{4}-\d{2}-\d{2}$/.test(String(startIso)) ? (startIso + 'T12:00:00') : startIso);
        if (isNaN(startDate.getTime())) return;
        var startDayIso = startDate.toISOString().substring(0, 10);   // today as ISO, for the lane highlight

        // Collect all band items keyed by date.
        var byDate = {};
        var bandKeys = ['this_week', 'next_week', 'near', 'mid'];
        for (var b = 0; b < bandKeys.length; b++) {
            var band = (s.bands || {})[bandKeys[b]];
            if (!band || !band.items) continue;
            for (var i = 0; i < band.items.length; i++) {
                var it = band.items[i];
                if (!it.date) continue;
                if (!byDate[it.date]) byDate[it.date] = [];
                byDate[it.date].push(it);
            }
        }

        var WEEKDAYS = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
        for (var k = 0; k < 14; k++) {
            var d = new Date(startDate.getTime() + k * 24 * 3600 * 1000);
            var iso = d.toISOString().substring(0, 10);
            var lane = document.createElement('div');
            lane.className = 'pipeline-lane';
            if (iso === startDayIso) lane.classList.add('pipeline-lane--today');
            lane.innerHTML = ''
                + '<div class="pipeline-lane__head">'
                +   '<span class="pipeline-lane__weekday">' + WEEKDAYS[d.getDay()] + '</span>'
                +   '<span class="pipeline-lane__daynum">' + d.getDate() + '</span>'
                + '</div>'
                + '<ul class="pipeline-lane__items"></ul>';
            var ul = lane.querySelector('.pipeline-lane__items');
            var entries = byDate[iso] || [];
            for (var e = 0; e < entries.length; e++) {
                var it = entries[e];
                var li = document.createElement('li');
                li.className = 'pipeline-lane__item';
                li.style.setProperty('--item-color', proximityColor(it));
                li.title = it.title || '';
                var link = document.createElement('span');
                link.className = 'pipeline-lane__item-link';
                if (it.time) {
                    var t = document.createElement('span');
                    t.className = 'pipeline-lane__time';
                    t.textContent = it.time;
                    link.appendChild(t);
                }
                var tt = document.createElement('span');
                tt.className = 'pipeline-lane__title';
                tt.textContent = it.title || '';
                link.appendChild(tt);
                if (it.project) {
                    var dot = document.createElement('span');
                    dot.className = 'pipeline-lane__project-dot';
                    var tr = findProjectByName(it.project);
                    if (tr) dot.style.background = tr.hex || '#888';
                    link.appendChild(dot);
                }
                li.appendChild(link);
                ul.appendChild(li);
            }
            grid.appendChild(lane);
        }
    }

    function renderWindowMeta() {
        var s = state.substrate;
        var meta = document.querySelector('[data-window-meta]');
        if (!meta) return;
        var ver = (window.MAESTRO_JS && window.MAESTRO_JS.version) ? ' · ' + window.MAESTRO_JS.version : '';
        meta.textContent = 'Window anchor: ' + (s.today || '') + ' · demo substrate' + ver;
    }

    // Scratch notifications: a small teaser strip at the top of the board. The note text is
    // UNTRUSTED-INBOUND (set via textContent, never innerHTML). Click -> opens/focuses CueVault
    // to unpack the full note in its substrate view.
    function renderNotifications() {
        var host = document.querySelector('[data-notify]');
        if (!host) return;
        var notes = (state.substrate && state.substrate.notifications) || [];
        if (!notes.length) { host.hidden = true; host.textContent = ''; return; }
        host.hidden = false;
        var latest = notes[0] || {};
        host.innerHTML = ''
            + '<button type="button" class="pipeline-notify__btn" data-notify-open '
            +   'title="Unpack in CueVault">'
            +   '<span class="pipeline-notify__bell" aria-hidden="true">&#x1F514;</span>'
            +   '<span class="pipeline-notify__count">' + notes.length + '</span>'
            +   '<span class="pipeline-notify__label">from scratch</span>'
            +   '<span class="pipeline-notify__teaser"></span>'
            +   '<span class="pipeline-notify__unpack" aria-hidden="true">unpack in CueVault &rarr;</span>'
            + '</button>';
        host.querySelector('.pipeline-notify__teaser').textContent =
            (latest.title || latest.text || 'a scratch note');   // untrusted -> textContent
    }

    function openCueVault() {
        // Paired + running? NUDGE the existing CueVault through the node (POST /signal {kind:"unpack"}):
        // the node issues a one-shot command CueVault's /health poll picks up and opens the unpack IN
        // PLACE -- no new window, no reloading the model weights. Only fall back to opening a window when
        // the nudge can't be sent (unpaired, or the node is unreachable) -- then there's nothing running
        // to nudge anyway, so a window is the right move (and lets the user pair).
        var fallback = function () {
            var url = (window.CUEVAULT_URL || 'https://3dmath.github.io/sandbox/') + '#notifications';
            window.open(url, 'cuevault');
        };
        if (!cueToken()) { fallback(); return; }
        fetch(NODE_URL + '/signal', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + cueToken() },
            body: JSON.stringify({ kind: 'unpack' })
        }).then(function (r) { if (!r.ok) fallback(); }).catch(fallback);
    }

    function wireNotifications() {
        var host = document.querySelector('[data-notify]');
        if (!host || host.dataset.wired) return;
        host.dataset.wired = '1';
        host.addEventListener('click', function (ev) {
            if (ev.target.closest('[data-notify-open]')) openCueVault();
        });
    }

    function renderAll() {
        renderNotifications();
        renderTodayHeader();
        renderActiveTracks();
        renderRoutines();
        renderBands();
        renderHorizon();
        renderDateless();
        renderWindowMeta();
        wireDynamicHandlers();
    }

    // ---- Handlers (replace /api/* calls with substrate mutations) ----------

    function wireDynamicHandlers() {
        wireTrackSliders();
        wireNotes();
    }

    // POST /api/tracks/<tag>/completion -> mutate substrate
    function wireTrackSliders() {
        var sliders = document.querySelectorAll('.pipeline-track__input');
        for (var i = 0; i < sliders.length; i++) {
            (function (slider) {
                if (slider.dataset.wired) return;
                slider.dataset.wired = '1';
                slider.addEventListener('change', function () {
                    var tag = slider.getAttribute('data-track-tag');
                    var percent = parseInt(slider.value, 10);
                    var track = findProject(tag);
                    if (!track) return;
                    // Set completion freely, up OR down -- the engine stores whatever you set (no server
                    // floor; verified). The old client-side monotonic clamp was swallowing downward drags.
                    log().info('slider · ' + tag + ' · ' + track.completion + '% → ' + percent + '%');
                    track.completion = percent;
                    cueEngine('POST', '/api/tracks/' + encodeURIComponent(tag) + '/completion', { percent: percent });
                    // Refresh the semantic-only annotation so backstage shows the new value.
                    var li = slider.closest('.pipeline-track');
                    if (li) {
                        var sem = li.querySelector('[data-track-semantic]');
                        if (sem) sem.textContent = '— tag: ' + track.tag + ', hex: ' + track.hex
                            + ', completion: ' + track.completion + '%';
                    }
                });
            })(sliders[i]);
        }
    }

    // Inline rename (POST /api/tracks/<tag>/rename) -> mutate substrate.
    function wireTrackEdit() {
        document.body.addEventListener('click', function (ev) {
            var btn = ev.target.closest('[data-track-rename]');   // the backstage title-pencil (rename)
            if (!btn) return;
            ev.preventDefault();
            var li = btn.closest('.pipeline-track');
            if (!li) return;
            var nameEl = li.querySelector('[data-track-name-display]');
            if (!nameEl || nameEl.dataset.editing === '1') return;

            var tag = li.getAttribute('data-track-tag');
            var current = (li.getAttribute('data-track-name') || nameEl.textContent || '').trim();

            var input = document.createElement('input');
            input.type = 'text';
            input.value = current;
            input.className = 'pipeline-track__name-input';
            input.setAttribute('aria-label', 'Rename project ' + current);

            nameEl.dataset.editing = '1';
            nameEl.dataset.savedHtml = nameEl.innerHTML;
            nameEl.textContent = '';
            nameEl.appendChild(input);
            input.focus();
            input.select();

            var finalized = false;
            function finish(commit) {
                if (finalized) return;
                finalized = true;
                var next = input.value.trim();
                if (!commit || !next || next === current) {
                    nameEl.innerHTML = nameEl.dataset.savedHtml || current;
                    delete nameEl.dataset.editing;
                    delete nameEl.dataset.savedHtml;
                    return;
                }
                var track = findProject(tag);
                if (track) track.name = next;
                nameEl.textContent = next;
                li.setAttribute('data-track-name', next);
                cueEngine('POST', '/api/tracks/' + encodeURIComponent(tag) + '/rename', { name: next });
                delete nameEl.dataset.editing;
                delete nameEl.dataset.savedHtml;
            }
            input.addEventListener('keydown', function (kev) {
                if (kev.key === 'Enter') { kev.preventDefault(); finish(true); }
                else if (kev.key === 'Escape') { kev.preventDefault(); finish(false); }
            });
            input.addEventListener('blur', function () { finish(true); });
        });
    }

    // Inline rename (POST /api/routines/<id>/rename) -> mutate substrate. Mirrors wireTrackEdit so
    // routines are as editable as tracks.
    function wireRoutineEdit() {
        document.body.addEventListener('click', function (ev) {
            var btn = ev.target.closest('[data-routine-rename]');   // the backstage title-pencil (rename)
            if (!btn) return;
            ev.preventDefault();
            var li = btn.closest('[data-routine-id]');
            if (!li) return;
            var nameEl = li.querySelector('[data-routine-name-display]');
            if (!nameEl || nameEl.dataset.editing === '1') return;

            var id = li.getAttribute('data-routine-id');
            var current = (li.getAttribute('data-routine-name') || nameEl.textContent || '').trim();

            var input = document.createElement('input');
            input.type = 'text';
            input.value = current;
            input.className = 'pipeline-track__name-input';
            input.setAttribute('aria-label', 'Rename routine ' + current);

            nameEl.dataset.editing = '1';
            nameEl.dataset.savedHtml = nameEl.innerHTML;
            nameEl.textContent = '';
            nameEl.appendChild(input);
            input.focus();
            input.select();

            var finalized = false;
            function finish(commit) {
                if (finalized) return;
                finalized = true;
                var next = input.value.trim();
                if (!commit || !next || next === current) {
                    nameEl.innerHTML = nameEl.dataset.savedHtml || current;
                    delete nameEl.dataset.editing;
                    delete nameEl.dataset.savedHtml;
                    return;
                }
                var routine = findRoutine(id);
                if (routine) routine.name = next;
                nameEl.textContent = next;
                li.setAttribute('data-routine-name', next);
                cueEngine('POST', '/api/routines/' + encodeURIComponent(id) + '/rename', { name: next });
                delete nameEl.dataset.editing;
                delete nameEl.dataset.savedHtml;
            }
            input.addEventListener('keydown', function (kev) {
                if (kev.key === 'Enter') { kev.preventDefault(); finish(true); }
                else if (kev.key === 'Escape') { kev.preventDefault(); finish(false); }
            });
            input.addEventListener('blur', function () { finish(true); });
        });
    }

    // Mute / delete for tracks + routines (these buttons render but were never wired). Local: drop the row
    // from the active substrate + re-render. Paired: replay the engine's own mute/delete, then resync. Mute
    // drops a track from the ACTIVE list (it moves to muted); delete removes it outright.
    function deleteTrack(tag) {
        cueEngine('POST', '/api/tracks/' + encodeURIComponent(tag) + '/delete');
        if (state.substrate && state.substrate.projects)
            state.substrate.projects = state.substrate.projects.filter(function (p) { return p.tag !== tag; });
        renderAll(); renderVpool();
    }
    function deleteRoutine(id) {
        cueEngine('DELETE', '/api/routines/' + encodeURIComponent(id));
        if (state.substrate && state.substrate.routines)
            state.substrate.routines = state.substrate.routines.filter(function (r) { return r.id !== id; });
        renderAll(); renderVpool();
    }
    // Trash -> a screen takeover confirm (no more silent delete). Mute (if ever rendered) stays immediate.
    function wireTrackActions() {
        document.body.addEventListener('click', function (ev) {
            var mute = ev.target.closest('[data-track-mute]');
            var del = ev.target.closest('[data-track-delete]');
            if (!mute && !del) return;
            var li = (mute || del).closest('.pipeline-track');
            var tag = li && li.getAttribute('data-track-tag');
            if (!tag) return;
            ev.preventDefault();
            if (del) {
                openTakeover({ glyph: '🗑', title: 'Delete?', sub: li.getAttribute('data-track-name') || 'this track',
                    danger: true, confirmLabel: 'Delete', onConfirm: function () { deleteTrack(tag); } });
                return;
            }
            cueEngine('POST', '/api/tracks/' + encodeURIComponent(tag) + '/mute');
            if (state.substrate && state.substrate.projects)
                state.substrate.projects = state.substrate.projects.filter(function (p) { return p.tag !== tag; });
            renderAll(); renderVpool();
        });
    }
    function wireRoutineActions() {
        document.body.addEventListener('click', function (ev) {
            var mute = ev.target.closest('[data-routine-mute]');
            var del = ev.target.closest('[data-routine-delete]');
            if (!mute && !del) return;
            var li = (mute || del).closest('[data-routine-id]');
            var id = li && li.getAttribute('data-routine-id');
            if (!id) return;
            ev.preventDefault();
            if (del) {
                openTakeover({ glyph: '🗑', title: 'Delete?', sub: li.getAttribute('data-routine-name') || 'this routine',
                    danger: true, confirmLabel: 'Delete', onConfirm: function () { deleteRoutine(id); } });
                return;
            }
            cueEngine('POST', '/api/routines/' + encodeURIComponent(id) + '/mute');
            if (state.substrate && state.substrate.routines)
                state.substrate.routines = state.substrate.routines.filter(function (r) { return r.id !== id; });
            renderAll(); renderVpool();
        });
    }

    // --- SCREEN TAKEOVER: one reusable full-screen overlay (delete-confirm, or add-note with a big field) ---
    var _tkConfirm = null;
    function ensureTakeover() {
        var ov = document.getElementById('pipeline-takeover');
        if (ov) return ov;
        ov = document.createElement('div');
        ov.id = 'pipeline-takeover';
        ov.innerHTML =
            '<div class="pipeline-takeover__panel" role="dialog" aria-modal="true">' +
              '<div class="pipeline-takeover__glyph" data-tk-glyph aria-hidden="true"></div>' +
              '<h2 class="pipeline-takeover__title" data-tk-title></h2>' +
              '<p class="pipeline-takeover__sub" data-tk-sub></p>' +
              '<textarea class="pipeline-takeover__field" data-tk-field rows="3"></textarea>' +
              '<div class="pipeline-takeover__actions">' +
                '<button type="button" class="pipeline-takeover__cancel" data-tk-cancel>Cancel</button>' +
                '<button type="button" class="pipeline-takeover__confirm" data-tk-confirm></button>' +
              '</div>' +
            '</div>';
        document.body.appendChild(ov);
        ov.addEventListener('click', function (e) { if (e.target === ov) closeTakeover(); });
        ov.querySelector('[data-tk-cancel]').addEventListener('click', closeTakeover);
        ov.querySelector('[data-tk-field]').addEventListener('keydown', function (e) {
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (_tkConfirm) _tkConfirm(); }
            else if (e.key === 'Escape') { closeTakeover(); }
        });
        return ov;
    }
    function closeTakeover() { var ov = document.getElementById('pipeline-takeover'); if (ov) ov.classList.remove('show'); _tkConfirm = null; }
    function openTakeover(opts) {
        var ov = ensureTakeover();
        ov.querySelector('[data-tk-glyph]').textContent = opts.glyph || '';
        ov.querySelector('[data-tk-title]').textContent = opts.title || '';
        ov.querySelector('[data-tk-sub]').textContent = opts.sub || '';
        var field = ov.querySelector('[data-tk-field]');
        field.hidden = !opts.field; field.value = '';
        if (opts.field) field.placeholder = opts.placeholder || '';
        var btn = ov.querySelector('[data-tk-confirm]');
        btn.textContent = opts.confirmLabel || 'OK';
        btn.className = 'pipeline-takeover__confirm' + (opts.danger ? ' is-danger' : '');
        _tkConfirm = function () {
            var val = opts.field ? field.value.trim() : true;
            if (opts.field && !val) { field.focus(); return; }   // never confirm an empty note
            closeTakeover();
            if (opts.onConfirm) opts.onConfirm(val);
        };
        btn.onclick = _tkConfirm;
        ov.classList.add('show');
        if (opts.field) setTimeout(function () { field.focus(); }, 60);
    }
    // Route a takeover's text to the item's (hidden) notes form -> reuses the exact add-note path.
    function addNoteTo(nodeType, nodeId, text) {
        var all = document.querySelectorAll('.pipeline-notes'), panel = null;
        for (var i = 0; i < all.length; i++) {
            if (all[i].getAttribute('data-node-type') === nodeType && all[i].getAttribute('data-node-id') === nodeId) { panel = all[i]; break; }
        }
        var form = panel && panel.querySelector('[data-notes-form]');
        var input = form && form.querySelector('[name="body"]');
        if (input && form) { input.value = text; if (form.requestSubmit) form.requestSubmit(); else form.dispatchEvent(new Event('submit', { cancelable: true })); }
    }
    // Row pencil -> ADD A NOTE (the rename moved to the backstage title-pencil, [data-*-rename]).
    function wireLineAddNote() {
        document.body.addEventListener('click', function (ev) {
            var t = ev.target.closest('[data-track-edit]'), r = ev.target.closest('[data-routine-edit]');
            if (!t && !r) return;
            ev.preventDefault();
            var li = (t || r).closest(t ? '.pipeline-track' : '[data-routine-id]'); if (!li) return;
            var nodeType = t ? 'project' : 'routine';
            var nodeId = t ? li.getAttribute('data-track-tag') : li.getAttribute('data-routine-id');
            var name = (t ? li.getAttribute('data-track-name') : li.getAttribute('data-routine-name')) || 'this item';
            openTakeover({ glyph: '✏️', title: 'Add a note', sub: 'to ' + name, field: true,
                placeholder: 'a note about ' + name + '…', confirmLabel: 'Add',
                onConfirm: function (text) { addNoteTo(nodeType, nodeId, text); } });
        });
    }

    // POST /api/notes -> append; DELETE /api/notes/<id> -> remove.
    function wireNotes() {
        var panels = document.querySelectorAll('.pipeline-notes');
        for (var i = 0; i < panels.length; i++) {
            wireOneNotesPanel(panels[i]);
        }
    }

    function wireOneNotesPanel(panel) {
        if (panel.dataset.wired) return;
        panel.dataset.wired = '1';
        var nodeType = panel.getAttribute('data-node-type');
        var nodeId = panel.getAttribute('data-node-id');
        var list = panel.querySelector('[data-notes-list]');
        var form = panel.querySelector('[data-notes-form]');
        if (!nodeType || !list || !form) return;

        list.addEventListener('click', function (ev) {
            var btn = ev.target.closest('[data-note-delete]');
            if (!btn) return;
            var li = btn.closest('[data-note-id]');
            if (!li) return;
            var noteId = li.getAttribute('data-note-id');
            removeNoteFromSubstrate(nodeType, nodeId, noteId);
            cueEngine('DELETE', '/api/notes/' + encodeURIComponent(noteId));
            li.remove();
            bumpNoteCount(panel, -1);
        });

        form.addEventListener('submit', function (ev) {
            ev.preventDefault();
            var bodyField = form.querySelector('[name="body"]');
            var body = bodyField.value.trim();
            if (!body) return;

            // Full note shape, per the vocabulary lock.
            var note = {
                id: newHexId(16),
                node_type: nodeType,
                node_id: nodeId,
                author: 'user',
                body: body,
                created_at: nowISO(),
                updated_at: nowISO()
            };
            appendNoteToSubstrate(note);
            note.capillaries = deriveFloor(note.body, note.id, trackNameMap());   // mint the floor stack now
            note._capSig = capSig(note.capillaries);
            cueEngine('POST', '/api/notes', { node_type: nodeType, node_id: nodeId, author: 'user', body: body });
            list.appendChild(renderNote(note));
            bodyField.value = '';
            bumpNoteCount(panel, 1);
            broadcastNote(note); // tell the drawer so its substrate stays current
        });

        // SAVE ON BLUR: compose for as long as you need, then click away to commit. requestSubmit runs the
        // same submit path + validation (an empty field won't fire). This is the note-field's "push".
        var bodyField = form.querySelector('[name="body"]');
        if (bodyField) {
            bodyField.addEventListener('blur', function () {
                if (!bodyField.value.trim()) return;
                try {
                    if (form.requestSubmit) form.requestSubmit();
                    else form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
                } catch (e) {}
            });
        }
    }

    function appendNoteToSubstrate(note) {
        var s = state.substrate;
        if (!s) return;
        if (note.node_type === 'project') {
            var p = findProject(note.node_id);
            if (p) {
                p.notes = p.notes || [];
                if (note.id && p.notes.some(function (n) { return n.id === note.id; })) return;
                p.notes.push(note);
            }
        } else if (note.node_type === 'routine') {
            var r = findRoutine(note.node_id);
            if (r) {
                r.notes = r.notes || [];
                if (note.id && r.notes.some(function (n) { return n.id === note.id; })) return;
                r.notes.push(note);
            }
        }
        // date notes are intentionally not persisted to a substrate field --
        // there is no top-level `date_notes` slot in the schema; the live
        // pipeline stores them in the notes table keyed by (date, iso).
    }

    function removeNoteFromSubstrate(nodeType, nodeId, noteId) {
        var s = state.substrate;
        if (!s) return;
        var bucket = null;
        if (nodeType === 'project') {
            var p = findProject(nodeId);
            if (p) bucket = p.notes;
        } else if (nodeType === 'routine') {
            var r = findRoutine(nodeId);
            if (r) bucket = r.notes;
        }
        if (!bucket) return;
        for (var i = 0; i < bucket.length; i++) {
            if (bucket[i].id === noteId) {
                bucket.splice(i, 1);
                return;
            }
        }
    }

    function bumpNoteCount(panel, delta) {
        var parent = panel.closest('.pipeline-track, .pipeline-routine');
        if (!parent) return;
        var counter = parent.querySelector('[data-notes-count]');
        if (!counter) return;
        var match = counter.textContent.match(/\d+/);
        var current = match ? parseInt(match[0], 10) : 0;
        var next = Math.max(0, current + delta);
        counter.innerHTML = '<span aria-hidden="true">&#x1F4DD;</span> ' + next;
    }

    // Shared cross-window note channel handle (set by wireNoteChannel). The
    // drawer and this pipeline window are separate documents, so same-origin
    // BroadcastChannel is the bridge: cue-vox notes arrive here, and notes added
    // on THIS surface are broadcast back so the drawer's substrate stays current.
    var noteCh = null;

    // A note pushed from the drawer (cue-vox) over the channel. Dedupe by id,
    // keep substrate in sync, and render it into the project's notes panel live.
    function injectNote(note) {
        if (!note || !note.node_id || !note.id) return;
        var sel = '.pipeline-notes[data-node-type="' + (note.node_type || 'project')
            + '"][data-node-id="' + note.node_id + '"]';
        var panel = document.querySelector(sel);
        if (panel && panel.querySelector('[data-note-id="' + note.id + '"]')) return; // already shown
        appendNoteToSubstrate(note); // dedupes by id internally
        if (!panel) return; // node not rendered (muted / off screen) — shows on next render
        var list = panel.querySelector('[data-notes-list]');
        if (!list) return;
        list.appendChild(renderNote(note));
        bumpNoteCount(panel, 1);
        log().beat('note injected from drawer · ' + note.node_id + ' · (' + note.author + ')');
    }

    // Broadcast a note added on this surface so the drawer can fold it in.
    function broadcastNote(note) {
        if (noteCh) noteCh.postMessage({ kind: 'note:add', note: note });
    }

    function wireNoteChannel() {
        if (typeof BroadcastChannel === 'undefined') {
            log().warn('BroadcastChannel unavailable · notes will not sync across surfaces');
            return;
        }
        noteCh = new BroadcastChannel('maestro-js');
        noteCh.addEventListener('message', function (e) {
            if (e.data && e.data.kind === 'note:add' && e.data.note) injectNote(e.data.note);
        });
        log().info('note channel wired · two-way note sync live');
    }

    // Reorder for tracks + routines (POST /api/tracks/reorder, /api/routines/reorder).
    var REORDER_CONFIGS = {
        tracks: {
            itemSelector: '.pipeline-track',
            handleSelector: '.pipeline-track__drag-handle',
            idAttribute: 'data-track-tag',
            draggingClass: 'pipeline-track--dragging',
            dropTargetClass: 'pipeline-track--drop-target',
            payloadKey: 'tags',
            collection: 'projects',
            idField: 'tag'
        },
        routines: {
            itemSelector: '.pipeline-routine',
            handleSelector: '.pipeline-routine__drag-handle',
            idAttribute: 'data-routine-id',
            draggingClass: 'pipeline-routine--dragging',
            dropTargetClass: 'pipeline-routine--drop-target',
            payloadKey: 'ids',
            collection: 'routines',
            idField: 'id'
        }
    };

    function wireReorder() {
        var lists = document.querySelectorAll('[data-reorderable]');
        for (var i = 0; i < lists.length; i++) {
            var kind = lists[i].getAttribute('data-reorderable');
            if (kind === 'true') kind = 'tracks';
            var cfg = REORDER_CONFIGS[kind];
            if (cfg) wireListReorder(lists[i], cfg);
        }
    }

    // Backstage reorder: explicit up/down arrows (dragging a dot is onstage; backstage wants buttons).
    // Delegated on the body so re-rendered rows stay wired. Moves the row past its nearest real
    // sibling item, then persists DOM order through the same path as drag-drop.
    function _adjacentItem(li, dir, cfg) {
        var n = dir === 'up' ? li.previousElementSibling : li.nextElementSibling;
        while (n && (!n.matches(cfg.itemSelector) || !n.getAttribute(cfg.idAttribute))) {
            n = dir === 'up' ? n.previousElementSibling : n.nextElementSibling;
        }
        return n;
    }
    function wireBackstageReorder() {
        document.body.addEventListener('click', function (ev) {
            var up = ev.target.closest('[data-reorder-up]');
            var down = ev.target.closest('[data-reorder-down]');
            if (!up && !down) return;
            ev.preventDefault();
            var list = (up || down).closest('[data-reorderable]');
            if (!list) return;
            var kind = list.getAttribute('data-reorderable');
            if (kind === 'true') kind = 'tracks';
            var cfg = REORDER_CONFIGS[kind];
            if (!cfg) return;
            var li = (up || down).closest(cfg.itemSelector);
            if (!li) return;
            var target = _adjacentItem(li, up ? 'up' : 'down', cfg);
            if (!target) return;                                  // already at the edge
            if (up) list.insertBefore(li, target);                // li jumps above target
            else list.insertBefore(target, li);                   // target jumps above li -> li moves down
            persistOrder(list, cfg);
        });
    }

    function wireListReorder(list, cfg) {
        var dragged = null;
        list.addEventListener('dragstart', function (e) {
            var handle = e.target.closest(cfg.handleSelector);
            if (!handle) return;
            var li = handle.closest(cfg.itemSelector);
            if (!li) return;
            dragged = li;
            li.classList.add(cfg.draggingClass);
            if (e.dataTransfer) {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', li.getAttribute(cfg.idAttribute) || '');
            }
        });
        list.addEventListener('dragover', function (e) {
            var li = e.target.closest(cfg.itemSelector);
            if (!li || !dragged || dragged === li) return;
            e.preventDefault();
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
            li.classList.add(cfg.dropTargetClass);
        });
        list.addEventListener('dragleave', function (e) {
            var li = e.target.closest(cfg.itemSelector);
            if (li) li.classList.remove(cfg.dropTargetClass);
        });
        list.addEventListener('drop', function (e) {
            var li = e.target.closest(cfg.itemSelector);
            if (!li || !dragged || dragged === li) return;
            e.preventDefault();
            li.classList.remove(cfg.dropTargetClass);
            var rect = li.getBoundingClientRect();
            var before = (e.clientY - rect.top) < rect.height / 2;
            if (before) list.insertBefore(dragged, li);
            else list.insertBefore(dragged, li.nextSibling);
        });
        list.addEventListener('dragend', function () {
            if (!dragged) return;
            dragged.classList.remove(cfg.draggingClass);
            var drops = list.querySelectorAll('.' + cfg.dropTargetClass);
            for (var i = 0; i < drops.length; i++) drops[i].classList.remove(cfg.dropTargetClass);
            persistOrder(list, cfg);
            dragged = null;
        });

        // Mark handles draggable.
        var handles = list.querySelectorAll(cfg.handleSelector);
        for (var i = 0; i < handles.length; i++) {
            handles[i].setAttribute('draggable', 'true');
        }
    }

    function persistOrder(list, cfg) {
        // Substrate reorder: shuffle the collection to match DOM order, but
        // only for the IDs that appear in the rendered list (the active
        // subset). Muted entries keep their original positions.
        var ids = [];
        var items = list.querySelectorAll(cfg.itemSelector);
        for (var i = 0; i < items.length; i++) {
            var v = items[i].getAttribute(cfg.idAttribute);
            if (v) ids.push(v);
        }
        var s = state.substrate;
        if (!s || !s[cfg.collection]) return;
        var coll = s[cfg.collection];
        var visible = coll.filter(function (x) { return ids.indexOf(x[cfg.idField]) !== -1; });
        var hidden = coll.filter(function (x) { return ids.indexOf(x[cfg.idField]) === -1; });
        var byId = {};
        for (var j = 0; j < visible.length; j++) byId[visible[j][cfg.idField]] = visible[j];
        var reordered = [];
        for (var k = 0; k < ids.length; k++) {
            if (byId[ids[k]]) reordered.push(byId[ids[k]]);
        }
        s[cfg.collection] = reordered.concat(hidden);
        if (cfg.idAttribute === 'data-routine-id') cueEngine('POST', '/api/routines/reorder', { ids: ids });
        else cueEngine('POST', '/api/tracks/reorder', { tags: ids });
    }

    // Routine dots (PATCH /api/routines/<id>/entries/<date>) -> mutate substrate.
    var ROUTINE_DOT_CYCLE = ['', 'potential', 'committed', 'done'];

    function syncRoutineDayCell(routineId, date, state_) {
        // today has TWO dots in the narrow layout -- the collapsed chip and the full-strip cell -- so
        // update every matching dot, not just the first, or they desync when one is tapped.
        var dots = document.querySelectorAll(
            '[data-routine-dot][data-routine-id="' + routineId
            + '"][data-date="' + date + '"]'
        );
        for (var di = 0; di < dots.length; di++) dots[di].setAttribute('data-state', state_ || '');
        var sel = document.querySelector(
            '[data-routine-select][data-routine-id="' + routineId
            + '"][data-date="' + date + '"]'
        );
        if (sel) sel.value = state_ || '';
    }

    function persistRoutineState(routineId, date, nextState) {
        cueEngine('PATCH', '/api/routines/' + encodeURIComponent(routineId) + '/entries/' + date, { state: nextState || null });
        var r = findRoutine(routineId);
        if (!r || !r.days) return;
        for (var i = 0; i < r.days.length; i++) {
            if (r.days[i].iso === date) {
                r.days[i].state = nextState || null;
                return;
            }
        }
    }

    function wireRoutineDots() {
        document.body.addEventListener('click', function (ev) {
            var dot = ev.target.closest('[data-routine-dot]');
            if (!dot) return;
            ev.preventDefault();
            var routineId = dot.getAttribute('data-routine-id');
            var date = dot.getAttribute('data-date');
            var current = dot.getAttribute('data-state') || '';
            var idx = ROUTINE_DOT_CYCLE.indexOf(current);
            var nextIdx = (idx + 1) % ROUTINE_DOT_CYCLE.length;
            var nextState = ROUTINE_DOT_CYCLE[nextIdx];
            syncRoutineDayCell(routineId, date, nextState);
            persistRoutineState(routineId, date, nextState);
        });
    }

    function wireRoutineSelects() {
        document.body.addEventListener('change', function (ev) {
            var sel = ev.target.closest('[data-routine-select]');
            if (!sel) return;
            var routineId = sel.getAttribute('data-routine-id');
            var date = sel.getAttribute('data-date');
            var nextState = sel.value || '';
            syncRoutineDayCell(routineId, date, nextState);
            persistRoutineState(routineId, date, nextState);
        });
    }

    // ---- the takes BANK: a push accumulates chained tokens into the pool ------------------------------
    // A PUSH mints a TAKE -- a bundle of the pool's current tokens, each carrying its edges (the chain). The
    // take is BANKED (localStorage; it outlives the burnable in-memory vpool, the durable layer's stand-in
    // for the card). The POOL is the dedupe-by-id UNION across every banked take plus the live tokens: a
    // content-addressed token shared across takes stays one node (the stable spine); the generated questions
    // vary per beat, so each push banks slightly-different tokens and the pool ACCUMULATES the variation.
    var TAKE_CAP = 60;
    var _takeBank = [];
    var _session = 's' + _hashStr(String(Date.now()) + Math.random()).toString(16);
    // The bank is PAIRED-ONLY. Unpaired is sample data for showing the machinery in public -- those tokens
    // must never enter our pool, so the key is null (no load, no persist) and the bank stays empty. Keyed to
    // the paired identity so each card's real pool is its own. The old unkeyed key is retired (it held sample
    // pollution). Content (the card DB) and context (the banked pool) stay separate from the demo.
    function _bankKey() {
        if (cueToken()) return 'pipeline-takes::' + _hashStr(NODE_URL + '|' + cueToken()).toString(16);
        if (_devSample) return 'pipeline-takes::dev';    // developer sample DB -- its own bank, not the public demo
        return null;
    }
    function _loadBank() {
        try { localStorage.removeItem('pipeline-takes'); } catch (e) {}   // retire the unpaired-polluted key
        var key = _bankKey();
        if (!key) { _takeBank = []; return; }                              // UNPAIRED: no real pool
        try { _takeBank = JSON.parse(localStorage.getItem(key) || '[]'); } catch (e) { _takeBank = []; }
        if (!Array.isArray(_takeBank)) _takeBank = [];
    }
    function _saveBank() {
        var key = _bankKey();
        if (!key) return;                                                  // UNPAIRED: never persist sample data
        try { localStorage.setItem(key, JSON.stringify(_takeBank.slice(-TAKE_CAP))); } catch (e) {}
    }
    function _tokenId(t) { return t.id || _hashStr(t.kind + '|' + t.body + '|' + t.value + '|' + t.author).toString(16); }
    // The track token, derived from the CURRENT completion (not a stale baked field) so a slider move actually
    // changes it -> the take differs -> the push can read the delta. `tag` carries the track identity for
    // delta-matching (the content id changes with the %, as it should).
    function trackToken(p) {
        var comp = Math.round((p && p.completion) || 0);
        var clip = _capClip(comp * 2.55);
        return { v: 1, kind: 'track', tag: p.tag, body: (p.name || '') + ' -- ' + comp + '%',
                 value: _capHex(clip, 255, clip), axes: { heat: clip, recency: 255, salience: clip },
                 author: 'pipeline', edges: [], lock: false, hold: false, ttl: CAP_TTL, at: null };
    }
    function liveTokens() {
        var s = state.substrate || {}, toks = [];
        (s.projects || []).forEach(function (p) {
            toks.push(trackToken(p));                             // live track token -- reflects the slider NOW
            (p.notes || []).forEach(function (n) { (n.capillaries || []).forEach(function (c) { toks.push(c); }); });
        });
        (s.routines || []).forEach(function (r) {
            if (r.token) toks.push(r.token);
            (r.notes || []).forEach(function (n) { (n.capillaries || []).forEach(function (c) { toks.push(c); }); });
        });
        return toks;
    }
    function mintTakeJS() {
        var toks = liveTokens().map(function (t) {
            return { kind: t.kind, tag: t.tag, body: t.body, value: t.value, axes: t.axes, author: t.author, edges: t.edges || [], lock: !!t.lock, ttl: t.ttl, id: _tokenId(t), at: t.at || null };
        });
        var ids = toks.map(function (t) { return t.id; }).sort();
        return { v: 1, kind: 'take', take_id: 'tk_' + _hashStr(ids.join('')).toString(16), session: _session, seq: _takeBank.length, at: new Date().toISOString(), token_count: toks.length, tokens: toks };
    }
    function bankTake(take) {
        if (!_live()) return;                                              // LIVE-ONLY: bogus public data never banks
        _takeBank.push(take); if (_takeBank.length > TAKE_CAP) _takeBank = _takeBank.slice(-TAKE_CAP); _saveBank();
    }
    function pooledTokens() {
        var byId = {}, order = [];
        function add(t) { var id = _tokenId(t); if (!byId[id]) { byId[id] = t; order.push(id); } else if (((t.axes || {}).heat || 0) > ((byId[id].axes || {}).heat || 0)) byId[id] = t; }
        _takeBank.forEach(function (tk) { (tk.tokens || []).forEach(add); });   // the POOL = banked (PUSHED) tokens only --
        return order.map(function (id) { return byId[id]; });                  // the live form fills are POTENTIAL until a push mints them
    }
    _loadBank();

    // Pipeline mints FAITHFUL tokens (the raw board -- track tokens reflect the sliders). It does NOT compute
    // deltas; the RUNTIME derives "what changed" by diffing consecutive takes (/diff). Only the runtime.
    // Push: mint the token bundle, BANK it, then (dual-mode) snapshot the surface -- PAIRED to YOUR node's
    // vpool (POST /take), UNPAIRED to the local store. UI verb is "Push".
    function pushTake() {
        var take = mintTakeJS();                       // the raw board -- track tokens reflect the live sliders
        bankTake(take);                                // bank it -> the pool accumulates
        renderVpool();
        if (cueToken()) {
            return fetch(NODE_URL + '/take', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + cueToken() },
                body: JSON.stringify({ surface: 'pipeline', substrate: state.substrate, take: take })
            }).then(function (r) { return r.json(); }).then(function (rec) {
                if (!rec || !rec.slug) throw new Error((rec && rec.error) || 'push rejected');
                window.dispatchEvent(new CustomEvent('cue:pushed', { detail: rec }));
                return rec;
            });
        }
        return Promise.resolve({ slug: take.take_id, unpaired: true });   // demo gesture; not banked into the pool
    }

    // Push is a LIVE-only action (paired, or dev sample) -- unpaired is bogus sample data, nothing to push.
    // (It will move under the pairing UI / heartbeat header later; for now, just hide it off-pair.)
    function updatePushVisibility() {
        var btn = document.querySelector('[data-role="snapshot-push"]');
        if (!btn) return;
        btn.hidden = false;         // stays in the band at all times
        btn.disabled = !_live();    // inactive until paired -- nothing to push to
    }
    function wireSnapshotPush() {
        var btn = document.querySelector('[data-role="snapshot-push"]');
        if (!btn) return;
        updatePushVisibility();
        var label = btn.textContent;
        btn.addEventListener('click', function () {
            if (btn.disabled) return;
            btn.disabled = true;
            pushTake().then(function (rec) {
                var where = cueToken() ? 'vpool · heat ' + (rec.heat != null ? rec.heat : '—')
                    : 'demo · not banked (pair to bank real data)';
                log().beat('pushed take · ' + rec.slug + ' → ' + where);
                btn.textContent = 'Pushed ✓';
            }).catch(function (e) {
                log().warn('push failed · ' + (e && e.message ? e.message : 'unknown'));
                btn.textContent = 'Push failed';
            }).then(function () {
                setTimeout(function () { btn.textContent = label; btn.disabled = false; }, 1400);
            });
        });
    }

    // Plan buttons: hand the paired model your board as context to plan a specific thing. The model
    // lives in your Cue Vault chat, so this PUSHES the board first (the chat reads it via the
    // budget-walk), then frames the ask. One deliberate gesture: context piped over, then the question.
    function wirePlanButtons() {
        var PROMPTS = {
            time:  'rough out a time for a new event or task, against my week and routines',
            next:  "given what's hot and moving on my board, what should I focus on next?",
            track: 'pick a track and rough out its next cycle -- the next few steps'
        };
        var statusEl = document.querySelector('[data-plan-status]');
        function status(msg) { if (statusEl) { statusEl.textContent = msg || ''; statusEl.hidden = !msg; } }
        document.body.addEventListener('click', function (ev) {
            var btn = ev.target.closest('[data-plan]');
            if (!btn) return;
            ev.preventDefault();
            var kind = btn.getAttribute('data-plan');
            var ask = PROMPTS[kind] || 'help me plan this';
            if (!cueToken()) { status('Pair this window first, then your Cue Vault can plan with your board.'); return; }
            if (btn.disabled) return;
            btn.disabled = true;
            pushTake().then(function () {
                status('Board sent → ask your Cue Vault: “' + ask + '”');
            }).catch(function (e) {
                status('Couldn’t send the board (' + (e && e.message ? e.message : 'unknown') + ').');
            }).then(function () {
                setTimeout(function () { btn.disabled = false; }, 1200);
            });
        });
    }

    // THE DUMB PROMPT HARNESS. Fillable slots -> a fully dumb token query over the diff between your
    // last two pushes. Each option contributes to ONE filter dict (diff.query's vocabulary); the SAME
    // dict a human picks here, the model emits itself -- the system using itself. Add a row to a slot and
    // the harness grows; no logic changes.
    var QUERY_SLOTS = {
        show: [
            { v: 'all',     label: 'everything',  filter: {} },
            { v: 'project', label: 'tracks',      filter: { kind: 'project' } },
            { v: 'routine', label: 'routines',    filter: { kind: 'routine' } },
            { v: 'note',    label: 'notes',       filter: { kind: 'note' } },
            { v: 'horizon', label: 'the horizon', filter: { kind: 'horizon' } }
        ],
        that: [
            { v: 'changed', label: 'changed',     filter: { change: 'changed' } },
            { v: 'added',   label: 'are new',     filter: { change: 'added' } },
            { v: 'removed', label: 'are gone',    filter: { change: 'removed' } },
            { v: 'heated',  label: 'heated up',   filter: { axis: 'heat', delta_gte: '20' } },
            { v: 'cooled',  label: 'cooled off',  filter: { axis: 'heat', delta_lte: '-20' } },
            { v: 'rewrote', label: 'I rewrote',   filter: { body_changed: 'true' } }
        ]
    };
    function queryTag(t) {
        if (t.change === 'added') return 'new';
        if (t.change === 'removed') return 'gone';
        var ad = t.axis_delta || {}, best = '', bestv = 0;
        ['heat', 'recency', 'salience'].forEach(function (k) {
            if (Math.abs(ad[k] || 0) > Math.abs(bestv)) { bestv = ad[k]; best = k; }
        });
        if (best && bestv) return best + ' ' + (bestv > 0 ? '+' : '') + bestv;
        return t.body_changed ? 'rewrote' : 'changed';
    }
    function wireQueryStrip() {
        var showSel = document.querySelector('[data-query-slot="show"]');
        var thatSel = document.querySelector('[data-query-slot="that"]');
        var runBtn = document.querySelector('[data-query-run]');
        var lineEl = document.querySelector('[data-query-line]');
        var resEl = document.querySelector('[data-query-results]');
        if (!showSel || !thatSel || !runBtn) return;
        function fill(sel, opts) {
            sel.innerHTML = '';
            opts.forEach(function (o) {
                var el = document.createElement('option');
                el.value = o.v; el.textContent = o.label; sel.appendChild(el);
            });
        }
        fill(showSel, QUERY_SLOTS.show);
        fill(thatSel, QUERY_SLOTS.that);
        thatSel.value = 'changed';
        function pick(slot, v) {
            var opts = QUERY_SLOTS[slot];
            for (var i = 0; i < opts.length; i++) if (opts[i].v === v) return opts[i];
            return opts[0];
        }
        function line(msg) { if (lineEl) { lineEl.textContent = msg || ''; lineEl.hidden = !msg; } }
        runBtn.addEventListener('click', function () {
            if (!cueToken()) { line('Pair this window first.'); resEl.innerHTML = ''; return; }
            var a = pick('show', showSel.value), b = pick('that', thatSel.value);
            var filter = Object.assign({}, a.filter, b.filter);
            line('Show ' + a.label + ' that ' + b.label + ' — since your last push:');
            var qs = Object.keys(filter).map(function (k) {
                return encodeURIComponent(k) + '=' + encodeURIComponent(filter[k]);
            }).join('&');
            resEl.innerHTML = '<li class="text-tertiary font-sm">querying…</li>';
            fetch(NODE_URL + '/diff?surface=pipeline' + (qs ? '&' + qs : ''),
                { headers: { 'Authorization': 'Bearer ' + cueToken() } })
                .then(function (r) { return r.ok ? r.json() : null; })
                .then(function (d) {
                    resEl.innerHTML = '';
                    if (!d) { line('query failed'); return; }
                    var toks = d.tokens || [];
                    if (!toks.length) {
                        resEl.innerHTML = '<li class="text-tertiary font-sm">nothing matched · ' + (d.summary || '') + '</li>';
                        return;
                    }
                    toks.forEach(function (t) {
                        var li = document.createElement('li');
                        li.className = 'pipeline-query__result';
                        li.innerHTML = '<span class="pipeline-query__result-body"></span>'
                            + '<span class="pipeline-query__result-tag text-tertiary font-sm"></span>';
                        li.querySelector('.pipeline-query__result-body').textContent = t.body || t.id;
                        li.querySelector('.pipeline-query__result-tag').textContent = queryTag(t);
                        resEl.appendChild(li);
                    });
                })
                .catch(function () { resEl.innerHTML = ''; line('query failed'); });
        });
    }

    // The take OPERATIONS, reachable from the surface. Thin gated calls to the node's V-Pool —
    // list your recent pushes, resolve one to its full receipt.
    function cueTakes(limit) {
        return fetch(NODE_URL + '/takes?surface=pipeline&limit=' + (limit || 20), { headers: { 'Authorization': 'Bearer ' + cueToken() } })
            .then(function (r) { return r.json(); }).then(function (d) { return d.takes || []; });
    }
    // The ACTIVE V-Pool: only what's still warm for this surface, deduped (one board = one entry) --
    // not the full archive. This is what the surface shows at the bottom of the board.
    function cueVpool(limit) {
        return fetch(NODE_URL + '/vpool?surface=pipeline&limit=' + (limit || 12), { headers: { 'Authorization': 'Bearer ' + cueToken() } })
            .then(function (r) { return r.json(); }).then(function (d) { return d.takes || []; });
    }
    function cueTake(slug) {
        return fetch(NODE_URL + '/take/' + encodeURIComponent(slug), { headers: { 'Authorization': 'Bearer ' + cueToken() } })
            .then(function (r) { return r.json(); });
    }
    window.cuePushTake = pushTake;
    window.cueTakes = cueTakes;
    window.cueTake = cueTake;

    // V-POOL INSIGHT — the surface shows your recent pushes, LIVE, because it's your paired data.
    // Hidden entirely when unpaired (there's nothing of yours to show); while paired it refreshes on
    // every push and on the resync tick, so the pool visibly breathes.
    function _ago(iso) {
        var then = Date.parse(iso || '');
        if (isNaN(then)) return '';
        var s = Math.max(0, (Date.now() - then) / 1000);
        if (s < 45) return 'just now';
        var m = Math.round(s / 60); if (m < 60) return m + 'm ago';
        var h = Math.round(m / 60); if (h < 24) return h + 'h ago';
        return Math.round(h / 24) + 'd ago';
    }
    // THE DYNAMIC HORIZON -- not a push log. String the schedule clues the pool pushed over (substrate.bands:
    // each event's date/time/days_out) into a USER-CENTERED, RELATIVE-TIME view: soonest first -- "in 20m",
    // "today 18:00", "tomorrow", "Thu". Recomputed relative to NOW on every load/push/resync (store absolute,
    // derive relative at read). Same pool the chat reasons over, shown as your horizon.
    function _relWhen(date, time, now) {
        var t = Date.parse((date || '') + 'T' + (time || '00:00'));
        if (isNaN(t)) return date || '';
        var dmin = Math.round((t - now) / 60000);
        if (dmin < -1) return 'earlier';
        if (dmin < 60) return 'in ' + Math.max(0, dmin) + 'm';
        var d = new Date(t), nd = new Date(now);
        var hh = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
        if (d.toDateString() === nd.toDateString()) return 'today ' + hh;
        var tmr = new Date(nd); tmr.setDate(tmr.getDate() + 1);
        if (d.toDateString() === tmr.toDateString()) return 'tomorrow ' + hh;
        if ((t - now) < 7 * 86400000) return d.toLocaleDateString(undefined, { weekday: 'short' }) + ' ' + hh;
        return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    }
    // V-POOL -- a flat LIST OF FACTS from the live pool: event dates / upcoming schedule items (soonest
    // first), then what's known/floating (the cleaned holding tokens, hottest first). Reads like facts; the
    // queryable substrate. Folds the old YOU'RE HOLDING section in. Refreshes on load/push/resync.
    // Clean a raw token/label into a human tag -- drop snake_case + internal type prefixes.
    function _human(x) {
        return String(x || '').replace(/_/g, ' ').replace(/\s+/g, ' ')
            .replace(/^(horizon|ctx|event|ev|proj|routine|fact|cal)\s+/i, '').trim();
    }
    // V-POOL = a TAG CLOUD of the live pool -- every fact that's known/floating: schedule items, event
    // dates, projects, and the cleaned holding tokens. Arranged BY HEAT (hottest reads biggest/boldest),
    // but the temperature is NEVER shown -- it's irrelevant to the user. Deduped. Gets richer as the pool
    // accumulates (drop the schedule gem -> it mints a bunch -> the cloud fills; more over time -> better).
    // A capillary's facet value is the fact; slug/kind are noise. A track token is its name.
    function _tokenLabel(t) {
        var b = String(t.body || '');
        if (t.kind === 'track') return b.replace(/\s*--\s*\d+%\s*$/, '');
        if (t.kind === 'capillary') {
            var d = b.indexOf(' — '); if (d > 0) { var v = b.slice(d + 3).trim(); return v === '…' ? '' : v; }   // a form field -> its value
            var i = b.indexOf(':'); var pre = b.slice(0, i).trim();
            if (pre === 'slug' || pre === 'kind') return '';
            return b.slice(i + 1).trim();
        }
        return b;
    }
    // The V-Pool IS the pool: the dedupe-by-id union of every banked take + the live tokens, as a heat-sized
    // tag cloud of facts (questions, links, dates, tracks). It grows as pushes bank varying question-tokens.
    // THE V-POOL as a LIVING WORD CLOUD. Two clocks: the WORD SOURCE (_poolWords) is recomputed when the pool
    // changes (banked tokens decay by take age, live fills are freshest); the DISPLAY rotates on its own ~1.5s
    // timer, re-sampling the source heat-weighted so hot words anchor and the warm ones constantly drift in
    // and out. A dumb deterministic category FILTER (the dropdown) narrows the source. Keyed-diff = words fade.
    var _poolWords = [];
    function _tokenCat(t) {
        if (t.kind === 'track') return 'tracks';
        if (t.kind === 'move' || t.kind === 'change') return 'changes';
        if (t.kind === 'capillary') {
            var b = String(t.body || ''), d = b.indexOf(' — ');
            if (d > 0) return b.slice(0, d).trim().toLowerCase();           // gist / tags / matters
            var i = b.indexOf(':'), pre = (i > 0 ? b.slice(0, i) : '').trim().toLowerCase();
            if (pre === 'entity') return 'entities';
            if (pre === 'date') return 'dates';
            if (pre === 'link') return 'links';
            return '';                                                     // slug/kind -> not clouded
        }
        return 'other';
    }
    function computePoolWords() {
        var seen = {};
        function add(t, mul) {
            var cat = _tokenCat(t); if (!cat) return;
            var text = _human(_tokenLabel(t)); if (!text) return;
            var heat = ((t.axes || {}).heat || 0) * mul, k = cat + '|' + text.toLowerCase();
            if (!seen[k] || heat > seen[k].heat) seen[k] = { text: text, heat: heat, cat: cat };
        }
        var n = _takeBank.length;
        _takeBank.forEach(function (tk, i) { var mul = Math.pow(0.82, n - 1 - i); (tk.tokens || []).forEach(function (t) { add(t, mul); }); });
        liveTokens().forEach(function (t) { add(t, 1.1); });
        _poolWords = Object.keys(seen).map(function (k) { return seen[k]; }).sort(function (a, b) { return b.heat - a.heat; });
    }
    // Heat-weighted sample, NO hard anchors -> even hot words rotate (so the left never sits static). The
    // weight is SOFTENED (heat/25) so high-heat words appear OFTEN but never pin. A-Res: key = rand^(1/weight).
    function _sampleByHeat(pool, k) {
        if (pool.length <= k) return pool.slice();
        var items = pool.map(function (w) { return { w: w, key: Math.pow(Math.random() || 1e-9, 1 / (1 + (w.heat || 0) / 25)) }; });
        items.sort(function (a, b) { return b.key - a.key; });
        return items.slice(0, k).map(function (x) { return x.w; });
    }
    var VPOOL_ROWS = 20;   // 2 columns x 10 rows -> a basic datastream grid
    function _vpOp(heat) { var h = Math.max(0, Math.min(100, heat || 0)); return (0.4 + h / 100 * 0.5).toFixed(2); }
    // A BASIC datastream: a 2-column grid of truncated monospace rows. Fixed slots -> words churn IN PLACE
    // (a freed slot fades out, swaps, fades back in) instead of reflowing the whole cloud.
    function _renderCloud(list, tags) {
        list.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:0.08rem 1.4rem;list-style:none;'
            + 'padding:0;margin:0.3rem 0 0;font-family:ui-monospace,"SF Mono",Menlo,Consolas,monospace;'
            + 'font-size:0.68rem;line-height:1.5;';
        while (list.children.length < VPOOL_ROWS) {
            var li = document.createElement('li');
            li.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;opacity:0;'
                + 'color:var(--text-tertiary,#9aa);transition:opacity 0.5s ease;';
            list.appendChild(li);
        }
        while (list.children.length > VPOOL_ROWS) list.removeChild(list.lastChild);

        var show = tags.slice(0, VPOOL_ROWS), want = {};
        show.forEach(function (t) { want[t.text.toLowerCase()] = t; });
        var slots = Array.prototype.slice.call(list.children), used = {}, i;
        for (i = 0; i < slots.length; i++) {                      // keep persistent words in their slot
            var w = slots[i].getAttribute('data-word');
            if (w && want[w] && !used[w]) { used[w] = 1; slots[i].style.opacity = _vpOp(want[w].heat); slots[i]._free = false; }
            else slots[i]._free = true;
        }
        var fresh = show.filter(function (t) { return !used[t.text.toLowerCase()]; }), fi = 0;
        for (i = 0; i < slots.length; i++) {                      // a freed slot fades out, swaps, fades back
            if (!slots[i]._free) continue;
            var t = fresh[fi++];
            (function (s, nt) {
                s.style.opacity = '0';
                setTimeout(function () {
                    if (nt) { s.textContent = nt.text; s.setAttribute('data-word', nt.text.toLowerCase()); s.style.opacity = _vpOp(nt.heat); }
                    else { s.textContent = ''; s.removeAttribute('data-word'); }
                }, 320);
            })(slots[i], t);
        }
    }
    function rotateVpool() {
        var sec = document.querySelector('[data-vpool]'); if (!sec) return;
        sec.hidden = false;
        var list = sec.querySelector('[data-vpool-list]'); if (!list) return;
        var status = sec.querySelector('[data-vpool-status]'), empty = sec.querySelector('[data-vpool-empty]');
        var pool = _poolWords;   // no filter -- the pool renders whole (the category dropdown was removed)
        if (status) status.textContent = 'live · ' + pool.length + ' · ' + _takeBank.length + ' takes';
        if (empty) empty.hidden = pool.length > 0;
        _renderCloud(list, _sampleByHeat(pool, 24));                       // a fresh heat-weighted sample -> the rotation
    }
    function renderVpool() { computePoolWords(); rotateVpool(); }          // pool changed -> recompute source + rotate
    window.cueRenderVpool = renderVpool;

    // WRITE-BACK: route a surface mutation through the gate to the local runtime (POST /engine envelope,
    // which the gate replays against the engine's own /api/*). Guarded by pairing: UNPAIRED this is a no-op
    // and the demo stays local-only; PAIRED it persists to the engine, the source of truth, then resyncs.
    // Fire-and-resync: the local optimistic update is instant feedback, the engine reconciles ~1.2s later.
    function cueEngine(method, path, body) {
        if (!cueToken()) return Promise.resolve(null);
        return fetch(NODE_URL + '/engine', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + cueToken() },
            body: JSON.stringify({ method: method, path: path, body: body || null })
        }).then(function (r) { return r.ok ? r.json().catch(function () { return {}; }) : null; })
          .then(function (out) { resyncSoon(); return out; })
          .catch(function () { return null; });
    }
    var _resyncT = null;
    function resyncSoon() {
        if (!cueToken()) return;
        clearTimeout(_resyncT);
        _resyncT = setTimeout(function () {
            loadSubstrate().then(function () { renderAll(); renderVpool(); }).catch(function () {});
        }, 1200);
    }
    window.cueEngine = cueEngine;

    // Track create form. In the demo this synthesizes a new project tile.
    function wireCreateTrackForm() {
        var form = document.querySelector('[data-create-track-form]');
        if (!form) return;
        form.addEventListener('submit', function (ev) {
            ev.preventDefault();
            var input = form.querySelector('input[name="name"]');
            var name = (input.value || '').trim();
            if (!name) return;
            addProjectFromName(name, null);
            input.value = '';
        });
    }

    function wireCreateRoutineForm() {
        var form = document.querySelector('[data-create-routine-form]');
        if (!form) return;
        form.addEventListener('submit', function (ev) {
            ev.preventDefault();
            var input = form.querySelector('input[name="name"]');
            var name = (input.value || '').trim();
            if (!name) return;
            addRoutineFromName(name);
            input.value = '';
        });
    }

    function addProjectFromName(name, hex) {
        var s = state.substrate;
        if (!s) return;
        s.projects = s.projects || [];
        // Paired: the engine mints the track (its tag/hue/dates are authoritative); resync shows the real one.
        if (cueToken()) { cueEngine('POST', '/api/tracks', { name: name }); return; }
        var tag = slugify(name) || 'project-' + Date.now();
        // Ensure tag uniqueness across the substrate.
        var existing = findProject(tag);
        var suffix = 2;
        while (existing) {
            tag = slugify(name) + '-' + suffix;
            existing = findProject(tag);
            suffix++;
        }
        var emptyHist = [];
        if (s.today) {
            var start = new Date(/^\d{4}-\d{2}-\d{2}$/.test(String(s.today)) ? (s.today + 'T12:00:00') : s.today);
            if (isNaN(start.getTime())) start = new Date();
            // Walk back to Monday.
            var dow = start.getDay(); // 0=Sun
            var offset = (dow === 0 ? 6 : dow - 1);
            var monday = new Date(start.getTime() - offset * 24 * 3600 * 1000);
            var WEEKDAYS = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
            for (var i = 0; i < 7; i++) {
                var d = new Date(monday.getTime() + i * 24 * 3600 * 1000);
                var iso = d.toISOString().substring(0, 10);
                emptyHist.push({
                    iso: iso,
                    weekday: WEEKDAYS[i],
                    heat: 0.0,
                    is_today: iso === s.today
                });
            }
        }
        var project = {
            tag: tag,
            name: name,
            completion: 0,
            muted: false,
            hex: hex || '#268FD8',
            heat_histogram: emptyHist,
            notes: []
        };
        s.projects.push(project);
        renderActiveTracks();
        wireDynamicHandlers();
    }

    function addRoutineFromName(name) {
        var s = state.substrate;
        if (!s) return;
        s.routines = s.routines || [];
        // Paired: the engine mints the routine (id/week scaffold authoritative); resync shows the real one.
        if (cueToken()) { cueEngine('POST', '/api/routines', { name: name }); return; }
        var id = newHexId(12);
        var days = [];
        if (s.today) {
            var start = new Date(/^\d{4}-\d{2}-\d{2}$/.test(String(s.today)) ? (s.today + 'T12:00:00') : s.today);
            if (isNaN(start.getTime())) start = new Date();
            var dow = start.getDay();
            var offset = (dow === 0 ? 6 : dow - 1);
            var monday = new Date(start.getTime() - offset * 24 * 3600 * 1000);
            var WEEKDAYS = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
            for (var i = 0; i < 7; i++) {
                var d = new Date(monday.getTime() + i * 24 * 3600 * 1000);
                var iso = d.toISOString().substring(0, 10);
                days.push({
                    iso: iso,
                    weekday: WEEKDAYS[i],
                    is_today: iso === s.today,
                    state: null
                });
            }
        }
        s.routines.push({
            id: id,
            name: name,
            today_state: null,
            done_count: 0,
            committed_count: 0,
            potential_count: 0,
            days: days,
            notes: []
        });
        renderRoutines();
    }

    // Star toggles + onstage toggle: lifted verbatim from the live JS so the
    // substrate/onstage dance survives the lift.
    function wireOnstageMode() {
        var checkbox = document.getElementById('styleToggleInput');
        var pipelineSheet = document.getElementById('pipelineStyle');
        var vrgbTokens = document.getElementById('vrgb-tokens');
        if (!checkbox) return;

        var stored = null;
        try { stored = localStorage.getItem('pipeline-mode'); } catch (e) {}
        var onstage = stored !== 'backstage';

        function apply(isOnstage) {
            if (pipelineSheet) pipelineSheet.disabled = !isOnstage;
            if (vrgbTokens) vrgbTokens.disabled = !isOnstage;
            document.body.classList.toggle('substrate', !isOnstage);
            checkbox.checked = isOnstage;
        }
        apply(onstage);
        checkbox.addEventListener('change', function () {
            var isOnstage = checkbox.checked;
            try { localStorage.setItem('pipeline-mode', isOnstage ? 'onstage' : 'backstage'); } catch (e) {}
            apply(isOnstage);
        });
    }

    function wireStarToggles() {
        var marks = document.querySelectorAll('[data-star-id]');
        for (var i = 0; i < marks.length; i++) {
            var id = marks[i].getAttribute('data-star-id');
            if (!id) continue;
            var saved = null;
            try { saved = localStorage.getItem('pipeline-star::' + id); } catch (e) {}
            if (saved === 'off') marks[i].setAttribute('data-star', 'off');
            else if (saved === 'on') marks[i].setAttribute('data-star', 'on');
            var btn = document.querySelector('[data-star-toggle][data-star-target="' + id + '"]');
            if (btn) {
                var current = marks[i].getAttribute('data-star') || 'on';
                btn.textContent = current === 'on' ? '★' : '☆';
                btn.setAttribute('aria-pressed', current === 'on' ? 'true' : 'false');
            }
        }
        document.body.addEventListener('click', function (ev) {
            var btn = ev.target.closest('[data-star-toggle]');
            if (!btn) return;
            ev.preventDefault();
            var targetId = btn.getAttribute('data-star-target');
            if (!targetId) return;
            var el = document.querySelector('[data-star-id="' + targetId + '"]');
            if (!el) return;
            var current = el.getAttribute('data-star') || 'on';
            var next = current === 'on' ? 'off' : 'on';
            el.setAttribute('data-star', next);
            btn.textContent = next === 'on' ? '★' : '☆';
            btn.setAttribute('aria-pressed', next === 'on' ? 'true' : 'false');
            try { localStorage.setItem('pipeline-star::' + targetId, next); } catch (e) {}
        });
    }

    // cue:field-round-trip listener -- Ninja B fires this from the drawer-chat
    // when the user gives the chassis a project name. Detail: { name, hex }.
    function wireFieldRoundTrip() {
        document.addEventListener('cue:field-round-trip', function (e) {
            var detail = e && e.detail ? e.detail : {};
            var name = detail.name || '';
            var hex = detail.hex || '#268FD8';
            if (!name) return;
            log().beat('field round-trip received · "' + name + '" · ' + hex);
            addProjectFromName(name, hex);
        });
    }

    // ---- Boot ---------------------------------------------------------------

    document.addEventListener('DOMContentLoaded', function () {
        log().boot('pipeline.js loaded · wiring listeners');
        // One-time wires that don't depend on rendered substrate content.
        wireOnstageMode();
        wireStarToggles();
        wireSnapshotPush();
        wireTrackEdit();
        wireTrackActions();
        wireRoutineActions();
        wireRoutineEdit();
        wireLineAddNote();
        wireNotifications();
        // wirePlanButtons / wireQueryStrip removed -- the canned op cards + query builder were ditched.
        wireReorder();
        wireBackstageReorder();
        wireRoutineDots();
        wireRoutineSelects();
        wireCreateTrackForm();
        wireCreateRoutineForm();
        wireFieldRoundTrip();
        wireNoteChannel();
        log().info('listeners wired · awaiting substrate load');

        loadSubstrate()
            .then(function (data) {
                var p = (data && data.projects) ? data.projects.length : 0;
                var r = (data && data.routines) ? data.routines.length : 0;
                var bands = (data && data.bands) ? Object.keys(data.bands).length : 0;
                log().beat('substrate hydrated · ' + p + ' projects · ' + r + ' routines · ' + bands + ' bands');
                renderAll();
                log().info('initial render complete');
            })
            .catch(function (err) {
                log().error('substrate load failed', err);
                var main = document.querySelector('.pipeline-layout__main');
                if (main) {
                    var msg = document.createElement('p');
                    msg.className = 'text-tertiary';
                    msg.textContent = 'Pipeline substrate unavailable.';
                    main.appendChild(msg);
                }
            });

        // MAGIC: pairing flips the surface IN PLACE (no reload) -- sample becomes yours, live, right there.
        // And while paired, the surface runs SIMULTANEOUSLY with the engine: re-poll the live substrate and
        // re-render, so the dashboard breathes with your real ops as they move.
        function resync() { return loadSubstrate().then(function () { renderAll(); renderVpool(); }).catch(function () {}); }
        window.addEventListener('cue:paired', resync);
        window.addEventListener('cue:unpaired', resync);
        window.addEventListener('cue:pushed', resync);   // a PUSH is the authorized pull: reload the fresh pool -> re-render the cloud
        // (the periodic live pull now rides the heartbeat -- see heartbeat() -- so there is ONE clock, not two)
        renderVpool();                                        // initial paint (hidden unless already paired)
    });
})();
