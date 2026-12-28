(() => {
  'use strict';

  // ---------- DOM ----------
  const calcEl = document.getElementById('calc');
  const safeProbe = document.getElementById('safeProbe');
  const displayEl = document.getElementById('display');
  const textEl = document.getElementById('displayText');
  const exprEl = document.getElementById('expr');
  const exprTextEl = document.getElementById('exprText');
  const keypad = document.getElementById('keypad');
  const clearKey = document.getElementById('clearKey');
  const deleteKey = document.querySelector('[data-key="bs"]');
  const negateKey = document.querySelector('[data-key="negate"]');
  const historyBtn = document.getElementById('historyBtn');
  const modeBtn = document.getElementById('modeBtn');
  const minuteHands = document.querySelectorAll('.minute-hand');   // iPhone and Duo clocks
  const decimalKey = document.querySelector('[data-key="."]');
  const percentKey = document.querySelector('[data-key="percent"]');
  const digitKeys = Array.from(document.querySelectorAll('.key.num')).filter((k) => /^\d$/.test(k.dataset.key));
  const signKeys = Array.from(document.querySelectorAll('.key.op')).filter((k) => k.dataset.key === '+' || k.dataset.key === '-');

  // Each hint key's speck sits below the symbol, a little right of centre, with a slightly
  // different spot, size and shape per key, so it reads as dust rather than a mark.
  // Picked once per launch, so a key's speck doesn't move between presses.
  const between = (a, b) => a + Math.random() * (b - a);
  digitKeys.concat(signKeys).forEach((key) => {
    const corner = () => between(35, 65).toFixed(0) + '%';
    // Offsets from the key's centre, in points on a portrait key (84.25pt), so they scale
    // with the key and land in the same spot on the wider landscape keys.
    key.style.setProperty('--speck-dx', between(4.2, 10.1).toFixed(1));
    key.style.setProperty('--speck-dy', between(23.6, 27.8).toFixed(1));
    key.style.setProperty('--speck-size', between(1.4, 1.9).toFixed(2));
    key.style.setProperty('--speck-shape', [corner(), corner(), corner(), corner()].join(' '));
    key.style.setProperty('--speck-rot', between(0, 180).toFixed(0) + 'deg');
  });

  const MAX_DIGITS = 9;
  const BASE_FONT = 64;
  const MIN_SCALE = 0.75;
  const LONG_PRESS_MS = 700;
  const STORAGE_KEY = 'calc.target';
  const MODE_STORAGE_KEY = 'calc.mode';
  const SPECKS_STORAGE_KEY = 'calc.specks';

  // ---------- Version (from the path) ----------
  // The same files are served at /, /us/, /uk/ and /eu/ (see netlify.toml). The path picks
  // the number format and the order of the date trick. / is the US version.
  const VERSIONS = {
    us: { lang: 'en-US', group: ',', decimal: '.', dayFirst: false },
    uk: { lang: 'en-GB', group: ',', decimal: '.', dayFirst: true },
    eu: { lang: 'en', group: '.', decimal: ',', dayFirst: true },
  };
  const version = VERSIONS[(location.pathname.match(/^\/(us|uk|eu)(\/|$)/) || [])[1] || 'us'];
  document.documentElement.lang = version.lang;
  decimalKey.textContent = version.decimal;

  // ---------- Calculator state ----------
  // raw: the expression as entered, alternating numbers and operators, e.g. [55, '+', 6623, '+'].
  //      It's what the big line shows. It never contains the number currently being typed.
  // tokens: the evaluation stack derived from raw, reduced by precedence as iOS does.
  let raw = [];
  let tokens = [];
  let entry = null;        // string being typed ("12.5", "-0"), or null
  let shown = 0;           // result shown when nothing is pending
  let lastOp = null;       // for repeated "="
  let lastOperand = null;
  let lastExpr = '';       // grey line above a result

  // ---------- Secret force state ----------
  const secret = {
    target: null,   // number, or null
    mode: null,     // 'classic' (drumming) or 'new' (Sum Duo)
    armed: false,
    started: false,
    seq: '',        // characters to feed, e.g. "1234" or "12.5"
    idx: 0,
  };

  const newTrick = {
    active: false,
    ready: false,
    spectator: null,
    base: null,
    placeholder: null,
  };
  let specksOn = localStorage.getItem(SPECKS_STORAGE_KEY) !== 'off';   // hold % to toggle
  let speckGuide = null;   // what the specks show; only refreshed on = or an operator
  let decimalPeekTimer = null;
  let decimalPeeking = false;

  // ---------- Helpers ----------
  const PREC = { '+': 1, '-': 1, '*': 2, '/': 2 };
  const OP_SYMBOL = { '+': '+', '-': '−', '*': '×', '/': '÷' };

  function apply(a, op, b) {
    switch (op) {
      case '+': return a + b;
      case '-': return a - b;
      case '*': return a * b;
      case '/': return b === 0 ? NaN : a / b;
    }
    return b;
  }

  function round9(n) {
    if (!isFinite(n)) return n;
    return parseFloat(n.toPrecision(9));
  }

  function pending() { return raw.length > 0; }

  // The value the display is "on": the number being typed, the running value of a pending
  // expression, or the last result.
  function currentValue() {
    if (entry !== null) return parseFloat(entry) || 0;
    if (pending()) return tokens[tokens.length - 2];
    return shown;
  }

  // Reduce the token stack while the top operator's precedence >= minPrec.
  function reduce(minPrec) {
    while (tokens.length >= 3) {
      const op = tokens[tokens.length - 2];
      if (PREC[op] < minPrec) break;
      const b = tokens.pop(); tokens.pop(); const a = tokens.pop();
      tokens.push(round9(apply(a, op, b)));
    }
  }

  // Rebuild the evaluation stack from the raw expression.
  function rebuild() {
    tokens = [];
    for (const t of raw) {
      if (typeof t === 'string') { reduce(PREC[t]); tokens.push(t); }
      else tokens.push(t);
    }
  }

  function addThousandsSeparators(intPart) {
    return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, version.group);
  }

  // Format a typed entry string exactly as typed (keeps trailing "." / zeros).
  function formatEntry(s) {
    let neg = false;
    if (s[0] === '-') { neg = true; s = s.slice(1); }
    const [i, f] = s.split('.');
    let out = addThousandsSeparators(i || '0');
    if (f !== undefined) out += version.decimal + f;
    return (neg ? '-' : '') + out;
  }

  // Format a computed number the way iOS does (9 significant digits, grouped, e-notation when huge).
  function formatNumber(n) {
    if (Number.isNaN(n) || !isFinite(n)) return 'Error';
    if (Object.is(n, -0)) return '-0';
    const abs = Math.abs(n);
    if (abs !== 0 && (abs >= 1e9 || abs < 1e-8)) {
      let [m, e] = n.toExponential(8).split('e');
      m = m.replace(/\.?0+$/, '');
      return m.replace('.', version.decimal) + 'e' + (e[0] === '+' ? e.slice(1) : e);
    }
    let s = String(round9(n));
    if (s.includes('e')) s = n.toFixed(9).replace(/\.?0+$/, '');
    let neg = false;
    if (s[0] === '-') { neg = true; s = s.slice(1); }
    const [i, f] = s.split('.');
    let out = addThousandsSeparators(i);
    if (f) out += version.decimal + f;
    return (neg ? '-' : '') + out;
  }

  // A number as an ungrouped entry string, for turning results into editable entries.
  function toEntry(n) {
    const s = String(round9(n));
    return s.includes('e') || !isFinite(n) ? null : s;
  }

  function rawText() {
    return raw.map((t) => (typeof t === 'string' ? OP_SYMBOL[t] : formatNumber(t))).join('');
  }

  // The big white line: the expression as it's being built, or the number / result.
  function bigText() {
    if (newTrick.ready) return formatNumber(secret.target);
    if (newTrick.active) return entry !== null ? formatEntry(entry) : formatNumber(newTrick.placeholder);
    if (pending()) return rawText() + (entry !== null ? formatEntry(entry) : '');
    return entry !== null ? formatEntry(entry) : formatNumber(shown);
  }

  // iOS shrinks long text to fit, down to 75% of its size, and beyond that lets it run
  // off the left edge with a fade.
  function fitText(el, container) {
    el.style.fontSize = '';   // back to the CSS size, which scales with screen width
    const base = parseFloat(getComputedStyle(el).fontSize) || BASE_FONT;
    const avail = container.clientWidth;
    if (el.scrollWidth > avail) {
      el.style.fontSize = Math.max(base * MIN_SCALE, base * avail / el.scrollWidth).toFixed(2) + 'px';
    }
    container.classList.toggle('clipped', el.scrollWidth > avail + 0.5);
  }

  function fitDisplay() {
    fitText(textEl, displayEl);
    fitText(exprTextEl, exprEl);
  }

  function render() {
    textEl.textContent = bigText();
    exprTextEl.textContent = newTrick.ready
      ? formatNumber(newTrick.base) + '+' + formatNumber(newTrick.spectator)
      : (pending() ? '' : lastExpr);
    clearKey.textContent = (entry !== null || pending() || newTrick.active) ? 'C' : 'AC';
    fitDisplay();
    updateHints();
  }

  function resetAll() {
    cancelNewTrick();
    raw = [];
    tokens = [];
    entry = null;
    shown = 0;
    lastOp = null;
    lastOperand = null;
    lastExpr = '';
    disarm();
    render();
  }

  // ---------- Input handlers ----------
  function inputDigit(d) {
    if (newTrick.ready) return;
    if (newTrick.active) {
      if (entry === null) entry = d === '.' ? '0.' : d;
      else {
        if (d === '.' && entry.includes('.')) return;
        const digits = entry.replace(/[-.]/g, '').length;
        if (d !== '.' && digits >= MAX_DIGITS) return;
        if (entry === '0' && d !== '.') entry = d;
        else entry += d;
      }
      newTrick.spectator = parseFloat(entry) || 0;
      render();
      return;
    }
    if (entry === null) {
      if (!pending()) lastExpr = '';   // typing after a result starts fresh
      entry = d === '.' ? '0.' : d;
    } else {
      if (d === '.' && entry.includes('.')) return;
      const digits = entry.replace(/[-.]/g, '').length;
      if (d !== '.' && digits >= MAX_DIGITS) return;
      if (entry === '0' && d !== '.') entry = d;
      else if (entry === '-0' && d !== '.') entry = '-' + d;
      else entry += d;
    }
    render();
  }

  function inputOperator(op) {
    if (newTrick.active || newTrick.ready) {
      return;
    }
    if (op === '+' && secret.mode === 'new' && secret.target !== null && !secret.armed) {
      startNewTrick();
      return;
    }
    lastOp = null;
    lastExpr = '';
    const last = raw[raw.length - 1];
    if (entry === null && typeof last === 'string') {
      // Operator pressed again with nothing typed in between: arms the force, but only on
      // the operator the live dot points to, so the sum always really reaches the target.
      const g = last === op ? guide() : null;
      if (g && g.op === op) {
        arm(g.seq);
        return;
      }
      raw[raw.length - 1] = op;   // change the pending operator
    } else {
      raw.push(currentValue(), op);
    }
    entry = null;
    rebuild();
    refreshSpecks();
    render();
  }

  function inputEquals() {
    if (newTrick.active && entry === null) return;
    if (newTrick.active && !newTrick.ready) {
      const result = secret.target;
      newTrick.spectator = currentValue();
      newTrick.base = round9(result - newTrick.spectator);
      const expression = formatNumber(newTrick.base) + '+' + formatNumber(newTrick.spectator);
      clearTarget();
      cancelNewTrick();
      entry = null;
      raw = [];
      tokens = [];
      shown = result;
      lastExpr = expression;
      lastOp = null;
      lastOperand = null;
      render();
      return;
    }
    if (newTrick.ready) {
      lastExpr = formatNumber(newTrick.base) + '+' + formatNumber(newTrick.spectator);
      const result = secret.target;
      shown = result;
      raw = [];
      tokens = [];
      entry = null;
      lastOp = null;
      lastOperand = null;
      clearTarget();
      cancelNewTrick();
      render();
      return;
    }
    if (secret.armed) { finishForce(); return; }
    if (pending()) {
      const v = currentValue();
      lastOp = raw[raw.length - 1];
      lastOperand = v;
      raw.push(v);
      lastExpr = rawText();
      rebuild();
      reduce(1);
      shown = tokens[0];
    } else if (lastOp !== null) {
      const v = currentValue();
      lastExpr = formatNumber(v) + OP_SYMBOL[lastOp] + formatNumber(lastOperand);
      shown = round9(apply(v, lastOp, lastOperand));
    } else {
      shown = currentValue();
      lastExpr = '';
    }
    raw = [];
    tokens = [];
    entry = null;
    refreshSpecks();
    render();
  }

  function inputNegate() {
    if (entry !== null) {
      entry = entry[0] === '-' ? entry.slice(1) : '-' + entry;
    } else if (pending()) {
      entry = '-0';
    } else {
      shown = shown === 0 ? -0 : -shown;
      if (Object.is(shown, -0)) entry = '-0';
    }
    render();
  }

  function inputPercent() {
    const v = currentValue();
    const last = raw[raw.length - 1];
    let result;
    if (typeof last === 'string' && (last === '+' || last === '-')) {
      result = tokens[tokens.length - 2] * v / 100;
    } else {
      result = v / 100;
    }
    result = round9(result);
    if (pending()) entry = toEntry(result) ?? '0';   // becomes the operand being entered
    else { shown = result; entry = null; }
    render();
  }

  // C clears the number being typed; AC (or C with nothing typed) clears everything.
  function inputClear() {
    if (newTrick.active || newTrick.ready) {
      cancelNewTrick();
      raw = [];
      tokens = [];
      entry = null;
      shown = 0;
      lastOp = null;
      lastOperand = null;
      lastExpr = '';
      disarm();
      render();
      return;
    }
    if (entry !== null) {
      entry = null;
      if (!pending()) shown = 0;
      render();
      return;
    }
    resetAll();
  }

  // Deletes the last character of what's on screen: a digit of the number being typed,
  // a trailing operator of the expression, or a digit of a result (which becomes editable).
  function backspace() {
    if (entry === null) {
      if (pending()) {
        raw.pop();                          // the trailing operator
        entry = toEntry(raw.pop());
        rebuild();
        render();
        return;
      }
      // Editing a result clears its grey expression and forgets the last operation, as on iOS
      // (from Demian Max's version).
      lastExpr = '';
      lastOp = null;
      lastOperand = null;
      if (shown === 0) { render(); return; }
      entry = toEntry(shown);
      if (entry === null) { shown = 0; render(); return; }
    }
    entry = entry.slice(0, -1);
    if (entry === '' || entry === '-') { entry = null; if (!pending()) shown = 0; }
    render();
  }

  // ---------- Secret force ----------
  function loadTarget() {
    const fromUrl = new URLSearchParams(location.search).get('t') || (location.hash.match(/^#t=(.+)$/) || [])[1];
    if (fromUrl !== undefined && fromUrl !== null && fromUrl !== '') {
      setTarget(parseFloat(fromUrl));
      history.replaceState(null, '', location.pathname);
      return;
    }
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored !== null && stored !== '') {
      secret.target = parseFloat(stored);
      if (Number.isNaN(secret.target)) secret.target = null;
    }
    const storedMode = localStorage.getItem(MODE_STORAGE_KEY);
    secret.mode = storedMode === 'new' || storedMode === 'classic' ? storedMode : (secret.target !== null ? 'classic' : null);
    showTell();
  }

  // The tell, on the clock's minute hand:
  //   3 o'clock  nothing set
  //   9 o'clock  target set (and while digits are still being fed)
  //   6 o'clock  all delta digits entered, ready for =
  function showTell() {
    let dx = 1, dy = 0;                                      // 3 o'clock
    if (secret.armed && secret.idx >= secret.seq.length) { dx = 0; dy = 1; }   // 6 o'clock
    else if (secret.target !== null) dx = -1;                // 9 o'clock
    minuteHands.forEach((hand) => {
      const len = parseFloat(hand.dataset.len);
      hand.setAttribute('x2', String(parseFloat(hand.getAttribute('x1')) + dx * len));
      hand.setAttribute('y2', String(parseFloat(hand.getAttribute('y1')) + dy * len));
    });
    updateHints();
  }

  // The live dots. With a force number set and not armed, a dot sits under + or −,
  // whichever reaches the target from what's on screen now, and another under the number
  // key for how many digits that would take. They only change when = or an operator is
  // pressed, so they stay still while numbers are typed. Both go as soon as the force is
  // armed, and holding % hides or shows them.
  function refreshSpecks() {
    speckGuide = guide();
  }

  function updateHints() {
    digitKeys.concat(signKeys).forEach((key) => key.classList.remove('secret-count-hint'));
    const g = speckGuide;
    if (!g || !specksOn || secret.armed || secret.target === null ||
        newTrick.active || newTrick.ready) return;
    const signKey = signKeys.find((candidate) => candidate.dataset.key === g.op);
    if (signKey) signKey.classList.add('secret-count-hint');
    const count = (g.seq.match(/\d/g) || []).length;
    const key = digitKeys.find((candidate) => candidate.dataset.key === String(count));
    if (key) key.classList.add('secret-count-hint');
  }

  function setTarget(n, mode = secret.mode || 'classic') {
    if (Number.isNaN(n) || n === null) return clearTarget();
    secret.target = round9(n);
    secret.mode = mode === 'new' ? 'new' : 'classic';
    speckGuide = null;   // nothing shows until the next = or operator
    localStorage.setItem(STORAGE_KEY, String(secret.target));
    localStorage.setItem(MODE_STORAGE_KEY, secret.mode);
    showTell();
  }

  function clearTarget() {
    secret.target = null;
    speckGuide = null;
    secret.mode = null;
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(MODE_STORAGE_KEY);
    showTell();
  }

  function cancelNewTrick() {
    newTrick.active = false;
    newTrick.ready = false;
    newTrick.spectator = null;
    newTrick.base = null;
    newTrick.placeholder = null;
  }

  function startNewTrick() {
    cancelNewTrick();
    newTrick.active = true;
    newTrick.base = secret.target;
    newTrick.placeholder = currentValue();
    raw = [];
    tokens = [];
    entry = null;
    shown = 0;
    lastExpr = '';
    render();
  }


  function disarm() {
    secret.armed = false;
    secret.started = false;
    secret.seq = '';
    secret.idx = 0;
    showTell();
  }

  // Evaluate a token stack that ends with an operator, with q as the final operand.
  function evalWith(t, q) {
    const saved = tokens;
    tokens = t.concat([q]);
    reduce(1);
    const v = tokens[0];
    tokens = saved;
    return v;
  }

  // The operand q that makes the pending expression (ending in an operator) equal the target.
  // Every operator is linear in its last operand (a + b*q), except ÷ which is a + b/q.
  function solveOperand(t, target) {
    const op = t[t.length - 1];
    if (op === '/') {
      const f1 = evalWith(t, 1), f2 = evalWith(t, 2);
      const b = 2 * (f1 - f2), a = f1 - b;
      return b / (target - a);
    }
    const f0 = evalWith(t, 0), f1 = evalWith(t, 1);
    return (target - f0) / (f1 - f0);
  }

  // The token stack there would be after pressing op now (without changing state).
  function prospectiveTokens(op) {
    const savedRaw = raw, savedTokens = tokens;
    raw = raw.slice();
    const last = raw[raw.length - 1];
    if (entry === null && typeof last === 'string') raw[raw.length - 1] = op;
    else raw.push(currentValue(), op);
    rebuild();
    const out = tokens;
    raw = savedRaw; tokens = savedTokens;
    return out;
  }

  // The number the spectator would need to enter after op to land on the target.
  function neededFor(op) {
    return round9(solveOperand(prospectiveTokens(op), secret.target));
  }

  // Which of + or − reaches the target from the current state, and the digits to enter
  // after it. null when there's no force number, it's armed, the screen already shows the
  // target, or the number needed has too many digits to type.
  function guide() {
    if (secret.target === null || secret.mode !== 'classic' || secret.armed ||
        newTrick.active || newTrick.ready) return null;
    const need = round9(solveOperand(prospectiveTokens('+'), secret.target));
    if (!Number.isFinite(need) || need === 0) return null;
    const op = need > 0 ? '+' : '-';
    const q = Math.abs(need);
    const seq = String(q);
    if (!/^\d+(\.\d+)?$/.test(seq) || (seq.match(/\d/g) || []).length > MAX_DIGITS) return null;
    if (round9(evalWith(prospectiveTokens(op), q)) !== secret.target) return null;
    return { op, seq };
  }

  function arm(seq) {
    speckGuide = null;
    secret.seq = seq;
    secret.idx = 0;
    secret.started = false;
    secret.armed = true;
    showTell();
  }

  function feedForcedChar() {
    if (secret.idx >= secret.seq.length) return;
    const ch = secret.seq[secret.idx++];
    secret.started = true;
    inputDigit(ch);
    showTell();
  }

  // Backspace while armed: remove the last fed digit so the next tap re-enters it.
  function forceBackspace() {
    if (secret.idx === 0 || entry === null) return;
    secret.idx--;
    entry = entry.slice(0, -1);
    if (entry === '') entry = null;
    render();
    showTell();
  }

  function forceEntryComplete() {
    return secret.armed && secret.idx >= secret.seq.length;
  }

  function finishForce() {
    const t = secret.target;
    lastExpr = bigText();   // reads like a genuine sum, e.g. "25×40"
    raw = [];
    tokens = [];
    entry = null;
    shown = t;
    lastOp = null;
    lastOperand = null;
    clearTarget();
    disarm();
    render();
  }

  // ---------- Dispatch ----------
  // Handles key presses from clicks / keyboard. While the force is armed and digits are still
  // owed, taps are consumed by the document-level tap detector below, not here.
  let keyPressedSinceLaunch = false;
  function press(key) {
    keyPressedSinceLaunch = true;
    if (secret.armed) {
      if (!forceEntryComplete()) return;
      if (key === '=') return inputEquals();
      return;
    }
    switch (key) {
      case 'clear': return inputClear();
      case 'bs': return backspace();
      case 'negate': return inputNegate();
      case 'percent': return inputPercent();
      case '+': case '-': case '*': case '/': return inputOperator(key);
      case '=': return inputEquals();
      default:
        if (/^[0-9.]$/.test(key)) return inputDigit(key);
    }
  }

  // ---------- Whole-screen tap detection while armed ----------
  // One digit per tap gesture, however many fingers land and wherever they land.
  // Every tap, including taps on calculator keys, feeds the next forced character.
  const activePointers = new Set();
  const forcedDigitPointers = new Set();
  let forcedFeedbackKey = null;

  function clearForcedFeedback() {
    if (forcedFeedbackKey) forcedFeedbackKey.classList.remove('secret-feedback');
    forcedFeedbackKey = null;
  }

  function showForcedFeedback(ch) {
    clearForcedFeedback();
    const key = /^\d$/.test(ch) ? digitKeys.find((candidate) => candidate.dataset.key === ch) : (ch === '.' ? decimalKey : null);
    if (key) {
      key.classList.add('secret-feedback');
      forcedFeedbackKey = key;
    }
  }

  function onAnyPointerDown(e) {
    const wasIdle = activePointers.size === 0;
    activePointers.add(e.pointerId);
    if (!secret.armed || forceEntryComplete()) return;
    forcedDigitPointers.add(e.pointerId);
    if (wasIdle) {
      const forcedChar = secret.seq[secret.idx];
      feedForcedChar();
      showForcedFeedback(forcedChar);
    }
  }
  function onAnyPointerEnd(e) {
    activePointers.delete(e.pointerId);
    if (activePointers.size === 0) clearForcedFeedback();
    // Keep the marker through the keypad's pointerup handler so the same gesture
    // cannot also activate the physical key after feeding the final character.
    setTimeout(() => forcedDigitPointers.delete(e.pointerId), 0);
  }
  document.addEventListener('pointerdown', onAnyPointerDown, { capture: true });
  document.addEventListener('pointerup', onAnyPointerEnd, { capture: true });
  document.addEventListener('pointercancel', onAnyPointerEnd, { capture: true });
  // Safety net: if a pointerup ever goes missing, an all-fingers-up touchend resets the tracker.
  const resetTouchTracker = (e) => {
    if (e.touches.length !== 0) return;
    activePointers.clear();
    forcedDigitPointers.clear();
    clearForcedFeedback();
  };
  document.addEventListener('touchend', resetTouchTracker, { capture: true });
  document.addEventListener('touchcancel', resetTouchTracker, { capture: true });
  document.addEventListener('visibilitychange', () => {
    activePointers.clear();
    forcedDigitPointers.clear();
    clearForcedFeedback();
    clearDatePress();
  });

  // ---------- Events ----------
  keypad.addEventListener('pointerdown', (e) => {
    const k = e.target.closest('.key');
    if (!k) return;
    if (forcedDigitPointers.has(e.pointerId)) return;
    k.classList.add('pressed');
  });
  const release = (e) => {
    const k = e.target.closest && e.target.closest('.key');
    if (k) k.classList.remove('pressed');
  };
  keypad.addEventListener('pointerup', release);
  keypad.addEventListener('pointercancel', release);
  keypad.addEventListener('pointerleave', release, true);
  keypad.addEventListener('pointerout', release);

  let swallowClick = false;
  let lastPointerActivation = { key: null, at: 0 };
  let negateConfigActive = false;
  keypad.addEventListener('click', (e) => {
    const k = e.target.closest('.key');
    if (!k) return;
    if (swallowClick) { swallowClick = false; return; }
    // Mobile browsers synthesize a click after pointerup. Ignore only that
    // matching click; a later real tap on the same key must still work.
    if (e.detail !== 0 && lastPointerActivation.key === k.dataset.key &&
        performance.now() - lastPointerActivation.at < 700) return;
    press(k.dataset.key);
  });

  // Process a real touch immediately on pointerup. Mobile browsers synthesize a
  // delayed click afterward; suppress that click so one touch never enters twice.
  // The click listener above remains available for keyboard activation and older browsers.
  keypad.addEventListener('pointerup', (e) => {
    const k = e.target.closest && e.target.closest('.key');
    if (k && forcedDigitPointers.has(e.pointerId)) {
      lastPointerActivation = { key: k.dataset.key, at: performance.now() };
      return;
    }
    if (k === negateKey && negateConfigActive) {
      negateConfigActive = false;
      lastPointerActivation = { key: k.dataset.key, at: performance.now() };
      return;
    }
    if (!k || swallowClick || opPeeking || (k === decimalKey && decimalPeeking)) return;
    press(k.dataset.key);
    lastPointerActivation = { key: k.dataset.key, at: performance.now() };
  });

  // Hold an operator key (target set, not armed): the display shows the number the
  // spectator would need to enter after that operator to reach the target. Releasing
  // restores the display and does not press the operator.
  let opPeekTimer = null;
  let opPeeking = false;
  keypad.addEventListener('pointerdown', (e) => {
    const k = e.target.closest('.key.op');
    if (!k || !PREC[k.dataset.key] || secret.target === null || secret.armed) return;
    const op = k.dataset.key;
    clearTimeout(opPeekTimer);
    opPeekTimer = setTimeout(() => {
      opPeeking = true;
      textEl.textContent = formatNumber(neededFor(op));
      fitText(textEl, displayEl);
    }, LONG_PRESS_MS);
  });
  const endOpPeek = () => {
    clearTimeout(opPeekTimer); opPeekTimer = null;
    if (opPeeking) {
      opPeeking = false;
      swallowClick = true;
      setTimeout(() => { swallowClick = false; }, 300);
      render();
    }
  };
  keypad.addEventListener('pointerup', endOpPeek);
  keypad.addEventListener('pointercancel', endOpPeek);
  keypad.addEventListener('pointerleave', endOpPeek, true);

  // Long-pressing the decimal key reveals the configured number; a short press
  // remains the normal decimal-point input.
  decimalKey.addEventListener('pointerdown', () => {
    clearTimeout(decimalPeekTimer);
    decimalPeekTimer = setTimeout(() => {
      if (secret.target === null || secret.armed) return;
      decimalPeeking = true;
      textEl.textContent = formatNumber(secret.target);
      fitText(textEl, displayEl);
    }, LONG_PRESS_MS);
  });
  const endDecimalPeek = () => {
    clearTimeout(decimalPeekTimer);
    decimalPeekTimer = null;
    if (decimalPeeking) {
      decimalPeeking = false;
      swallowClick = true;
      setTimeout(() => { swallowClick = false; }, 300);
      render();
    }
  };
  decimalKey.addEventListener('pointerup', endDecimalPeek);
  decimalKey.addEventListener('pointercancel', endDecimalPeek);
  decimalKey.addEventListener('pointerleave', endDecimalPeek);

  // Holding a key runs onHold instead of its normal action; a short press still does the
  // normal action. Not while armed, when every key feeds the force.
  function holdKey(key, onHold) {
    let timer = null;
    let fired = false;
    key.addEventListener('pointerdown', () => {
      fired = false;
      if (secret.armed) return;
      timer = setTimeout(() => {
        if (secret.armed) return;
        fired = true;
        onHold();
      }, LONG_PRESS_MS);
    });
    const end = () => {
      clearTimeout(timer);
      timer = null;
      if (fired) {
        // Runs before the keypad's pointerup handler, so the key's normal action is skipped.
        swallowClick = true;
        setTimeout(() => { swallowClick = false; }, 300);
        fired = false;
      }
    };
    key.addEventListener('pointerup', end);
    key.addEventListener('pointercancel', end);
    key.addEventListener('pointerleave', end);
  }

  // Hold delete: the same complete reset as holding AC. A short press is backspace.
  holdKey(deleteKey, () => { clearTarget(); resetAll(); });

  // Hold %: hide or show the specks, remembered between launches. A short press is %.
  holdKey(percentKey, () => {
    specksOn = !specksOn;
    localStorage.setItem(SPECKS_STORAGE_KEY, specksOn ? 'on' : 'off');
    updateHints();
  });

  // Swipe on the display deletes the last character (iOS behaviour).
  let swipeStart = null;
  displayEl.addEventListener('pointerdown', (e) => { swipeStart = { x: e.clientX, y: e.clientY }; });
  displayEl.addEventListener('pointerup', (e) => {
    if (!swipeStart) return;
    const dx = e.clientX - swipeStart.x, dy = e.clientY - swipeStart.y;
    swipeStart = null;
    if (secret.armed) return;
    if (Math.abs(dx) > 30 && Math.abs(dy) < 50) backspace();
  });

  function configureTargetFromScreen(mode) {
    if (secret.armed || newTrick.active || newTrick.ready) return false;
    const v = currentValue();
    if (v === 0 && entry === null && !pending()) return false;
    setTarget(v, mode);
    resetAll();
    return true;
  }

  function sumInProgress() {
    return pending() || secret.armed || newTrick.active || newTrick.ready;
  }

  function configureDateTimeTarget(mode) {
    if (sumInProgress()) return false;

    let minutesAhead = 0;
    if (entry !== null) {
      if (!/^[1-9]$/.test(entry)) return false;
      minutesAhead = Number(entry);
    }

    const targetDate = new Date();
    targetDate.setMinutes(targetDate.getMinutes() + minutesAhead);

    const day = String(targetDate.getDate());
    const month = String(targetDate.getMonth() + 1);
    const year = String(targetDate.getFullYear()).slice(-2);
    const hour = String(targetDate.getHours()).padStart(2, '0');
    const minute = String(targetDate.getMinutes()).padStart(2, '0');
    const dayMonth = version.dayFirst ? day + month : month + day;
    const withYear = `${dayMonth}${year}${hour}${minute}`;
    const withoutYear = `${dayMonth}${hour}${minute}`;
    const target = Number(withYear.length <= 9 ? withYear : withoutYear);

    setTarget(target, mode);
    resetAll();
    return true;
  }

  // The clock saves a classic number. The +/- key saves a Sum Duo number.
  historyBtn.addEventListener('pointerdown', () => configureTargetFromScreen('classic'));
  negateKey.addEventListener('pointerdown', () => {
    negateConfigActive = configureTargetFromScreen('new');
  });

  // Keep the minutes on screen until we know which gesture was used. A hold
  // consumes the press so releasing it can't replace the classic target.
  let datePointerId = null;
  let dateHoldTimer = null;
  modeBtn.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || datePointerId !== null || sumInProgress()) return;
    datePointerId = e.pointerId;
    modeBtn.classList.add('pressed');
    dateHoldTimer = setTimeout(() => {
      dateHoldTimer = null;
      configureDateTimeTarget('classic');
    }, LONG_PRESS_MS);
  });
  function clearDatePress() {
    clearTimeout(dateHoldTimer);
    dateHoldTimer = null;
    datePointerId = null;
    modeBtn.classList.remove('pressed');
  }
  function endDatePress(e) {
    if (e.pointerId !== datePointerId) return;
    const tapped = e.type === 'pointerup' && dateHoldTimer !== null;
    clearDatePress();
    if (tapped) configureDateTimeTarget('new');
  }
  modeBtn.addEventListener('pointerup', endDatePress);
  modeBtn.addEventListener('pointercancel', endDatePress);
  modeBtn.addEventListener('pointerleave', endDatePress);
  window.addEventListener('blur', clearDatePress);

  // Keyboard and assistive clicks have no preceding pointer gesture. Ignore
  // the browser's follow-up click after a touch, even after a long hold.
  function clickOnly(e) {
    return !window.PointerEvent || (e.detail === 0 && !e.pointerType);
  }
  historyBtn.addEventListener('click', (e) => { if (clickOnly(e)) configureTargetFromScreen('classic'); });
  modeBtn.addEventListener('click', (e) => { if (clickOnly(e)) configureDateTimeTarget('new'); });

  document.addEventListener('contextmenu', (e) => e.preventDefault());
  document.addEventListener('gesturestart', (e) => e.preventDefault());
  document.addEventListener('touchmove', (e) => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });

  // Keyboard support (handy on desktop).
  document.addEventListener('keydown', (e) => {
    // Let Enter activate a focused shortcut without first evaluating the
    // minute offset. During a sum it should only act as equals.
    if (e.key === 'Enter' && (e.target === modeBtn || e.target === historyBtn)) {
      if (!sumInProgress()) return;
      e.preventDefault();
    }
    const map = { Enter: '=', '=': '=', Backspace: 'bs', Escape: 'clear', '%': 'percent', x: '*', X: '*' };
    const key = map[e.key] || e.key;
    if (/^[0-9.+\-*\/=]$/.test(key) || key === 'clear' || key === 'percent' || key === 'bs') press(key);
  });

  // ---------- iPhone Duo layouts ----------
  // From gmadrigal25's DuoCalcDM. On a Duo-shaped screen (folded or unfolded, upright or
  // sideways) the keypad is the Duo Calculator's 5 x 4, sized here from the live screen, and
  // re-fitted on every fold, unfold or rotation without touching the sum or a force in progress.
  // Ordinary iPhones are left to the stylesheet, as before.
  const DUO = {
    // ref: screen size the numbers were measured at, in points. side: left/right keypad margin.
    // keyH: key height ('circle' = as tall as wide). font: big number size.
    // textGap: big number baseline to keypad. sumGap: grey sum's baseline to the big number's.
    // rightBtn: right edge to calculator button.
    // Folded and upright, iOS runs a web app's status bar down the top of the right-hand side
    // (the real app gets it along the top, through a setting only native apps have). The keypad
    // sits below it, so it keeps the real app's full width. The number and the sum are level
    // with it, so they stop short of it (textClearsBar).
    coverPortrait: { ref: [466, 678], side: [16, 16], gap: [10, 10], keyH: 'circle', font: 73.2, textGap: 25.5, sumGap: 81.3, rightBtn: 104, fullWidthKeypad: true, textClearsBar: true },
    coverLandscape: { ref: [678, 466], side: [13.7, 97.3], gap: [10, 10], keyH: 46, font: 47.7, textGap: 16.3, sumGap: 53.4, rightBtn: 104 },
    innerPortrait: { ref: [669, 951], side: [24, 24], gap: [10, 10], keyH: 92.7, font: 111.6, textGap: 36, sumGap: 124.9, rightBtn: 20 },
    // Sideways and unfolded, the status bar only takes the top-right corner (iOS reports it as
    // a right inset), so the keypad still runs the full width, as in the real app.
    innerLandscape: { ref: [951, 669], side: [24, 24], gap: [12, 12], keyH: 61.3, font: 74, textGap: 25.6, sumGap: 78, rightBtn: 20, fullWidthKeypad: true },
  };
  const COVER_MAX_SHORT_SIDE = 560;   // cover screen ~466pt across, inner ~669pt
  const DUO_MAX_RATIO = 1.6;          // iPhones are 1.78 (SE) to 2.17; the Duo's screens ~1.45
  const BASELINE = 0.86;              // baseline within a line-height:1 box, in em (SF Pro)
  const SCREEN_STORAGE_KEY = 'calc.screen';
  const LIFT_STORAGE_KEY = 'calc.lift';
  let forcedScreen = localStorage.getItem(SCREEN_STORAGE_KEY) || '';   // '', 'cover', 'inner', 'iphone'
  let lift = parseFloat(localStorage.getItem(LIFT_STORAGE_KEY)) || 0;  // pt, + moves the Duo layout down

  function insets() {
    const cs = getComputedStyle(safeProbe);
    return {
      top: parseFloat(cs.paddingTop) || 0,
      right: parseFloat(cs.paddingRight) || 0,
      bottom: parseFloat(cs.paddingBottom) || 0,
      left: parseFloat(cs.paddingLeft) || 0,
    };
  }

  // Which Duo layout, or null for the ordinary iPhone one. Goes by the shape of the physical
  // screen, which doesn't change when Safari's toolbars come and go, and only on touch screens.
  function duoMode(W, H) {
    let kind = forcedScreen;
    if (kind === 'iphone') return null;
    if (kind !== 'cover' && kind !== 'inner') {
      const ratio = Math.max(screen.width, screen.height) / Math.min(screen.width, screen.height);
      if (!(navigator.maxTouchPoints > 0) || !(ratio < DUO_MAX_RATIO)) return null;
      kind = Math.min(W, H) < COVER_MAX_SHORT_SIDE ? 'cover' : 'inner';
    }
    return kind + (H >= W ? 'Portrait' : 'Landscape');
  }

  function duoGeometry(W, H, safe, m, landscape) {
    const sy = H / m.ref[1];
    let [left, right] = m.side;
    if (!m.fullWidthKeypad) {
      // A reserved band on one side (cover screen, sideways). If iOS reports it as a safe
      // area, don't count it twice; if it's on the left, put the gap there instead.
      if (safe.left > safe.right && landscape) [left, right] = [right, left];
      left = Math.max(left, safe.left + Math.min(...m.side));
      right = Math.max(right, safe.right + Math.min(...m.side));
    }
    const [gapX, gapY] = m.gap;
    const keyW = (W - left - right - 4 * gapX) / 5;
    const keyH = m.keyH === 'circle'
      ? Math.min(keyW, (0.56 * H - 3 * gapY) / 4)
      : Math.min(keyW, m.keyH * sy);
    const bottom = Math.max(34, safe.bottom);
    const kpTop = H - bottom - (4 * keyH + 3 * gapY) + lift;
    const font = m.font * sy;
    const dispTop = kpTop - m.textGap * sy - BASELINE * font;
    const exprFont = 0.424 * font;
    const clearOfBar = (edge, inset) => (m.textClearsBar ? Math.max(edge, inset + Math.min(...m.side)) : edge);
    return {
      keyW, keyH, gapX, gapY, kpLeft: left, kpTop, kpWidth: W - left - right,
      textLeft: clearOfBar(left, safe.left), textRight: clearOfBar(right, safe.right),
      font, dispTop, exprFont, exprTop: dispTop + BASELINE * (font - exprFont) - m.sumGap * sy,
      // Sideways on the unfolded Duo the status bar is reported as a right inset, which already
      // moves the right button clear of it, so the buttons stay at the top as in the real app.
      round: 48,
      roundTop: landscape && safe.right >= 40 ? 24 : Math.max(24, safe.top),
      roundLeft: safe.left + 20,
      roundRight: Math.max(m.rightBtn, safe.right + 20),
    };
  }

  function layout() {
    const W = calcEl.clientWidth;
    const H = calcEl.clientHeight;
    if (!W || !H) return;
    const mode = duoMode(W, H);
    calcEl.classList.toggle('duo', mode !== null);
    calcEl.dataset.mode = mode || (W > H ? 'iphoneLandscape' : 'iphone');
    if (mode) {
      const g = duoGeometry(W, H, insets(), DUO[mode], W > H);
      const px = (n) => n.toFixed(2) + 'px';
      const vars = {
        '--d-key-w': px(g.keyW), '--d-key-h': px(g.keyH),
        '--d-gap-x': px(g.gapX), '--d-gap-y': px(g.gapY),
        '--d-kp-left': px(g.kpLeft), '--d-kp-top': px(g.kpTop), '--d-kp-width': px(g.kpWidth),
        '--d-disp-font': px(g.font), '--d-disp-top': px(g.dispTop),
        '--d-expr-font': px(g.exprFont), '--d-expr-top': px(g.exprTop),
        '--d-text-left': px(g.textLeft), '--d-text-right': px(g.textRight),
        '--d-round': px(g.round), '--d-round-top': px(g.roundTop),
        '--d-round-left': px(g.roundLeft), '--d-round-right': px(g.roundRight),
      };
      for (const k in vars) calcEl.style.setProperty(k, vars[k]);
    }
    window.scrollTo(0, 0);
    fitDisplay();
  }

  // ----- Recovering from the iOS rotation bug on the unfolded Duo -----
  // A Home Screen web app opened sideways on the unfolded Duo gets the full height, but after
  // being turned upright and back, iOS cuts the page 82pt short. Nudge iOS into redoing the
  // frame by briefly changing the settings it reads; if that fails, reload once, keeping the
  // sum and any force in progress. Only ever runs in the Duo layouts, as a Home Screen app.
  const RESUME_KEY = 'calc.resume';
  const HEAL_KEY = 'calc.heal';
  let healing = false;
  let healTimer = null;
  const session = () => { try { return window.sessionStorage; } catch (e) { return null; } };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const standalone = () => navigator.standalone === true ||
    (window.matchMedia && matchMedia('(display-mode: standalone)').matches);

  function measureUnit(unit) {
    const d = document.createElement('div');
    d.style.cssText = 'position:fixed;top:0;left:0;width:1px;visibility:hidden;height:100' + unit;
    document.body.appendChild(d);
    const h = d.getBoundingClientRect().height;
    d.remove();
    return Math.round(h * 10) / 10;
  }

  function frameLooksShort() {
    if (!calcEl.classList.contains('duo') || !standalone()) return false;
    if (calcEl.clientWidth <= calcEl.clientHeight) return false;   // only happens sideways
    const full = measureUnit('lvh') || measureUnit('vh');
    return full - window.innerHeight > 40;
  }

  function saveResume() {
    const s = session();
    if (!s) return;
    s.setItem(RESUME_KEY, JSON.stringify({
      at: Date.now(), raw, tokens, entry, shown, lastOp, lastOperand, lastExpr,
      secret, newTrick, speckGuide,
    }));
  }

  function restoreResume() {
    const s = session();
    if (!s) return;
    let r = null;
    try { r = JSON.parse(s.getItem(RESUME_KEY) || 'null'); } catch (e) { r = null; }
    s.removeItem(RESUME_KEY);
    if (!r || Date.now() - r.at > 20000) return;
    raw = Array.isArray(r.raw) ? r.raw : [];
    tokens = Array.isArray(r.tokens) ? r.tokens : [];
    entry = typeof r.entry === 'string' ? r.entry : null;
    shown = typeof r.shown === 'number' ? r.shown : 0;
    lastOp = r.lastOp || null;
    lastOperand = typeof r.lastOperand === 'number' ? r.lastOperand : null;
    lastExpr = typeof r.lastExpr === 'string' ? r.lastExpr : '';
    if (r.secret) Object.assign(secret, r.secret);
    if (r.newTrick) Object.assign(newTrick, r.newTrick);
    speckGuide = r.speckGuide || null;
  }

  async function heal() {
    if (healing || !frameLooksShort()) return;
    healing = true;
    const vp = document.querySelector('meta[name="viewport"]');
    const sb = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');

    const vpOrig = vp.content;
    vp.content = vpOrig.replace(/,\s*viewport-fit=cover/, '');
    await wait(80);
    vp.content = vpOrig;
    await wait(500);
    if (!frameLooksShort()) { healing = false; return layout(); }

    const sbOrig = sb.content;
    sb.content = 'black-translucent';
    await wait(80);
    sb.content = sbOrig;
    await wait(500);
    if (!frameLooksShort()) { healing = false; return layout(); }

    // Reload at most once in 15 seconds, so it can never loop.
    const s = session();
    let last = null;
    try { last = JSON.parse((s && s.getItem(HEAL_KEY)) || 'null'); } catch (e) { last = null; }
    if (s && !(last && Date.now() - last.at < 15000)) {
      s.setItem(HEAL_KEY, JSON.stringify({ at: Date.now() }));
      saveResume();
      location.reload();
      return;
    }
    healing = false;
  }

  function scheduleHeal() {
    clearTimeout(healTimer);
    healTimer = setTimeout(heal, 250);
  }

  // On every size change (rotate, fold, unfold), re-fit the layout and the text, and make
  // sure nothing is left scrolled.
  window.addEventListener('resize', () => { layout(); scheduleHeal(); });
  // iOS settles its sizes a little after a rotation or fold, so check again a few times.
  const settle = () => {
    [60, 250, 600, 1200].forEach((ms) => setTimeout(layout, ms));
    setTimeout(scheduleHeal, 1300);
  };
  window.addEventListener('orientationchange', settle);
  if (screen.orientation) screen.orientation.addEventListener('change', settle);
  if (window.visualViewport) visualViewport.addEventListener('resize', layout);
  if (window.ResizeObserver) new ResizeObserver(layout).observe(calcEl);

  // ?screen=cover|inner|iphone picks a layout if the automatic choice is wrong (auto resets).
  // ?lift=-6 nudges the Duo layout up (negative) or down in points (0 resets). Both are kept.
  function readLayoutOptions() {
    const p = new URLSearchParams(location.search);
    let used = false;
    if (p.has('screen')) {
      forcedScreen = ['cover', 'inner', 'iphone'].includes(p.get('screen')) ? p.get('screen') : '';
      if (forcedScreen) localStorage.setItem(SCREEN_STORAGE_KEY, forcedScreen);
      else localStorage.removeItem(SCREEN_STORAGE_KEY);
      used = true;
    }
    if (p.has('lift')) {
      lift = parseFloat(p.get('lift')) || 0;
      localStorage.setItem(LIFT_STORAGE_KEY, String(lift));
      used = true;
    }
    return used;
  }

  if ('serviceWorker' in navigator && location.protocol !== 'file:' && !location.search.includes('nosw')) {
    // A new deploy installs a new service worker in the background, which takes over this
    // page. Reload once to run the new version: straight away if no key has been pressed
    // since launch, otherwise the next time the app comes back to the front while idle.
    // Never on the first install, and never mid-sum or mid-force.
    const hadController = !!navigator.serviceWorker.controller;
    let updateWaiting = false;
    const idle = () => !sumInProgress() && entry === null && datePointerId === null;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) return;
      if (!keyPressedSinceLaunch && idle()) location.reload();
      else updateWaiting = true;
    });
    navigator.serviceWorker.register('sw.js').then((registration) => {
      // Coming back from the background isn't a fresh launch, so check for a new version then.
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') return;
        if (updateWaiting && idle()) location.reload();
        else registration.update().catch(() => {});
      });
    }).catch(() => {});
  }

  const layoutOptionsUsed = readLayoutOptions();
  loadTarget();
  if (layoutOptionsUsed) history.replaceState(null, '', location.pathname);
  restoreResume();
  showTell();
  render();
  layout();
  scheduleHeal();

  // Debug hooks (not visible in UI).
  window.__calc = { press, layout, mode: () => calcEl.dataset.mode, state: () => ({ raw: raw.slice(), tokens: tokens.slice(), entry, shown, lastExpr, secret: { ...secret } }), setTarget, clearTarget, neededFor, guide };
})();
