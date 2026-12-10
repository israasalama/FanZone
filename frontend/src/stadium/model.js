import * as THREE from "three";
import { addAtmosphere } from "./atmosphere.js";
import { addPitch, concreteTexture, textTexture, fieldLength, fieldWidth } from "./pitch.js";

const PI = Math.PI;
const turn = 2 * PI;
const bays = 24;
const tunnelCentre = PI / 2;
const opening = .0062;
const tiers = [
    { start: [62, 42, 1.22], step: [1.12, .85, .57], rows: 15, seats: 28 },
    { start: [82, 57.3, 13.25], step: [1.06, .88, .75], rows: 12, seats: 32 }
];

export const standAngles = { west: PI / 2, east: -PI / 2, north: PI, south: 0 };

export function bowlPoint(rx, rz, angle, y) {
    const rounded = value => Math.sign(value) * Math.pow(Math.abs(value), .56);
    return new THREE.Vector3(rx * rounded(Math.cos(angle)), y, rz * rounded(Math.sin(angle)));
}

function bayEdges() {
    const samples = Array.from({ length: 241 }, (_, i) => bowlPoint(82, 58, i / 240 * PI / 2, 0));
    const lengths = [0];
    for (let i = 1; i < samples.length; i++) {
        lengths.push(lengths[i - 1] + samples[i - 1].distanceTo(samples[i]));
    }
    const quarter = [0];
    for (let i = 1; i <= 5; i++) {
        const distance = lengths.at(-1) * i / 6;
        const end = lengths.findIndex(position => position >= distance);
        quarter.push((end - 1 + (distance - lengths[end - 1]) / (lengths[end] - lengths[end - 1])) / 240 * PI / 2);
    }
    const edges = [];
    for (let q = 0; q < 4; q++) {
        const a = q * PI / 2;
        edges.push(a);
        for (let i = 1; i <= 5; i++) {
            edges.push(a + (q % 2 ? PI / 2 - quarter[6 - i] : quarter[i]));
        }
    }
    return [...edges, turn];
}

const edges = bayEdges();
const bayAt = (index, between = .5) => THREE.MathUtils.lerp(edges[index], edges[index + 1], between);

export function spectatorPosition(key) {
    return bowlPoint(73.1, 50.5, spectatorAngle(key), 8.54);
}

function spectatorAngle(key) {
    return standAngles[key] + (key === "east" || key === "west" ? .23 : .14);
}

function standard(color, options = {}) {
    return new THREE.MeshStandardMaterial({ color, roughness: .82, ...options });
}

function glow(color, options = {}) {
    return new THREE.MeshBasicMaterial({ color, ...options });
}

function box(group, dimensions, position, material) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...dimensions), material);
    mesh.position.set(...position);
    group.add(mesh);
    return mesh;
}

function batchBoxes(parent, pieces) {
    const batches = new Map();
    for (const piece of pieces) {
        if (!batches.has(piece.material)) batches.set(piece.material, []);
        batches.get(piece.material).push(piece);
    }
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const sizing = new THREE.Matrix4();
    parent.updateWorldMatrix(true, false);
    const toParent = parent.matrixWorld.clone().invert();
    for (const [material, group] of batches) {
        const instanced = new THREE.InstancedMesh(geometry, material, group.length);
        for (const [i, piece] of group.entries()) {
            const { width, height, depth } = piece.geometry.parameters;
            piece.updateWorldMatrix(true, false);
            sizing.makeScale(width, height, depth);
            instanced.setMatrixAt(i, toParent.clone().multiply(piece.matrixWorld).multiply(sizing));
            piece.removeFromParent();
            piece.geometry.dispose();
        }
        parent.add(instanced);
    }
}

function curveFrame(parent, radius, angle) {
    const group = new THREE.Group();
    group.position.copy(bowlPoint(radius[0], radius[1], angle, radius[2]));
    const before = bowlPoint(radius[0], radius[1], angle - .001, 0);
    const after = bowlPoint(radius[0], radius[1], angle + .001, 0);
    const inward = new THREE.Vector3(after.z - before.z, 0, before.x - after.x).negate();
    group.rotation.y = Math.atan2(inward.x, inward.z);
    parent.add(group);
    return group;
}

