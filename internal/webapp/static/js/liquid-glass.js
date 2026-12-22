/* Subtle pointer-reactive specular sheen for Liquid Glass surfaces.
   Zero dependencies, passive listeners, respects reduced-motion/transparency. */

const SURFACE_SELECTOR = [
    '.atlas-territory',
    '.player:not(.is-expanded)',
    '#home-view .now-feature',
    '.queue-rail',
    '.search-form'
].join(',');

function shouldEnable() {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
    if (window.matchMedia('(prefers-reduced-transparency: reduce)').matches) return false;
    if (window.matchMedia('(forced-colors: active)').matches) return false;
    if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return false;
    return true;
}

if (shouldEnable()) {
    let activeSurface = null;
    let rafId = 0;
    let pendingEvent = null;

    const clearSurface = (surface) => {
        if (!surface) return;
        surface.removeAttribute('data-lg-lit');
    };

    const flush = () => {
        rafId = 0;
        const event = pendingEvent;
        pendingEvent = null;
        if (!event) return;

        const target = event.target instanceof Element ? event.target.closest(SURFACE_SELECTOR) : null;
        if (target !== activeSurface) {
            clearSurface(activeSurface);
            activeSurface = target;
            if (activeSurface) activeSurface.setAttribute('data-lg-surface', '');
        }
        if (!activeSurface) return;

        const rect = activeSurface.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;

        const x = ((event.clientX - rect.left) / rect.width) * 100;
        const y = ((event.clientY - rect.top) / rect.height) * 100;
        activeSurface.style.setProperty('--lg-x', `${x.toFixed(1)}%`);
        activeSurface.style.setProperty('--lg-y', `${y.toFixed(1)}%`);
        activeSurface.setAttribute('data-lg-lit', 'true');
    };

    document.addEventListener('pointermove', (event) => {
        pendingEvent = event;
        if (!rafId) rafId = window.requestAnimationFrame(flush);
    }, { passive: true });

    document.addEventListener('pointerleave', () => {
        if (rafId) {
            window.cancelAnimationFrame(rafId);
            rafId = 0;
        }
        clearSurface(activeSurface);
        activeSurface = null;
    }, { passive: true });
}
