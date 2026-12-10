import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { buildStadium, spectatorPosition, standAngles } from "./model.js";

const lookAtCenter = new THREE.Vector3(0, 2, 0);
const overviewTarget = new THREE.Vector3(0, 3, 0);
const arrival = new THREE.Vector3(-4.6, 1.86, 38.1);
const arrivalTarget = new THREE.Vector3(8.5, 1.92, -13.7);
const exposure = 1.11;
const lerp = THREE.MathUtils.lerp;
const smoother = THREE.MathUtils.smootherstep;
const tunnelPath = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 1.88, 56),
    new THREE.Vector3(-.06, 1.87, 50.7),
    new THREE.Vector3(-.16, 1.87, 44.1),
    new THREE.Vector3(-1.8, 1.84, 40.5),
    arrival
]);
const tunnelDistance = tunnelPath.getLength();
const walkPosition = new THREE.Vector3();

function lights(scene) {
    scene.add(new THREE.HemisphereLight("#eff1ff", "#794b58", 1.86));
    const main = new THREE.DirectionalLight("#fff3dd", 2.62);
    main.position.set(-50, 79, -37);
    main.castShadow = true;
    Object.assign(main.shadow.camera, { left: -112, right: 112, top: 104, bottom: -104, near: 4, far: 255 });
    main.shadow.mapSize.set(1536, 1536);
    main.shadow.normalBias = .13;
    main.shadow.intensity = .79;
    main.shadow.radius = 2;
    scene.add(main);
    const rim = new THREE.DirectionalLight("#b5c8ef", 1.25);
    rim.position.set(56, 32, 54);
    scene.add(rim);
}

