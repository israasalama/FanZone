import * as THREE from "three";

function atlas(tile, paintTile) {
    const canvas = document.createElement("canvas");
    canvas.width = tile * 4;
    canvas.height = tile;
    const paint = canvas.getContext("2d");
    for (let index = 0; index < 4; index++) {
        paint.save();
        paint.translate(index * tile, 0);
        paint.scale(tile, tile);
        paintTile(paint, index);
        paint.restore();
    }
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    return map;
}

function supporterAtlas() {
    const shirts = ["#bf2943", "#d5b399", "#393140", "#932c44"];
    const skin = ["#aa7258", "#d69d73", "#8b5643", "#bb865f"];
    return atlas(64, (paint, index) => {
        const raised = index === 1 || index === 3;
        paint.lineCap = "round";
        paint.lineJoin = "round";
        paint.lineWidth = .108;
        paint.strokeStyle = shirts[index];
        for (const side of [-1, 1]) {
            paint.beginPath();
            paint.moveTo(.5 + side * .16, .43);
            paint.lineTo(.5 + side * (raised ? .27 : .24), raised ? .30 : .63);
            paint.lineTo(.5 + side * (raised ? .30 : .13), raised ? .12 : .70);
            paint.stroke();
            paint.fillStyle = skin[index];
            paint.beginPath();
            paint.arc(.5 + side * (raised ? .30 : .13), raised ? .12 : .70, .041, 0, Math.PI * 2);
            paint.fill();
        }
        paint.fillStyle = "#241f28";
        paint.fillRect(.36, .61, .28, .35);
        paint.fillStyle = shirts[index];
        paint.beginPath();
        paint.ellipse(.5, .50, .19, .25, 0, 0, Math.PI * 2);
        paint.fill();
        paint.fillStyle = skin[index];
        paint.beginPath();
        paint.arc(.5, .22, .102, 0, Math.PI * 2);
        paint.fill();
        paint.fillStyle = "#31252b";
        paint.beginPath();
        paint.arc(.5, .20, .109, Math.PI, 0);
        paint.fill();
        paint.strokeStyle = index % 2 ? "#923348" : "#ede0c7";
        paint.lineWidth = .046;
        paint.beginPath();
        paint.moveTo(.40, .34);
        paint.lineTo(.61, .36);
        paint.lineTo(.58, .56);
        paint.stroke();
    });
}

function flagAtlas() {
    return atlas(128, (paint, index) => {
        const backgrounds = ["#a31534", "#ede0c8", "#502039", "#861c35"];
        paint.fillStyle = backgrounds[index];
        paint.fillRect(0, 0, 1, 1);
        paint.fillStyle = index === 1 ? "#a6243e" : "#f3dab8";
        paint.fillRect(0, .08, 1, .055);
        paint.fillRect(0, .865, 1, .055);
        if (index === 2) {
            paint.fillStyle = "#c24762";
            paint.beginPath();
            paint.moveTo(0, 1);
            paint.lineTo(.78, 0);
            paint.lineTo(1, 0);
            paint.lineTo(.22, 1);
            paint.fill();
        }
        if (index === 0 || index === 2) {
            paint.fillStyle = "#fff0d5";
            paint.beginPath();
            paint.moveTo(.5, .24);
            paint.lineTo(.71, .5);
            paint.lineTo(.5, .76);
            paint.lineTo(.29, .5);
            paint.closePath();
            paint.fill();
            paint.fillStyle = backgrounds[index];
            paint.fillRect(.474, .37, .052, .26);
            return;
        }
        paint.scale(1 / 128, 1 / 128);
        paint.fillStyle = index === 1 ? "#78102a" : "#fff0d5";
        paint.textAlign = "center";
        paint.textBaseline = "middle";
        paint.font = index === 3 ? "900 32px Arial" : "900 44px Arial";
        paint.fillText(index === 1 ? "CAIRO" : "FANZONE", 64, 67, 101);
    });
}

