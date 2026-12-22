/* Liquid Glass WebGL2 engine v3 — high-fidelity vanilla port of bilalgursen/liquid-glass (MIT)
   Single shared WebGL2 context renders curved SDF rounded-rect glass lenses with:
   - True super-elliptical dome bevel & radial edge refraction
   - Visible RGB chromatic prism dispersion along the curved rim
   - Sharp crystal center with soft frosted bevel + 1.5x saturation
   - Razor-crisp double specular rim highlight + lower caustic bounce
   - Cursor-aimed directional light + expanding press ripple glow
   - High-clarity optical backdrop canvas so refraction bends visibly
   Zero dependencies; sleeps cleanly when idle; graceful CSS fallback. */

const SURFACE_SELECTORS = [
    { selector: '.player:not(.is-expanded)', kind: 'dock' },
    { selector: '#home-view .now-feature', kind: 'dock' },
    { selector: '.queue-rail', kind: 'card' },
    { selector: '.search-form', kind: 'pill' },
    { selector: '.room-presence', kind: 'pill' },
    { selector: '.primary-nav [aria-current="page"]', kind: 'nav' },
    { selector: '.atlas-territory', kind: 'territory' },
];

const VERTEX_SHADER = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
    vUv = aPos * 0.5 + 0.5;
    gl_Position = vec4(aPos, 0.0, 1.0);
}`;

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
uniform float uKind;       // 0 card, 1 dock, 2 pill, 3 territory, 4 nav
uniform vec2 uLightDir;    // normalized cursor direction from lens center
uniform float uPointerLit; // 0..1 hover intensity
uniform vec2 uPointerUv;   // 0..1 pointer position inside lens
uniform float uPress;      // 0..1 press intensity
uniform float uRipple;     // 0..1 expanding click ripple progress
uniform vec2 uRippleUv;    // 0..1 click origin

float roundRect(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + r;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

vec3 sampleBack(vec2 vpPx) {
    vec2 st = clamp(vpPx / max(uViewport, vec2(1.0)), vec2(0.002), vec2(0.998));
    return texture(uBack, vec2(st.x, 1.0 - st.y)).rgb;
}

// Golden-angle 16-tap gaussian frost blur
vec3 frostedBack(vec2 vpPx, float sigma) {
    if (sigma <= 0.35) return sampleBack(vpPx);
    vec3 sum = vec3(0.0);
    float total = 0.0;
    for (int i = 0; i < 16; i++) {
        float f = float(i) + 0.5;
        float rad = sqrt(f / 16.0) * 2.3 * sigma;
        float ang = f * 2.39996323;
        float w = exp(-0.5 * rad * rad / (sigma * sigma));
        sum += sampleBack(vpPx + rad * vec2(cos(ang), sin(ang))) * w;
        total += w;
    }
    return sum / total;
}

vec3 boostSat(vec3 c, float sat) {
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    return clamp(mix(vec3(l), c, sat), 0.0, 1.0);
}

// Super-elliptical glass height profile from bilalgursen/liquid-glass
float glassHeight(float edgeDist, float bevel) {
    float t = pow(clamp(edgeDist / max(bevel, 1.0), 0.0, 1.0), 1.0 / 1.4);
    return sqrt(max(1.0 - (1.0 - t) * (1.0 - t), 0.0));
}

void main() {
    vec2 px = vec2(vUv.x, 1.0 - vUv.y) * uSize;
    vec2 halfSize = uSize * 0.5;
    vec2 local = px - halfSize;
    float r = min(uRadius, min(halfSize.x, halfSize.y));
    float d = roundRect(local, halfSize - vec2(0.75), r);

    float mask = smoothstep(0.9, -0.7, d);
    if (mask <= 0.001) {
        outColor = vec4(0.0);
        return;
    }

    float edgeDist = max(-d, 0.0);
    float minHalf = max(min(halfSize.x, halfSize.y), 1.0);

    // Bevel width scales naturally to control height (pill = thick lens, card = sleek rim)
    float bevel = uKind == 2.0 || uKind == 4.0
        ? clamp(minHalf * 0.72, 14.0, 26.0)
        : (uKind == 1.0 ? clamp(minHalf * 0.58, 18.0, 34.0) : clamp(minHalf * 0.42, 20.0, 38.0));

    float h = glassHeight(edgeDist, bevel);
    float rimZone = 1.0 - h; // 1.0 at very edge, 0.0 on flat glass dome

    // Radial refraction pull (stronger at rim, gentle lens zoom across face)
    float bendRatio = clamp(1.0 - edgeDist / bevel, 0.0, 1.0);
    float bendPower = uKind == 2.0 || uKind == 4.0 ? 2.4 : (uKind == 1.0 ? 2.8 : 3.2);
    float bendK = pow(bendRatio, bendPower);

    float pullPx = (uKind == 2.0 || uKind == 4.0 ? 28.0 : (uKind == 1.0 ? 32.0 : 30.0)) * bendK;
    vec2 dirIn = -local / max(length(local), 1.0);
    vec2 vpPx = uOrigin + px;
    vec2 centerPull = -local * (uKind == 2.0 || uKind == 4.0 ? 0.045 : 0.02);
    vec2 bendOffset = dirIn * pullPx + centerPull;

    // Chromatic prism dispersion along curved glass bevel (RGB split)
    float disp = uKind == 3.0 ? 0.0 : (uKind == 2.0 || uKind == 4.0 ? 0.24 : 0.16) * bendK;
    float centerFrost = uKind == 2.0 || uKind == 4.0 ? 1.8 : (uKind == 1.0 ? 3.2 : 3.0);
    float frostSigma = mix(centerFrost, 0.8, bendK);

    vec3 backCol;
    if (disp > 0.004) {
        vec3 cr = frostedBack(vpPx + bendOffset * (1.0 + disp), frostSigma * 0.7);
        vec3 cg = frostedBack(vpPx + bendOffset, frostSigma);
        vec3 cb = frostedBack(vpPx + bendOffset * (1.0 - disp), frostSigma * 0.7);
        backCol = vec3(cr.r, cg.g, cb.b);
    } else {
        backCol = frostedBack(vpPx + bendOffset, frostSigma);
    }

    // Vivid refraction saturation (1.6x)
    backCol = boostSat(backCol, 1.6);

    // Surface tint calibrated for unmistakable glass depth + sharp readability
    vec3 col;
    if (uKind == 1.0 || uKind == 4.0) {
        // Smoked emerald-obsidian liquid glass dock & active nav lens
        vec3 dockTint = uIsDark > 0.5 ? vec3(0.05, 0.10, 0.08) : vec3(0.10, 0.21, 0.17);
        float alphaTint = uIsDark > 0.5 ? 0.64 : 0.72;
        col = mix(backCol, dockTint, alphaTint);
    } else if (uKind == 3.0) {
        // Mood territory tiles: preserve vivid colors, add curved liquid glaze
        vec3 glaze = uIsDark > 0.5 ? vec3(0.12, 0.15, 0.14) : vec3(1.0);
        col = mix(backCol, glaze, 0.05);
    } else if (uKind == 2.0) {
        // Clear crystal pills (search, presence)
        vec3 pillTint = uIsDark > 0.5 ? vec3(0.14, 0.16, 0.16) : vec3(1.0);
        float alphaTint = uIsDark > 0.5 ? 0.42 : 0.52;
        col = mix(backCol, pillTint, alphaTint);
    } else {
        // Clear frosted glass card (queue rail)
        vec3 cardTint = uIsDark > 0.5 ? vec3(0.14, 0.16, 0.16) : vec3(1.0);
        float alphaTint = uIsDark > 0.5 ? 0.52 : 0.62;
        col = mix(backCol, cardTint, alphaTint);
    }

    // SDF surface normal along the curved edge
    float eps = 1.6;
    float gx = roundRect(local + vec2(eps, 0.0), halfSize - vec2(0.75), r)
             - roundRect(local - vec2(eps, 0.0), halfSize - vec2(0.75), r);
    float gy = roundRect(local + vec2(0.0, eps), halfSize - vec2(0.75), r)
             - roundRect(local - vec2(0.0, eps), halfSize - vec2(0.75), r);
    vec2 norm = normalize(vec2(gx, gy) + vec2(1e-5));

    vec2 keyDir = normalize(mix(vec2(-0.62, -0.78), uLightDir, 0.55));
    vec2 echoDir = -keyDir;
    float keyLight = pow(max(dot(norm, keyDir), 0.0), 1.4);
    float echoLight = pow(max(dot(norm, echoDir), 0.0), 1.8);

    // 1. Thick curved bevel fresnel sheen
    float fresnel = pow(rimZone, 2.2) * (0.30 + 0.72 * keyLight + 0.36 * echoLight);
    float fresnelAmp = uKind == 3.0 ? 0.24 : (uIsDark > 0.5 ? 0.36 : 0.52);
    col += vec3(1.0) * fresnel * fresnelAmp;

    // 2. Curved top glass-dome reflection band (gives the "liquid lens" meniscus)
    float normY = px.y / max(uSize.y, 1.0);
    float domeGloss = smoothstep(0.52, 0.0, normY) * smoothstep(0.0, 6.0, edgeDist);
    float glossAmp = uKind == 3.0 ? 0.10 : (uKind == 1.0 || uKind == 4.0 ? 0.12 : (uIsDark > 0.5 ? 0.09 : 0.20));
    col += vec3(1.0) * domeGloss * domeGloss * glossAmp;

    // 3. Lower warm/lime caustic refraction glow opposite the key light
    float causticBand = smoothstep(bevel * 0.65, 0.0, edgeDist) * echoLight;
    vec3 causticTint = (uKind == 1.0 || uKind == 4.0)
        ? vec3(0.82, 0.90, 0.50)
        : mix(vec3(1.0), vec3(0.75, 0.88, 0.96), 0.45);
    col += causticTint * causticBand * (uIsDark > 0.5 ? 0.18 : 0.24);

    // 4. Cursor-aimed specular gleam gliding across glass surface
    vec2 pDiff = vec2(vUv.x, 1.0 - vUv.y) - uPointerUv;
    float aspect = uSize.x / max(uSize.y, 1.0);
    float pDist = length(pDiff * vec2(aspect, 1.0));
    float spot = exp(-pDist * pDist * 4.2) * uPointerLit;
    col += vec3(1.0) * spot * (uKind == 1.0 || uKind == 4.0 ? 0.16 : (uIsDark > 0.5 ? 0.16 : 0.26));

    // 5. Press glow & expanding liquid ripple
    float rDist = length((vec2(vUv.x, 1.0 - vUv.y) - uRippleUv) * vec2(aspect, 1.0));
    float rippleRing = exp(-pow((rDist - uRipple * 1.15) * 9.0, 2.0)) * (1.0 - uRipple) * 0.22;
    col += vec3(1.0) * (uPress * 0.14 * (1.0 - clamp(pDist, 0.0, 1.0)) + rippleRing);

    // 6. Razor-crisp double specular rim border
    float innerRim = smoothstep(1.45, 0.35, abs(edgeDist - 1.0));
    float outerRim = smoothstep(1.0, 0.0, abs(d));
    if (uIsDark > 0.5 || uKind == 1.0 || uKind == 4.0) {
        float rimStrength = clamp(0.32 + 0.58 * keyLight + 0.26 * echoLight, 0.0, 0.92);
        vec3 rimColor = (uKind == 1.0 || uKind == 4.0)
            ? mix(vec3(0.95, 1.0, 0.96), vec3(0.84, 0.92, 0.56), echoLight * 0.35)
            : vec3(1.0);
        col = mix(col, rimColor, innerRim * rimStrength);
        col = mix(col, vec3(0.0), outerRim * 0.28);
    } else {
        float rimStrength = clamp(0.55 + 0.42 * keyLight + 0.18 * echoLight, 0.0, 0.98);
        col = mix(col, vec3(1.0), innerRim * rimStrength);
        col = mix(col, vec3(0.08, 0.14, 0.12), outerRim * 0.14);
    }

    // Subtle glass-body opacity so real DOM elements underneath still show through softly
    float bodyAlpha = uKind == 3.0 ? 0.52 : (uKind == 1.0 || uKind == 4.0 ? 0.86 : (uIsDark > 0.5 ? 0.72 : 0.74));
    float outAlpha = max(bodyAlpha, innerRim * 0.95) * mask;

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

function paintOpticalBackdrop(ctx, width, height, dark) {
    // Rich, high-contrast color field + subtle optical ribs so curved rim refraction bends visibly
    ctx.fillStyle = dark ? '#0d1411' : '#e2eae4';
    ctx.fillRect(0, 0, width, height);

    const orbs = dark
        ? [
            { x: width * 0.12, y: height * 0.14, r: width * 0.44, c1: 'rgba(105, 195, 185, 0.52)', c2: 'rgba(105, 195, 185, 0)' },
            { x: width * 0.86, y: height * 0.16, r: width * 0.42, c1: 'rgba(208, 223, 129, 0.46)', c2: 'rgba(208, 223, 129, 0)' },
            { x: width * 0.76, y: height * 0.84, r: width * 0.46, c1: 'rgba(235, 165, 115, 0.36)', c2: 'rgba(235, 165, 115, 0)' },
            { x: width * 0.20, y: height * 0.86, r: width * 0.44, c1: 'rgba(175, 138, 208, 0.40)', c2: 'rgba(175, 138, 208, 0)' },
            { x: width * 0.50, y: height * 0.48, r: width * 0.34, c1: 'rgba(115, 165, 145, 0.26)', c2: 'rgba(115, 165, 145, 0)' },
        ]
        : [
            { x: width * 0.12, y: height * 0.14, r: width * 0.44, c1: 'rgba(85, 168, 195, 0.56)', c2: 'rgba(85, 168, 195, 0)' },
            { x: width * 0.86, y: height * 0.16, r: width * 0.42, c1: 'rgba(188, 218, 72, 0.56)', c2: 'rgba(188, 218, 72, 0)' },
            { x: width * 0.76, y: height * 0.84, r: width * 0.46, c1: 'rgba(238, 152, 102, 0.46)', c2: 'rgba(238, 152, 102, 0)' },
            { x: width * 0.20, y: height * 0.86, r: width * 0.44, c1: 'rgba(182, 142, 206, 0.46)', c2: 'rgba(182, 142, 206, 0)' },
            { x: width * 0.50, y: height * 0.48, r: width * 0.34, c1: 'rgba(255, 255, 255, 0.45)', c2: 'rgba(255, 255, 255, 0)' },
        ];

    for (const orb of orbs) {
        const g = ctx.createRadialGradient(orb.x, orb.y, 0, orb.x, orb.y, orb.r);
        g.addColorStop(0, orb.c1);
        g.addColorStop(1, orb.c2);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, width, height);
    }

    // Crisp diagonal optical ribs so rim distortion reads unmistakably as curved glass
    ctx.save();
    ctx.strokeStyle = dark ? 'rgba(255, 255, 255, 0.085)' : 'rgba(37, 63, 54, 0.075)';
    ctx.lineWidth = 1.6;
    const step = 36;
    for (let x = -height; x < width + height; x += step) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x + height * 0.38, height);
        ctx.stroke();
    }
    ctx.restore();
}

function initLiquidGlass() {
    if (!shouldEnableWebGL()) return;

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
        ripple: gl.getUniformLocation(program, 'uRipple'),
        rippleUv: gl.getUniformLocation(program, 'uRippleUv'),
    };

    const backCanvas = document.createElement('canvas');
    const backCtx = backCanvas.getContext('2d');
    const backTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, backTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    document.documentElement.dataset.lgMode = 'webgl2';

    const entries = new Map();
    let pointerX = window.innerWidth * 0.25;
    let pointerY = window.innerHeight * 0.18;
    let activeHost = null;
    let pressedHost = null;
    let rafId = 0;
    let lastBackKey = '';
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const KIND_NUM = { card: 0, dock: 1, pill: 2, territory: 3, nav: 4 };

    function attachSurfaces() {
        // Remove stale nav lenses when active nav item changes
        for (const [host, entry] of entries) {
            if (entry.kind === 'nav' && host.getAttribute('aria-current') !== 'page') {
                entry.canvas.remove();
                host.removeAttribute('data-lg-gl');
                entries.delete(host);
            }
        }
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
                    ripple: 1,
                    rx: 0.5,
                    ry: 0.5,
                    px: 0.5,
                    py: 0.2,
                    lx: -0.62,
                    ly: -0.78,
                });
            }
        }
    }

    function updateBackdrop(dark) {
        const vw = Math.max(1, Math.round(window.innerWidth * 0.65));
        const vh = Math.max(1, Math.round(window.innerHeight * 0.65));
        const key = `${vw}x${vh}:${dark ? 1 : 0}`;
        if (key === lastBackKey) return;
        backCanvas.width = vw;
        backCanvas.height = vh;
        paintOpticalBackdrop(backCtx, vw, vh, dark);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, backTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, backCanvas);
        lastBackKey = key;
    }

    function renderFrame() {
        rafId = 0;
        const dark = isDarkTheme();
        let keepAnimating = false;

        updateBackdrop(dark);
        gl.useProgram(program);
        gl.uniform1i(uniforms.back, 0);
        gl.uniform2f(uniforms.viewport, window.innerWidth, window.innerHeight);
        gl.uniform1f(uniforms.isDark, dark ? 1 : 0);

        for (const [host, entry] of entries) {
            if (!host.isConnected) {
                entries.delete(host);
                continue;
            }
            const rect = host.getBoundingClientRect();
            if (rect.width < 12 || rect.height < 12 || rect.bottom < -40 || rect.top > window.innerHeight + 40) {
                continue;
            }

            const targetLit = host === activeHost ? 1 : 0;
            const targetPress = host === pressedHost ? 1 : 0;
            entry.lit += (targetLit - entry.lit) * 0.2;
            entry.press += (targetPress - entry.press) * 0.28;
            if (entry.ripple < 1) {
                entry.ripple = Math.min(1, entry.ripple + 0.045);
                keepAnimating = true;
            }
            if (Math.abs(targetLit - entry.lit) > 0.008 || Math.abs(targetPress - entry.press) > 0.008) {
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

            const radius = parseFloat(getComputedStyle(host).borderTopLeftRadius) || 24;
            const cx = rect.left + rect.width * 0.5;
            const cy = rect.top + rect.height * 0.5;
            const dx = pointerX - cx;
            const dy = pointerY - cy;
            const len = Math.hypot(dx, dy) || 1;
            const lx = dx / len;
            const ly = dy / len;
            entry.lx += (lx - entry.lx) * 0.18;
            entry.ly += (ly - entry.ly) * 0.18;
            if (Math.abs(lx - entry.lx) > 0.015 || Math.abs(ly - entry.ly) > 0.015) {
                keepAnimating = true;
            }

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
            gl.uniform1f(uniforms.ripple, entry.ripple);
            gl.uniform2f(uniforms.rippleUv, entry.rx, entry.ry);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

            entry.ctx.clearRect(0, 0, cw, ch);
            entry.ctx.drawImage(glCanvas, 0, 0, cw, ch);
        }

        if (keepAnimating) schedule();
    }

    function schedule() {
        if (!rafId) rafId = window.requestAnimationFrame(renderFrame);
    }

    attachSurfaces();
    schedule();

    document.addEventListener('pointermove', (event) => {
        pointerX = event.clientX;
        pointerY = event.clientY;
        activeHost = event.target instanceof Element ? event.target.closest('[data-lg-gl]') : null;
        schedule();
    }, { passive: true });

    document.addEventListener('pointerdown', (event) => {
        const target = event.target instanceof Element ? event.target.closest('[data-lg-gl]') : null;
        if (!target) return;
        const entry = entries.get(target);
        if (entry) {
            const rect = target.getBoundingClientRect();
            entry.rx = Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(rect.width, 1)));
            entry.ry = Math.max(0, Math.min(1, (event.clientY - rect.top) / Math.max(rect.height, 1)));
            entry.ripple = 0;
        }
        pressedHost = target;
        schedule();
    }, { passive: true });

    window.addEventListener('pointerup', () => {
        if (!pressedHost) return;
        pressedHost = null;
        schedule();
    }, { passive: true });

    document.addEventListener('pointerleave', () => {
        activeHost = null;
        schedule();
    }, { passive: true });

    window.addEventListener('scroll', schedule, { passive: true, capture: true });
    window.addEventListener('resize', () => {
        lastBackKey = '';
        schedule();
    }, { passive: true });

    new MutationObserver(() => {
        lastBackKey = '';
        attachSurfaces();
        schedule();
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    new MutationObserver(() => {
        attachSurfaces();
        schedule();
    }).observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['hidden', 'aria-current'],
    });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initLiquidGlass, { once: true });
} else {
    initLiquidGlass();
}