function band(positions, indices, uv, a, b, inner, outer, steps) {
    const base = positions.length / 3;
    for (let i = 0; i <= steps; i++) {
        const angle = THREE.MathUtils.lerp(a, b, i / steps);
        positions.push(...bowlPoint(inner[0], inner[1], angle, inner[2]).toArray(),
            ...bowlPoint(outer[0], outer[1], angle, outer[2]).toArray());
        uv.push(i / steps * 6, 0, i / steps * 6, 1);
        if (i < steps) {
            const v = base + i * 2;
            indices.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
        }
    }
}

function strips(group, descriptors, material) {
    const vertices = [];
    const indices = [];
    const uv = [];
    for (const descriptor of descriptors) {
        band(vertices, indices, uv, ...descriptor);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
    geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry, material);
    group.add(mesh);
    return mesh;
}

function ring(group, inner, outer, material) {
    return strips(group, [[0, turn, inner, outer, 112]], material);
}

function aroundOpening(inner, outer) {
    return [
        [0, tunnelCentre - opening, inner, outer, 30],
        [tunnelCentre + opening, turn, inner, outer, 90]
    ];
}

function tierPoint(tier, row, offset = 0) {
    return tier.start.map((item, i) => item + (row + offset) * tier.step[i]);
}

function terraces(group, concrete, aisle, riser) {
    const treads = [];
    const faces = [];
    const aisles = [];
    for (const tier of tiers) {
        for (let row = 0; row < tier.rows; row++) {
            const start = tierPoint(tier, row);
            const end = tierPoint(tier, row + 1);
            const face = [end[0], end[1], start[2]];
            if (tier === tiers[0] && row < 6) {
                treads.push(...aroundOpening(start, face));
                faces.push(...aroundOpening(face, end));
            } else {
                treads.push([0, turn, start, face, 112]);
                faces.push([0, turn, face, end, 112]);
            }
            for (let i = 0; i < bays; i++) {
                const angle = edges[i];
                if (tier === tiers[0] && row < 6 && i === 6) continue;
                const width = THREE.MathUtils.clamp((edges[i + 1] - angle) * .07, .0025, .021);
                const lip = [start[0], start[1], start[2] + .018];
                const next = [face[0], face[1], face[2] + .018];
                aisles.push([angle - width, angle + width, lip, next, 3]);
            }
        }
    }
    strips(group, treads, concrete).receiveShadow = true;
    strips(group, faces, riser);
    strips(group, aisles, aisle);
}

function seatGeometry(detail) {
    const back = new THREE.Shape();
    back.moveTo(-.25, 0);
    back.lineTo(.25, 0);
    back.lineTo(.255, .30);
    back.lineTo(.219, .405);
    back.lineTo(-.219, .405);
    back.lineTo(-.255, .30);
    back.closePath();
    const pieces = detail ? [
        new THREE.BoxGeometry(.52, .10, .43).translate(0, .25, -.08),
        new THREE.ExtrudeGeometry(back, { depth: .073, bevelEnabled: false }).rotateX(-.10).translate(0, .27, .10)
    ] : [
        new THREE.PlaneGeometry(.53, .42).rotateX(-.10).translate(0, .46, .16),
        new THREE.PlaneGeometry(.50, .31).rotateX(-PI / 2).translate(0, .26, -.025)
    ];
    const vertices = [];
    const normals = [];
    for (const piece of pieces) {
        const flat = piece.index ? piece.toNonIndexed() : piece;
        vertices.push(...flat.attributes.position.array);
        normals.push(...flat.attributes.normal.array);
        if (piece !== flat) piece.dispose();
        flat.dispose();
    }
    return new THREE.BufferGeometry()
        .setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3))
        .setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
}

function keyFor(angle) {
    const x = Math.cos(angle);
    const z = Math.sin(angle);
    return Math.abs(z) > Math.abs(x) ? (z > 0 ? "west" : "east") : (x > 0 ? "south" : "north");
}