function sky(scene) {
    const horizon = new THREE.Color("#424353");
    const zenith = new THREE.Color("#0d1422");
    const drift = { value: 0 };
    const dome = new THREE.Mesh(new THREE.SphereGeometry(422, 28, 14), new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: { horizon: { value: horizon }, zenith: { value: zenith }, drift },
        vertexShader: `varying vec3 vDirection;
            void main() { vDirection = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: `varying vec3 vDirection;
            uniform vec3 horizon;
            uniform vec3 zenith;
            uniform float drift;
            void main() {
                vec3 direction = normalize(vDirection);
                float elevation = smoothstep(-0.03, 0.48, direction.y);
                float haze = .94 + .06 * sin(5.0 * direction.x + 9.0 * direction.z - drift * .055);
                float cloud = .5 + .5 * sin(direction.x * 15.0 + direction.y * 21.0 - direction.z * 12.0 + drift * .038);
                vec3 sky = mix(horizon * haze, zenith, elevation) + vec3(.016, .016, .023) * cloud * (1.0 - elevation);
                gl_FragColor = vec4(sky, 1.0);
                #include <colorspace_fragment>
            }`
    }));
    dome.renderOrder = -20;
    scene.add(dome);
    return drift;
}

export function createStadium(container, colors, onStandSelected, onContextLoss) {
    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    const resolution = Math.min(window.devicePixelRatio, window.innerWidth < 690 ? 1 : 1.35);
    renderer.setPixelRatio(resolution);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = exposure;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = true;
    renderer.domElement.setAttribute("aria-label", "Interactive stadium model. The stand list provides equivalent selection controls.");
    renderer.domElement.setAttribute("role", "img");
    container.append(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#0e141f");
    scene.fog = new THREE.FogExp2("#182032", .0028);
    const haze = sky(scene);
    lights(scene);
    const model = buildStadium(scene, colors);
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const camera = new THREE.PerspectiveCamera(41, 1, .09, 750);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enablePan = false;
    controls.minDistance = 25;
    controls.maxDistance = 425;
    controls.maxPolarAngle = Math.PI * .493;
    let frame = 0;
    let flight;
    let view = "overview";
    let lost = false;
    let dirty = true;
    let dragging = false;
    let framesRendered = 0;
    let atmosphereSeconds = 0;
    let lastDraw = 0;
    let nextDraw = 0;
    const initialBounds = container.getBoundingClientRect();
    let inView = initialBounds.top < window.innerHeight && initialBounds.bottom > 0;
    const neutralRotation = new THREE.Quaternion();
    const canRender = () => inView && !document.hidden && !lost;

    function draw(now) {
        const dt = lastDraw ? Math.min(.055, (now - lastDraw) / 1000) : 0;
        lastDraw = now;
        if (!motion.matches) atmosphereSeconds += dt;
        model.atmosphere.update(atmosphereSeconds);
        haze.value = atmosphereSeconds;

        const rest = !motion.matches && !dragging && !flight && (view === "pitch" || view === "arrival");
        if (rest) {
            neutralRotation.copy(camera.quaternion);
            camera.rotateY(Math.sin(atmosphereSeconds * .65) * .0028);
            camera.rotateX(Math.sin(atmosphereSeconds * .92) * .0018);
        }
        renderer.render(scene, camera);
        if (rest) {
            camera.quaternion.copy(neutralRotation);
            camera.updateMatrixWorld();
        }
        container.dataset.drawCalls = renderer.info.render.calls;
        container.dataset.triangles = renderer.info.render.triangles;
        container.dataset.framesRendered = ++framesRendered;
    }

    function schedule() {
        if (!frame && canRender() && (dirty || flight || !motion.matches)) {
            frame = requestAnimationFrame(tick);
        }
    }

    function invalidate() {
        dirty = true;
        schedule();
    }

    function tick(now) {
        frame = 0;
        if (!canRender()) return;
        if (dirty || ((flight || !motion.matches) && now >= nextDraw - .6)) {
            dirty = false;
            const period = 1000 / (flight ? 60 : view === "overview" ? 24 : 30);
            nextDraw = now + period - Math.min(period * .4, Math.max(0, now - nextDraw));
            if (flight) {
                const progress = Math.min(1, (now - flight.start) / flight.duration);
                flight.update(progress);
                if (progress === 1) completeFlight();
            }
            draw(now);
        }
        schedule();
    }

    function overviewPosition() {
        const fit = Math.max(1, 1.32 / camera.aspect);
        return new THREE.Vector3(11, 192, 121).multiplyScalar(fit);
    }

    function resize() {
        const { clientWidth, clientHeight } = container;
        if (!clientWidth || !clientHeight || lost) return;
        const oldAspect = camera.aspect;
        camera.aspect = clientWidth / clientHeight;
        camera.updateProjectionMatrix();
        renderer.setSize(clientWidth, clientHeight, false);
        if (view === "overview" && !flight && Math.abs(oldAspect - camera.aspect) > .08) {
            camera.position.copy(overviewPosition());
            controls.update();
        }
        invalidate();
    }

    function finish(position, target, fov) {
        container.dataset.cameraState = "settled";
        renderer.toneMappingExposure = exposure;
        if (renderer.getPixelRatio() !== resolution) renderer.setPixelRatio(resolution);
        camera.up.set(0, 1, 0);
        camera.fov = fov;
        camera.position.copy(position);
        camera.updateProjectionMatrix();
        controls.target.copy(target);
        controls.enabled = true;
        controls.update();
        invalidate();
    }

    function completeFlight() {
        const previous = flight;
        flight = undefined;
        previous.finish();
    }

    function startFlight(duration, update, complete) {
        if (motion.matches || !canRender()) {
            flight = undefined;
            complete();
        } else {
            controls.enabled = false;
            container.dataset.cameraState = "moving";
            flight = { start: performance.now(), duration, update, finish: complete };
            update(0);
            nextDraw = 0;
            invalidate();
        }
    }

    function respectVisibility() {
        if (!canRender()) {
            cancelAnimationFrame(frame);
            frame = 0;
            lastDraw = 0;
            if (flight) completeFlight();
        } else {
            invalidate();
        }
    }

    function respectMotion() {
        if (motion.matches && flight) completeFlight();
        invalidate();
    }

    function moveTo(position, target, fov) {
        model.tunnel.visible = false;
        delete container.dataset.cinematic;
        delete container.dataset.cameraProgress;
        renderer.toneMappingExposure = exposure;
        if (renderer.getPixelRatio() !== resolution) renderer.setPixelRatio(resolution);
        camera.up.set(0, 1, 0);
        const from = camera.position.clone();
        const focus = controls.target.clone();
        const oldFov = camera.fov;
        const fromAngle = Math.atan2(from.z, from.x);
        const toAngle = Math.atan2(position.z, position.x);
        const yaw = Math.atan2(Math.sin(toAngle - fromAngle), Math.cos(toAngle - fromAngle));
        const fromRadius = Math.hypot(from.x, from.z);
        const toRadius = Math.hypot(position.x, position.z);
        const crossBowl = Math.abs(yaw) > .24 || Math.abs(fromRadius - toRadius) > 7;
        const lift = crossBowl && Math.max(from.y, position.y) < 31 ? 28 : 0;
        const duration = lift ? 1510 : 1120;
        startFlight(duration, elapsed => {
            const p = smoother(elapsed, 0, 1);
            const height = lerp(from.y, position.y, p) + Math.sin(p * Math.PI) * lift;
            const radius = lerp(fromRadius, toRadius, p);
            camera.position.set(radius * Math.cos(fromAngle + yaw * p), height, radius * Math.sin(fromAngle + yaw * p));
            camera.fov = lerp(oldFov, fov, p);
            camera.updateProjectionMatrix();
            controls.target.lerpVectors(focus, target, p);
            camera.lookAt(controls.target);
        }, () => finish(position, target, fov));
    }

    function playTunnel(onArrival, onReveal) {
        view = "tunnel";
        let revealed = false;
        model.highlight(null);
        model.showNearbySeats();
        const complete = () => {
            view = "arrival";
            model.tunnel.visible = false;
            container.dataset.cinematic = "arrival";
            container.dataset.tunnelFrames = framesRendered - firstFrame;
            finish(arrival, arrivalTarget, 65);
            onArrival();
        };
        const firstFrame = framesRendered;
        if (!motion.matches && canRender()) {
            model.tunnel.visible = true;
            renderer.setPixelRatio(Math.min(resolution, 1));
        }
        const tunnelTarget = new THREE.Vector3(.09, 1.83, 8);
        startFlight(7900, elapsed => {
            const progress = lerp(elapsed, smoother(elapsed, 0, 1), .19);
            const stride = progress * tunnelDistance * 4.0;
            const easeSteps = smoother(progress, 0, .09) * (1 - smoother(progress, .83, 1));
            const roll = Math.sin(stride * .5) * .005 * easeSteps;
            camera.position.copy(tunnelPath.getPointAt(progress, walkPosition));
            camera.position.x += Math.sin(stride * .5) * .040 * easeSteps;
            camera.position.y += Math.cos(stride) * .034 * easeSteps;
            camera.up.set(roll, 1, 0);
            const opening = smoother(progress, .43, .91);
            renderer.toneMappingExposure = lerp(.87, exposure, opening);
            camera.fov = lerp(59, 65, opening);
            camera.updateProjectionMatrix();
            controls.target.lerpVectors(tunnelTarget, arrivalTarget, smoother(progress, .41, 1));
            camera.lookAt(controls.target);
            if (progress > .57 && !revealed) {
                revealed = true;
                onReveal();
            }
            container.dataset.cinematic = revealed ? "reveal" : "tunnel";
            container.dataset.cameraProgress = progress.toFixed(3);
        }, complete);
    }

    camera.aspect = container.clientWidth / Math.max(1, container.clientHeight);
    finish(overviewPosition(), overviewTarget, 41);
    controls.addEventListener("change", invalidate);
    const size = new ResizeObserver(resize);
    size.observe(container);
    const visibility = new IntersectionObserver(([entry]) => {
        inView = entry.isIntersecting;
        respectVisibility();
    });
    visibility.observe(container);
    document.addEventListener("visibilitychange", respectVisibility);
    motion.addEventListener("change", respectMotion);
    resize();

    const ray = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let pointerStart;
    let hover;
    let selected;
    const canvas = renderer.domElement;

    function sectionAt(event) {
        const rect = canvas.getBoundingClientRect();
        pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2);
        ray.setFromCamera(pointer, camera);
        return ray.intersectObjects(model.pickTargets, false)[0]?.object.userData.standKey;
    }

    function changeHover(key) {
        if (hover === key) return;
        hover = key;
        canvas.dataset.pick = key ?? "";
        model.highlight(key || selected);
        invalidate();
    }

    canvas.addEventListener("pointerdown", event => {
        dragging = true;
        pointerStart = event.isPrimary && event.button === 0 ? { x: event.clientX, y: event.clientY } : null;
    });
    canvas.addEventListener("pointermove", event => {
        if (!pointerStart && event.pointerType === "mouse" && view === "overview" && controls.enabled) {
            changeHover(sectionAt(event));
        }
    });
    canvas.addEventListener("pointerleave", () => changeHover());
    canvas.addEventListener("pointercancel", () => { pointerStart = null; dragging = false; });
    canvas.addEventListener("pointerup", event => {
        dragging = false;
        const start = pointerStart;
        pointerStart = null;
        if (!start || view !== "overview" || !controls.enabled || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5) return;
        const key = sectionAt(event);
        if (key) onStandSelected(key);
    });
    canvas.addEventListener("webglcontextlost", event => {
        event.preventDefault();
        lost = true;
        cancelAnimationFrame(frame);
        controls.dispose();
        size.disconnect();
        visibility.disconnect();
        document.removeEventListener("visibilitychange", respectVisibility);
        motion.removeEventListener("change", respectMotion);
        canvas.remove();
        onContextLoss();
    }, { once: true });

    return {
        showStand(key) {
            if (!Object.hasOwn(standAngles, key)) return false;
            view = "pitch";
            selected = key;
            model.highlight(key);
            model.showNearbySeats(key);
            const position = spectatorPosition(key);
            const target = lookAtCenter.clone();
            target.y = 2.8;
            target.x = key === "east" ? 6 : -6;
            moveTo(position, target, 67);
            return true;
        },
        reset() {
            view = "overview";
            selected = undefined;
            changeHover();
            model.highlight(null);
            model.showNearbySeats();
            moveTo(overviewPosition(), overviewTarget, 41);
        },
        playTunnel
    };
}
