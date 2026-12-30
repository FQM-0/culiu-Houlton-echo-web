"""ECHO · 回声（网页版）

Unity 版 ECHO 的浏览器移植：Three.js 负责第一人称渲染，Flask 负责权威校验。
所有谜题规则（证据位掩码、三把钥匙、符号对齐、泳池通关）都在服务端，
前端只发送「做了什么」，不持有答案，无法通过改前端跳过流程。
"""

import json
import os
import random
import tempfile
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path

from flask import Flask, jsonify, render_template, request

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = Path(os.environ.get("DATA_DIR", BASE_DIR / "data"))
DATA_DIR.mkdir(parents=True, exist_ok=True)
SEEDS_DIR = BASE_DIR / "seeds"
LORE_PATH = SEEDS_DIR / "lore.json"
if not LORE_PATH.exists():
    raise SystemExit("缺少 seeds/lore.json，无法启动")
LORE = json.loads(LORE_PATH.read_text(encoding="utf-8"))

RUNS_FILE = DATA_DIR / "runs.json"
LOCK = threading.Lock()

ROOM_COUNT = 10
# 通道表：(房间 A, 房间 B, 开门条件位)。1 = 前两段记忆，2 = 后两段记忆，4 = 两件展品
PASSAGES = (
    (0, 1, 0), (1, 2, 0), (1, 3, 0),
    (2, 4, 1), (3, 5, 1),
    (2, 6, 0), (3, 7, 0), (0, 6, 0), (0, 7, 0),
    (1, 8, 3), (8, 9, 7),
)
PRIMARY_IDS = LORE["primary"]
EXHIBIT_IDS = LORE["exhibits"]
ANOMALIES = LORE["anomalies"]
ROOMS = {room["id"]: room for room in LORE["rooms"]}
MAX_RUNS = 8

app = Flask(__name__)
app.json.sort_keys = False
app.config.update(MAX_CONTENT_LENGTH=16_384)


# ---------------------------------------------------------------- 关卡几何

def layout_rooms(layout):
    """Unity 版 RoomGraph.Create 的等价实现：四种朝向，房间中心 8 m 一格。"""
    mirror = 1 if layout & 1 == 0 else -1
    depth = 1 if layout & 2 == 0 else -1
    cells = [
        (0, -depth), (0, 0), (-mirror, 0), (mirror, 0), (-mirror, depth), (mirror, depth),
        (-mirror, -depth), (mirror, -depth), (0, depth), (0, depth * 2),
    ]
    return [{"id": index, "x": cell[0], "z": cell[1]} for index, cell in enumerate(cells)]


def solvable(rooms):
    """广度优先搜索：从静室出发，收集证据解锁门位，验证能否走到晨阶。"""
    reserved = set()
    for room in rooms:
        if (room["x"], room["z"]) in reserved:
            return False
        reserved.add((room["x"], room["z"]))
    for a, b, _ in PASSAGES:
        delta = abs(rooms[a]["x"] - rooms[b]["x"]) + abs(rooms[a]["z"] - rooms[b]["z"])
        if delta != 1:
            return False

    start = (0, 0, 0)
    seen = set()
    queue = [start]
    while queue:
        room, evidence, gates = queue.pop()
        if 2 <= room <= 7:
            evidence |= 1 << room
        if room == 1 and evidence & 12 == 12:
            gates |= 1
        if room == 1 and evidence & 48 == 48:
            gates |= 2
        if room == 8 and evidence & 192 == 192:
            gates |= 4
        if (room, evidence, gates) in seen:
            continue
        seen.add((room, evidence, gates))
        if room == 9 and gates == 7:
            return True
        for a, b, prerequisite in PASSAGES:
            if gates & prerequisite != prerequisite:
                continue
            if a == room:
                queue.append((b, evidence, gates))
            elif b == room:
                queue.append((a, evidence, gates))
    return False


# ---------------------------------------------------------------- 运行状态

def new_state(seed):
    """按种子生成一局：布局、六个线索位、每个配对里恰好一处被改过。"""
    rng = random.Random(seed)
    layout = 0
    for _ in range(4):
        layout = rng.randrange(4)
        if solvable(layout_rooms(layout)):
            break
        layout = 0
    definitions = list(PRIMARY_IDS)
    first = rng.randrange(len(EXHIBIT_IDS))
    definitions.append(EXHIBIT_IDS[first])
    second = rng.randrange(len(EXHIBIT_IDS) - 1)
    if EXHIBIT_IDS[second] == definitions[4]:
        second = len(EXHIBIT_IDS) - 1
    definitions.append(EXHIBIT_IDS[second])
    altered = [False] * 6
    altered[rng.randrange(0, 2)] = True
    altered[rng.randrange(2, 4)] = True
    altered[rng.randrange(4, 6)] = True
    return {
        "schema": 1,
        "seed": seed,
        "layout": layout,
        "checkpoint": 0,
        "receiver": False,
        "finished": False,
        "references": 0,
        "inspections": 0,
        "examined": 0,
        "calibrated": 0,
        "fragments": 0,
        "alignment": 0,
        "pool_stage": 0,
        "definitions": definitions,
        "altered": altered,
        "created": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }


def definition_of(state, room):
    slot = room - 2
    if not 0 <= slot < 6:
        return None
    return ANOMALIES.get(state["definitions"][slot])


def altered_of(state, room):
    return bool(state["altered"][room - 2])


def gates_of(state):
    evidence = state["references"] & state["inspections"]
    gates = 0
    if evidence & 12 == 12:
        gates |= 1
    if evidence & 48 == 48:
        gates |= 2
    if state["examined"] & 192 == 192:
        gates |= 4
    return gates


def objective_of(state):
    if state["finished"]:
        return "你已经带着三段记忆离开了 Meridian Annex"
    if not state["receiver"]:
        return "在静室拿走录音接收器"
    if state["calibrated"] & 3 != 3:
        return "两条廊道与两间听音亭：读档案、取样，然后向归档终端报告被改动的那一间"
    if state["examined"] != 192:
        return "在两间展厅比对展品，判断它们与档案是否一致"
    if state["fragments"] != 7:
        return "还有记忆碎片没有取回"
    if state["alignment"] < 3:
        return "在共振室按顺序对齐三个符号"
    if state["pool_stage"] < 2:
        return "晨阶：先排水，再通电"
    return "出口已通电，走出去"


def view(state, run_id):
    """给前端的进度快照：只给状态，不给「哪个房间被改过」的答案。"""
    return {
        "runId": run_id,
        "seed": state["seed"],
        "layout": state["layout"],
        "receiver": bool(state["receiver"]),
        "finished": bool(state["finished"]),
        "references": [room for room in range(ROOM_COUNT) if state["references"] >> room & 1],
        "inspections": [room for room in range(ROOM_COUNT) if state["inspections"] >> room & 1],
        "examined": [room for room in range(ROOM_COUNT) if state["examined"] >> room & 1],
        "calibrated": state["calibrated"],
        "fragments": state["fragments"],
        "alignment": state["alignment"],
        "pool_stage": state["pool_stage"],
        "gates": gates_of(state),
        "objective": objective_of(state),
    }


def clues_for(state):
    """房间 2-7 的线索：档案（旧）与实景（当前）两段文本都必须给，玩家自己比对。"""
    payload = {}
    for room in range(2, 8):
        definition = definition_of(state, room)
        if not definition:
            continue
        item = {
            "label": definition["label"],
            "labelZh": definition["labelZh"],
            "baseline": definition["baseline"],
            "live": definition["altered"] if altered_of(state, room) else definition["baseline"],
        }
        if "tones" in definition:
            item["tones"] = definition["alteredTones"] if altered_of(state, room) else definition["tones"]
        payload[str(room)] = item
    return payload


# ---------------------------------------------------------------- 存档

def load_runs():
    try:
        return json.loads(RUNS_FILE.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {"runs": {}, "latest": None}
    except (OSError, ValueError):
        return {"runs": {}, "latest": None}


def save_runs(store):
    if len(store["runs"]) > MAX_RUNS:
        keep = sorted(store["runs"].values(), key=lambda item: item["state"]["created"])[-MAX_RUNS:]
        store["runs"] = {item["runId"]: item for item in keep}
    temporary = None
    try:
        with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=DATA_DIR, delete=False) as handle:
            temporary = Path(handle.name)
            json.dump(store, handle, ensure_ascii=False, indent=2)
            handle.flush()
            os.fsync(handle.fileno())
        temporary.replace(RUNS_FILE)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def fetch_run(run_id):
    store = load_runs()
    item = store["runs"].get(run_id)
    return item["state"] if item else None


def persist(state, run_id):
    with LOCK:
        store = load_runs()
        store["runs"][run_id] = {"runId": run_id, "state": state}
        store["latest"] = run_id
        save_runs(store)


# ---------------------------------------------------------------- 规则

def fail(code, status=400):
    return jsonify(error={"code": code}), status


def has_evidence(state, mask):
    return state["references"] & state["inspections"] & mask == mask


def report(state, room):
    beat = (room - 2) // 2
    flag = 1 << beat
    if state["calibrated"] & flag:
        return "already_complete"
    if not has_evidence(state, 12 << beat * 2):
        return "missing_evidence"
    if not altered_of(state, room):
        return "incorrect"
    state["fragments"] |= flag
    state["calibrated"] |= flag
    state["checkpoint"] = 1
    return "accepted"


def classify(state, room, altered):
    if state["calibrated"] & 3 != 3 or not has_evidence(state, 1 << room):
        return "missing_evidence"
    flag = 1 << room
    if state["examined"] & flag:
        return "already_complete"
    if altered_of(state, room) != altered:
        return "incorrect"
    state["examined"] |= flag
    if state["examined"] == 192:
        state["fragments"] |= 4
    return "accepted"