// Uniform placement by arc length keeps seat spacing consistent through the rounded corners.
function sectionPoints(rx, rz, y, start, end, count) {
    const samples = Array.from({ length: 25 }, (_, i) => bowlPoint(rx, rz, THREE.MathUtils.lerp(start, end, i / 24), y));
    const lengths = [0];
    for (let i = 1; i < samples.length; i++) {
        lengths.push(lengths[i - 1] + samples[i - 1].distanceTo(samples[i]));
    }
    let j = 1;
    return Array.from({ length: count }, (_, i) => {
        const distance = lengths.at(-1) * (i + .5) / count;
        while (j < 24 && lengths[j] < distance) j++;
        const weight = (distance - lengths[j - 1]) / (lengths[j] - lengths[j - 1]);
        return {
            point: samples[j - 1].clone().lerp(samples[j], weight),
            tangent: samples[j].clone().sub(samples[j - 1])
        };
    });
}

function seatsAndTargets(group, colors) {
    const geometry = seatGeometry(false);
    const detailed = seatGeometry(true);
    const marker = new THREE.Object3D();
    const base = new THREE.Color("#9e2a42");
    const people = [];
    const pick = glow("#ffffff", { transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide });
    const blocks = [];
    const pickTargets = [];
    const rim = {};
    const seatPaint = {};
    for (const key of Object.keys(standAngles)) {
        rim[key] = glow(colors[key], { transparent: true, opacity: .72, depthWrite: false, side: THREE.DoubleSide });
        seatPaint[key] = standard("#ffffff", { roughness: .46, side: THREE.DoubleSide });
    }

    for (let i = 0; i < bays; i++) {
        const a = edges[i];
        const b = edges[i + 1];
        const key = keyFor((a + b) / 2);
        const paint = seatPaint[key];
        const sectionTint = new THREE.Color(colors[key]);
        const balconyTint = sectionTint.clone().lerp(new THREE.Color("#e85061"), .40);
        const maxInstances = tiers.reduce((total, tier) => total + tier.rows * tier.seats, 0);
        const block = new THREE.InstancedMesh(geometry, paint, maxInstances);
        const selectionBands = [];
        let index = 0;
        for (const tier of tiers) {
            const start = tierPoint(tier, 0);
            const end = tierPoint(tier, tier.rows);
            selectionBands.push([a, b, [start[0], start[1], start[2] + .85], [end[0], end[1], end[2] + .85], 15]);
            const firstMargin = (b - a) * (i % 6 === 0 ? .029 : .056);
            const lastMargin = (b - a) * ((i + 1) % 6 === 0 ? .029 : .056);
            for (let row = 0; row < tier.rows; row++) {
                const [rx, rz, y] = tierPoint(tier, row, .46);
                const points = sectionPoints(rx, rz, y - tier.step[2] * .46, a + firstMargin, b - lastMargin, tier.seats);
                const spacing = points[0].point.distanceTo(points[1].point);
                marker.scale.x = THREE.MathUtils.clamp(spacing * .79 / .53, .75, 1.55);
                for (const [seat, item] of points.entries()) {
                    if (tier === tiers[0] && row < 6 && ((i === 5 && seat >= tier.seats - 4) || (i === 6 && seat < 4))) continue;
                    if (tier === tiers[0] && i % 3 === 1 && row < 4 && Math.abs(seat - tier.seats / 2) <= 1) continue;
                    marker.position.copy(item.point);
                    marker.rotation.y = Math.atan2(item.tangent.z, -item.tangent.x);
                    marker.updateMatrix();
                    block.setMatrixAt(index, marker.matrix);
                    const brightness = .71 + (i * 43 + row * 71 + seat * 17) % 29 / 78;
                    const upperStripe = tier === tiers[1] && (row === 4 || row === 9);
                    const tint = upperStripe ? balconyTint : sectionTint;
                    block.setColorAt(index++, base.clone().lerp(tint, .20).multiplyScalar(brightness));
                    const mix = (i * 97 + row * 157 + seat * 53 + (tier === tiers[0] ? 29 : 11)) % 109;
                    if (mix < (tier === tiers[0] ? 18 : 13)) {
                        people.push({
                            position: item.point.clone().add(new THREE.Vector3(0, .09, 0)),
                            yaw: marker.rotation.y, lean: -.055,
                            width: .70 + mix * .012, height: 1.08 + mix * .029,
                            design: mix % 4, phase: (seat * .67 + i * 1.83 + row * .39) % (2 * PI)
                        });
                    }
                }
            }
        }
        block.count = index;
        block.computeBoundingSphere();
        group.add(block);
        const close = new THREE.InstancedMesh(detailed, paint, index);
        close.instanceMatrix = block.instanceMatrix;
        close.instanceColor = block.instanceColor;
        close.boundingSphere = block.boundingSphere;
        close.visible = false;
        group.add(close);
        blocks.push({ key, angle: (a + b) / 2, block, close });
        const target = strips(group, selectionBands, pick);
        target.userData.standKey = key;
        pickTargets.push(target);
        const descriptor = [[bayAt(i, .06), bayAt(i, .94), [79.27, 55.10, 10.25], [79.27, 55.10, 10.55], 14]];
        strips(group, descriptor, rim[key]);
    }
    return {
        pickTargets, people,
        highlight(key) {
            for (const [stand, paint] of Object.entries(seatPaint)) {
                paint.color.setScalar(key && key !== stand ? .73 : 1);
                paint.emissive.set(colors[stand]).multiplyScalar(key === stand ? .032 : 0);
            }
            for (const [stand, material] of Object.entries(rim)) {
                material.opacity = key ? (key === stand ? 1 : .24) : .72;
            }
        },
        showNearbySeats(key) {
            const cameraAngle = key ? spectatorAngle(key) : 0;
            for (const { key: stand, angle, block, close } of blocks) {
                close.visible = stand === key && Math.cos(angle - cameraAngle) > .92;
                block.visible = !close.visible;
            }
        }
    };
}

