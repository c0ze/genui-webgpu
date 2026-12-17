// MiniUI components: the safe DOM renderer and the <gen-ui> custom element.
// Importing this module defines nothing; call registerGenUIElement() to
// define <gen-ui> (or a tag of your choice).
export { NONE, LAYOUTS, STYLES, renderSpec } from "./render.js";
export { GenUIElement, registerGenUIElement } from "./gen-ui-element.js";
