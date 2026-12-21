// pipeline-sound.js -- a DUMB WebAudio hover/press/slider cascade for the whole surface. There was no
// audio here before; this is the smallest honest version: osc -> gain -> master -> out, short notes.
//   hover  = a soft preview note (you feel the surface under the cursor)
//   press  = a brighter commit a fifth up (the click lands)
//   slider = a tick whose pitch tracks the value, so dragging reads as motion
// Lazy-inits on the first user gesture (an AudioContext needs one). Respects reduced-motion. No deps.
(function pipelineSound() {
    'use strict';
    var AC = null, master = null, on = true, lastHover = null;
    try { if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) on = false; } catch (e) {}

    function ctx() {
        if (AC) return AC;
        try {
            AC = new (window.AudioContext || window.webkitAudioContext)();
            master = AC.createGain();
            master.gain.value = 0.06;            // ONE quiet level for all UI sound -- subtle, never loud
            master.connect(AC.destination);
        } catch (e) { AC = null; }
        return AC;
    }

    function tone(freq, dur, vol, type) {
        if (!on) return;
        var a = ctx(); if (!a) return;
        if (a.state === 'suspended') { try { a.resume(); } catch (e) {} }
        var t = a.currentTime, o = a.createOscillator(), g = a.createGain();
        o.type = type || 'sine';
        o.frequency.value = freq;
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(vol || 0.5, t + 0.008);         // quick attack
        g.gain.exponentialRampToValueAtTime(0.0001, t + (dur || 0.09)); // short decay
        o.connect(g); g.connect(master);
        o.start(t); o.stop(t + (dur || 0.09) + 0.02);
    }

    function hover() { tone(430, 0.07, 0.35, 'sine'); }                 // soft preview, low
    function press() { tone(645, 0.11, 0.6, 'triangle'); }             // commit, a fifth up, brighter
    function tick(v) { tone(300 + Math.max(0, Math.min(100, v || 0)) * 6, 0.05, 0.4, 'sine'); }  // slider: pitch tracks 0..100

    // Everything the user can hover or push on the surface.
    var SEL = 'button, .btn, [role="button"], a.btn, input[type=range], select, [data-plan], ' +
              '.pipeline-icon-btn, .haberdash-star, .pipeline-vpool__tag, .pipeline-track, [data-push]';

    document.addEventListener('mouseover', function (e) {               // hover: fire once per new element
        var el = e.target && e.target.closest && e.target.closest(SEL);
        if (el && el !== lastHover) { lastHover = el; hover(); }
        else if (!el) lastHover = null;
    }, true);
    document.addEventListener('pointerdown', function (e) {             // press: the click/tap lands
        var el = e.target && e.target.closest && e.target.closest(SEL);
        if (el) press();
    }, true);
    document.addEventListener('input', function (e) {                   // slider: a tick that tracks the value
        if (e.target && e.target.type === 'range') tick(+e.target.value || 0);
    }, true);

    window.pipelineSound = { hover: hover, press: press, tick: tick, mute: function (m) { on = !m; } };
})();
