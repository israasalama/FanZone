import * as THREE from "three";

const width = 1536;
const height = 1024;
export const fieldLength = 105;
export const fieldWidth = 68;

function random(seed) {
    return () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 4294967296;
    };
}

function surface(w, h) {
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    return canvas.getContext("2d");
}

function texture(paint) {
    const map = new THREE.CanvasTexture(paint.canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    return map;
}

function pitchTexture() {
    const paint = surface(width, height);
    const blades = random(493);
    const pixels = paint.createImageData(width, height);
    const mowerLines = Array.from({ length: width }, (_, x) => {
        const roll = x / width * 16;
        return Math.floor(roll) % 2 * 12 + Math.sin(roll * Math.PI * 2) * .95;
    });
    const patches = Array.from({ length: width }, (_, x) => Math.sin(x * .019) * 2 + Math.sin(x * .059) * 1.2);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const stripe = mowerLines[x];
            const patch = patches[x] + Math.sin(y * .028 + x * .012) * 3 +
                Math.sin(y * .066 - x * .021) * 2.5;
            const granular = (blades() - 0.5) * 17 + patch;
            const i = (y * width + x) * 4;
            pixels.data[i] = 39 + stripe * .7 + granular;
            pixels.data[i + 1] = 85 + stripe + granular;
            pixels.data[i + 2] = 36 + stripe * .44 + granular * .67;
            pixels.data[i + 3] = 255;
        }
    }
    paint.putImageData(pixels, 0, 0);
    for (let i = 0; i < 12000; i++) {
        paint.fillStyle = i % 3 ? "#a8b96728" : "#1a33244a";
        paint.fillRect(blades() * width, blades() * height, 1 + blades() * 2, 1.4);
    }
    for (const x of [width * .058, width * .942]) {
        const wear = paint.createRadialGradient(x, height / 2, 1, x, height / 2, height * .074);
        wear.addColorStop(0, "#a298543d");
        wear.addColorStop(1, "#a2985400");
        paint.fillStyle = wear;
        paint.fillRect(x - height * .08, height * .41, height * .16, height * .18);
    }

    // The texture covers the playing area plus a three-metre run-off on every side.
    const x = width / 111;
    const z = height / 74;
    const w = fieldLength;
    const h = fieldWidth;
    paint.translate(width / 2, height / 2);
    paint.scale(x, z);
    paint.strokeStyle = "#e4e9d6";
    paint.fillStyle = "#e4e9d6";
    paint.lineWidth = 0.14;
    paint.strokeRect(-w / 2, -h / 2, w, h);
    paint.beginPath();
    paint.moveTo(0, -h / 2);
    paint.lineTo(0, h / 2);
    paint.moveTo(9.15, 0);
    paint.arc(0, 0, 9.15, 0, Math.PI * 2);
    paint.stroke();

    for (const side of [-1, 1]) {
        paint.save();
        paint.scale(side, 1);
        paint.strokeRect(w / 2 - 16.5, -20.16, 16.5, 40.32);
        paint.strokeRect(w / 2 - 5.5, -9.16, 5.5, 18.32);
        paint.beginPath();
        const arc = Math.acos(5.5 / 9.15);
        paint.arc(w / 2 - 11, 0, 9.15, Math.PI - arc, Math.PI + arc);
        paint.stroke();
        for (const end of [-1, 1]) {
            paint.save();
            paint.scale(1, end);
            paint.beginPath();
            paint.arc(w / 2, h / 2, 1, Math.PI, Math.PI * 1.5);
            paint.stroke();
            paint.restore();
        }
        paint.beginPath();
        paint.arc(w / 2 - 11, 0, 0.17, 0, Math.PI * 2);
        paint.fill();
        paint.restore();
    }
    paint.beginPath();
    paint.arc(0, 0, 0.17, 0, Math.PI * 2);
    paint.fill();

    paint.setTransform(1, 0, 0, 1, 0, 0);
    const edgeShade = paint.createRadialGradient(width * .51, height * .48, 20, width * .5, height * .5, width * .63);
    edgeShade.addColorStop(0, "#d3ef9f27");
    edgeShade.addColorStop(0.59, "#13251c10");
    edgeShade.addColorStop(1, "#07101765");
    paint.fillStyle = edgeShade;
    paint.fillRect(0, 0, width, height);
    const map = texture(paint);
    map.anisotropy = 4;
    return map;
}