function movingMaterial(map, time, kind) {
    const cloth = kind === "cloth";
    const material = new THREE.MeshBasicMaterial({
        map, side: THREE.DoubleSide, alphaTest: cloth ? 0 : .44
    });
    material.customProgramCacheKey = () => kind;
    material.onBeforeCompile = shader => {
        shader.uniforms.atmosphereTime = time;
        shader.vertexShader = `
            uniform float atmosphereTime;
            attribute vec2 atmosphereInstance;
            varying float vFold;
            ${shader.vertexShader}`
            .replace("#include <uv_vertex>", `#include <uv_vertex>
                vMapUv.x = (vMapUv.x * .98 + .01 + atmosphereInstance.x) * .25;`)
            .replace("#include <begin_vertex>", `#include <begin_vertex>
                float phase = atmosphereInstance.y;
                ${cloth ? `
                    float x = max(0.0, position.x);
                    float wave = sin(atmosphereTime * 2.45 - x * 7.1 + phase);
                    float ripple = sin(atmosphereTime * 3.1 - x * 12.4 + position.y * 2.1 + phase);
                    transformed.z += x * (.126 * wave + .038 * ripple);
                    transformed.y += x * .029 * wave;
                    vFold = .82 + .13 * sin(atmosphereTime * 2.45 - x * 7.1 + phase + 1.5);
                ` : `
                    float cheer = pow(max(0.0, sin(atmosphereTime * 1.48 + phase)), 6.0);
                    transformed.x += position.y * (.019 * sin(atmosphereTime * 1.87 + phase) + .037 * cheer);
                    transformed.y += position.y * .043 * cheer;
                    vFold = .93 + .07 * sin(phase);
                `}
            `);
        shader.fragmentShader = "varying float vFold;\n" + shader.fragmentShader.replace(
            "#include <map_fragment>", "#include <map_fragment>\n diffuseColor.rgb *= vFold;");
    };
    return material;
}

function accents(scene, geometry, material, items) {
    const mesh = new THREE.InstancedMesh(geometry, material, items.length);
    const attributes = new Float32Array(items.length * 2);
    const transform = new THREE.Object3D();
    for (const [index, item] of items.entries()) {
        transform.position.copy(item.position);
        transform.rotation.set(item.lean ?? 0, item.yaw, 0);
        transform.scale.set(item.width, item.height, 1);
        transform.updateMatrix();
        mesh.setMatrixAt(index, transform.matrix);
        attributes[index * 2] = item.design;
        attributes[index * 2 + 1] = item.phase;
    }
    geometry.setAttribute("atmosphereInstance", new THREE.InstancedBufferAttribute(attributes, 2));
    mesh.computeBoundingSphere();
    scene.add(mesh);
}

export function addAtmosphere(scene, people, flags) {
    const time = { value: 0 };
    accents(scene, new THREE.PlaneGeometry(1, 1).translate(0, .5, 0),
        movingMaterial(supporterAtlas(), time, "crowd"), people);
    accents(scene, new THREE.PlaneGeometry(1, 1, 12, 5).translate(.5, .5, 0),
        movingMaterial(flagAtlas(), time, "cloth"), flags);
    const mounted = flags.filter(flag => flag.poleHeight);
    const poles = new THREE.InstancedMesh(new THREE.CylinderGeometry(.022, .032, 1, 5),
        new THREE.MeshStandardMaterial({ color: "#968b89", roughness: .62, metalness: .3 }), mounted.length);
    const transform = new THREE.Object3D();
    for (const [index, item] of mounted.entries()) {
        transform.position.copy(item.position);
        transform.position.y += item.height + .085 - item.poleHeight / 2;
        transform.scale.y = item.poleHeight;
        transform.updateMatrix();
        poles.setMatrixAt(index, transform.matrix);
    }
    scene.add(poles);
    return { update(seconds) { time.value = seconds; } };
}
