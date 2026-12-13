// Ensure d3-transition attaches selection.prototype.transition & interrupt.
// Mermaid 11 imports `{ select } from 'd3'`, and Webpack 5 tree-shakes d3-transition
// because the `d3` barrel package marks `"sideEffects": false`.
import 'd3-transition';
