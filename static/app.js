/* ECHO · 回声 —— 前端渲染与交互。
   所有判定都发给后端，前端只负责「看起来」和「发请求」。 */
(() => {
  'use strict';

  const ROOM = 8;             // 房间边长（米）
  const WALL_H = 3;           // 净墙高
  const WALL_T = 0.2;         // 墙厚
  const DOOR_W = 1.6;
  const DOOR_H = 2.25;
  const EYE = 1.62;
  const RADIUS = 0.34;
  const REACH = 2.6;
  const SPEED = 2.5;
  const SPRINT = 4.2;

  const el = (id) => document.getElementById(id);
  const dom = {
    canvas: el('scene'), hud: el('hud'), objective: el('objective'), sync: el('sync'),
    alignment: el('alignment'), crosshair: el('crosshair'), prompt: el('prompt'),
    toast: el('toast'), modal: el('modal'), modalKicker: el('modal-kicker'),
    modalBody: el('modal-body'), modalActions: el('modal-actions'), modalClose: el('modal-close'),
    start: el('start'), pause: el('pause'), ending: el('ending'), endingStats: el('ending-stats'),
    startNote: el('start-note'), btnContinue: el('btn-continue'), sensitivity: el('sensitivity'),
    sensitivityValue: el('sensitivity-value'),
  };

  const game = {
    session: null,
    state: null,
    scene: null,
    camera: null,
    renderer: null,
    colliders: [],
    interactables: [],
    gates: [],
    keys: Object.create(null),
    yaw: 0,
    pitch: 0,
    sensitivity: 1,
    active: false,
    modalOpen: false,
    position: null,
    clock: null,
    target: null,
    toneCache: new Map(),
  };

  /* ------------------------------------------------------------ 网络 */

  async function api(path, options = {}) {
    const response = await fetch(path, {
      headers: { 'Content-Type': 'application/json' },
      ...options,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error?.code || `HTTP ${response.status}`);
    }
    return data;
  }

  async function act(type, payload = {}) {
    if (!game.session) return null;
    const data = await api('/api/action', {
      method: 'POST',
      body: JSON.stringify({ runId: game.session.runId, type, ...payload }),
    });
    applyState(data.state);
    return data.result;
  }

  /* ------------------------------------------------------------ 工具 */

  function noiseTexture() {
    if (game.toneCache.has('noise')) return game.toneCache.get('noise');
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#eceade';
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 2600; i += 1) {
      const shade = Math.floor(Math.random() * 46) - 23;
      ctx.fillStyle = `rgba(${200 + shade},${198 + shade},${186 + shade},0.5)`;
      ctx.fillRect(Math.random() * size, Math.random() * size, 2 + Math.random() * 6, 1 + Math.random() * 3);
    }
    for (let y = 0; y < size; y += 16) {
      ctx.fillStyle = 'rgba(90,86,70,0.10)';
      ctx.fillRect(0, y, size, 1);
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(2, 2);
    if ('colorSpace' in texture && THREE.SRGBColorSpace) texture.colorSpace = THREE.SRGBColorSpace;
    game.toneCache.set('noise', texture);
    return texture;
  }

  function material(color, roughness = 0.92) {
    return new THREE.MeshStandardMaterial({
      color, map: noiseTexture(), roughness, metalness: 0.04,
    });
  }

  function box(scene, w, h, d, color, x, y, z, options = {}) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material(color, options.roughness));
    mesh.position.set(x, y, z);
    if (options.rotY) mesh.rotation.y = options.rotY;
    if (options.emissive) {
      mesh.material.emissive = new THREE.Color(options.emissive);
      mesh.material.emissiveIntensity = options.emissiveIntensity || 1;
    }
    scene.add(mesh);
    return mesh;
  }

  function solid(w, h, d, color, x, y, z, options = {}) {
    const mesh = box(game.scene, w, h, d, color, x, y, z, options);
    if (options.collide !== false) {
      addCollider(x - w / 2, x + w / 2, z - d / 2, z + d / 2, options.gate || 0);
    }
    return mesh;
  }

  function addCollider(minX, maxX, minZ, maxZ, gate = 0) {
    game.colliders.push({ minX, maxX, minZ, maxZ, gate, id: game.colliders.length });
  }

  function register(mesh, room, action, label, extra = {}) {
    game.interactables.push({ mesh, room, action, label, ...extra });
  }

  /* ------------------------------------------------------------ 场景搭建 */

  function initThree() {
    const renderer = new THREE.WebGLRenderer({ canvas: dom.canvas, antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(window.innerWidth, window.innerHeight);
    if ('outputColorSpace' in renderer && THREE.SRGBColorSpace) {
      renderer.outputColorSpace = THREE.SRGBColorSpace;
    } else if ('outputEncoding' in renderer && THREE.sRGBEncoding) {
      renderer.outputEncoding = THREE.sRGBEncoding;
    }
    if (THREE.ACESFilmicToneMapping) renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x080d0b);
    scene.fog = new THREE.Fog(0x080d0b, 7, 34);

    const camera = new THREE.PerspectiveCamera(74, window.innerWidth / window.innerHeight, 0.05, 90);
    camera.rotation.order = 'YXZ';
    camera.position.set(0, EYE, 0);

    scene.add(new THREE.HemisphereLight(0xcfe8a8, 0x1d2620, 0.7));
    scene.add(new THREE.AmbientLight(0xffffff, 0.22));

    game.renderer = renderer;
    game.scene = scene;
    game.camera = camera;
    game.clock = new THREE.Clock();
    game.position = camera.position;

    window.addEventListener('resize', () => {
      camera.aspect = window.innerWidth / window.innerHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(window.innerWidth, window.innerHeight);
    });
  }

  function clearWorld() {
    if (!game.scene) return;
    const doomed = [];
    game.scene.traverse((node) => {
      if (node.isMesh || node.userData.roomLight) doomed.push(node);
    });
    doomed.forEach((node) => {
      if (node.geometry) node.geometry.dispose();
      if (node.material && node.material.map !== noiseTexture()) node.material.dispose();
      game.scene.remove(node);
    });
    game.colliders = [];
    game.interactables = [];
    game.gates = [];
    game.target = null;
    game.water = null;
    game.exitDoor = null;
  }

  const WALL_TINT = {
    quiet: '#5d6152', registry: '#4f5a4d', passage: '#5a5f52', listening: '#4a565a',
    exhibit: '#565247', alignment: '#4b5450', exit: '#3f4a4a',
  };

  function buildWorld(session) {
    clearWorld();
    const cells = new Map(session.rooms.map((room) => [room.id, room]));
    const links = new Map();
    const sides = new Map();
    session.passages.forEach((passage) => {
      const a = cells.get(passage.a);
      const b = cells.get(passage.b);
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const side = Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 'E' : 'W') : (dz > 0 ? 'S' : 'N');
      const opposite = { E: 'W', W: 'E', N: 'S', S: 'N' }[side];
      links.set(`${passage.a}:${side}`, passage);
      links.set(`${passage.b}:${opposite}`, passage);
      if (!sides.has(passage.a)) sides.set(passage.a, new Set());
      if (!sides.has(passage.b)) sides.set(passage.b, new Set());
      sides.get(passage.a).add(side);
      sides.get(passage.b).add(opposite);
    });

    session.rooms.forEach((room) => buildRoom(room, links));
    session.rooms.forEach((room) => {
      furnish(room, room.x * ROOM, room.z * ROOM, sides.get(room.id) || new Set());
    });

    const start = cells.get(0);
    game.camera.position.set(start.x * ROOM, EYE, start.z * ROOM + 2.2);
    game.yaw = 0;          // 面朝房间深处：正前方就是放着接收器的桌子
    game.pitch = 0;
    applyGates(game.state);
  }

  function buildRoom(room, links) {
    const cx = room.x * ROOM;
    const cz = room.z * ROOM;
    const tint = WALL_TINT[room.template] || '#525a4c';

    const floor = new THREE.Mesh(new THREE.PlaneGeometry(ROOM, ROOM), material(0x3a3830, 0.95));
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(cx, 0, cz);
    game.scene.add(floor);

    const ceiling = new THREE.Mesh(new THREE.PlaneGeometry(ROOM, ROOM), material(0x6b6d58, 1));
    ceiling.rotation.x = Math.PI / 2;
    ceiling.position.set(cx, WALL_H, cz);
    ceiling.material.side = THREE.DoubleSide;
    game.scene.add(ceiling);

    // 吸顶灯槽：荧光管 + 灯箱外壳，靠点光源把房间照亮
    box(game.scene, 2.5, 0.14, 0.56, 0x9a9a86, cx, WALL_H - 0.08, cz);
    const lamp = new THREE.Mesh(
      new THREE.BoxGeometry(2.2, 0.05, 0.4),
      new THREE.MeshStandardMaterial({ color: 0xefffd0, emissive: 0xdff0b0, emissiveIntensity: 1.15 }),
    );
    lamp.position.set(cx, WALL_H - 0.15, cz);
    game.scene.add(lamp);

    const light = new THREE.PointLight(0xd8f0b4, 11, 16, 2);
    light.position.set(cx, WALL_H - 0.6, cz);
    light.userData.roomLight = true;
    game.scene.add(light);

    ['N', 'S', 'E', 'W'].forEach((side) => {
      buildWall(cx, cz, side, links.get(`${room.id}:${side}`), tint);
    });
  }

  function buildWall(cx, cz, side, passage, tint) {
    const vertical = side === 'N' || side === 'S';   // 沿 X 走向的墙
    const z = side === 'N' ? cz - ROOM / 2 : side === 'S' ? cz + ROOM / 2 : cz;
    const x = side === 'E' ? cx + ROOM / 2 : side === 'W' ? cx - ROOM / 2 : cx;
    const color = 0x8d8b76;

    if (!passage) {
      if (vertical) {
        solid(ROOM, WALL_H, WALL_T, color, x, WALL_H / 2, z, { tint });
      } else {
        solid(WALL_T, WALL_H, ROOM, color, x, WALL_H / 2, z, { tint });
      }
      return;
    }

    const wing = (ROOM - DOOR_W) / 2;
    const offset = DOOR_W / 2 + wing / 2;
    if (vertical) {
      solid(wing, WALL_H, WALL_T, color, x - offset, WALL_H / 2, z, { tint });
      solid(wing, WALL_H, WALL_T, color, x + offset, WALL_H / 2, z, { tint });
      solid(DOOR_W, WALL_H - DOOR_H, WALL_T, color, x, DOOR_H + (WALL_H - DOOR_H) / 2, z, { tint });
    } else {
      solid(WALL_T, WALL_H, wing, color, x, WALL_H / 2, z - offset, { tint });
      solid(WALL_T, WALL_H, wing, color, x, WALL_H / 2, z + offset, { tint });
      solid(WALL_T, WALL_H - DOOR_H, DOOR_W, color, x, DOOR_H + (WALL_H - DOOR_H) / 2, z, { tint });
    }

    if (passage.gate > 0) {
      const gateMesh = box(
        game.scene,
        vertical ? DOOR_W : 0.1,
        DOOR_H,
        vertical ? 0.1 : DOOR_W,
        0x7a3d33, x, DOOR_H / 2, z,
        { emissive: 0x2b100c, emissiveIntensity: 0.6, tint: '#6a3a30' },
      );
      game.gates.push({ need: passage.gate, mesh: gateMesh, x, z, vertical });
      addCollider(
        vertical ? x - DOOR_W / 2 : x - 0.05,
        vertical ? x + DOOR_W / 2 : x + 0.05,
        vertical ? z - 0.05 : z - DOOR_W / 2,
        vertical ? z + 0.05 : z + DOOR_W / 2,
        passage.gate,
      );
    }
  }

  function furnish(room, cx, cz, sides) {
    const template = room.template;
    if (template === 'quiet') {
      box(game.scene, 2.0, 0.1, 1.0, 0x6c6455, cx - 2.3, 0.78, cz - 1.6);
      box(game.scene, 0.1, 0.74, 0.1, 0x4a4438, cx - 3.1, 0.37, cz - 2.0);
      box(game.scene, 0.1, 0.74, 0.1, 0x4a4438, cx - 1.5, 0.37, cz - 2.0);
      const radio = box(game.scene, 0.52, 0.3, 0.34, 0x3b4038, cx - 2.3, 0.98, cz - 1.6,
        { emissive: 0x8fd18a, emissiveIntensity: 0.6 });
      register(radio, room.id, 'pickup', '拿起录音接收器');
      box(game.scene, 1.6, 2.2, 0.35, 0x5d6152, cx + 2.9, 1.1, cz + 2.7);
    } else if (template === 'registry') {
      [[-2.5, -2.5], [2.5, 2.5]].forEach(([ox, oz]) => {
        box(game.scene, 2.0, 1.05, 0.9, 0x5d5648, cx + ox, 0.52, cz + oz);
      });
      box(game.scene, 1.2, 2.4, 0.4, 0x4a4f44, cx, 1.2, cz + 2.9);
    } else if (template === 'passage') {
      const plaque = box(game.scene, 1.1, 0.75, 0.09, 0x3f4a44, cx - 2.4, 1.55, cz + 2.4,
        { emissive: 0x274038, emissiveIntensity: 0.8, rotY: Math.PI / 4 });
      register(plaque, room.id, 'read', '查阅档案铭牌');
      const sign = box(game.scene, 1.5, 0.62, 0.1, 0x6b6a54, cx + 2.4, 1.65, cz - 2.4,
        { emissive: 0xa9c48e, emissiveIntensity: 0.55, rotY: -Math.PI / 4 });
      box(game.scene, 0.1, 1.35, 0.1, 0x554e40, cx + 2.4, 0.68, cz - 2.4);
      register(sign, room.id, 'scan', '取样当前门牌');
      register(terminal(cx - 2.5, cz - 2.5), room.id, 'report', '写入归档终端');
    } else if (template === 'listening') {
      const deck = box(game.scene, 1.1, 0.5, 0.7, 0x4c4a3c, cx - 2.5, 0.95, cz - 2.5,
        { emissive: 0x3a4a30, emissiveIntensity: 0.6 });
      register(deck, room.id, 'read', '播放档案录音');
      const speaker = new THREE.Mesh(
        new THREE.CylinderGeometry(0.42, 0.5, 0.9, 18, 1, true),
        new THREE.MeshStandardMaterial({ color: 0x2e332d, roughness: 0.85, side: THREE.DoubleSide }),
      );
      speaker.position.set(cx + 2.5, 1.15, cz + 2.5);
      game.scene.add(speaker);
      register(speaker, room.id, 'scan', '用接收器取样');
      register(terminal(cx - 2.5, cz + 2.5), room.id, 'report', '写入归档终端');
    } else if (template === 'exhibit') {
      const plinth = new THREE.Mesh(
        new THREE.CylinderGeometry(0.55, 0.62, 0.95, 20),
        material(0x565247),
      );
      plinth.position.set(cx, 0.48, cz);
      game.scene.add(plinth);
      const artifact = box(game.scene, 0.42, 0.42, 0.42, 0x8d8567, cx, 1.15, cz,
        { emissive: 0x55603f, emissiveIntensity: 0.85, rotY: 0.5 });
      register(artifact, room.id, 'scan', '取样展品实景');
      const card = box(game.scene, 1.0, 0.72, 0.08, 0x3f4a44, cx + 2.6, 1.55, cz - 2.6,
        { emissive: 0x2a4038, emissiveIntensity: 0.75, rotY: -Math.PI / 4 });
      register(card, room.id, 'read', '查阅档案卡片');
      register(terminal(cx - 2.6, cz - 2.6), room.id, 'classify', '提交一致性判定');
    } else if (template === 'alignment') {
      const dial = box(game.scene, 1.2, 1.0, 0.9, 0x45504a, cx, 0.5, cz - 2.2,
        { emissive: 0x2f4a3c, emissiveIntensity: 0.85 });
      register(dial, room.id, 'align', '对齐符号');
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(1.5, 0.05, 8, 48),
        new THREE.MeshStandardMaterial({ color: 0xcfe8a8, emissive: 0xcfe8a8, emissiveIntensity: 1.4 }),
      );
      ring.rotation.x = Math.PI / 2;
      ring.position.set(cx, 1.4, cz);
      game.scene.add(ring);
    } else if (template === 'exit') {
      const water = new THREE.Mesh(
        new THREE.PlaneGeometry(5.6, 4.2),
        new THREE.MeshStandardMaterial({
          color: 0x2b6b6b, emissive: 0x113c40, emissiveIntensity: 0.7, roughness: 0.25, metalness: 0.2,
        }),
      );
      water.rotation.x = -Math.PI / 2;
      water.position.set(cx, 0.62, cz);
      game.scene.add(water);
      game.water = water;

      const drain = box(game.scene, 0.5, 0.5, 0.3, 0x6b6a54, cx - 2.8, 1.2, cz - 2.8,
        { emissive: 0x9b7f3a, emissiveIntensity: 0.9 });
      register(drain, room.id, 'pool', '按下排水按钮', { stage: 1 });
      const power = box(game.scene, 0.5, 0.5, 0.3, 0x6b6a54, cx + 2.8, 1.2, cz - 2.8,
        { emissive: 0x3a6b8a, emissiveIntensity: 0.9 });
      register(power, room.id, 'pool', '按出口通电按钮', { stage: 2 });

      const free = ['N', 'S', 'E', 'W'].find((side) => !sides.has(side)) || 'S';
      const direction = { N: [0, -1], S: [0, 1], E: [1, 0], W: [-1, 0] }[free];
      const door = box(
        game.scene,
        direction[0] ? 0.14 : 1.8, 2.3, direction[0] ? 1.8 : 0.14,
        0x2f3a36, cx + direction[0] * 3.8, 1.15, cz + direction[1] * 3.8,
        { emissive: 0x1d2a24, emissiveIntensity: 0.6 },
      );
      register(door, room.id, 'finish', '推开出口');
      game.exitDoor = door;
    }
  }

  function terminal(x, z) {
    const base = box(game.scene, 0.8, 0.95, 0.7, 0x4f5348, x, 0.48, z);
    addCollider(x - 0.4, x + 0.4, z - 0.35, z + 0.35, 0);
    box(game.scene, 0.52, 0.28, 0.05, 0x23402f, x, 1.1, z - 0.34,
      { emissive: 0x6ec27c, emissiveIntensity: 1.2 });
    return base;
  }

  /* ------------------------------------------------------------ 门与状态 */

  function applyGates(state) {
    if (!state) return;
    game.gates.forEach((gate) => {
      const open = (state.gates & gate.need) === gate.need;
      gate.mesh.visible = !open;
      game.colliders.forEach((collider) => {
        if (collider.gate === gate.need && Math.abs((collider.minX + collider.maxX) / 2 - gate.x) < 0.01
          && Math.abs((collider.minZ + collider.maxZ) / 2 - gate.z) < 0.01) {
          collider.disabled = open;
        }
      });
    });
    if (game.water) {
      game.water.visible = state.pool_stage < 1;
    }
    if (game.exitDoor) {
      game.exitDoor.material.emissive.set(state.pool_stage >= 2 ? 0x5cd07a : 0x1d2a24);
    }
  }

  function applyState(state) {
    game.state = state;
    if (!state) return;
    dom.objective.textContent = state.objective;
    dom.sync.textContent = `档案 ${state.references.length} · 实景 ${state.inspections.length}`;
    dom.alignment.textContent = `${state.alignment} / 3`;
    document.querySelectorAll('.pip').forEach((pip) => {
      const bit = Number(pip.dataset.pip);
      pip.classList.toggle('on', (state.calibrated & bit) === bit);
    });
    if (game.scene) applyGates(state);
    if (state.finished) showEnding();
  }

  /* ------------------------------------------------------------ 移动 */

  function blocked(x, z) {
    for (const collider of game.colliders) {
      if (collider.disabled) continue;
      if (collider.gate && (game.state?.gates & collider.gate) === collider.gate) continue;
      if (x > collider.minX - RADIUS && x < collider.maxX + RADIUS
        && z > collider.minZ - RADIUS && z < collider.maxZ + RADIUS) {
        return true;
      }
    }
    return false;
  }

  function move(dt) {
    const keys = game.keys;
    let forward = 0;
    let strafe = 0;
    if (keys.KeyW) forward += 1;
    if (keys.KeyS) forward -= 1;
    if (keys.KeyD) strafe += 1;
    if (keys.KeyA) strafe -= 1;
    if (!forward && !strafe) return;

    const speed = (keys.ShiftLeft || keys.ShiftRight ? SPRINT : SPEED) * dt;
    const sin = Math.sin(game.yaw);
    const cos = Math.cos(game.yaw);
    let dx = (-sin * forward + cos * strafe) * speed;
    let dz = (-cos * forward - sin * strafe) * speed;
    const length = Math.hypot(dx, dz) || 1;
    dx = dx / length * speed;
    dz = dz / length * speed;

    const position = game.camera.position;
    if (!blocked(position.x + dx, position.z)) position.x += dx;
    if (!blocked(position.x, position.z + dz)) position.z += dz;
    position.y = EYE;
  }

  /* ------------------------------------------------------------ 交互 */

  function updateTarget() {
    const camera = game.camera;
    const forward = new THREE.Vector3();
    camera.getWorldDirection(forward);
    let best = null;
    let bestScore = Infinity;
    for (const item of game.interactables) {
      if (item.mesh.visible === false) continue;
      const point = new THREE.Vector3();
      item.mesh.getWorldPosition(point);
      const to = point.clone().sub(camera.position);
      const distance = to.length();
      if (distance > REACH + 1.4) continue;
      const dot = to.normalize().dot(forward);
      if (dot < 0.45) continue;
      const score = distance - dot;
      if (score < bestScore) {
        bestScore = score;
        best = item;
      }
    }
    game.target = best;
    if (!best) {
      dom.prompt.classList.add('hidden');
      return;
    }
    const done = doneLabel(best);
    dom.prompt.innerHTML = done ? `${done} <b>E</b>` : `${best.label} <b>E</b>`;
    dom.prompt.classList.remove('hidden');
  }

  function doneLabel(item) {
    const state = game.state;
    if (!state) return '';
    if (item.action === 'pickup') return state.receiver ? '接收器已接入' : '';
    if (item.action === 'read') return state.references.includes(item.room) ? '档案已读取' : '';
    if (item.action === 'scan') return state.inspections.includes(item.room) ? '实景已取样' : '';
    return '';
  }

  async function interact() {
    const target = game.target;
    if (!target || game.modalOpen || !game.active) return;
    try {
      if (target.action === 'pickup') {
        const result = await act('pickup_receiver');
        if (result === 'accepted') toast('接收器接入：现在可以取样实景了');
      } else if (target.action === 'read') {
        await act('read', { room: target.room });
        openClue(target.room, 'archive');
      } else if (target.action === 'scan') {
        const result = await act('scan', { room: target.room });
        if (result === 'needs_receiver') {
          toast('没有接收器，取样不到任何东西', true);
        } else {
          openClue(target.room, 'live');
        }
      } else if (target.action === 'report') {
        const result = await act('report', { room: target.room });
        reportFeedback(result);
      } else if (target.action === 'classify') {
        openClassify(target.room);
      } else if (target.action === 'align') {
        openAlign();
      } else if (target.action === 'pool') {
        const result = await act('pool', { stage: target.stage });
        if (result === 'accepted') {
          toast(target.stage === 1 ? '排水阀打开，水面开始下降' : '出口通电，绿灯亮起');
        } else if (result === 'missing_evidence') {
          toast('三段记忆还没齐，按钮没有反应', true);
        } else if (result === 'already_complete') {
          toast('这一步已经完成', true);
        } else {
          toast('前一步还没有完成', true);
        }
      } else if (target.action === 'finish') {
        const result = await act('finish');
        if (result === 'locked') toast('出口还没有通电', true);
      }
    } catch (error) {
      toast(`请求失败：${error.message}`, true);
    }
  }

  function reportFeedback(result) {
    if (result === 'accepted') toast('归档成功：这一间确实被改动过，记忆碎片已取回');
    else if (result === 'incorrect') toast('归档失败：这一间与档案一致，改动在配对的另一间', true);
    else if (result === 'missing_evidence') toast('证据不足：先读完档案并取样这两间的实景', true);
    else if (result === 'already_complete') toast('这一段记忆已经归档过了', true);
  }

  /* ------------------------------------------------------------ 弹层 */

  function openModal(kicker, body, actions = []) {
    dom.modalKicker.textContent = kicker;
    dom.modalBody.innerHTML = '';
    if (typeof body === 'string') dom.modalBody.innerHTML = body;
    else dom.modalBody.appendChild(body);
    dom.modalActions.innerHTML = '';
    actions.forEach((action) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = action.label;
      if (action.primary) button.className = 'primary';
      button.addEventListener('click', action.onClick);
      dom.modalActions.appendChild(button);
    });
    dom.modal.classList.remove('hidden');
    game.modalOpen = true;
    if (document.pointerLockElement) document.exitPointerLock();
  }

  function closeModal() {
    dom.modal.classList.add('hidden');
    game.modalOpen = false;
    if (game.active) lockPointer();
  }

  function lockPointer() {
    if (!dom.canvas.requestPointerLock) return;
    try {
      const request = dom.canvas.requestPointerLock();
      if (request && typeof request.catch === 'function') request.catch(() => {});
    } catch (error) {
      /* 浏览器拒绝锁定指针时保持键鼠可用，不阻断游戏 */
    }
  }

  function toneRow(tones) {
    if (!tones) return '';
    return `<div class="tones">${tones.map((tone) => {
      const cls = tone === 1 ? 'high' : tone === 2 ? 'mid' : '';
      return `<i class="${cls}"></i>`;
    }).join('')}</div>`;
  }

  function openClue(room, mode) {
    const clue = game.session.clues[String(room)];
    if (!clue) return;
    const label = `${clue.labelZh} · ${clue.label}`;
    const archive = `<div class="compare-row"><strong>档案 / ARCHIVE</strong><span>${clue.baseline}</span></div>`;
    const live = `<div class="compare-row live"><strong>实景 / LIVE</strong><span>${clue.live}</span>${toneRow(clue.tones)}</div>`;
    const html = mode === 'archive'
      ? `<p class="lede">档案里记着这一处原本的样子。</p><div class="compare">${archive}</div>
         <p class="hint">去另一侧取样实景，再判断是否一致。</p>`
      : `<p class="lede">接收器把眼前这一处转成了可读的记录。</p><div class="compare">${archive}${live}</div>
         <p class="hint">把两边读一遍，差别就是答案。</p>`;
    openModal(label, html, [{ label: '合上档案', primary: true, onClick: closeModal }]);
  }

  function openClassify(room) {
    const clue = game.session.clues[String(room)];
    const html = `<p class="lede">展品与档案是否一致？判定会写进归档。</p>
      <div class="compare">
        <div class="compare-row"><strong>档案 / ARCHIVE</strong><span>${clue.baseline}</span></div>
        <div class="compare-row live"><strong>实景 / LIVE</strong><span>${clue.live}</span></div>
      </div>`;
    openModal(`${clue.labelZh} · 一致性判定`, html, [
      {
        label: '一致（Same）',
        primary: true,
        onClick: async () => { closeModal(); await finishClassify(room, false); },
      },
      {
        label: '被改动（Different）',
        onClick: async () => { closeModal(); await finishClassify(room, true); },
      },
    ]);
  }

  async function finishClassify(room, altered) {
    try {
      const result = await act('classify', { room, altered });
      if (result === 'accepted') toast('判定已写入归档');
      else if (result === 'incorrect') toast('判定不符：再比对一次', true);
      else if (result === 'missing_evidence') toast('需要先完成两段记忆归档，并读完这一间的档案与实景', true);
      else if (result === 'already_complete') toast('这一件已经判定过了', true);
    } catch (error) {
      toast(`请求失败：${error.message}`, true);
    }
  }

  function openAlign() {
    const symbols = game.session.symbols;
    const html = `<p class="lede">把三段记忆按顺序对齐。当前第 ${game.state.alignment + 1} 位。</p>
      <p class="hint">符号顺序由种子决定，选错会退回原位。</p>`;
    openModal('共振室 · 符号对齐', html, symbols.map((symbol, index) => ({
      label: symbol,
      primary: index === 0,
      onClick: async () => { closeModal(); await finishAlign(index); },
    })));
  }

  async function finishAlign(symbol) {
    try {
      const result = await act('align', { symbol });
      if (result === 'accepted') {
        toast(game.state.alignment === 3 ? '三段记忆归位，共振室的门开了' : '这一位对齐了');
      } else if (result === 'incorrect') toast('顺序不符，重新对齐', true);
      else if (result === 'missing_evidence') toast('记忆碎片没有齐，摆上去也没有反应', true);
      else if (result === 'already_complete') toast('共振已完成', true);
    } catch (error) {
      toast(`请求失败：${error.message}`, true);
    }
  }

  function openJournal() {
    if (!game.session) return;
    const fragments = game.state.fragments;
    const items = game.session.memory.map((line, index) => {
      const bit = [1, 2, 4][index];
      const done = (fragments & bit) === bit;
      return `<li class="${done ? 'done' : 'locked'}">${done ? line : `${line.slice(0, 3)} …（记忆缺失）`}</li>`;
    }).join('');
    const state = game.state;
    const html = `<ul class="journal-list">${items}</ul>
      <p class="hint">档案 ${state.references.length} / 实景 ${state.inspections.length} / 判定 ${state.examined.length}
      · 对齐 ${state.alignment}/3 · 种子 ${state.seed}</p>`;
    openModal('现场手册', html, [{ label: '收起', primary: true, onClick: closeModal }]);
  }

  function showEnding() {
    if (game.endingShown) return;
    game.endingShown = true;
    dom.hud.classList.add('hidden');
    dom.crosshair.classList.add('hidden');
    dom.prompt.classList.add('hidden');
    dom.endingStats.innerHTML = `
      <div><b>${game.state.seed}</b>种子</div>
      <div><b>${game.state.references.length}</b>档案读取</div>
      <div><b>${game.state.inspections.length}</b>实景取样</div>
      <div><b>3</b>段记忆</div>`;
    dom.ending.classList.remove('hidden');
    if (document.pointerLockElement) document.exitPointerLock();
    game.active = false;
  }

  let toastTimer = null;
  function toast(message, bad = false) {
    dom.toast.textContent = message;
    dom.toast.classList.toggle('bad', bad);
    dom.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => dom.toast.classList.add('hidden'), 3200);
  }

  /* ------------------------------------------------------------ 会话 */

  function applySession(session) {
    game.session = session;
    game.endingShown = false;
    game.state = session.state;
    game.yaw = 0;
    buildWorld(session);
    applyState(session.state);
    dom.start.classList.add('hidden');
    dom.pause.classList.add('hidden');
    dom.ending.classList.add('hidden');
    dom.hud.classList.remove('hidden');
    dom.crosshair.classList.remove('hidden');
    game.active = true;
    lockPointer();
  }

  async function startNew() {
    try {
      const session = await api('/api/session', { method: 'POST', body: '{}' });
      applySession(session);
    } catch (error) {
      dom.startNote.textContent = `创建调度失败：${error.message}`;
    }
  }

  async function startContinue() {
    try {
      const session = await api('/api/session/latest');
      applySession(session);
    } catch (error) {
      dom.startNote.textContent = `没有可继续的调度：${error.message}`;
    }
  }

  async function refreshContinue() {
    try {
      const session = await api('/api/session/latest');
      game.pending = session;
      dom.btnContinue.disabled = false;
      dom.startNote.textContent = `上次调度：种子 ${session.seed} · ${session.state.objective}`;
    } catch (error) {
      dom.btnContinue.disabled = true;
      dom.startNote.textContent = '还没有进行中的调度。';
    }
  }

  /* ------------------------------------------------------------ 事件 */

  function bindEvents() {
    el('btn-new').addEventListener('click', startNew);
    dom.btnContinue.addEventListener('click', () => {
      if (game.pending) applySession(game.pending);
      else startContinue();
    });
    el('btn-resume').addEventListener('click', () => {
      dom.pause.classList.add('hidden');
      game.active = true;
      lockPointer();
    });
    el('btn-restart').addEventListener('click', () => {
      game.active = false;
      game.pending = null;
      startNew();
    });
    el('btn-again').addEventListener('click', () => {
      dom.ending.classList.add('hidden');
      game.pending = null;
      startNew();
    });
    dom.modalClose.addEventListener('click', closeModal);
    dom.modal.addEventListener('click', (event) => {
      if (event.target === dom.modal) closeModal();
    });
    dom.sensitivity.addEventListener('input', () => {
      game.sensitivity = Number(dom.sensitivity.value);
      dom.sensitivityValue.textContent = game.sensitivity.toFixed(1);
    });

    el('btn-new').addEventListener('mouseup', (event) => event.stopPropagation());

    dom.canvas.addEventListener('click', () => {
      if (game.active && !game.modalOpen && !document.pointerLockElement) {
        lockPointer();
      }
    });

    document.addEventListener('pointerlockchange', () => {
      if (!document.pointerLockElement && game.active && !game.modalOpen) {
        game.active = false;
        dom.pause.classList.remove('hidden');
      }
    });

    document.addEventListener('mousemove', (event) => {
      if (!document.pointerLockElement) return;
      game.yaw -= event.movementX * 0.0022 * game.sensitivity;
      game.pitch -= event.movementY * 0.0022 * game.sensitivity;
      const limit = Math.PI / 2 - 0.05;
      game.pitch = Math.max(-limit, Math.min(limit, game.pitch));
    });

    document.addEventListener('keydown', (event) => {
      if (event.code === 'Escape') {
        if (game.modalOpen) closeModal();
        else if (game.active) {
          game.active = false;
          dom.pause.classList.remove('hidden');
          if (document.pointerLockElement) document.exitPointerLock();
        }
        return;
      }
      if (!game.active) return;
      if (event.code === 'KeyJ') {
        openJournal();
        return;
      }
      if (event.code === 'KeyE') {
        interact();
        return;
      }
      game.keys[event.code] = true;
    });

    document.addEventListener('keyup', (event) => {
      game.keys[event.code] = false;
    });
  }

  /* ------------------------------------------------------------ 主循环 */

  function loop() {
    requestAnimationFrame(loop);
    const dt = Math.min(game.clock.getDelta(), 0.05);
    if (!game.session) return;
    if (game.active) {
      move(dt);
      updateTarget();
    }
    game.camera.rotation.y = game.yaw;
    game.camera.rotation.x = game.pitch;
    game.renderer.render(game.scene, game.camera);
  }

  function boot() {
    initThree();
    bindEvents();
    refreshContinue();
    loop();
    window.__echo = game;   // 调试入口：控制台可查看相机与关卡状态
  }

  boot();
})();
