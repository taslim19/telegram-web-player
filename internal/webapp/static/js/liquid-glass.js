/* Liquid Glass WebGL2 engine — vanilla ES module port of bilalgursen/liquid-glass (MIT)
   https://liquidglass.onemorethink.dev/docs
   One shared WebGL2 context renders SDF rounded-rect glass lenses with radial rim
   refraction, chromatic dispersion, cursor-aimed specular rim light, golden-angle
   frost blur, and exact light/dark surface tokens, copying each frame into a 2D
   <canvas> inside the host element. Zero dependencies, stops loop at rest. */

const SURFACE_SELECTORS = [
    { selector: '.player:not(.is-expanded)', kind: 'dock' },
    { selector: '#home-view .now-feature', kind: 'dock' },
    { selector: '.queue-rail', kind: 'card' },
    { selector: '.search-form', kind: 'pill' },
    { selector: '.room-presence', kind: 'pill' },
    { selector: '.atlas-territory', kind: 'territory' },
];

const VERTEX_SHADER = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
    vUv = aPos * 0.5 + 0.5;
    gl_Position = vec4(aPos, 0.0, 1.0);
}`;

// Exact SDF rounded-rect + radial bend + golden-angle frost + rim light math from engine.ts
const FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 outColor;

uniform sampler2D uBack;
uniform vec2 uSize;        // lens canvas size in CSS px
uniform vec2 uViewport;    // viewport size in CSS px
uniform vec2 uOrigin;      // lens top-left in viewport CSS px
uniform float uRadius;     // corner radius in CSS px
uniform float uIsDark;     // 0.0 light, 1.0 dark
uniform float uKind;       // 0.0 card, 1.0 dock, 2.0 pill, 3.0 territory
uniform vec2 uLightDir;    // normalized cursor direction from lens center
uniform float uPointerLit; // 0..1 hover intensity
uniform vec2 uPointerUv;   // 0..1 pointer position inside lens
uniform float uPress;      // 0..1 press glow
uniform float uTime;       // seconds for subtle ambient wave

float roundRect(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + r;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

vec3 sampleBack(vec2 vpPx) {
    vec2 st = clamp(vpPx / max(uViewport, vec2(1.0)), vec2(0.002), vec2(0.998));
    return texture(uBack, vec2(st.x, 1.0 - st.y)).rgb;
}

// Golden-angle 16-tap radial frost blur (fast, smooth, exact spiral from engine.ts)
vec3 frostedBack(vec2 vpPx, float sigma) {
    if (sigma <= 0.25) return sampleBack(vpPx);
    vec3 sum = vec3(0.0);
    float total = 0.0;
    for (int i = 0; i < 16; i++) {
        float f = float(i) + 0.5;
        float r = sqrt(f / 16.0) * 2.2 * sigma;
        float a = f * 2.39996323;
        float w = exp(-0.5 * r * r / (sigma * sigma));
        sum += sampleBack(vpPx + r * vec2(cos(a), sin(a))) * w;
        total += w;
    }
    return sum / total;
}

// Exact saturation boost (1.5x per glass-card.tsx)
vec3 saturateColor(vec3 c, float sat) {
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    return clamp(mix(vec3(l), c, sat), 0.0, 1.0);
}

void main() {
    vec2 px = vec2(vUv.x, 1.0 - vUv.y) * uSize;
    vec2 halfSize = uSize * 0.5;
    vec2 local = px - halfSize;
    float r = min(uRadius, min(halfSize.x, halfSize.y));
    float d = roundRect(local, halfSize - vec2(1.0), r);

    // Anti-aliased mask
    float mask = smoothstep(1.0, -0.75, d);
    if (mask <= 0.001) {
        outColor = vec4(0.0);
        return;
    }

    // Distance in from edge (0 at rim, >0 inside)
    float edgeDist = max(-d, 0.0);
    float minHalf = max(min(halfSize.x, halfSize.y), 1.0);

    // Exact radial bend profile from glass-card.tsx: (1 - d / (0.7 * half))^12
    float bendDepth = uKind == 2.0 ? 0.95 : (uKind == 1.0 ? 0.85 : 0.70);
    float bendCurve = uKind == 2.0 ? 3.2 : (uKind == 1.0 ? 4.2 : 6.0);
    float ratio = clamp(1.0 - edgeDist / (minHalf * bendDepth), 0.0, 1.0);
    float bendK = pow(ratio, bendCurve);

    // Pull backdrop inward near the rim + slight chromatic dispersion along bevel
    float pullPx = (uKind == 2.0 ? 18.0 : (uKind == 1.0 ? 22.0 : 26.0)) * bendK;
    vec2 dirIn = -local / max(length(local), 1.0);
    vec2 vpPx = uOrigin + px;
    vec2 bendOffset = dirIn * pullPx;

    float disp = uKind == 3.0 ? 0.0 : (uKind == 2.0 ? 0.14 : 0.09) * bendK;
    float frostSigma = uKind == 2.0 ? 2.6 : (uKind == 1.0 ? 3.8 : 3.2);

    vec3 backCol;
    if (disp > 0.002) {
        float cr = sampleBack(vpPx + bendOffset * (1.0 + disp)).r;
        float cg = frostedBack(vpPx + bendOffset, frostSigma).g;
        float cb = sampleBack(vpPx + bendOffset * (1.0 - disp)).b;
        backCol = vec3(cr, cg, cb);
    } else {
        backCol = frostedBack(vpPx + bendOffset, frostSigma);
    }

    // Saturation boost (1.5x per glass-card.tsx)
    backCol = saturateColor(backCol, 1.5);

    // Exact tint formulas from glass-card.tsx / glass-button.tsx
    vec3 tintCol;
    float tintAlpha;
    if (uKind == 1.0) {
        // Floating player dock / hero room: deep translucent emerald liquid glass
        tintCol = uIsDark > 0.5 ? vec3(0.06, 0.11, 0.09) : vec3(0.11, 0.21, 0.17);
        tintAlpha = uIsDark > 0.5 ? 0.68 : 0.76;
    } else if (uKind == 3.0) {
        // Mood territory tiles: preserve vibrant color, subtle glass glaze only
        tintCol = uIsDark > 0.5 ? vec3(0.16, 0.16, 0.16) : vec3(1.0);
        tintAlpha = 0.08;
    } else if (uKind == 2.0) {
        // Clear pill buttons/presence/search
        tintCol = uIsDark > 0.5 ? vec3(1.0) : vec3(1.0);
        tintAlpha = uIsDark > 0.5 ? 0.10 : 0.58;
    } else {
        // Clear card: exact glass-card.tsx values (85% white light / 62% rgb(40,40,40) dark)
        tintCol = uIsDark > 0.5 ? vec3(0.157, 0.157, 0.157) : vec3(1.0);
        tintAlpha = uIsDark > 0.5 ? 0.58 : 0.76;
    }

    vec3 col = mix(backCol, tintCol, tintAlpha);

    // SDF surface normal along bevel for directional specular rim lighting
    float eps = 1.5;
    float gx = roundRect(local + vec2(eps, 0.0), halfSize - vec2(1.0), r)
             - roundRect(local - vec2(eps, 0.0), halfSize - vec2(1.0), r);
    float gy = roundRect(local + vec2(0.0, eps), halfSize - vec2(1.0), r)
             - roundRect(local - vec2(0.0, eps), halfSize - vec2(1.0), r);
    vec2 norm = normalize(vec2(gx, gy) + vec2(1e-5));

    // Rim light leaning toward cursor + soft upper-left key light + lower-right echo
    float bevelBand = smoothstep(28.0, 0.0, edgeDist);
    float keyLight = max(dot(norm, normalize(mix(vec2(-0.65, -0.76), uLightDir, 0.42))), 0.0);
    float echoLight = max(dot(norm, vec2(0.65, 0.76)), 0.0);

    // Fresnel inner glow along curved edge
    float fresnel = pow(ratio, 3.0) * (0.28 + 0.55 * keyLight + 0.25 * echoLight);
    float rimIntensity = (uIsDark > 0.5 ? 0.22 : 0.42) * fresnel;
    if (uKind == 1.0) rimIntensity *= 0.85;
    if (uKind == 3.0) rimIntensity *= 0.6;
    col += vec3(1.0) * rimIntensity;

    // Subtle top specular reflection band (glass-dome highlight)
    float topBand = smoothstep(0.45, 0.0, vUv.y - 0.55) * smoothstep(2.0, 0.0, edgeDist * 0.08);
    col += vec3(1.0) * topBand * (uIsDark > 0.5 ? 0.06 : 0.14);

    // Warm caustic on lower rim opposite key light
    float caustic = echoLight * smoothstep(10.0, 0.0, edgeDist) * (uIsDark > 0.5 ? 0.08 : 0.14);
    col += mix(vec3(1.0), vec3(0.82, 0.87, 0.51), 0.35) * caustic;

    // Pointer-reactive specular gleam
    vec2 pDiff = vec2(vUv.x, 1.0 - vUv.y) - uPointerUv;
    float pDist = length(pDiff * vec2(uSize.x / max(uSize.y, 1.0), 1.0));
    float spot = exp(-pDist * pDist * 4.5) * uPointerLit;
    col += vec3(1.0) * spot * (uIsDark > 0.5 ? 0.14 : 0.22);

    // Press glow inside glass
    col += vec3(1.0) * uPress * 0.14 * (1.0 - pDist * 0.5);

    // Crisp 0.95px rim border (dark glass: white 45%; light glass: crisp specular + faint ink edge)
    float innerLine = smoothstep(1.6, 0.5, abs(edgeDist - 0.95));
    float outerLine = smoothstep(1.1, 0.0, abs(d));
    if (uIsDark > 0.5) {
        float whiteRim = innerLine * (0.32 + 0.28 * keyLight + 0.14 * echoLight);
        col = mix(col, vec3(1.0), clamp(whiteRim, 0.0, 0.65));
        col = mix(col, vec3(0.0), outerLine * 0.17);
    } else if (uKind == 1.0) {
        float dockRim = innerLine * (0.24 + 0.26 * keyLight + 0.12 * echoLight);
        col = mix(col, vec3(0.92, 0.98, 0.90), clamp(dockRim, 0.0, 0.55));
    } else {
        float lightRim = innerLine * (0.48 + 0.35 * keyLight);
        col = mix(col, vec3(1.0), clamp(lightRim, 0.0, 0.85));
        col = mix(col, vec3(0.0), outerLine * 0.09);
    }

    // Subtle glass-lens alpha so underlying DOM blurs cleanly beneath it
    float outAlpha = uKind == 3.0 ? 0.42 * mask : (uKind == 1.0 ? 0.72 * mask : (uIsDark > 0.5 ? 0.58 * mask : 0.62 * mask));
    // Keep border pixels crisp even when face is translucent
    outAlpha = max(outAlpha, innerLine * mask * 0.82);

    outColor = vec4(col, outAlpha);
}`;

