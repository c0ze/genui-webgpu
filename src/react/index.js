// miniui-gen/react: a thin React binding for the <gen-ui> custom element.
// No JSX, so it runs as native ESM without a build step (React from an import
// map, esm.sh, or a bundler). React is an optional peer dependency.
//
//   import { GenUI } from "miniui-gen/react";
//   h(GenUI, { data, contract: "spatial_glass", onSelect: (row) => … })
//
//   const { ref, spec, status } = useGenUI({ data, hint });
//   return h("gen-ui", { ref });
import * as ReactNS from "react";

const React = ReactNS.default ?? ReactNS;
const { createElement, forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } = React;

export const DEFAULT_TAG = "gen-ui";

// Properties set on the element (as JS properties, never attributes, so
// objects and functions pass through intact). An object `contract` (e.g. a
// defineContract() result) is assigned to the element's `policy` property.
export const GENUI_PROPS = Object.freeze([
  "data", "src", "contract", "customPrompt", "hint", "model", "layout",
  "schemaMode", "actions", "registry", "engine", "policy",
  "specOverride", "rowKey", "locale", "formats", "hideChrome", "followLinks",
]);

// What a property goes back to when its prop is removed. The attribute
// mirrors (src, contract, …) take null, which removes the attribute.
const PROP_DEFAULTS = Object.freeze({
  data: undefined, src: null, contract: null, customPrompt: null, hint: null, model: null, layout: null,
  schemaMode: null, actions: [], registry: null, engine: null, policy: null,
  specOverride: null, rowKey: null, locale: null, formats: null, hideChrome: false, followLinks: false,
});

const isDefined = (tagName) => typeof customElements !== "undefined" && !!customElements.get(tagName);

// The properties to put on the element for these options.
function elementProps(options) {
  const out = {};
  for (const p of GENUI_PROPS) out[p] = options[p];
  const c = options.contract;
  if (c !== null && typeof c === "object") {
    out.contract = undefined;
    if (out.policy === undefined) out.policy = c;
  }
  return out;
}

// Callback prop → DOM events the element dispatches. Both the namespaced and
// the bare names are listened to; a detail object seen once is not replayed.
export const GENUI_EVENTS = Object.freeze({
  onSelect: ["genui:select", "select"],
  onAction: ["genui:action", "action"],
  onNavigate: ["genui:navigate", "navigate"],
  onSpec: ["genui:spec", "spec"],
  onStatus: ["genui:status", "status"],
  onStateChange: ["genui:statechange", "statechange"],
});

const definitions = new Map();

// Load the element class and define the tag once. The import is lazy so the
// wrapper can be imported during SSR without touching the DOM.
export function ensureGenUIElement(tagName = DEFAULT_TAG) {
  if (typeof customElements === "undefined") return Promise.resolve(false);
  if (customElements.get(tagName)) return Promise.resolve(true);
  if (!definitions.has(tagName)) {
    definitions.set(tagName, import("../components/gen-ui-element.js").then((m) => {
      if (!customElements.get(tagName)) (m.registerGenUIElement || m.default)?.(tagName);
      return customElements.whenDefined(tagName).then(() => true);
    }).catch((err) => { definitions.delete(tagName); throw err; }));
  }
  return definitions.get(tagName);
}

// Wire properties and events to a <gen-ui> element you render yourself.
// Returns a callback `ref` for it, the element, and the latest spec/status.
export function useGenUI(options = {}) {
  const tagName = options.tagName || DEFAULT_TAG;
  const [element, setElement] = useState(null);
  const ref = useCallback((node) => setElement(node), []);
  // Readiness is per tag: switching tagName waits for (and defines) the new one.
  const [readyTag, setReadyTag] = useState(() => (isDefined(tagName) ? tagName : null));
  const ready = readyTag === tagName || isDefined(tagName);
  const [spec, setSpec] = useState(null);
  const [status, setStatus] = useState(null);
  const [error, setError] = useState(null);

  const latest = useRef(options);
  latest.current = options;

  useEffect(() => {
    if (ready) {
      if (readyTag !== tagName) setReadyTag(tagName);
      return undefined;
    }
    let live = true;
    ensureGenUIElement(tagName).then(
      (ok) => { if (live && ok) setReadyTag(tagName); },
      (err) => { if (live) setError(err); },
    );
    return () => { live = false; };
  }, [tagName, ready, readyTag]);

  // Assign only what changed, and only once the element is upgraded: a
  // property set before customElements.define() would shadow the class setter.
  // A prop that was sent before and is gone now is reset to its default.
  const sent = useRef({ element: null, values: new Map() });
  useEffect(() => {
    if (!element || !ready) return;
    if (sent.current.element !== element) sent.current = { element, values: new Map() };
    const { values } = sent.current;
    const next = elementProps(options);
    // Clear first, so a contract string → object switch removes the attribute
    // before the policy property is set (and the reverse).
    for (const p of GENUI_PROPS) {
      if (next[p] === undefined && values.has(p)) {
        element[p] = PROP_DEFAULTS[p];
        values.delete(p);
      }
    }
    for (const p of GENUI_PROPS) {
      const v = next[p];
      if (v === undefined || (values.has(p) && values.get(p) === v)) continue;
      element[p] = v;
      values.set(p, v);
    }
  }, [element, ready, ...GENUI_PROPS.map((p) => options[p])]);

  useEffect(() => {
    if (!element) return undefined;
    const seen = new WeakSet();
    const off = [];
    for (const [cb, names] of Object.entries(GENUI_EVENTS)) {
      const handler = (e) => {
        const detail = e.detail;
        if (detail && typeof detail === "object") {
          if (seen.has(detail)) return;
          seen.add(detail);
        }
        if (cb === "onSpec") setSpec(detail?.spec ?? detail ?? null);
        if (cb === "onStatus") setStatus(detail ?? null);
        const fn = latest.current[cb];
        // A handled crosslink stays in the app: the element then keeps an <a href>
        // from opening. With followLinks the element follows it (call
        // event.preventDefault() in the handler to stop that).
        if (cb === "onNavigate" && typeof fn === "function" && e.cancelable && !latest.current.followLinks) e.preventDefault();
        fn?.(detail, e);
      };
      for (const name of names) {
        element.addEventListener(name, handler);
        off.push(() => element.removeEventListener(name, handler));
      }
    }
    return () => off.forEach((f) => f());
  }, [element]);

  return { ref, element, ready, spec, status, error };
}

// <GenUI data={…} contract="swiss_brutalist" onSelect={…} />. The forwarded
// ref is the <gen-ui> element itself. Other props (className, style, id, …)
// go to the element.
export const GenUI = forwardRef(function GenUI(props, forwarded) {
  const { tagName = DEFAULT_TAG, children, ...rest } = props;
  const { ref, element } = useGenUI(props);
  useImperativeHandle(forwarded, () => element, [element]);

  const domProps = { ref };
  for (const [k, v] of Object.entries(rest)) {
    if (GENUI_PROPS.includes(k) || k in GENUI_EVENTS) continue;
    // React 18 writes `className` verbatim on custom elements; `class` works in 18 and 19.
    domProps[k === "className" ? "class" : k] = v;
  }
  return createElement(tagName, domProps, children);
});

export default GenUI;