def symbol_for(state, fragment):
    return ((state["seed"] & 0x7FFFFFFF) % 3 + fragment) % 3


def align(state, symbol):
    if state["calibrated"] == 7:
        return "already_complete"
    if state["fragments"] != 7:
        return "missing_evidence"
    if symbol != symbol_for(state, state["alignment"]):
        return "incorrect"
    state["alignment"] += 1
    if state["alignment"] == 3:
        state["calibrated"] |= 4
        state["checkpoint"] = 8
    return "accepted"


def as_int(value, low, high):
    if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
        return None
    return value


# ---------------------------------------------------------------- 路由

@app.get("/healthz")
def healthz():
    return "ok", 200


@app.get("/")
def index():
    return render_template("index.html", lore=LORE)


@app.post("/api/session")
def create_session():
    payload = request.get_json(silent=True) or {}
    seed = payload.get("seed")
    if seed is None:
        seed = random.randrange(1, 2 ** 31 - 1)
    elif as_int(seed, 1, 2 ** 31 - 1) is None:
        return fail("invalid_seed")
    state = new_state(seed)
    run_id = uuid.uuid4().hex
    persist(state, run_id)
    return jsonify(
        runId=run_id,
        seed=seed,
        layout=state["layout"],
        rooms=[dict(ROOMS[room["id"]], x=room["x"], z=room["z"])
               for room in layout_rooms(state["layout"])],
        passages=[{"a": a, "b": b, "gate": gate} for a, b, gate in PASSAGES],
        clues=clues_for(state),
        memory=LORE["memory"],
        symbols=LORE["symbols"],
        state=view(state, run_id),
    ), 201


@app.get("/api/session/latest")
def latest_session():
    store = load_runs()
    run_id = store.get("latest")
    state = store["runs"].get(run_id, {}).get("state") if run_id else None
    if not state or state["finished"]:
        return fail("no_session", 404)
    return jsonify(runId=run_id, seed=state["seed"], layout=state["layout"],
                   rooms=[dict(ROOMS[room["id"]], x=room["x"], z=room["z"])
                          for room in layout_rooms(state["layout"])],
                   passages=[{"a": a, "b": b, "gate": gate} for a, b, gate in PASSAGES],
                   clues=clues_for(state), memory=LORE["memory"], symbols=LORE["symbols"],
                   state=view(state, run_id))


@app.get("/api/state")
def read_state():
    run_id = request.args.get("runId", "")
    state = fetch_run(run_id) if run_id else None
    if not state:
        return fail("unknown_run", 404)
    return jsonify(state=view(state, run_id))


@app.post("/api/action")
def act():
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return fail("invalid_payload")
    run_id = payload.get("runId")
    kind = payload.get("type")
    if not isinstance(run_id, str) or not isinstance(kind, str):
        return fail("invalid_payload")
    state = fetch_run(run_id)
    if not state:
        return fail("unknown_run", 404)

    result = "accepted"
    if kind == "pickup_receiver":
        state["receiver"] = True
    elif kind == "read":
        room = as_int(payload.get("room"), 2, 7)
        if room is None:
            return fail("invalid_room")
        state["references"] |= 1 << room
        result = "evidence"
    elif kind == "scan":
        room = as_int(payload.get("room"), 2, 7)
        if room is None:
            return fail("invalid_room")
        if not state["receiver"]:
            return jsonify(result="needs_receiver", state=view(state, run_id))
        state["inspections"] |= 1 << room
        result = "evidence"
    elif kind == "report":
        room = as_int(payload.get("room"), 2, 5)
        if room is None:
            return fail("invalid_room")
        result = report(state, room)
    elif kind == "classify":
        room = as_int(payload.get("room"), 6, 7)
        altered = payload.get("altered")
        if room is None or not isinstance(altered, bool):
            return fail("invalid_payload")
        result = classify(state, room, altered)
    elif kind == "align":
        symbol = as_int(payload.get("symbol"), 0, 2)
        if symbol is None:
            return fail("invalid_symbol")
        result = align(state, symbol)
    elif kind == "pool":
        stage = as_int(payload.get("stage"), 1, 2)
        if stage is None:
            return fail("invalid_stage")
        if state["calibrated"] != 7:
            result = "missing_evidence"
        elif stage != state["pool_stage"] + 1:
            result = "already_complete" if stage <= state["pool_stage"] else "locked"
        else:
            state["pool_stage"] = stage
    elif kind == "finish":
        if gates_of(state) != 7 or state["pool_stage"] < 2:
            result = "locked"
        else:
            state["finished"] = True
    else:
        return fail("invalid_type")

    persist(state, run_id)
    return jsonify(result=result, state=view(state, run_id))


if __name__ == "__main__":
    print("本地调试请用：flask --app app run --port 5070 --host 0.0.0.0")
    print("线上启动：gunicorn app:app")