function supporters() {
    const flags = [];
    function attach(angle, radius, width, height, design, poleHeight) {
        const position = bowlPoint(radius[0], radius[1], angle, radius[2]);
        const yaw = Math.atan2(-position.x, -position.z);
        flags.push({ position, yaw, width, height, design, poleHeight, phase: angle * 7.4 });
    }
    for (const angle of Object.values(standAngles)) {
        attach(angle - .205, [64.6, 44.3, 2.83], 4.7, 1.98, 1, 3.55);
        attach(angle + .125, [66.9, 46.1, 3.93], 4.25, 1.91, 0, 3.38);
        attach(angle + .30, [71.3, 50, 6.12], 3.1, 1.59, 2, 2.92);
        attach(angle - .14, [81.1, 56.35, 11.67], 7.8, 1.10, 3, 0);
    }
    for (const side of [-1, 1]) {
        for (const end of [-1, 1]) {
            flags.push({
                position: new THREE.Vector3(side * fieldLength / 2, 1.39, end * fieldWidth / 2),
                yaw: -.38, width: .55, height: .32, design: 0, poleHeight: 1.63, phase: side + end * 2
            });
        }
    }
    return flags;
}

function concourse(group, stone, steel, dark) {
    const red = standard("#8a263b", { metalness: .26, side: THREE.DoubleSide });
    const stripe = glow("#ff687c", { side: THREE.DoubleSide });
    const light = glow("#e7d6b9", { side: THREE.DoubleSide });
    strips(group, aroundOpening([62, 42, .09], [62, 42, 1.23]), stone);
    strips(group, aroundOpening([62, 42, 1.23], [61.8, 41.84, 1.31]), steel);
    ring(group, [78.8, 54.75, 9.77], [82, 57.3, 9.77], stone);
    ring(group, [82, 57.3, 9.77], [82, 57.3, 13.25], dark);
    ring(group, [79.6, 55.35, 11.77], [82.08, 57.36, 13.1], steel);
    ring(group, [79.5, 55.3, 11.20], [79.5, 55.3, 11.48], light);
    ring(group, [79.6, 55.36, 11.48], [80.65, 56.18, 11.67], red);
    ring(group, [79.3, 55.14, 10.05], [79.3, 55.14, 10.22], stripe);
    ring(group, [55.8, 37.2, .11], [62, 42, .08], dark);

    const panelMaterial = glow("#ffffff", { map: textTexture("FANZONE  /  FOOTBALL IN CAIRO", "#7d1631", "#f8ded5") });
    const tunnelFace = glow("#0b0b11");
    const signMaterial = glow("#ffffff", { map: textTexture("EXIT", "#13322a", "#c1e6c2", 160, 88) });
    const boards = new THREE.InstancedMesh(new THREE.PlaneGeometry(8, .57), panelMaterial, 28);
    const sign = new THREE.PlaneGeometry(.80, .38);
    const portal = new THREE.PlaneGeometry(2.85, 2.25);
    const marker = new THREE.Object3D();
    let board = 0;
    for (const side of [-1, 1]) {
        for (let i = 0; i < 14; i++) {
            marker.position.set(i * 8.2 - 53.3, .52, side * 37.0);
            marker.rotation.y = side > 0 ? PI : 0;
            marker.updateMatrix();
            boards.setMatrixAt(board++, marker.matrix);
        }
    }
    group.add(boards);
    const frames = [];
    for (let i = 0; i < bays; i += 2) {
        const angle = bayAt(i, .56);
        const frame = curveFrame(group, [79.5, 55.25, 10.5], angle);
        const opening = new THREE.Mesh(portal, tunnelFace);
        opening.position.y = 1.18;
        frame.add(opening);
        for (const x of [-1.49, 1.49]) {
            frames.push(box(frame, [.17, 2.43, .32], [x, 1.22, .05], stone));
        }
        frames.push(box(frame, [3.13, .18, .36], [0, 2.43, .05], stone));
        const exitSign = new THREE.Mesh(sign, signMaterial);
        exitSign.position.set(0, 2.46, .24);
        frame.add(exitSign);
    }
    batchBoxes(group, frames);
}

