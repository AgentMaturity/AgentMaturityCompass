/* Home page: figures, scroll story and small interactions. No dependencies; GSAP is optional and only eases reveals. */
(function () {
  'use strict';

  var still = window.matchMedia('(prefers-reduced-motion: reduce)');
  var clamp = function (v, lo, hi) { return Math.min(hi, Math.max(lo, v)); };
  var ease = function (t) { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
  var span = function (t, from, to) { return clamp((t - from) / (to - from), 0, 1); };
  var shift = function (a, s, b, r) { return 'translate(' + (a[0] * s + (b ? b[0] * r : 0)).toFixed(2) + ' ' + (a[1] * s + (b ? b[1] * r : 0)).toFixed(2) + ')'; };

  /* A figure driver gets its <figure> and returns pose(T) for T in [0, driver.end]. */
  var DRIVERS = {};

  /* Fig 1 · recorder bench. One time line T:
     card 0 runs 0 to 2.6 (in, press at 1.0 to 1.5, land at 2.6); cards 1 to 3 follow 0.9 apart;
     7.0 to 7.4 the gate closes; card 4 rolls up to it and waits (control mode). */
  DRIVERS.recorder = function (figure, m) {
    var svg = figure.querySelector('svg');
    var cards = [].slice.call(svg.querySelectorAll('[data-part="card"]'));
    var seals = cards.map(function (card) { return card.querySelector('[data-seal]'); });
    var rams = [].slice.call(svg.querySelectorAll('[data-part="ram"]'));
    var shutter = svg.querySelector('[data-part="shutter"]');
    var platform = svg.querySelector('[data-part="platform"]');
    var needle = svg.querySelector('[data-part="needle"]');
    var readout = figure.querySelector('[data-readout]');
    var STARTS = [0, 2.6, 3.5, 4.4];
    var END = 8.6;

    function pose(T) {
      var landed = 0, press = 0, signed = 0, i, u;
      for (i = 0; i < STARTS.length; i++) {
        u = T - STARTS[i];
        var x = m.x0 + (m.xp - m.x0) * ease(span(u, 0.15, 1.0)) + (m.xs - m.xp) * ease(span(u, 1.5, 2.3));
        var fall = ease(span(u, 2.3, 2.6));
        if (u >= 1.0 && u <= 1.5) press = Math.max(press, Math.min(span(u, 1.0, 1.2), 1 - span(u, 1.3, 1.5)));
        landed += fall;
        if (u >= 1.2) signed++;
        cards[i].setAttribute('opacity', span(u, 0, 0.15).toFixed(2));
        seals[i].setAttribute('opacity', u >= 1.2 ? '1' : '0');
        cards[i].__x = x; cards[i].__fall = fall; cards[i].__i = i;
      }
      // Cards already on the scale sink with it; a falling card meets the top of the pile.
      for (i = 0; i < STARTS.length; i++) {
        var rest = -(m.drop + m.sink * landed) + m.cardH * i;
        cards[i].setAttribute('transform', shift(m.X, cards[i].__x, m.Z, rest * cards[i].__fall));
      }
      var close = ease(span(T, 7.0, 7.4));
      var last = cards[4], v = T - 7.2;
      last.setAttribute('opacity', span(v, 0, 0.15).toFixed(2));
      last.setAttribute('transform', shift(m.X, m.x0 + (m.xb - m.x0) * ease(span(v, 0.15, 0.8))));
      shutter.setAttribute('transform', shift(m.Z, -m.shut * close));
      rams.forEach(function (ram) { ram.setAttribute('transform', shift(m.Z, -m.ram * ease(press))); });
      platform.setAttribute('transform', shift(m.Z, -m.sink * landed));
      var a = m.a0 + (m.aPin - m.a0) * clamp(landed / STARTS.length, 0, 1);
      var s = Math.sin(a), c = Math.cos(a);
      var tip = [m.centre[0] + m.needle * (s * m.ex[0] - c * m.ey[0]), m.centre[1] + m.needle * (s * m.ex[1] - c * m.ey[1])];
      var tail = [m.centre[0] - m.tail * (s * m.ex[0] - c * m.ey[0]), m.centre[1] - m.tail * (s * m.ex[1] - c * m.ey[1])];
      needle.setAttribute('d', 'M' + tail[0].toFixed(1) + ' ' + tail[1].toFixed(1) + 'L' + tip[0].toFixed(1) + ' ' + tip[1].toFixed(1));
      var count = Math.round(landed - 0.2 < 0 ? 0 : Math.floor(landed + 0.02));
      var text = T >= 7.9 ? 'stopped before it ran' : press > 0.05 ? 'signing' : signed + ' signed · ' + count + ' kept';
      if (readout && readout.textContent !== text) readout.textContent = text;
    }
    return { pose: pose, end: END, hold: 1.4 };
  };

  /* Fig 2 · height gauge. Rest on the paperwork, lift, slide the carriage, come down on the records. */
  DRIVERS.gauge = function (figure, m) {
    var svg = figure.querySelector('svg');
    var carriage = svg.querySelector('[data-part="carriage"]');
    var slider = svg.querySelector('[data-part="slider"]');
    var readout = figure.querySelector('[data-readout]');
    var high = m.bed + m.claimed * m.unit, low = m.bed + m.recorded * m.unit;
    function pose(T) {
      var up = ease(span(T, 1.0, 1.6)), across = ease(span(T, 1.6, 3.0)), down = ease(span(T, 3.0, 4.4));
      var z = high + (m.lift - high) * up - (m.lift - low) * down;
      carriage.setAttribute('transform', shift(m.X, -m.piles[0] + (m.piles[0] - m.piles[1]) * across));
      slider.setAttribute('transform', shift(m.Z, z));
      var text = T < 1.0 ? 'paperwork · ' + m.claimed : down >= 1 ? 'recorded · ' + m.recorded + ' · gap ' + (m.claimed - m.recorded) : down > 0 ? (z - m.bed > m.claimed * m.unit ? 'coming down' : 'coming down · ' + Math.round((z - m.bed) / m.unit)) : 'moving to the records';
      if (readout && readout.textContent !== text) readout.textContent = text;
    }
    return { pose: pose, end: 4.4, hold: 2.6 };
  };

  /* Fig 3 · pack cabinet. One drawer is open at a time: the station you point at, or the next one on a slow tour. */
  DRIVERS.cabinet = function (figure, m) {
    var drawers = [].slice.call(figure.querySelectorAll('[data-part="drawer"]'));
    var readout = figure.querySelector('[data-readout]');
    var open = drawers.map(function () { return 0; });
    var picked = -1, touring = !still.matches, clock = 0, frame = 0, last = 0, visible = false, idle = 0, held = false;
    function say(index) {
      var station = m.stations[index];
      var text = station ? station.name + ' · ' + station.packs + ' packs · ' + station.questions + ' questions' : m.total + ' packs · ' + m.stations.length + ' stations';
      if (readout && readout.textContent !== text) readout.textContent = text;
    }
    function draw() { drawers.forEach(function (drawer, i) { drawer.setAttribute('transform', shift(m.Y, m.reach[i] * open[i])); }); }
    function tick(now) {
      var dt = last ? Math.min((now - last) / 1000, 1 / 30) : 1 / 60;
      last = now;
      if (touring && clock >= 2.4 * drawers.length * 2) { touring = false; picked = -1; say(-1); }
      if (touring && !held) { clock += dt; picked = Math.floor(clock / 2.4) % drawers.length; say(picked); }
      var moving = false;
      open = open.map(function (value, i) {
        var target = i === picked ? 1 : 0;
        var next = still.matches ? target : value + (target - value) * (1 - Math.exp(-dt / 0.22));
        if (Math.abs(target - next) < 0.002) next = target; else moving = true;
        return next;
      });
      draw();
      frame = visible && (moving || touring) ? requestAnimationFrame(tick) : 0;
    }
    function run() { if (!frame && visible) { last = 0; frame = requestAnimationFrame(tick); } }
    function pick(index) {
      touring = false; picked = index; say(index); clearTimeout(idle); run();
      drawers.forEach(function (drawer, i) { drawer.toggleAttribute('data-picked', i === index); });
    }
    function release() {
      clearTimeout(idle);
      idle = setTimeout(function () { pick(-1); }, 2600);
    }
    m.stations.forEach(function (station, index) {
      var card = document.querySelector('a.station-card[href="station-' + station.id + '.html"]');
      if (!card) return;
      card.addEventListener('pointerenter', function () { pick(index); });
      card.addEventListener('focus', function () { pick(index); });
      card.addEventListener('pointerleave', release);
      card.addEventListener('blur', release);
    });
    new IntersectionObserver(function (entries) { visible = entries[entries.length - 1].isIntersecting; if (visible) run(); }, { rootMargin: '120px 0px' }).observe(figure);
    figure.addEventListener('pointerenter', function () { held = true; });
    figure.addEventListener('pointerleave', function () { held = false; });
    draw(); say(-1);
    return { custom: true, pick: pick };
  };

  /* Fig 4 · module rack. The module for the picked product tab stands up; the others sit down. */
  DRIVERS.rack = function (figure, m) {
    var modules = [].slice.call(figure.querySelectorAll('[data-part="module"]'));
    var readout = figure.querySelector('[data-readout]');
    var tabs = [].slice.call(document.querySelectorAll('#product-tabs .product-tab'));
    var up = modules.map(function () { return 0; }), picked = 0, frame = 0, last = 0;
    function tick(now) {
      var dt = last ? Math.min((now - last) / 1000, 1 / 30) : 1 / 60, moving = false;
      last = now;
      up = up.map(function (value, i) {
        var target = i === picked ? 1 : 0;
        var next = still.matches ? target : value + (target - value) * (1 - Math.exp(-dt / 0.16));
        if (Math.abs(target - next) < 0.002) next = target; else moving = true;
        modules[i].setAttribute('transform', shift(m.Z, m.lift * next));
        return next;
      });
      frame = moving ? requestAnimationFrame(tick) : 0;
    }
    function pick(index) {
      picked = index;
      modules.forEach(function (module, i) { module.toggleAttribute('data-picked', i === index); });
      var text = tabs[index] ? 'amc ' + tabs[index].textContent.trim().toLowerCase() : 'module ' + (index + 1);
      if (readout) readout.textContent = text;
      if (!frame) { last = 0; frame = requestAnimationFrame(tick); }
    }
    tabs.forEach(function (tab, index) {
      tab.addEventListener('click', function () { pick(index); });
      tab.addEventListener('pointerenter', function () { pick(index); });
      tab.addEventListener('focus', function () { pick(index); });
    });
    var active = tabs.findIndex(function (tab) { return tab.classList.contains('active'); });
    pick(active < 0 ? 0 : active);
    var intro = 0, touched = false;
    tabs.forEach(function (tab) { tab.addEventListener('pointerdown', function () { touched = true; clearTimeout(intro); }); });
    if (!still.matches) {
      var seen = new IntersectionObserver(function (entries) {
        if (!entries[entries.length - 1].isIntersecting) return;
        seen.disconnect();
        var at = 0;
        (function next() {
          if (touched) return;
          if (at >= modules.length) { var on = tabs.findIndex(function (tab) { return tab.classList.contains('active'); }); pick(on < 0 ? 0 : on); return; }
          pick(at++);
          intro = setTimeout(next, 420);
        })();
      }, { threshold: 0.5 });
      seen.observe(figure);
    }
    return { custom: true, pick: pick };
  };

  /* Fig 5 · forge line. At each station the pallet gains a part and waits; the key turns, the gate lifts, it moves on.
     One station takes 2 units of T: 0 to 0.8 arrive, 0.8 to 1.2 work, 1.2 to 1.6 key, 1.6 to 2.0 gate. */
  DRIVERS.forge = function (figure, m) {
    var svg = figure.querySelector('svg');
    var pallet = svg.querySelector('[data-part="pallet"]');
    var gains = [].slice.call(svg.querySelectorAll('[data-gain]'));
    var shutters = [].slice.call(svg.querySelectorAll('[data-part="shutter"]'));
    var keys = [].slice.call(svg.querySelectorAll('[data-part="key"]'));
    var readout = figure.querySelector('[data-readout]');
    var stops = [m.x0].concat(m.stations).concat([m.end]);
    function pose(T) {
      var k = Math.min(Math.floor(T / 2), 4), u = T - k * 2;
      var x = k >= 4 ? stops[4] + (stops[5] - stops[4]) * ease(span(u, 0, 0.8)) : stops[k] + (stops[k + 1] - stops[k]) * ease(span(u, 0, 0.8));
      pallet.setAttribute('transform', shift(m.X, x));
      gains.forEach(function (gain, i) { gain.setAttribute('opacity', (T >= i * 2 + 0.8 ? ease(span(T - i * 2, 0.8, 1.2)) : 0).toFixed(2)); });
      shutters.forEach(function (shutter, i) { shutter.setAttribute('transform', shift(m.Z, -m.shut * ease(span(T - i * 2, 1.6, 2.0)))); });
      keys.forEach(function (key, i) {
        var a = Math.PI / 2 * ease(span(T - i * 2, 1.2, 1.6)), c = m.keys[i], s = Math.sin(a), co = Math.cos(a);
        var tip = [c[0] + 4 * (s * m.ex[0] - co * m.ey[0]), c[1] + 4 * (s * m.ex[1] - co * m.ey[1])];
        key.setAttribute('d', 'M' + c[0] + ' ' + c[1] + 'L' + tip[0].toFixed(1) + ' ' + tip[1].toFixed(1));
      });
      var text = k >= 4 ? 'recorded deployment' : u < 0.8 ? (k ? 'approved · moving on' : 'a written brief') : u < 1.2 ? m.names[k] : u < 1.6 ? m.names[k] + ' · approving this version' : m.names[k] + ' · approved and signed';
      if (readout && readout.textContent !== text) readout.textContent = text;
    }
    return { pose: pose, end: 8.8, hold: 2.2 };
  };

  /* Fig 6 · level stairs. The claim hops to L1. The record hops to L1, then L2, and stops at the barrier. */
  DRIVERS.levels = function (figure, m) {
    var svg = figure.querySelector('svg');
    var claim = svg.querySelector('[data-part="claim"]'), record = svg.querySelector('[data-part="record"]');
    var readout = figure.querySelector('[data-readout]');
    function hop(node, steps, arc) { node.setAttribute('transform', shift(m.X, -m.run * steps, m.Z, m.rise * steps + arc)); }
    function pose(T) {
      var a = ease(span(T, 0.6, 1.4)), b = ease(span(T, 1.8, 2.6)), c = ease(span(T, 3.0, 3.8));
      hop(claim, a, 7 * Math.sin(Math.PI * a));
      hop(record, b + c, 7 * (Math.sin(Math.PI * b) + Math.sin(Math.PI * c)));
      var text = T < 0.6 ? 'both start at L0' : T < 1.8 ? 'self-reported · L1 at most' : T < 3.8 ? 'observed by AMC · climbing' : 'observed · L2 · the highest level today';
      if (readout && readout.textContent !== text) readout.textContent = text;
    }
    return { pose: pose, end: 4.2, hold: 2.4 };
  };

  /* ── figures: each slot loads its figure when the reader comes near, then its driver runs ── */
  var mounted = {};
  function tour(driver, speed) {
    var frame = 0, last = 0, clock = 0, visible = false, held = false, ROUNDS = 3;
    function tick(now) {
      var dt = last ? Math.min((now - last) / 1000, 1 / 30) : 1 / 60;
      last = now;
      var round = driver.end + driver.hold;
      clock = Math.min(clock + dt * speed, round * ROUNDS - driver.hold);   // it stops on its last pose
      driver.pose(Math.min(clock % round, driver.end));
      frame = visible && !held && clock < round * ROUNDS - driver.hold ? requestAnimationFrame(tick) : 0;
    }
    function resume() { if (visible && !held && !frame) { last = 0; frame = requestAnimationFrame(tick); } }
    driver.figure.addEventListener('pointerenter', function () { held = true; });
    driver.figure.addEventListener('pointerleave', function () { held = false; resume(); });
    driver.figure.addEventListener('focusin', function () { held = true; });
    driver.figure.addEventListener('focusout', function () { held = false; resume(); });
    if (still.matches) { driver.pose(driver.end); return; }
    new IntersectionObserver(function (entries) {
      var now = entries[entries.length - 1].isIntersecting;
      if (now && !visible) clock = 0;          // back in view: play it again from the start
      visible = now;
      resume();
    }, { rootMargin: '-10% 0px' }).observe(driver.figure);
  }
  function mount(slot, html) {
    slot.innerHTML = html;
    slot.removeAttribute('role'); slot.removeAttribute('aria-label');
    slot.classList.add('is-loaded');
    var figure = slot.querySelector('.iso-figure[data-figure]');
    var make = figure && DRIVERS[figure.getAttribute('data-figure')];
    if (!make) return;
    var driver = make(figure, JSON.parse(figure.getAttribute('data-model')));
    driver.figure = figure;
    mounted[figure.getAttribute('data-figure')] = driver;
    if (driver.pose) driver.pose(0);
    var story = slot.closest('[data-story]');
    if (story && story.__attach) story.__attach(driver);
    else if (!driver.custom && !story) tour(driver, 0.9);
  }
  var slots = [].slice.call(document.querySelectorAll('[data-figure-src]'));
  var loader = new IntersectionObserver(function (entries) {
    entries.forEach(function (entry) {
      if (!entry.isIntersecting) return;
      loader.unobserve(entry.target);
      fetch(entry.target.getAttribute('data-figure-src'))
        .then(function (response) { if (!response.ok) throw new Error(String(response.status)); return response.json(); })
        .then(function (data) { mount(entry.target, data.html); })
        .catch(function () { entry.target.classList.add('is-missing'); });   // the label and the text beside it still say it
    });
  }, { rootMargin: '900px 0px' });

  /* ── scroll story: the steps column drives the bench. Sticky layout is CSS; this only reads scroll. ── */
  [].slice.call(document.querySelectorAll('[data-story]')).forEach(function (story) {
    var steps = [].slice.call(story.querySelectorAll('.story-step'));
    if (!steps.length) return;
    var driver = null, target = 0, shown = 0, frame = 0, last = 0;
    // Step k owns the time span MARKS[k]..MARKS[k+1] of the bench: in, sign, land and fill, gate.
    var MARKS = [0, 1.0, 1.55, 7.0, 8.6];
    var narrow = window.matchMedia('(max-width: 900px)');
    story.classList.add('is-live');
    function read() {
      // Wide: the text sits mid-box beside the figure. Narrow: the text sits at the top of its box, under the figure.
      var vh = window.innerHeight, active = 0, T = 0;
      steps.forEach(function (step, k) {
        var box = step.getBoundingClientRect();
        var from = vh * (narrow.matches ? 0.95 : 0.75), run = narrow.matches ? vh * 0.4 : box.height * 0.6;
        if (from >= box.top) { active = k; T = MARKS[k] + (MARKS[k + 1] - MARKS[k]) * clamp((from - box.top) / run, 0, 1); }
      });
      steps.forEach(function (step, k) { step.classList.toggle('is-active', k === active); });
      story.style.setProperty('--story', (active / (steps.length - 1)).toFixed(3));
      target = T;
      if (!frame) { last = 0; frame = requestAnimationFrame(tick); }
    }
    function tick(now) {
      var dt = last ? Math.min((now - last) / 1000, 1 / 30) : 1 / 60;
      last = now;
      shown = still.matches ? target : shown + (target - shown) * (1 - Math.exp(-dt / 0.16));
      if (Math.abs(target - shown) < 0.004) shown = target;
      if (driver) driver.pose(shown);
      frame = shown !== target ? requestAnimationFrame(tick) : 0;
    }
    story.__attach = function (next) { driver = next; read(); driver.pose(target); shown = target; };
    window.addEventListener('scroll', read, { passive: true });
    window.addEventListener('resize', read);
    read();
  });
  slots.forEach(function (slot) { loader.observe(slot); });

  /* ── page progress ── */
  var bar = document.createElement('div');
  bar.className = 'scroll-progress'; bar.setAttribute('aria-hidden', 'true');
  document.body.appendChild(bar);
  function progress() {
    var room = document.documentElement.scrollHeight - window.innerHeight;
    bar.style.transform = 'scaleX(' + (room > 0 ? clamp(window.scrollY / room, 0, 1) : 0).toFixed(4) + ')';
  }
  window.addEventListener('scroll', progress, { passive: true });
  progress();

  /* ── copy buttons on command blocks ── */
  [].slice.call(document.querySelectorAll('.hero-install, .install-command')).forEach(function (block) {
    var button = document.createElement('button');
    button.type = 'button'; button.className = 'copy-btn'; button.textContent = 'copy';
    button.setAttribute('aria-label', 'Copy the commands');
    button.addEventListener('click', function () {
      var source = block.cloneNode(true);
      [].slice.call(source.querySelectorAll('.copy-btn, .hi-prompt, .hl')).forEach(function (node) { node.remove(); });
      [].slice.call(source.querySelectorAll('br')).forEach(function (node) { node.replaceWith('\n'); });
      var text = source.textContent.split('\n').map(function (line) { return line.trim(); }).filter(Boolean).join('\n');
      var done = function (word) { button.textContent = word; button.classList.add('is-done'); setTimeout(function () { button.textContent = 'copy'; button.classList.remove('is-done'); }, 1600); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(function () { done('copied'); }, function () { done('select and copy'); });
      else done('select and copy');
    });
    block.classList.add('has-copy');
    block.appendChild(button);
  });

  /* ── count up the stats once, then put the exact printed text back ── */
  var stats = [].slice.call(document.querySelectorAll('.stat-value'));
  if (!still.matches && stats.length) {
    var counter = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        counter.unobserve(entry.target);
        var node = entry.target, final = node.textContent, goal = Number(final.replace(/[^\d]/g, '')), start = 0;
        if (!goal) return;
        function step(now) {
          if (!start) start = now;
          var t = ease((now - start) / 900);
          node.textContent = t >= 1 ? final : Math.round(goal * t).toLocaleString('en-US');
          if (t < 1) requestAnimationFrame(step);
        }
        requestAnimationFrame(step);
      });
    }, { threshold: 0.6 });
    stats.forEach(function (node) { counter.observe(node); });
  }

  /* ── reveal on scroll for the parts this file adds (works with no library) ── */
  var reveal = new IntersectionObserver(function (entries) {
    entries.forEach(function (entry) { if (entry.isIntersecting) { entry.target.classList.add('is-in'); reveal.unobserve(entry.target); } });
  }, { threshold: 0.35 });
  [].slice.call(document.querySelectorAll('.forge-track, .gap-big')).forEach(function (node) { node.classList.add('is-armed'); reveal.observe(node); });

  /* ── pointer effects: only for a mouse or trackpad, and never when motion is reduced ── */
  var fine = window.matchMedia('(hover: hover) and (pointer: fine)');
  if (fine.matches && !still.matches) {
    // a ring that trails the pointer; the system cursor stays as it is
    var ring = document.createElement('div');
    ring.className = 'cursor-ring'; ring.setAttribute('aria-hidden', 'true');
    document.body.appendChild(ring);
    var px = -100, py = -100, rx = -100, ry = -100, ringFrame = 0, ringLast = 0;
    function follow(now) {
      var dt = ringLast ? Math.min((now - ringLast) / 1000, 1 / 30) : 1 / 60;
      ringLast = now;
      var share = 1 - Math.exp(-dt / 0.09);
      rx += (px - rx) * share; ry += (py - ry) * share;
      ring.style.transform = 'translate(' + rx.toFixed(1) + 'px,' + ry.toFixed(1) + 'px)';
      ringFrame = Math.abs(px - rx) + Math.abs(py - ry) > 0.2 ? requestAnimationFrame(follow) : 0;
    }
    document.addEventListener('pointermove', function (event) {
      px = event.clientX; py = event.clientY;
      ring.classList.add('is-on');
      var hot = event.target.closest && event.target.closest('a, button, summary, .product-tab, .iso-stage');
      ring.classList.toggle('is-hot', !!hot);
      if (!ringFrame) { ringLast = 0; ringFrame = requestAnimationFrame(follow); }
    }, { passive: true });
    document.addEventListener('pointerleave', function () { ring.classList.remove('is-on'); });

    // buttons lean a few pixels toward the pointer
    [].slice.call(document.querySelectorAll('.btn-primary, .nav-cta, .btn-xl')).forEach(function (button) {
      button.addEventListener('pointermove', function (event) {
        var box = button.getBoundingClientRect();
        button.style.transform = 'translate(' + ((event.clientX - box.left - box.width / 2) * 0.12).toFixed(1) + 'px,' + ((event.clientY - box.top - box.height / 2) * 0.2).toFixed(1) + 'px)';
      });
      button.addEventListener('pointerleave', function () { button.style.transform = ''; });
    });

    // cards carry a soft light under the pointer
    [].slice.call(document.querySelectorAll('.pricing-card, .product-info-card, .station-card, .research-item, .story-step')).forEach(function (card) {
      card.classList.add('spot');
      card.addEventListener('pointermove', function (event) {
        var box = card.getBoundingClientRect();
        card.style.setProperty('--mx', (event.clientX - box.left).toFixed(0) + 'px');
        card.style.setProperty('--my', (event.clientY - box.top).toFixed(0) + 'px');
      });
    });

    // the hero terminal tilts a little
    var menu = document.querySelector('.hero-menu');
    var hero = document.querySelector('.hero');
    if (menu && hero) {
      hero.addEventListener('pointermove', function (event) {
        var box = hero.getBoundingClientRect();
        var nx = (event.clientX - box.left) / box.width - 0.5, ny = (event.clientY - box.top) / box.height - 0.5;
        menu.style.transform = 'perspective(900px) rotateY(' + (nx * 5).toFixed(2) + 'deg) rotateX(' + (-ny * 4).toFixed(2) + 'deg)';
      });
      hero.addEventListener('pointerleave', function () { menu.style.transform = ''; });
    }
  }

  /* ── the hero menu's highlight walks down the list, as it does when you press the arrow keys ── */
  var lines = document.querySelector('.menu-body');
  if (lines && !still.matches) {
    var raw = lines.textContent.split('\n'), question = raw[0], items = raw.slice(1).map(function (line) { return line.replace(/^[\s❯]+/, ''); }), at = 0;
    var paint = function () {
      lines.textContent = '';
      var q = document.createElement('span'); q.className = 'menu-q'; q.textContent = question; lines.appendChild(q);
      items.forEach(function (item, index) {
        lines.appendChild(document.createTextNode('\n'));
        if (index === at) { var on = document.createElement('span'); on.className = 'menu-on'; on.textContent = '❯ ' + item; lines.appendChild(on); }
        else lines.appendChild(document.createTextNode('  ' + item));
      });
    };
    var walked = 0, walking = setInterval(function () { at = (at + 1) % items.length; paint(); if (++walked >= items.length * 2) clearInterval(walking); }, 1900);
    lines.addEventListener('pointerenter', function () { clearInterval(walking); });
  }

  /* ── with GSAP present: a little depth on scroll ── */
  window.addEventListener('load', function () {
    if (still.matches || typeof gsap === 'undefined' || typeof ScrollTrigger === 'undefined') return;
    gsap.registerPlugin(ScrollTrigger);
    var right = document.querySelector('.hero-right'), left = document.querySelector('.hero-left');
    if (right) gsap.to(right, { yPercent: -10, ease: 'none', scrollTrigger: { trigger: '.hero', start: 'top top', end: 'bottom top', scrub: true } });
    if (left) gsap.to(left, { yPercent: 6, ease: 'none', scrollTrigger: { trigger: '.hero', start: 'top top', end: 'bottom top', scrub: true } });
    gsap.utils.toArray('.gap-figure, .cabinet-figure').forEach(function (node) {
      gsap.fromTo(node, { scale: 0.94 }, { scale: 1, ease: 'none', scrollTrigger: { trigger: node, start: 'top 95%', end: 'top 45%', scrub: true } });
    });
    gsap.utils.toArray('.section-heading .label').forEach(function (label) {
      gsap.fromTo(label, { letterSpacing: '0.5em', opacity: 0 }, { letterSpacing: '0.16em', opacity: 1, duration: 0.9, ease: 'power3.out', scrollTrigger: { trigger: label, start: 'top 92%', once: true } });
    });
  });

  window.__amcFigures = mounted;
})();