export function concreteTexture() {
    const paint = surface(256, 256);
    const grain = random(792);
    paint.fillStyle = "#b0aaac";
    paint.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 4900; i++) {
        paint.fillStyle = i % 3 ? "#6e6a721e" : "#ffffff2b";
        paint.fillRect(grain() * 256, grain() * 256, 1 + grain() * 4, 1 + grain() * 3);
    }
    const map = texture(paint);
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    map.repeat.set(5, 2);
    return map;
}

export function textTexture(text, background, ink, w = 512, h = 100) {
    const paint = surface(w, h);
    paint.fillStyle = background;
    paint.fillRect(0, 0, w, h);
    paint.fillStyle = ink;
    paint.textAlign = "center";
    paint.textBaseline = "middle";
    paint.font = `800 ${h * .43}px 'Arial', sans-serif`;
    paint.fillText(text, w / 2, h / 2, w * 0.86);
    return texture(paint);
}

function addGoal(scene, side, postMaterial, meshMaterial) {
    const group = new THREE.Group();
    group.position.set(side * fieldLength / 2, .17, 0);
    group.scale.x = side;
    scene.add(group);
    const uprights = new THREE.CylinderGeometry(.07, .07, 2.44, 8);
    for (const z of [-3.66, 3.66]) {
        const upright = new THREE.Mesh(uprights, postMaterial);
        upright.position.set(0, 1.22, z);
        upright.castShadow = true;
        group.add(upright);
    }
    const rail = new THREE.Mesh(new THREE.CylinderGeometry(.07, .07, 7.46, 8), postMaterial);
    rail.rotation.x = Math.PI / 2;
    rail.position.y = 2.44;
    rail.castShadow = true;
    group.add(rail);
    const lines = [];
    const segment = (a, b) => lines.push(...a, ...b);
    for (let i = 0; i <= 30; i++) {
        const z = -3.66 + i * 7.32 / 30;
        segment([0, 2.44, z], [1.02, 2.44, z]);
        segment([1.02, 2.44, z], [2.18, 0, z]);
    }
    for (let i = 0; i <= 10; i++) {
        const y = i * .244;
        const x = THREE.MathUtils.lerp(2.18, 1.02, i / 10);
        segment([x, y, -3.66], [x, y, 3.66]);
        for (const z of [-3.66, 3.66]) {
            segment([0, y, z], [x, y, z]);
        }
    }
    for (const z of [-3.66, 3.66]) {
        for (let i = 1; i < 8; i++) {
            segment([i * .125, 2.44, z], [i * .2725, 0, z]);
        }
    }
    const net = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(lines, 3));
    group.add(new THREE.LineSegments(net, meshMaterial));
}

export function addPitch(scene) {
    const turf = new THREE.Mesh(new THREE.PlaneGeometry(111, 74), new THREE.MeshStandardMaterial({
        map: pitchTexture(), roughness: 1
    }));
    turf.rotation.x = -Math.PI / 2;
    turf.position.y = .16;
    turf.receiveShadow = true;
    scene.add(turf);

    const posts = new THREE.MeshStandardMaterial({ color: "#f1f0e8", roughness: .38 });
    const net = new THREE.LineBasicMaterial({ color: "#e6e1d6", transparent: true, opacity: .37 });
    addGoal(scene, -1, posts, net);
    addGoal(scene, 1, posts, net);
}