function addRails(group) {
    const position = [];
    for (const tier of tiers) {
        for (let i = 0; i < bays; i++) {
            const angle = edges[i];
            if (i === 6 && tier === tiers[0]) continue;
            const points = [];
            for (const row of [1, Math.floor(tier.rows / 2), tier.rows - 1]) {
                const [rx, rz, y] = tierPoint(tier, row);
                const bottom = bowlPoint(rx, rz, angle, y + .05);
                const top = bowlPoint(rx, rz, angle, y + .9);
                position.push(...bottom.toArray(), ...top.toArray());
                points.push(top);
            }
            position.push(...points[0].toArray(), ...points.at(-1).toArray());
        }
    }
    const rails = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
    group.add(new THREE.LineSegments(rails, new THREE.LineBasicMaterial({ color: "#a8a2ab", transparent: true, opacity: .48 })));
}

function nightGlow() {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const paint = canvas.getContext("2d");
    const halo = paint.createRadialGradient(32, 32, 1, 32, 32, 31);
    halo.addColorStop(0, "#f6e5dc70");
    halo.addColorStop(.22, "#ebccbe41");
    halo.addColorStop(.56, "#d2c3c514");
    halo.addColorStop(1, "#decedf00");
    paint.fillStyle = halo;
    paint.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(canvas);
}

