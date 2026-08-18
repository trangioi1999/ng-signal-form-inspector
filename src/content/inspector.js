/**
 * NG Signal Form Inspector — MAIN world content script.
 *
 * Uses Angular's global debug API (`window.ng`, available in development builds)
 * to find Signal Forms `FieldTree` roots and walk them into a flat list of
 * field paths + live state. Works for fields that are NOT currently rendered
 * (hidden tabs, @if branches), which a pure DOM scan can never see.
 */
(() => {
  'use strict';

  const NS = '__NG_SIGNAL_FORM_INSPECTOR__';
  if (window[NS]) return;

  const MAX_DEPTH = 10;
  const MAX_NODES = 4000;
  const MAX_ELEMENTS = 30000;

  // ---------------------------------------------------------------- helpers

  /** Angular's dev-only global debug API, or null on production builds. */
  const ngDebugApi = () => {
    const ng = window.ng;
    return ng && typeof ng.getComponent === 'function' ? ng : null;
  };

  const safe = (fn, fallback = undefined) => {
    try {
      return fn();
    } catch {
      return fallback;
    }
  };

  const isPlainObject = (v) =>
    v !== null &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    !(v instanceof Date) &&
    !(v instanceof File) &&
    !(v instanceof Blob) &&
    !(v instanceof Node) &&
    (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

  /**
   * Angular tags every FieldTree with a `Symbol('FIELD_TREE')` property set to
   * true (see `isFieldTree` in @angular/forms/signals). The symbol is module
   * private, so we match it by description — and fall back to duck-typing in
   * case that internal detail changes.
   */
  function isFieldTree(v) {
    if (typeof v !== 'function') return false;
    for (const s of Object.getOwnPropertySymbols(v)) {
      if (s.description === 'FIELD_TREE' && v[s] === true) return true;
    }
    // A FieldTree is a Proxy around a function whose `get` trap resolves every
    // key to a child field, so the inherited Function members disappear. Every
    // real function has callable `call`/`apply`; a FieldTree never does. (Do not
    // test `length` — an array field legitimately exposes a numeric length.)
    return typeof safe(() => v.call) !== 'function' && typeof safe(() => v.apply) !== 'function';
  }

  /**
   * FieldState is the only thing in an Angular app that has BOTH a writable
   * `value` signal and an `errors` signal — safe to duck-type on.
   */
  function readState(maybeTree, trusted = false) {
    if (typeof maybeTree !== 'function') return null;
    // Never blind-call an arbitrary component method: outside of a traversal we
    // only invoke things that look like a FieldTree or an Angular signal.
    if (!trusted && !isFieldTree(maybeTree) && !isNgSignal(maybeTree)) return null;
    const st = safe(() => maybeTree());
    return isFieldState(st) ? st : null;
  }

  const isNgSignal = (v) =>
    typeof v === 'function' && Object.getOwnPropertySymbols(v).some((s) => s.description === 'SIGNAL');

  function isFieldState(st) {
    if (!st || typeof st !== 'object') return false;
    const hasWritableValue = typeof st.value === 'function' && typeof st.value.set === 'function';
    const hasErrors = typeof st.errors === 'function';
    return hasWritableValue && hasErrors;
  }

  // `st` is null for reactive / template-driven nodes, which carry no FieldState.
  const sig = (st, key) => (st && typeof st[key] === 'function' ? safe(() => st[key]()) : undefined);

  const fieldName = (st) => sig(st, 'name') ?? sig(st, 'keyInParent') ?? '';

  /** v22 exposes the bound DOM element(s) directly on the field state. */
  const boundBindings = (st) => sig(st, 'formFieldBindings') || [];
  const boundElement = (st) => boundBindings(st)[0]?.element ?? null;
  const focusField = (st) => {
    const b = boundBindings(st)[0];
    if (b && typeof b.focus === 'function') safe(() => b.focus());
    else safe(() => st.focusBoundControl?.()); // older experimental releases
  };

  // ------------------------------------------------ reactive / template-driven

  /**
   * Duck-types `AbstractControl` (reactive forms and ngModel share it). We cannot
   * `instanceof` it — the extension has no access to the app's @angular/forms
   * instance — and a signal-forms FieldTree is a Proxy *function*, so the
   * `typeof === 'object'` test already keeps the two worlds apart.
   */
  function isAbstractControl(v) {
    return (
      !!v &&
      typeof v === 'object' &&
      typeof v.setValue === 'function' &&
      typeof v.markAsDirty === 'function' &&
      typeof v.status === 'string' &&
      'value' in v
    );
  }

  const controlKind = (c) =>
    Array.isArray(c.controls) ? 'array' : isPlainObject(c.controls) || c.controls ? 'object' : 'leaf';

  /** Root = walk up `.parent` until it stops. */
  function controlRoot(c) {
    let root = c;
    for (let i = 0; i < 50 && root.parent; i++) root = root.parent;
    return root;
  }

  /**
   * `required` is not readable from a reactive control: validators are opaque
   * closures and we have no `Validators` reference to compare against. Fall back
   * to the DOM attribute, or to the error the control itself reports.
   */
  const controlRequired = (c, el) =>
    !!(el?.required || el?.getAttribute?.('required') !== null && el?.hasAttribute?.('required')) ||
    !!safe(() => c.hasError('required'));

  function traverseControl(control, path, ctx, depth, parent) {
    if (ctx.nodes.length >= MAX_NODES) return null;
    if (!isAbstractControl(control) || ctx.visited.has(control)) return null;
    ctx.visited.add(control);

    const kind = controlKind(control);
    const el = ctx.byControl.get(control) || null;
    const value = safe(() => control.value);
    const errors = safe(() => control.errors) || {};

    const node = {
      path,
      name: path,
      key: path.split(/[.[]/).pop().replace(']', ''),
      kind,
      depth,
      valueText: describeValue(value),
      tsType: kind === 'leaf' ? tsTypeOf(value) : kind,
      required: controlRequired(control, el),
      disabled: !!control.disabled,
      readonly: !!el?.readOnly,
      hidden: false,
      touched: !!control.touched,
      dirty: !!control.dirty,
      valid: control.status === 'VALID',
      pending: control.status === 'PENDING',
      errors: Object.keys(errors),
      rendered: !!el,
      children: [],
      _state: null,
      _tree: control,
      _control: control,
      _el: el,
    };

    ctx.nodes.push(node);
    if (parent) parent.children.push(node);
    if (depth >= MAX_DEPTH) return node;

    const kids = control.controls;
    if (Array.isArray(kids)) {
      kids.forEach((child, i) => traverseControl(child, `${path}[${i}]`, ctx, depth + 1, node));
    } else if (kids && typeof kids === 'object') {
      for (const k of Object.keys(kids)) {
        traverseControl(kids[k], path ? `${path}.${k}` : k, ctx, depth + 1, node);
      }
    }
    return node;
  }

  function describeValue(v) {
    if (v === null) return 'null';
    if (v === undefined) return 'undefined';
    if (Array.isArray(v)) return `Array(${v.length})`;
    if (v instanceof Date) return v.toISOString();
    if (typeof v === 'object') return '{…}';
    if (typeof v === 'string') return v.length > 60 ? JSON.stringify(v.slice(0, 60) + '…') : JSON.stringify(v);
    return String(v);
  }

  function tsTypeOf(v) {
    if (typeof v === 'string') return 'string';
    if (typeof v === 'number') return 'number';
    if (typeof v === 'boolean') return 'boolean';
    if (v instanceof Date) return 'Date';
    if (v === null || v === undefined) return 'unknown';
    return 'unknown';
  }

  // ------------------------------------------------- single pass over the DOM

  /**
   * Walks every element once and collects:
   *  - component instances (candidates that may own a form)
   *  - elements bound to a field via the FormField/Control directive
   */
  function scanDom() {
    const ng = ngDebugApi();
    const components = [];
    const boundByName = new Map(); // field name -> element
    const boundStates = []; // { state, tree, el } for fields we can only see via the DOM
    const byControl = new Map(); // AbstractControl -> element (reactive / ngModel)
    const controlRoots = new Set(); // root FormGroup of every control we saw

    if (!ng) {
      return { components, boundByName, boundStates, byControl, controlRoots, ngAvailable: false };
    }

    const all = document.querySelectorAll('*');
    const limit = Math.min(all.length, MAX_ELEMENTS);

    for (let i = 0; i < limit; i++) {
      const el = all[i];

      const cmp = safe(() => ng.getComponent(el));
      if (cmp) components.push({ instance: cmp, el });

      const dirs = safe(() => ng.getDirectives(el), null);
      if (!dirs || !dirs.length) continue;

      for (const d of dirs) {
        // Reactive (formControlName / formControl / formGroup) and template-driven
        // (ngModel / ngForm) directives all hang an AbstractControl off `.control`;
        // the group directives expose `.form` as well.
        for (const key of ['control', 'form']) {
          const c = safe(() => d[key]);
          if (!isAbstractControl(c)) continue;
          if (!byControl.has(c)) byControl.set(c, el);
          controlRoots.add(controlRoot(c));
        }

        // v22 FormField: class property `field` (public name [formField]) plus a
        // `state` signal. Earlier experimental releases used [control].
        let st = safe(() => (typeof d.state === 'function' ? d.state() : null));
        if (!isFieldState(st)) st = null;
        const tree =
          (st && st.fieldTree) ||
          safe(() => (typeof d.field === 'function' ? d.field() : null)) ||
          safe(() => (typeof d.formField === 'function' ? d.formField() : null)) ||
          safe(() => (typeof d.control === 'function' ? d.control() : null));
        st = st || readState(tree);
        if (!st) continue;
        const name = fieldName(st);
        if (name && !boundByName.has(name)) boundByName.set(name, el);
        boundStates.push({ state: st, tree, el, name });
      }
    }

    return { components, boundByName, boundStates, byControl, controlRoots, ngAvailable: true };
  }

  // ------------------------------------------------------- root form discovery

  const SKIP_KEYS = /^(?:__|ɵ|_ng|nativeElement$|destroyRef$|injector$)/;

  function scanInstanceForRoots(instance, label, out, depth = 0) {
    let keys;
    try {
      keys = Object.keys(instance);
    } catch {
      return;
    }
    for (const k of keys) {
      if (SKIP_KEYS.test(k)) continue;
      let v;
      try {
        v = instance[k];
      } catch {
        continue;
      }
      if (readState(v)) {
        out.push({ label: `${label}.${k}`, tree: v });
        continue;
      }
      // `form = new FormGroup({...})` on the component — found even when nothing
      // is bound yet, which is how unrendered reactive fields stay visible.
      if (isAbstractControl(v)) {
        out.push({ label: `${label}.${k}`, control: v });
        continue;
      }
      // One level into plain holders like `this.vm.form` or `this.store.form`.
      if (depth < 1 && v && typeof v === 'object' && !(v instanceof Node) && !Array.isArray(v)) {
        scanInstanceForRoots(v, `${label}.${k}`, out, depth + 1);
      }
    }
  }

  function findRoots(components) {
    const found = [];
    const controls = [];
    const seenStates = new Set();
    const seenControls = new Set();
    for (const { instance, el } of components) {
      const label = instance?.constructor?.name || el.tagName.toLowerCase();
      const local = [];
      scanInstanceForRoots(instance, label, local);
      for (const r of local) {
        if (r.control) {
          const root = controlRoot(r.control);
          if (seenControls.has(root)) continue;
          seenControls.add(root);
          controls.push({ label: r.label, control: root, host: el });
          continue;
        }
        const st = readState(r.tree);
        if (!st || seenStates.has(st)) continue;
        seenStates.add(st);
        found.push({ ...r, state: st, host: el });
      }
    }
    return { roots: found, controls, seenStates, seenControls };
  }

  // ------------------------------------------------------------- traversal

  function traverse(tree, path, ctx, depth, parent) {
    if (ctx.nodes.length >= MAX_NODES) return null;
    // Children come from a known field's own value shape, so calling them is safe.
    const st = readState(tree, depth > 0);
    if (!st) return null;
    if (ctx.visited.has(st)) return null;
    ctx.visited.add(st);

    const value = safe(() => st.value());
    const isArray = Array.isArray(value);
    const isObj = isPlainObject(value);
    const kind = isArray ? 'array' : isObj ? 'object' : 'leaf';

    const name = fieldName(st);
    const el = boundElement(st) || ctx.boundByName.get(name) || null;

    const node = {
      path,
      name,
      key: sig(st, 'keyInParent'),
      kind,
      depth,
      valueText: describeValue(value),
      tsType: kind === 'leaf' ? tsTypeOf(value) : kind,
      required: sig(st, 'required'),
      disabled: sig(st, 'disabled'),
      readonly: sig(st, 'readonly'),
      hidden: sig(st, 'hidden'),
      touched: sig(st, 'touched'),
      dirty: sig(st, 'dirty'),
      valid: sig(st, 'valid'),
      pending: sig(st, 'pending'),
      errors: (sig(st, 'errors') || []).map((e) => e?.kind ?? e?.message ?? String(e)),
      rendered: !!el,
      children: [],
      _state: st,
      _tree: tree,
      _el: el,
    };

    ctx.nodes.push(node);
    if (parent) parent.children.push(node);
    if (depth >= MAX_DEPTH) return node;

    if (isArray) {
      for (let i = 0; i < value.length; i++) {
        traverse(tree[i], `${path}[${i}]`, ctx, depth + 1, node);
      }
    } else if (isObj) {
      for (const k of Object.keys(value)) {
        traverse(tree[k], path ? `${path}.${k}` : k, ctx, depth + 1, node);
      }
    }
    return node;
  }

  function scan() {
    const { components, boundByName, boundStates, byControl, controlRoots, ngAvailable } = scanDom();
    if (!ngAvailable) {
      return { ngAvailable: false, forms: [], nodes: [], orphans: [] };
    }

    const { roots, controls } = findRoots(components);
    const ctx = { nodes: [], visited: new Set(), boundByName, byControl };
    const forms = [];

    for (const r of roots) {
      const before = ctx.nodes.length;
      const rootNode = traverse(r.tree, '', ctx, 0, null);
      if (!rootNode) continue;
      rootNode.path = r.label.split('.').pop() || 'form';
      // Re-path descendants now that the root has a display name.
      relabel(rootNode, rootNode.path);
      forms.push({ label: r.label, root: rootNode, count: ctx.nodes.length - before });
    }

    // Reactive + template-driven roots: those found on a component instance, plus
    // any reached only through a bound directive (form built in a service, ngForm).
    const controlSeeds = controls.slice();
    for (const root of controlRoots) {
      if (controlSeeds.some((c) => c.control === root)) continue;
      // A standalone `ngModel` (no parent form) is its own root: name it after the
      // input, otherwise every one of them would be labelled "form".
      const el = byControl.get(root);
      const label = (!root.controls && el?.name) || 'form';
      controlSeeds.push({ label, control: root });
    }
    for (const seed of controlSeeds) {
      const before = ctx.nodes.length;
      const label = seed.label.split('.').pop() || 'form';
      const rootNode = traverseControl(seed.control, label, ctx, 0, null);
      if (!rootNode) continue;
      forms.push({ label: seed.label, root: rootNode, count: ctx.nodes.length - before });
    }

    // Bound fields not reachable from a discovered root (form lives in a service,
    // is created inline in the template, etc.) — list them standalone.
    const orphans = [];
    for (const b of boundStates) {
      if (ctx.visited.has(b.state)) continue;
      ctx.visited.add(b.state);
      const value = safe(() => b.state.value());
      orphans.push({
        path: b.name || '(unknown)',
        name: b.name,
        kind: 'leaf',
        depth: 0,
        valueText: describeValue(value),
        tsType: tsTypeOf(value),
        required: sig(b.state, 'required'),
        disabled: sig(b.state, 'disabled'),
        hidden: sig(b.state, 'hidden'),
        touched: sig(b.state, 'touched'),
        dirty: sig(b.state, 'dirty'),
        valid: sig(b.state, 'valid'),
        errors: (sig(b.state, 'errors') || []).map((e) => e?.kind ?? String(e)),
        rendered: true,
        children: [],
        _state: b.state,
        _tree: b.tree,
        _el: b.el || boundElement(b.state),
      });
    }

    return { ngAvailable: true, forms, nodes: ctx.nodes.concat(orphans), orphans };
  }

  function relabel(node, prefix) {
    node.path = prefix;
    for (const c of node.children) {
      const childPath = node.kind === 'array' ? `${prefix}[${c.key}]` : `${prefix}.${c.key}`;
      relabel(c, childPath);
    }
  }

  // ------------------------------------------------------------- exporters

  const leaves = (nodes) => nodes.filter((n) => n.kind === 'leaf');

  function toPathList(nodes) {
    return leaves(nodes)
      .map((n) => n.path)
      .join('\n');
  }

  function toJson(nodes) {
    return JSON.stringify(
      nodes.map((n) => ({
        path: n.path,
        name: n.name,
        kind: n.kind,
        type: n.tsType,
        value: n.valueText,
        required: n.required,
        disabled: n.disabled,
        hidden: n.hidden,
        valid: n.valid,
        errors: n.errors,
        rendered: n.rendered,
      })),
      null,
      2
    );
  }

  function toTsInterface(form) {
    const lines = [];
    const emit = (node, indent) => {
      const pad = '  '.repeat(indent);
      for (const c of node.children) {
        const key = typeof c.key === 'number' ? null : c.key;
        if (key === null) continue; // array items are described by the parent
        if (c.kind === 'object') {
          lines.push(`${pad}${key}: {`);
          emit(c, indent + 1);
          lines.push(`${pad}};`);
        } else if (c.kind === 'array') {
          const first = c.children[0];
          if (first && first.kind === 'object') {
            lines.push(`${pad}${key}: Array<{`);
            emit(first, indent + 1);
            lines.push(`${pad}}>;`);
          } else {
            lines.push(`${pad}${key}: ${first ? first.tsType : 'unknown'}[];`);
          }
        } else {
          lines.push(`${pad}${key}: ${c.tsType};`);
        }
      }
    };
    const name = (form.label.split('.').pop() || 'Form').replace(/^./, (c) => c.toUpperCase());
    lines.push(`export interface ${name}Model {`);
    emit(form.root, 1);
    lines.push('}');
    return lines.join('\n');
  }

  // ------------------------------------------------------------- auto-fill

  // Seeded PRNG: values differ every run, but passing the same seed to fill()
  // reproduces a run exactly — useful when a generated value triggers a bug.
  let rndState = 0;
  function seedRandom(seed) {
    rndState = (seed === undefined ? Date.now() : seed) >>> 0;
  }
  function rnd() {
    rndState = (rndState + 0x6d2b79f5) >>> 0;
    let t = rndState;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  const rndInt = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];

  const WORDS = ['alpha', 'bravo', 'delta', 'echo', 'kilo', 'lima', 'nova', 'sierra', 'tango', 'zulu'];

  /**
   * The value an `<option>` really carries. Angular rewrites the DOM value in two
   * cases, so reading `option.value` alone would feed the form garbage:
   *  - `<select multiple>`: every option becomes `"<id>: <value>"`, the real value
   *    kept on the option directive as `_value`;
   *  - `[ngValue]` on a single select: same encoding, real value in the select's
   *    `_optionMap`.
   */
  function optionValue(opt) {
    const ng = ngDebugApi();
    const dirs = ng ? safe(() => ng.getDirectives(opt), null) : null;
    for (const d of dirs || []) {
      if (d._value !== undefined) return d._value;
      const map = d._select?._optionMap;
      if (map && typeof map.get === 'function' && map.has(d.id)) return map.get(d.id);
    }
    return opt.value;
  }

  /** Options a `<select>` offers, minus the empty placeholder and disabled ones. */
  const usableOptions = (el) =>
    Array.from(el.options || [])
      .filter((o) => !o.disabled)
      .map((o) => optionValue(o))
      .filter((v) => v !== '' && v != null);

  /**
   * Radios / checkboxes that belong to the same group as `el`. Matching `name` in
   * JS rather than in a selector avoids both escaping and the `CSS` identifier,
   * which is shadowed in this scope by the stylesheet constant.
   */
  function siblingInputs(el, type) {
    if (!el || !el.name) return [];
    return Array.from(document.querySelectorAll(`input[type=${type}]`)).filter(
      (i) => i.name === el.name && !i.disabled
    );
  }

  function fakeValue(node) {
    const st = node._state;
    const el = node._el;
    const current = node._control ? safe(() => node._control.value) : safe(() => st.value());
    const min = sig(st, 'min');
    const max = sig(st, 'max');
    const minLength = sig(st, 'minLength');
    const maxLength = sig(st, 'maxLength');
    const pattern = sig(st, 'pattern');
    const label = String(node.key ?? node.name ?? 'field');

    // <select multiple> and multi-checkbox groups both hold an array.
    if (el && el.tagName === 'SELECT' && el.multiple) {
      const opts = usableOptions(el);
      if (!opts.length) return undefined;
      const take = rndInt(1, Math.min(2, opts.length));
      return opts.slice().sort(() => rnd() - 0.5).slice(0, take);
    }

    if (el && el.type === 'checkbox') {
      const group = siblingInputs(el, 'checkbox');
      if (group.length > 1 || Array.isArray(current)) {
        const take = rndInt(1, Math.max(1, Math.min(2, group.length)));
        const shuffled = group.slice().sort(() => rnd() - 0.5);
        return shuffled.slice(0, take).map((i) => i.value);
      }
      return true; // single checkbox: tick it, so a `requiredTrue` passes
    }

    if (el && el.type === 'radio') {
      const group = siblingInputs(el, 'radio');
      if (group.length) return pick(group).value;
    }

    if (typeof current === 'boolean') return true;

    if (typeof current === 'number') {
      const lo = typeof min === 'number' ? min : 1;
      const hi = typeof max === 'number' ? max : lo + 50;
      return rndInt(lo, Math.max(lo, hi));
    }

    if (current instanceof Date) return new Date();

    if (el && el.tagName === 'SELECT') {
      const opts = usableOptions(el);
      return opts.length ? pick(opts) : current;
    }

    // Anything with a regex constraint is skipped — we would just create errors.
    if (pattern && (Array.isArray(pattern) ? pattern.length : true) && !/mail|phone|tel/i.test(label)) {
      return undefined;
    }

    const type = (el && el.getAttribute && el.getAttribute('type')) || '';
    const tag = pick(WORDS);
    const pad = (n) => String(n).padStart(2, '0');
    const randomDate = () => `20${rndInt(20, 26)}-${pad(rndInt(1, 12))}-${pad(rndInt(1, 28))}`;
    if (type === 'email' || /mail/i.test(label)) return `${tag}.${rndInt(100, 999)}@example.com`;
    if (type === 'tel' || /phone|tel|mobile/i.test(label)) return `09${rndInt(10000000, 99999999)}`;
    if (type === 'url' || /url|website|link/i.test(label)) return `https://${tag}.example.com`;
    if (type === 'date') return randomDate();
    if (type === 'time') return `${pad(rndInt(0, 23))}:${pad(rndInt(0, 59))}`;
    if (type === 'datetime-local') return `${randomDate()}T${pad(rndInt(0, 23))}:${pad(rndInt(0, 59))}`;
    if (type === 'color') return `#${rndInt(0x100000, 0xffffff).toString(16)}`;
    if (type === 'password') return `Pw${rndInt(1000, 9999)}!aA`;
    if (type === 'number') return String(rndInt(typeof min === 'number' ? min : 1, 99));

    if (typeof current === 'string' || current === '' || current == null) {
      let s = `${label}-${tag}${rndInt(1, 999)}`;
      if (typeof minLength === 'number') while (s.length < minLength) s += pick(WORDS);
      if (typeof maxLength === 'number' && s.length > maxLength) s = s.slice(0, maxLength);
      return s;
    }
    return undefined;
  }

  /** Writes through whichever form API owns the node. */
  function writeValue(node, v) {
    if (node._control) {
      return safe(() => {
        node._control.setValue(v);
        node._control.markAsDirty();
        node._control.markAsTouched();
        node._control.updateValueAndValidity();
        return true;
      }, false);
    }
    return safe(() => {
      node._state.value.set(v);
      node._state.markAsDirty?.();
      return true;
    }, false);
  }

  function autoFill(nodes, seed) {
    seedRandom(seed);
    let filled = 0;
    let skipped = 0;
    for (const n of leaves(nodes)) {
      if (n.disabled || n.readonly || n.hidden) {
        skipped++;
        continue;
      }
      const v = fakeValue(n);
      if (v === undefined) {
        skipped++;
        continue;
      }
      writeValue(n, v) ? filled++ : skipped++;
    }
    return { filled, skipped };
  }

  // ------------------------------------------------------------------- UI

  const CSS = `
  :host { all: initial; }
  .panel {
    position: fixed; top: 12px; right: 12px; width: 460px; max-height: calc(100vh - 24px);
    display: flex; flex-direction: column; z-index: 2147483647;
    font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace;
    color: #e7e9ee; background: #14161b; border: 1px solid #2b2f3a; border-radius: 10px;
    box-shadow: 0 12px 40px rgba(0,0,0,.45); overflow: hidden;
  }
  header { display:flex; align-items:center; gap:8px; padding:8px 10px; background:#1b1e26; border-bottom:1px solid #2b2f3a; cursor: move; }
  header .title { font-weight: 600; font-size: 12px; letter-spacing:.02em; white-space:nowrap; }
  header .count { color:#8b93a7; font-size:11px; white-space:nowrap; }
  header .spacer { flex:1; }
  button { font: inherit; color:#e7e9ee; background:#252935; border:1px solid #333846; border-radius:6px; padding:3px 8px; cursor:pointer; }
  button:hover { background:#2f3442; }
  button.primary { background:#2b5cff; border-color:#2b5cff; }
  button.primary:hover { background:#3f6bff; }
  .toolbar { display:flex; flex-wrap:wrap; gap:6px; padding:8px 10px; border-bottom:1px solid #2b2f3a; }
  input[type=search] { flex:1; min-width:140px; font:inherit; color:#e7e9ee; background:#0f1116; border:1px solid #333846; border-radius:6px; padding:4px 8px; }
  .filters { display:flex; gap:6px; padding:0 10px 8px; }
  .chip { font-size:11px; padding:2px 8px; border-radius:999px; border:1px solid #333846; background:#1b1e26; cursor:pointer; color:#9aa3b8; }
  .chip.on { background:#2b5cff22; border-color:#2b5cff; color:#b9c8ff; }
  .list { overflow:auto; flex:1; }
  .row { display:flex; align-items:baseline; gap:6px; padding:3px 10px; border-bottom:1px solid #1c1f27; cursor:pointer; }
  .row:hover { background:#1b1e26; }
  .row.group { color:#7f879b; }
  .path { white-space:nowrap; }
  .path .seg { color:#e7e9ee; }
  .path .dim { color:#6b7285; }
  .val { color:#8fbf7f; margin-left:auto; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:160px; }
  .badge { font-size:10px; padding:0 5px; border-radius:4px; border:1px solid transparent; }
  .b-req { color:#ffd479; border-color:#5a4a1e; }
  .b-err { color:#ff8a8a; border-color:#5a2020; background:#3a1414; }
  .b-off { color:#7f879b; border-color:#333846; }
  .b-ghost { color:#9a7fff; border-color:#3a2f5a; }
  .empty { padding:20px 12px; color:#8b93a7; }
  .empty code { color:#ffd479; }
  footer { padding:6px 10px; border-top:1px solid #2b2f3a; color:#6f778c; font-size:11px; }
  .hl { position:fixed; z-index:2147483646; border:2px solid #2b5cff; background:#2b5cff22; border-radius:3px; pointer-events:none; transition:all .12s ease; }

  /* floating launcher: click to toggle the x-ray labels */
  .launcher {
    position:fixed; right:14px; bottom:14px; z-index:2147483647;
    display:flex; align-items:center; gap:7px; padding:7px 11px;
    font: 11px/1 ui-monospace, SFMono-Regular, Menlo, monospace;
    color:#e7e9ee; background:#14161b; border:1px solid #2b2f3a; border-radius:999px;
    box-shadow:0 6px 20px rgba(0,0,0,.4); cursor:pointer; user-select:none;
  }
  .launcher:hover { background:#1b1e26; }
  .launcher.on { background:#16203a; border-color:#2b5cff; color:#b9c8ff; }
  .launcher .dot { width:7px; height:7px; border-radius:50%; background:#4b5162; }
  .launcher.on .dot { background:#2b5cff; box-shadow:0 0 0 3px #2b5cff33; }
  .launcher .err { color:#ff8a8a; }

  /* one label per rendered leaf field, drawn just below its control */
  .xray-label {
    position:fixed; z-index:2147483645; pointer-events:none; display:none;
    font: 10px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace;
    color:#cdd6ff; background:#141a2eee; border:1px solid #2b5cff88; border-radius:4px;
    padding:1px 5px; white-space:nowrap; max-width:50vw; overflow:hidden; text-overflow:ellipsis;
  }
  .xray-label.err { color:#ffd4d4; background:#3a1414ee; border-color:#ff8a8a88; }
  .xray-label.off { opacity:.55; }

  /* fields the app has not rendered have no element to sit under — list them instead */
  .ghosts {
    position:fixed; top:12px; right:12px; z-index:2147483646;
    width:230px; max-height:44vh; overflow:auto; padding:7px 9px;
    font: 11px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace;
    color:#cdd6ff; background:#14161bf5; border:1px solid #3a2f5a; border-radius:8px;
    box-shadow:0 8px 24px rgba(0,0,0,.45);
  }
  .ghosts .head { color:#9a7fff; font-size:10px; letter-spacing:.05em; margin-bottom:4px; }
  .ghosts .g { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .ghosts .g.err { color:#ff8a8a; }
  `;

  const state = {
    open: false,
    xray: false,
    result: null,
    query: '',
    filter: 'all', // all | invalid | ghost | required
    xrayItems: [], // { el, label } pairs kept in sync with the page on scroll/resize
    host: null,
    shadow: null,
  };

  function ensureHost() {
    if (state.host && document.documentElement.contains(state.host)) return state.shadow;
    const host = document.createElement('div');
    host.id = 'ng-signal-form-inspector';
    host.style.cssText = 'all:initial;position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;';
    document.documentElement.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = CSS;
    shadow.appendChild(style);
    state.host = host;
    state.shadow = shadow;
    return shadow;
  }

  function visibleNodes() {
    if (!state.result) return [];
    let list = state.result.nodes;
    if (state.filter === 'invalid') list = list.filter((n) => n.errors?.length || n.valid === false);
    if (state.filter === 'ghost') list = list.filter((n) => n.kind === 'leaf' && !n.rendered);
    if (state.filter === 'required') list = list.filter((n) => n.required);
    if (state.query) {
      const q = state.query.toLowerCase();
      list = list.filter((n) => n.path.toLowerCase().includes(q) || String(n.name).toLowerCase().includes(q));
    }
    return list;
  }

  let highlightEl = null;
  function highlight(el) {
    const shadow = ensureHost();
    if (!highlightEl) {
      highlightEl = document.createElement('div');
      highlightEl.className = 'hl';
      shadow.appendChild(highlightEl);
    }
    if (!el) {
      highlightEl.style.display = 'none';
      return;
    }
    const r = el.getBoundingClientRect();
    Object.assign(highlightEl.style, {
      display: 'block',
      top: `${r.top - 2}px`,
      left: `${r.left - 2}px`,
      width: `${r.width}px`,
      height: `${r.height}px`,
    });
    clearTimeout(highlight._t);
    highlight._t = setTimeout(() => (highlightEl.style.display = 'none'), 2500);
  }

  // ------------------------------------------------------- x-ray field labels

  const XRAY_MAX = 300;

  function clearXray() {
    for (const it of state.xrayItems) it.label.remove();
    state.xrayItems = [];
  }

  /** Rebuilds one label per rendered leaf field, then positions them. */
  function drawXray() {
    const shadow = ensureHost();
    clearXray();
    if (!state.xray) return;

    const res = state.result;
    const targets = res && res.ngAvailable
      ? res.nodes.filter((n) => n.kind === 'leaf' && n._el && n._el.isConnected).slice(0, XRAY_MAX)
      : [];

    const frag = document.createDocumentFragment();
    for (const n of targets) {
      const label = document.createElement('div');
      label.className =
        'xray-label' + (n.errors?.length ? ' err' : '') + (n.disabled || n.hidden ? ' off' : '');
      // textContent, never innerHTML: error text comes from app code.
      label.textContent =
        n.path + (n.required ? ' *' : '') + (n.errors?.length ? ` — ${n.errors.join(',')}` : '');
      frag.appendChild(label);
      state.xrayItems.push({ el: n._el, label });
    }
    shadow.appendChild(frag);
    positionXray();
    drawGhosts();
  }

  /**
   * Fields inside a closed `@if` / `*ngIf` have no element to label, so they get
   * a pinned list instead. Hidden while the panel is open — the panel already
   * lists them behind its "chưa render" filter, and both sit top-right.
   */
  function drawGhosts() {
    const shadow = ensureHost();
    shadow.querySelector('.ghosts')?.remove();
    if (!state.xray || state.open) return;

    const res = state.result;
    if (!res || !res.ngAvailable) return;
    const ghosts = res.nodes.filter((n) => n.kind === 'leaf' && !n.rendered);
    if (!ghosts.length) return;

    const box = document.createElement('div');
    box.className = 'ghosts';
    const head = document.createElement('div');
    head.className = 'head';
    head.textContent = `CHƯA RENDER · ${ghosts.length}`;
    box.appendChild(head);

    for (const n of ghosts.slice(0, XRAY_MAX)) {
      const row = document.createElement('div');
      row.className = 'g' + (n.errors?.length ? ' err' : '');
      row.textContent =
        n.path + (n.required ? ' *' : '') + (n.errors?.length ? ` — ${n.errors.join(',')}` : '');
      box.appendChild(row);
    }
    shadow.appendChild(box);
  }

  /** `visibility:hidden`, `opacity:0` and a `display:none` ancestor all keep a non-zero rect. */
  const isVisible = (el) =>
    typeof el.checkVisibility === 'function'
      ? el.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true })
      : true;

  const overlaps = (a, b) =>
    a.left < b.left + b.w && a.left + a.w > b.left && a.top < b.top + b.h && a.top + a.h > b.top;

  let xrayFrame = 0;
  function positionXray() {
    if (xrayFrame || !state.xrayItems.length) return;
    xrayFrame = requestAnimationFrame(() => {
      xrayFrame = 0;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const placed = [];

      for (const { el, label } of state.xrayItems) {
        const r = el.isConnected && isVisible(el) ? el.getBoundingClientRect() : null;
        const offscreen =
          !r || (!r.width && !r.height) || r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw;
        if (offscreen) {
          label.style.display = 'none';
          continue;
        }
        label.style.display = 'block';

        const box = {
          left: Math.max(2, Math.min(r.left, vw - label.offsetWidth - 4)),
          top: r.bottom + 2,
          w: label.offsetWidth,
          h: label.offsetHeight,
        };
        // Fields packed close together would stack labels on top of each other —
        // nudge each one down until it clears the labels already placed.
        for (let i = 0; i < 4 && placed.some((p) => overlaps(box, p)); i++) {
          box.top += box.h + 2;
        }
        box.top = Math.min(box.top, vh - box.h - 2);
        placed.push(box);

        label.style.top = `${box.top}px`;
        label.style.left = `${box.left}px`;
      }
    });
  }

  const XRAY_LISTEN = { capture: true, passive: true };
  const RESCAN_DEBOUNCE = 400;
  const CONTROL_TAGS = /^(?:INPUT|SELECT|TEXTAREA)$/;
  let xrayObserver = null;
  let rescanTimer = 0;

  /** True when a mutation added or removed a form control (directly or nested). */
  function touchesControls(records) {
    for (const rec of records) {
      if (rec.type !== 'childList') continue;
      for (const list of [rec.addedNodes, rec.removedNodes]) {
        for (const node of list) {
          if (node.nodeType !== 1) continue;
          if (CONTROL_TAGS.test(node.tagName)) return true;
          if (node.querySelector && node.querySelector('input, select, textarea')) return true;
        }
      }
    }
    return false;
  }

  /**
   * Cheap path on every mutation: reposition existing labels. Expensive path only
   * when controls come or go (new rows, a route change): scan the page again so
   * freshly rendered fields get labels without the user clicking the badge.
   */
  function onMutations(records) {
    positionXray();
    if (!touchesControls(records)) return;
    clearTimeout(rescanTimer);
    rescanTimer = setTimeout(() => {
      if (state.xray) rescan();
    }, RESCAN_DEBOUNCE);
  }

  function xrayListeners(on) {
    const method = on ? 'addEventListener' : 'removeEventListener';
    window[method]('scroll', positionXray, XRAY_LISTEN);
    window[method]('resize', positionXray, XRAY_LISTEN);

    // scroll/resize alone miss the common case: Angular re-renders (@if đóng/mở,
    // đổi route) move or remove controls without firing either event, leaving
    // labels frozen at their last position. Watch the DOM itself instead.
    if (!on) {
      xrayObserver?.disconnect();
      xrayObserver = null;
      return;
    }
    if (xrayObserver) return;
    // positionXray() coalesces into one rAF, so a burst of mutations costs one pass.
    xrayObserver = new MutationObserver(onMutations);
    xrayObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'style', 'hidden'],
    });
  }

  function toggleXray(force) {
    const next = force === undefined ? !state.xray : !!force;
    state.xray = next;
    xrayListeners(next);
    if (next) {
      rescan();
    } else {
      clearTimeout(rescanTimer);
      clearXray();
      drawGhosts(); // state.xray is false now, so this only removes the box
    }
    renderLauncher();
    return next;
  }

  // ------------------------------------------------------------- launcher

  function ensureLauncher() {
    if (!ngDebugApi()) return null;
    const shadow = ensureHost();
    let el = shadow.querySelector('.launcher');
    if (!el) {
      el = document.createElement('div');
      el.className = 'launcher';
      el.innerHTML = '<span class="dot"></span><span class="txt">ngfi</span>';
      el.addEventListener('click', () => toggleXray());
      shadow.appendChild(el);
    }
    return el;
  }

  function renderLauncher() {
    const el = ensureLauncher();
    if (!el) return;
    el.classList.toggle('on', state.xray);

    const res = state.xray ? state.result : null;
    if (!res || !res.ngAvailable) {
      el.querySelector('.txt').textContent = 'ngfi';
      el.querySelector('.err')?.remove();
      el.title = 'NG Signal Form Inspector — click để hiện path của field (Alt+Shift+F: panel)';
      return;
    }

    const leafs = res.nodes.filter((n) => n.kind === 'leaf');
    const shown = state.xrayItems.length;
    const errors = leafs.filter((n) => n.errors?.length).length;
    const ghosts = leafs.filter((n) => !n.rendered).length;
    const hidden = leafs.length - shown;

    el.querySelector('.txt').textContent =
      hidden > 0 ? `${shown}/${leafs.length} field` : `${shown} field`;
    const err = el.querySelector('.err');
    if (errors && !err) el.insertAdjacentHTML('beforeend', `<span class="err">${errors}⚠</span>`);
    else if (errors) err.textContent = `${errors}⚠`;
    else if (err) err.remove();

    el.title = `${leafs.length} field · ${ghosts} chưa render · ${errors} lỗi — click để tắt`;
  }

  /** Single source of truth for "scan again and refresh whatever is on screen". */
  function rescan() {
    state.result = scan();
    if (state.xray) drawXray();
    renderLauncher();
    return state.result;
  }

  async function copy(text, btn) {
    const ok = await navigator.clipboard.writeText(text).then(() => true).catch(() => false);
    if (btn) {
      const old = btn.textContent;
      btn.textContent = ok ? '✓ copied' : '✗ failed';
      setTimeout(() => (btn.textContent = old), 1200);
    }
  }

  function render() {
    const shadow = ensureHost();
    let panel = shadow.querySelector('.panel');
    if (!state.open) {
      if (panel) panel.remove();
      highlight(null);
      return;
    }
    if (!panel) {
      panel = document.createElement('div');
      panel.className = 'panel';
      shadow.appendChild(panel);
    }

    const res = state.result;
    if (res && !res.ngAvailable) {
      panel.innerHTML = `
        <header><span class="title">NG Signal Form Inspector</span><span class="spacer"></span><button data-act="close">✕</button></header>
        <div class="empty">
          <p><code>window.ng</code> không có trên trang này.</p>
          <p>Angular xoá debug API ở production build. Hãy chạy <code>ng serve</code> hoặc build với <code>optimization: false</code> / <code>NG_BUILD_OPTIMIZE_CHUNKS=0</code>, hoặc dùng hướng B (directive gắn <code>data-field</code>).</p>
        </div>`;
      panel.querySelector('[data-act=close]').onclick = () => toggle(false);
      return;
    }

    const nodes = visibleNodes();
    const total = res ? res.nodes.filter((n) => n.kind === 'leaf').length : 0;
    const invalid = res ? res.nodes.filter((n) => n.errors?.length).length : 0;
    const ghosts = res ? res.nodes.filter((n) => n.kind === 'leaf' && !n.rendered).length : 0;

    panel.innerHTML = `
      <header>
        <span class="title">Signal Form Inspector</span>
        <span class="count">${total} fields · ${invalid} lỗi · ${ghosts} ẩn</span>
        <span class="spacer"></span>
        <button data-act="rescan">↻</button>
        <button data-act="close">✕</button>
      </header>
      <div class="toolbar">
        <input type="search" placeholder="lọc theo path…" value="${state.query.replace(/"/g, '&quot;')}">
        <button data-act="copy-paths">paths</button>
        <button data-act="copy-json">JSON</button>
        <button data-act="copy-ts">TS</button>
        <button class="primary" data-act="fill">auto-fill</button>
      </div>
      <div class="filters">
        ${['all', 'invalid', 'ghost', 'required']
          .map(
            (f) =>
              `<span class="chip ${state.filter === f ? 'on' : ''}" data-filter="${f}">${
                { all: 'tất cả', invalid: 'đang lỗi', ghost: 'chưa render', required: 'required' }[f]
              }</span>`
          )
          .join('')}
      </div>
      <div class="list"></div>
      <footer>${res ? res.forms.length : 0} form root${res && res.orphans.length ? ` · ${res.orphans.length} field rời` : ''} · click 1 dòng để focus</footer>
    `;

    const list = panel.querySelector('.list');
    if (!nodes.length) {
      list.innerHTML = `<div class="empty">Không tìm thấy field nào. Thử bấm ↻ sau khi form đã render, hoặc kiểm tra form có nằm trong component instance không.</div>`;
    } else {
      const frag = document.createDocumentFragment();
      for (const n of nodes) {
        const row = document.createElement('div');
        row.className = 'row' + (n.kind !== 'leaf' ? ' group' : '');
        const badges = [
          n.required ? '<span class="badge b-req">req</span>' : '',
          n.errors?.length ? `<span class="badge b-err">${n.errors.join(',')}</span>` : '',
          n.disabled ? '<span class="badge b-off">disabled</span>' : '',
          n.hidden ? '<span class="badge b-off">hidden</span>' : '',
          n.kind === 'leaf' && !n.rendered ? '<span class="badge b-ghost">ghost</span>' : '',
        ].join('');
        row.innerHTML = `<span class="path" style="padding-left:${n.depth * 10}px">${
          n.kind === 'leaf' ? '' : '▾ '
        }${n.path}</span>${badges}<span class="val">${
          n.kind === 'leaf' ? n.valueText.replace(/</g, '&lt;') : ''
        }</span>`;
        row.onclick = () => {
          if (n._el) {
            n._el.scrollIntoView({ block: 'center', behavior: 'smooth' });
            setTimeout(() => highlight(n._el), 250);
            // Reactive controls have no FieldState to ask; focus the element itself.
            if (n._control) safe(() => n._el.focus());
            else focusField(n._state);
          }
          console.log('[ngfi]', n.path, { state: n._state, tree: n._tree, el: n._el });
        };
        frag.appendChild(row);
      }
      list.appendChild(frag);
    }

    const search = panel.querySelector('input[type=search]');
    search.oninput = (e) => {
      state.query = e.target.value;
      render();
      panel.querySelector('input[type=search]').focus();
    };
    panel.querySelectorAll('[data-filter]').forEach((c) => {
      c.onclick = () => {
        state.filter = c.dataset.filter;
        render();
      };
    });
    panel.querySelector('[data-act=close]').onclick = () => toggle(false);
    panel.querySelector('[data-act=rescan]').onclick = () => {
      rescan();
      render();
    };
    panel.querySelector('[data-act=copy-paths]').onclick = (e) => copy(toPathList(res.nodes), e.target);
    panel.querySelector('[data-act=copy-json]').onclick = (e) => copy(toJson(res.nodes), e.target);
    panel.querySelector('[data-act=copy-ts]').onclick = (e) =>
      copy(res.forms.map(toTsInterface).join('\n\n') || '// no form root found', e.target);
    panel.querySelector('[data-act=fill]').onclick = (e) => {
      const { filled, skipped } = autoFill(res.nodes);
      e.target.textContent = `${filled} filled / ${skipped} skip`;
      setTimeout(() => {
        rescan();
        render();
      }, 300);
    };
  }

  function toggle(force) {
    state.open = force === undefined ? !state.open : force;
    if (state.open) rescan();
    render();
    drawGhosts(); // the panel covers the same corner: hide the box while it is open
  }

  // ------------------------------------------------------------ public API

  window[NS] = {
    scan: () => {
      const r = scan();
      console.table(
        r.nodes
          .filter((n) => n.kind === 'leaf')
          .map((n) => ({ path: n.path, value: n.valueText, required: n.required, errors: n.errors.join(','), rendered: n.rendered }))
      );
      return r;
    },
    paths: () => toPathList(scan().nodes).split('\n'),
    ts: () => scan().forms.map(toTsInterface).join('\n\n'),
    json: () => toJson(scan().nodes),
    fill: (seed) => autoFill(scan().nodes, seed),
    toggle,
    xray: toggleXray,
  };

  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.source !== 'ngfi-cmd') return;
    if (e.data.type === 'TOGGLE') toggle();
  });

  // The launcher can only exist once Angular has published `window.ng`, which may
  // happen after document_idle on a slow bootstrap — poll briefly, then give up.
  (function waitForAngular(tries = 20) {
    if (ensureLauncher()) {
      renderLauncher();
      return;
    }
    if (tries > 0) setTimeout(() => waitForAngular(tries - 1), 500);
  })();

  console.info(
    '[ngfi] NG Signal Form Inspector ready — badge ở góc phải dưới, Alt+Shift+F cho panel, hoặc window.%s.scan()',
    NS
  );
})();
