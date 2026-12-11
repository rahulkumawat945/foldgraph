/**
 * Graph surface.
 *
 * The tidy-tree layout, node cards, and edges land with M1. This module owns
 * the viewport element they will render into, so the shell has exactly one
 * place that knows the graph DOM.
 */

/**
 * Build an empty graph viewport.
 * @returns {HTMLElement}
 */
export function createGraphSurface() {
  const surface = document.createElement("div");
  surface.className = "graph-surface";
  surface.innerHTML = `
    <div class="graph-surface__world" data-graph-world></div>
    <p class="graph-surface__empty">No folder open yet.</p>
  `;
  return surface;
}