function architecture(group, steel, stone, dark) {
    const outside = standard("#35303b", { side: THREE.DoubleSide, metalness: .38 });
    const roof = standard("#9ea09f", { side: THREE.DoubleSide, roughness: .52, metalness: .4 });
    const roofDark = standard("#50545d", { side: THREE.DoubleSide, roughness: .61, metalness: .4 });
    const lamp = glow("#fff3eb", { toneMapped: false });
    const scarlet = glow("#f2445a", { side: THREE.DoubleSide });
    const haloMaterial = new THREE.SpriteMaterial({ map: nightGlow(), depthWrite: false, transparent: true });
    strips(group, [
        ...aroundOpening([97, 71.2, -.3], [97, 71.2, 16.6]),
        [tunnelCentre - opening, tunnelCentre + opening, [97, 71.2, 4.28], [97, 71.2, 16.6], 8]
    ], outside);
    ring(group, [96.9, 71.1, 4.9], [97.25, 71.38, 5.33], dark);
    ring(group, [96.9, 71.1, 15.8], [97.18, 71.28, 16.15], scarlet);
    ring(group, [97, 71.2, 16.6], [95, 68.2, 24.7], steel);
    ring(group, [94.5, 67.75, 21.9], [95.4, 68.6, 24.5], stone);
    ring(group, [94, 67.3, 27.25], [94.65, 67.96, 27.25], scarlet);

    const cladding = [];
    const roofPanels = [];
    for (let b = 0; b < 96; b++) {
        const a = turn * b / 96;
        cladding.push([a + .005, a + .054, [97.12, 71.32, 5.44], [97.12, 71.32, 15.75], 4]);
    }
    for (let b = 0; b < bays * 2; b++) {
        const a = turn * b / (bays * 2);
        roofPanels.push([a + .004, a + .124, [88.9, 63.8, 28.55], [98.4, 72.2, 24.86], 5]);
    }
    strips(group, cladding, roofDark);
    strips(group, roofPanels, roof).castShadow = true;
    ring(group, [88.9, 63.8, 28.18], [88.9, 63.8, 28.52], dark);

    const structure = [];
    for (let i = 0; i < bays; i++) {
        const angle = bayAt(i, .49);
        const beam = curveFrame(group, [94.7, 68.1, 25.3], angle);
        const rafter = box(beam, [.27, .41, 8.3], [0, 1.8, .2], dark);
        rafter.rotation.x = -.35;
        const support = box(beam, [.34, 14.2, .40], [0, -6, -1.4], steel);
        support.rotation.x = -.19;
        structure.push(rafter, support);
        if (i % 2) continue;
        const rack = curveFrame(group, [89.1, 63.96, 27.55], angle);
        rack.rotation.x = .29;
        structure.push(box(rack, [9.5, .89, .52], [0, 0, 0], dark));
        for (let column = -4; column <= 4; column++) {
            structure.push(box(rack, [.73, .52, .09], [column, 0, .3], lamp));
        }
        const halo = new THREE.Sprite(haloMaterial);
        halo.position.copy(rack.position);
        halo.position.y -= .1;
        halo.scale.set(22, 12, 1);
        group.add(halo);
    }

    const display = curveFrame(group, [89, 62.7, 25.45], -PI / 2);
    structure.push(box(display, [13.8, 2.8, .48], [0, .3, 0], dark));
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(12.9, 2.14), glow("#ffffff", {
        map: textTexture("FANZONE   /   MATCHDAY", "#6e132d", "#fff1e9")
    }));
    screen.position.set(0, .3, .29);
    display.add(screen);
    batchBoxes(group, structure);
}

function tunnel(group, concrete) {
    const access = new THREE.Group();
    group.add(access);
    const side = standard("#913545", { roughness: .42, metalness: .13, map: concrete, emissive: "#4d0b19", emissiveIntensity: .7 });
    const ceiling = standard("#48474c", { roughness: .53, metalness: .24, emissive: "#27212b" });
    const paint = standard("#a18e96", { roughness: .46, metalness: .1, map: tunnelFloor(), emissive: "#211a22" });
    const steel = standard("#aa4b5e", { roughness: .45, metalness: .4, emissive: "#33091a" });
    const skirt = standard("#29242e", { roughness: .52, metalness: .27, emissive: "#21101b" });
    const bar = glow("#ffe3d6", { toneMapped: false });
    const red = glow("#f6475f");
    const signs = ["PLAYER ACCESS", "FANZONE"].map(label =>
        glow("#ffffff", { map: textTexture(label, "#761a31", "#f8d8cb") }));
    const pieces = [];

    for (const x of [-3.25, 3.25]) {
        pieces.push(box(access, [.25, 4.0, 39], [x, 2.05, 65.4], side),
            box(access, [.12, .40, 38.7], [x * .95, .23, 65.4], skirt),
            box(access, [.09, .042, 38.5], [x * .951, .55, 65.4], red),
            box(access, [.13, .085, 38.6], [x * .94, 1.14, 65.4], steel),
            box(access, [.07, .06, 38.6], [x * .948, 3.18, 65.4], steel));
        const sign = new THREE.Mesh(new THREE.PlaneGeometry(4.0, .88), signs[x < 0 ? 0 : 1]);
        sign.rotation.y = x < 0 ? PI / 2 : -PI / 2;
        sign.position.set(x * .94, 2.56, 48.5);
        access.add(sign);
    }
    pieces.push(box(access, [6.4, .13, 39.4], [0, .04, 65.3], paint),
        box(access, [6.6, .25, 39], [0, 4.15, 65.4], ceiling),
        box(access, [6.72, .37, .6], [0, 3.99, 46.1], skirt));
    for (let i = 0; i < 15; i++) {
        const z = 48 + i * 2.5;
        pieces.push(box(access, [6.6, .24, .22], [0, 3.99, z], ceiling),
            box(access, [4.68, .055, .10], [0, 3.85, z], bar));
        for (const x of [-3.12, 3.12]) {
            pieces.push(box(access, [.07, 3.8, .065], [x, 2.0, z], ceiling));
        }
    }
    batchBoxes(access, pieces);
    access.visible = false;
    return access;
}

