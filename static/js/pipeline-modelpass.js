// pipeline-modelpass.js -- the in-browser model-pass transport. It runs OFF THE BROWSER RUNTIME: a WebLLM
// (WebGPU) model loaded in THIS page, mirroring CueVault's proven path (CreateMLCEngine ->
// .chat.completions.create, Qwen2.5-1.5B). It is the swappable TRANSPORT only: it PROVIDES generation via
// window.CUE_MODELPASS(prompt, temp) -> Promise<string>. pipeline.js owns the content-constrained prompt
// and the source-fidelity fence -- the model is untrusted; a weak in-browser model stays safe.
//
// Opt-in + lazy: the weights are a large download, so nothing loads until the user asks (the band button).
// Degrading: no WebGPU / module fail / load fail -> CUE_MODELPASS stays unset and the combinatorial
// generator in pipeline.js stands. Sovereign: the model WEIGHTS come from the public CDN (the model isn't
// the secret); your DATA (the card) never leaves the runtime. The band slider (window.CUE_TEMP) is the
// model's sampling temperature -- one dial for churn rate AND generative temperature.
(function () {
  'use strict';

  var MODEL_ID = 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC';
  var WEBLLM_URLS = [
    'https://esm.run/@mlc-ai/web-llm@0.2.89',
    'https://cdn.jsdelivr.net/npm/@mlc-ai/web-llm@0.2.89/+esm'
  ];
  var _engine = null, _loading = false;

  function setStatus(msg) {
    var el = document.getElementById('pipeline-modelpass-status');
    if (el) el.textContent = msg || '';
  }

  function loadWebLLM() {
    var i = 0, lastErr = null;
    function tryNext() {
      if (i >= WEBLLM_URLS.length) throw (lastErr || new Error('web-llm module unavailable'));
      return import(WEBLLM_URLS[i++]).then(function (m) {
        if (m && m.CreateMLCEngine) return m.CreateMLCEngine;
        return tryNext();
      }).catch(function (e) { lastErr = e; return tryNext(); });
    }
    return tryNext();
  }

  function generate(prompt, temp) {
    if (!_engine) return Promise.resolve('');
    var t = (typeof temp === 'number') ? temp : 0.6;
    t = Math.max(0, Math.min(1.2, t));
    return _engine.chat.completions.create({
      messages: [{ role: 'user', content: String(prompt || '') }],
      temperature: t, max_tokens: 160, stream: false
    }).then(function (out) {
      var content = (out && out.choices && out.choices[0] && out.choices[0].message && out.choices[0].message.content) || '';
      if (!window._mpLogged) { window._mpLogged = true; console.log('[modelpass] first generation:', JSON.stringify(content).slice(0, 220)); }
      return content;
    }).catch(function (e) { console.warn('[modelpass] generate failed', e); return ''; });
  }

  function loadModel() {
    if (_engine || _loading) return;
    if (!navigator.gpu) { setStatus('no WebGPU here'); return; }
    _loading = true;
    setStatus('loading model…');
    loadWebLLM().then(function (CreateMLCEngine) {
      return CreateMLCEngine(MODEL_ID, {
        logLevel: 'ERROR',
        initProgressCallback: function (p) { setStatus(p && p.text ? String(p.text).slice(0, 48) : 'loading…'); }
      });
    }).then(function (engine) {
      _engine = engine;
      window.CUE_MODELPASS = generate;             // the socket goes live -> the heartbeat switches to neural
      setStatus('neural ready');
    }).catch(function (e) {
      _engine = null; window.CUE_MODELPASS = null;
      setStatus('load failed: ' + ((e && e.message) ? String(e.message).slice(0, 40) : 'unknown'));
    }).then(function () { _loading = false; });
  }

  // Opt-in control, mounted onto the persistent heartbeat band (which pipeline.js creates).
  function wireControl() {
    if (document.getElementById('pipeline-modelpass-btn')) return;
    var band = document.getElementById('pipeline-heartbeat');
    if (!band) { setTimeout(wireControl, 500); return; }
    var btn = document.createElement('button');
    btn.id = 'pipeline-modelpass-btn';
    btn.type = 'button';
    btn.className = 'pipeline-heartbeat__neural';
    btn.textContent = 'load neural';
    btn.addEventListener('click', function () {
      btn.disabled = true;
      btn.textContent = 'neural…';
      loadModel();
    });
    var st = document.createElement('span');
    st.id = 'pipeline-modelpass-status';
    st.className = 'pipeline-heartbeat__status';
    band.appendChild(btn);
    band.appendChild(st);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wireControl);
  else wireControl();
})();