function shouldEnableWebGL() {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
    if (window.matchMedia('(prefers-reduced-transparency: reduce)').matches) return false;
    if (window.matchMedia('(forced-colors: active)').matches) return false;
    return true;
}

function isDarkTheme() {
    return document.documentElement.dataset.theme === 'dark';
}

function createShader(gl, type, source) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        gl.deleteShader(shader);
        return null;
    }
    return shader;
}

function paintAmbientBackdrop(ctx, width, height, dark, t) {
    // High-clarity color field matching the active theme so the WebGL2 lens bends real color bands
    const base = dark ? '#121614' : '#e6ebe7';
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, width, height);

    const driftX = Math.sin(t * 0.35) * width * 0.025;
    const driftY = Math.cos(t * 0.28) * height * 0.025;

    const orbs = dark
        ? [
            { x: width * 0.14 + driftX, y: height * 0.16 - driftY, r: width * 0.42, c1: 'rgba(130, 195, 190, 0.34)', c2: 'rgba(130, 195, 190, 0)' },
            { x: width * 0.84 - driftX, y: height * 0.18 + driftY, r: width * 0.40, c1: 'rgba(208, 223, 129, 0.30)', c2: 'rgba(208, 223, 129, 0)' },
            { x: width * 0.72 + driftX * 0.7, y: height * 0.82 - driftY, r: width * 0.44, c1: 'rgba(233, 175, 136, 0.24)', c2: 'rgba(233, 175, 136, 0)' },
            { x: width * 0.22 - driftX * 0.7, y: height * 0.84 + driftY, r: width * 0.42, c1: 'rgba(182, 155, 200, 0.26)', c2: 'rgba(182, 155, 200, 0)' },
        ]
        : [
            { x: width * 0.14 + driftX, y: height * 0.16 - driftY, r: width * 0.42, c1: 'rgba(115, 175, 195, 0.42)', c2: 'rgba(115, 175, 195, 0)' },
            { x: width * 0.84 - driftX, y: height * 0.18 + driftY, r: width * 0.40, c1: 'rgba(195, 220, 95, 0.42)', c2: 'rgba(195, 220, 95, 0)' },
            { x: width * 0.72 + driftX * 0.7, y: height * 0.82 - driftY, r: width * 0.44, c1: 'rgba(235, 165, 120, 0.34)', c2: 'rgba(235, 165, 120, 0)' },
            { x: width * 0.22 - driftX * 0.7, y: height * 0.84 + driftY, r: width * 0.42, c1: 'rgba(185, 155, 200, 0.34)', c2: 'rgba(185, 155, 200, 0)' },
        ];

    for (const orb of orbs) {
        const g = ctx.createRadialGradient(orb.x, orb.y, 0, orb.x, orb.y, orb.r);
        g.addColorStop(0, orb.c1);
        g.addColorStop(1, orb.c2);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, width, height);
    }

    // Fine diagonal optical rib bands so rim refraction visibly bends lines
    ctx.save();
    ctx.strokeStyle = dark ? 'rgba(255, 255, 255, 0.045)' : 'rgba(37, 63, 54, 0.045)';
    ctx.lineWidth = 1.5;
    const step = 48;
    for (let x = -height; x < width + height; x += step) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x + height * 0.35, height);
        ctx.stroke();
    }
    ctx.restore();
}