function tunnelFloor() {
    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 1024;
    const paint = canvas.getContext("2d");
    const cross = paint.createLinearGradient(0, 0, 256, 0);
    cross.addColorStop(0, "#6f323b");
    cross.addColorStop(.25, "#82727a");
    cross.addColorStop(.53, "#90818a");
    cross.addColorStop(1, "#67323c");
    paint.fillStyle = cross;
    paint.fillRect(0, 0, 256, 1024);
    paint.save();
    paint.scale(1, .34);
    for (let i = 0; i < 15; i++) {
        const y = (42 + i * 65) / .34;
        const pool = paint.createRadialGradient(128, y, 2, 128, y, 115);
        pool.addColorStop(0, "#f5d6bc77");
        pool.addColorStop(.4, "#c6948c44");
        pool.addColorStop(1, "#8b647100");
        paint.fillStyle = pool;
        paint.fillRect(13, y - 115, 230, 230);
    }
    paint.restore();
    paint.fillStyle = "#f0d9d745";
    paint.fillRect(27, 0, 2, 1024);
    paint.fillRect(227, 0, 2, 1024);
    for (let i = 0; i < 12000; i++) {
        paint.fillStyle = i % 3 ? "#23102419" : "#e3d4d025";
        paint.fillRect((i * 631) % 256, (i * 853) % 1024, 1, 2);
    }
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 4;
    return map;
}

export function buildStadium(scene, colors) {
    const concrete = concreteTexture();
    const stone = standard("#938c94", { side: THREE.DoubleSide, map: concrete });
    const aisle = standard("#aea5a7", { side: THREE.DoubleSide, map: concrete });
    const riser = standard("#4b4651", { side: THREE.DoubleSide, map: concrete });
    const steel = standard("#555762", { metalness: .49, roughness: .53, side: THREE.DoubleSide });
    const dark = standard("#1a222b", { side: THREE.DoubleSide });
    const ground = new THREE.Mesh(new THREE.CircleGeometry(350, 72), standard("#10151f", { roughness: .90 }));
    ground.rotation.x = -PI / 2;
    ground.position.y = -.6;
    ground.receiveShadow = true;
    scene.add(ground);
    const plinth = standard("#252b36", { side: THREE.DoubleSide, map: concrete });
    ring(scene, [60, 39, -.22], [104, 77, -.20], plinth);
    ring(scene, [104, 77, -.20], [104, 77, -.44], steel);
    const apron = new THREE.Mesh(new THREE.PlaneGeometry(127, 88), dark);
    apron.rotation.x = -PI / 2;
    apron.position.y = -.15;
    scene.add(apron);

    terraces(scene, stone, aisle, riser);
    concourse(scene, stone, steel, dark);
    addRails(scene);
    architecture(scene, steel, stone, dark);
    addPitch(scene);
    const selecting = seatsAndTargets(scene, colors);
    const atmosphere = addAtmosphere(scene, selecting.people, supporters());
    return { ...selecting, atmosphere, tunnel: tunnel(scene, concrete) };
}