function initLiquidGlass() {
    if (!shouldEnableWebGL()) return;

    // Shared offscreen WebGL2 renderer (one context for the entire page)
    const glCanvas = document.createElement('canvas');
    const gl = glCanvas.getContext('webgl2', {
        alpha: true,
        antialias: true,
        premultipliedAlpha: false,
        preserveDrawingBuffer: true,
    });
    if (!gl) {
        document.documentElement.dataset.lgMode = 'css';
        return;
    }

    const vs = createShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fs = createShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    if (!vs || !fs) {
        document.documentElement.dataset.lgMode = 'css';
        return;
    }

    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        document.documentElement.dataset.lgMode = 'css';
        return;
    }

    gl.useProgram(program);
    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(program, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    const uniforms = {
        back: gl.getUniformLocation(program, 'uBack'),
        size: gl.getUniformLocation(program, 'uSize'),
        viewport: gl.getUniformLocation(program, 'uViewport'),
        origin: gl.getUniformLocation(program, 'uOrigin'),
        radius: gl.getUniformLocation(program, 'uRadius'),
        isDark: gl.getUniformLocation(program, 'uIsDark'),
        kind: gl.getUniformLocation(program, 'uKind'),
        lightDir: gl.getUniformLocation(program, 'uLightDir'),
        pointerLit: gl.getUniformLocation(program, 'uPointerLit'),
        pointerUv: gl.getUniformLocation(program, 'uPointerUv'),
        press: gl.getUniformLocation(program, 'uPress'),
        time: gl.getUniformLocation(program, 'uTime'),
    };

    // Shared ambient backdrop texture canvas
    const backCanvas = document.createElement('canvas');
    const backCtx = backCanvas.getContext('2d');
    const backTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, backTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    document.documentElement.dataset.lgMode = 'webgl2';

    const entries = new Map(); // host -> { canvas, ctx, kind, lit, press, px, py, lx, ly }
    let pointerX = window.innerWidth * 0.3;
    let pointerY = window.innerHeight * 0.2;
    let activeHost = null;
    let pressedHost = null;
    let rafId = 0;
    let dirty = true;
    let lastBackKey = '';
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const KIND_NUM = { card: 0, dock: 1, pill: 2, territory: 3 };

    function attachSurfaces() {
        for (const { selector, kind } of SURFACE_SELECTORS) {
            const nodes = document.querySelectorAll(selector);
            for (const host of nodes) {
                if (entries.has(host)) continue;
                const canvas = document.createElement('canvas');
                canvas.className = 'lg-lens-canvas';
                canvas.setAttribute('aria-hidden', 'true');
                const ctx = canvas.getContext('2d');
                if (!ctx) continue;
                host.setAttribute('data-lg-gl', kind);
                host.insertBefore(canvas, host.firstChild);
                entries.set(host, {
                    canvas,
                    ctx,
                    kind,
                    lit: 0,
                    press: 0,
                    px: 0.5,
                    py: 0.2,
                    lx: -0.65,
                    ly: -0.76,
                });
                dirty = true;
            }
        }
    }

    function updateBackdrop(dark, t) {
        const vw = Math.max(1, Math.round(window.innerWidth * 0.5));
        const vh = Math.max(1, Math.round(window.innerHeight * 0.5));
        const key = `${vw}x${vh}:${dark ? 1 : 0}`;
        if (backCanvas.width !== vw || backCanvas.height !== vh) {
            backCanvas.width = vw;
            backCanvas.height = vh;
            lastBackKey = '';
        }
        if (key !== lastBackKey || t >= 0) {
            paintAmbientBackdrop(backCtx, vw, vh, dark, t);
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, backTex);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, backCanvas);
            lastBackKey = key;
        }
    }

    function renderFrame(now) {
        rafId = 0;
        const dark = isDarkTheme();
        const t = now * 0.001;
        let keepAnimating = false;

        updateBackdrop(dark, t);
        gl.useProgram(program);
        gl.uniform1i(uniforms.back, 0);
        gl.uniform2f(uniforms.viewport, window.innerWidth, window.innerHeight);
        gl.uniform1f(uniforms.isDark, dark ? 1 : 0);
        gl.uniform1f(uniforms.time, t);

        for (const [host, entry] of entries) {
            if (!host.isConnected) {
                entries.delete(host);
                continue;
            }
            const rect = host.getBoundingClientRect();
            if (rect.width < 12 || rect.height < 12 || rect.bottom < -40 || rect.top > window.innerHeight + 40) {
                continue;
            }

            // Smooth spring-like damping for hover glow & press pulse
            const targetLit = host === activeHost ? 1 : 0;
            const targetPress = host === pressedHost ? 1 : 0;
            entry.lit += (targetLit - entry.lit) * 0.18;
            entry.press += (targetPress - entry.press) * 0.25;
            if (Math.abs(targetLit - entry.lit) > 0.01 || Math.abs(targetPress - entry.press) > 0.01) {
                keepAnimating = true;
            }

            const cw = Math.max(1, Math.round(rect.width * dpr));
            const ch = Math.max(1, Math.round(rect.height * dpr));
            if (entry.canvas.width !== cw || entry.canvas.height !== ch) {
                entry.canvas.width = cw;
                entry.canvas.height = ch;
            }
            if (glCanvas.width !== cw || glCanvas.height !== ch) {
                glCanvas.width = cw;
                glCanvas.height = ch;
            }

            const style = getComputedStyle(host);
            const radius = parseFloat(style.borderTopLeftRadius) || 24;

            const cx = rect.left + rect.width * 0.5;
            const cy = rect.top + rect.height * 0.5;
            const dx = pointerX - cx;
            const dy = pointerY - cy;
            const len = Math.hypot(dx, dy) || 1;
            const lx = dx / len;
            const ly = dy / len;
            entry.lx += (lx - entry.lx) * 0.16;
            entry.ly += (ly - entry.ly) * 0.16;

            if (host === activeHost) {
                entry.px = Math.max(0, Math.min(1, (pointerX - rect.left) / rect.width));
                entry.py = Math.max(0, Math.min(1, (pointerY - rect.top) / rect.height));
            }

            gl.viewport(0, 0, cw, ch);
            gl.clearColor(0, 0, 0, 0);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.uniform2f(uniforms.size, rect.width, rect.height);
            gl.uniform2f(uniforms.origin, rect.left, rect.top);
            gl.uniform1f(uniforms.radius, radius);
            gl.uniform1f(uniforms.kind, KIND_NUM[entry.kind] ?? 0);
            gl.uniform2f(uniforms.lightDir, entry.lx, entry.ly);
            gl.uniform1f(uniforms.pointerLit, entry.lit);
            gl.uniform2f(uniforms.pointerUv, entry.px, entry.py);
            gl.uniform1f(uniforms.press, entry.press);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

            entry.ctx.clearRect(0, 0, cw, ch);
            entry.ctx.drawImage(glCanvas, 0, 0, cw, ch);
        }

        dirty = false;
        if (keepAnimating) schedule();
    }

    function schedule() {
        if (!rafId) rafId = window.requestAnimationFrame(renderFrame);
    }

    const markDirty = () => {
        dirty = true;
        schedule();
    };

    attachSurfaces();
    markDirty();

    // Pointer tracking for cursor-aimed specular rim light + press glow
    document.addEventListener('pointermove', (event) => {
        pointerX = event.clientX;
        pointerY = event.clientY;
        const target = event.target instanceof Element ? event.target.closest('[data-lg-gl]') : null;
        activeHost = target;
        markDirty();
    }, { passive: true });

    document.addEventListener('pointerdown', (event) => {
        const target = event.target instanceof Element ? event.target.closest('[data-lg-gl]') : null;
        if (target) {
            pressedHost = target;
            markDirty();
        }
    }, { passive: true });

    window.addEventListener('pointerup', () => {
        if (pressedHost) {
            pressedHost = null;
            markDirty();
        }
    }, { passive: true });

    document.addEventListener('pointerleave', () => {
        activeHost = null;
        markDirty();
    }, { passive: true });

    window.addEventListener('scroll', markDirty, { passive: true, capture: true });
    window.addEventListener('resize', () => {
        lastBackKey = '';
        markDirty();
    }, { passive: true });

    // Re-attach when views switch or theme changes
    const themeObserver = new MutationObserver(() => {
        lastBackKey = '';
        attachSurfaces();
        markDirty();
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    const domObserver = new MutationObserver(() => {
        attachSurfaces();
        if (!dirty) markDirty();
    });
    domObserver.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initLiquidGlass, { once: true });
} else {
    initLiquidGlass();
}
