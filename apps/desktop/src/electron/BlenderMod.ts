// @effect-diagnostics nodeBuiltinImport:off -- The native Blender mod writes isolated startup scripts under the desktop launcher profile.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

export const BLENDER_MOD = {
  id: "agent-native-studio",
  name: "Agent Native Bridge & Scene Comments",
  version: "1.0.1",
  summary:
    "Adds a native Agent Native panel inside Blender with live selection sharing, @agent 3D scene comments, one-click studio lighting staging, and safe Undo/Revert.",
} as const;

const BLENDER_BRIDGE_SCRIPT_NAME = "agent_native_bridge.py";

const BLENDER_ADDON_PYTHON = `bl_info = {
    "name": "Agent Native Bridge & Scene Comments",
    "author": "Agent Native",
    "version": (1, 0, 1),
    "blender": (4, 2, 0),
    "location": "View3D > Sidebar > Agent Native",
    "description": "Native Agent Native viewport panel, @agent 3D comments, reversible studio staging, and authenticated local bridge.",
    "category": "3D View",
}

import sys
sys.dont_write_bytecode = True

import base64
import hmac
import http.server
import json
import math
import os
import queue
import socketserver
import tempfile
import threading
import time
import uuid
import bpy

STUDIO_COLLECTION = "AgentNative_Studio"
COMMENT_PREFIX = "AN_Comment_"
OWNER_TAG = "agent-native-studio"
MANAGED_PROP = "agent_native_managed"
OWNER_PROP = "agent_native_owner"
SCENE_ID_PROP = "agent_native_scene_id"
SCENE_UID_PROP = "agent_native_scene_uid"
STATE_PROP = "agent_native_mod_state"
COMMENTS_PROP = "agent_native_comments"
HERO_REF_PROP = "agent_native_hero_ref"
ORIG_MAT_PREFIX = "agent_native_orig_mat_"

_server = None
_server_thread = None
_work_queue = queue.Queue()
_bridge_info = {}
_registered = False


def _now_ms():
    return int(time.time() * 1000)


def _get_scene_uid(scene, create=False):
    uid = scene.get(SCENE_UID_PROP)
    if isinstance(uid, str) and uid:
        return uid
    if not create:
        return None
    uid = uuid.uuid4().hex
    scene[SCENE_UID_PROP] = uid
    return uid


def _mark_owned(datablock, scene_uid):
    datablock[MANAGED_PROP] = True
    datablock[OWNER_PROP] = OWNER_TAG
    datablock[SCENE_ID_PROP] = scene_uid


def _is_owned_by_scene(datablock, scene_uid):
    return (
        datablock is not None
        and bool(scene_uid)
        and datablock.get(MANAGED_PROP) is True
        and datablock.get(OWNER_PROP) == OWNER_TAG
        and datablock.get(SCENE_ID_PROP) == scene_uid
    )


def _is_any_managed(datablock):
    return (
        datablock is not None
        and datablock.get(MANAGED_PROP) is True
        and datablock.get(OWNER_PROP) == OWNER_TAG
    )


def _read_comments(scene):
    raw = scene.get(COMMENTS_PROP)
    if not raw:
        return []
    try:
        parsed = json.loads(str(raw))
        return parsed if isinstance(parsed, list) else []
    except Exception:
        return []


def _write_comments(scene, comments):
    scene[COMMENTS_PROP] = json.dumps(comments)


def _read_state(scene):
    raw = scene.get(STATE_PROP)
    if not raw:
        return None
    try:
        parsed = json.loads(str(raw))
        return parsed if isinstance(parsed, dict) else None
    except Exception:
        return None


def _write_state(scene, state):
    if state is None:
        if STATE_PROP in scene:
            del scene[STATE_PROP]
    else:
        scene[STATE_PROP] = json.dumps(state)


def _find_owned_studio_collection(scene, scene_uid):
    if not scene_uid:
        return None
    for child in scene.collection.children:
        if _is_owned_by_scene(child, scene_uid):
            return child
    for col in bpy.data.collections:
        if _is_owned_by_scene(col, scene_uid):
            return col
    return None


def _get_or_create_studio_collection(scene):
    scene_uid = _get_scene_uid(scene, create=True)
    col = _find_owned_studio_collection(scene, scene_uid)
    if col is None:
        col = bpy.data.collections.new(STUDIO_COLLECTION)
        _mark_owned(col, scene_uid)
        scene.collection.children.link(col)
    elif col.name not in scene.collection.children:
        scene.collection.children.link(col)
    return col, scene_uid


def _safe_undo_push(message):
    try:
        if not bpy.app.background:
            bpy.ops.ed.undo_push(message=message)
    except Exception:
        pass


def _scene_context(scene=None):
    scene = scene or bpy.context.scene
    active = bpy.context.view_layer.objects.active if scene == bpy.context.scene else None
    selected = [o.name for o in bpy.context.selected_objects] if scene == bpy.context.scene else []
    if not selected and active is not None:
        selected = [active.name]
    comments = _read_comments(scene)
    state = _read_state(scene)
    objects = []
    for obj in scene.objects:
        objects.append({
            "name": obj.name,
            "type": obj.type,
            "location": [round(float(v), 3) for v in obj.location],
            "managed": _is_any_managed(obj),
        })
    return {
        "ok": True,
        "blenderVersion": ".".join(str(v) for v in bpy.app.version),
        "modId": "agent-native-studio",
        "modVersion": "1.0.1",
        "scene": scene.name,
        "renderEngine": scene.render.engine,
        "activeObject": active.name if active else None,
        "selectedObjects": selected,
        "objectCount": len(scene.objects),
        "objects": objects[:64],
        "studioApplied": bool(state and state.get("studioApplied")),
        "commentCount": len(comments),
        "comments": comments,
        "bridgePort": _bridge_info.get("port"),
    }


def add_scene_comment(target_name=None, agent="@claude", text="Review lighting and materials"):
    scene = bpy.context.scene
    col, scene_uid = _get_or_create_studio_collection(scene)
    target = bpy.data.objects.get(target_name) if target_name else bpy.context.view_layer.objects.active
    if target is None or target.name not in scene.objects:
        target = next(
            (obj for obj in scene.objects if obj.type == "MESH" and not _is_any_managed(obj)),
            None,
        )
    loc = list(target.location) if target else [0.0, 0.0, 0.0]
    comments = _read_comments(scene)
    comment_id = f"c{len(comments) + 1}"
    pin_loc = (loc[0], loc[1], loc[2] + 1.6 + 0.35 * len(comments))
    clean_agent = str(agent or "@claude").strip()[:40]
    clean_text = str(text or "").strip()[:240]
    label = f"[{clean_agent}] {clean_text[:48]}"

    empty = bpy.data.objects.new(f"{COMMENT_PREFIX}{comment_id}: {label}", None)
    empty.empty_display_type = "SPHERE"
    empty.empty_display_size = 0.22
    empty.location = pin_loc
    empty.show_name = True
    _mark_owned(empty, scene_uid)
    empty["agent_native_comment_id"] = comment_id
    col.objects.link(empty)

    entry = {
        "id": comment_id,
        "agent": clean_agent,
        "text": clean_text,
        "target": target.name if target else None,
        "markerObject": empty.name,
        "location": [round(float(v), 3) for v in pin_loc],
        "createdAt": _now_ms(),
    }
    comments.append(entry)
    _write_comments(scene, comments)
    _safe_undo_push("Agent Native: Add @agent Comment")
    return {"ok": True, "comment": entry, "context": _scene_context(scene)}


def _clear_hero_backup_props(hero, scene_uid):
    if hero is None or not scene_uid:
        return
    prefix = f"{ORIG_MAT_PREFIX}{scene_uid}_"
    for key in [k for k in hero.keys() if isinstance(k, str) and k.startswith(prefix)]:
        del hero[key]


def _restore_hero_materials(scene, state, scene_uid):
    hero = scene.get(HERO_REF_PROP)
    if hero is not None and not isinstance(hero, bpy.types.Object):
        hero = None
    if hero is None and state and state.get("heroName"):
        candidate = bpy.data.objects.get(state["heroName"])
        if candidate is not None and candidate.name in scene.objects:
            hero = candidate
    if hero is not None and hero.type == "MESH" and state:
        slot_mode = state.get("heroSlotMode")
        if slot_mode == "appended_empty":
            if len(hero.material_slots) == 1 and _is_owned_by_scene(hero.material_slots[0].material, scene_uid):
                hero.data.materials.clear()
            elif len(hero.material_slots) > 1 and _is_owned_by_scene(hero.material_slots[0].material, scene_uid):
                hero.material_slots[0].material = None
        elif slot_mode == "swapped_slots":
            links = state.get("heroSlotLinks") or []
            slot_count = min(len(hero.material_slots), len(links))
            for idx in range(slot_count):
                slot = hero.material_slots[idx]
                # Preserve any user modification made to this slot after Apply.
                if not _is_owned_by_scene(slot.material, scene_uid):
                    continue
                link_mode = links[idx]
                if link_mode in ("DATA", "OBJECT") and slot.link != link_mode:
                    slot.link = link_mode
                none_key = f"{ORIG_MAT_PREFIX}{scene_uid}_{idx}_none"
                ref_key = f"{ORIG_MAT_PREFIX}{scene_uid}_{idx}"
                if hero.get(none_key) is True:
                    slot.material = None
                elif ref_key in hero:
                    saved_mat = hero[ref_key]
                    slot.material = saved_mat if isinstance(saved_mat, bpy.types.Material) else None
        _clear_hero_backup_props(hero, scene_uid)
    if HERO_REF_PROP in scene:
        del scene[HERO_REF_PROP]


def apply_studio_showcase(accent_hex="#2563EB", comment_text="Applied 3-point studio lighting + metallic accent"):
    scene = bpy.context.scene
    existing = _read_state(scene)
    if existing and existing.get("studioApplied"):
        revert_agent_changes(scene=scene)

    col, scene_uid = _get_or_create_studio_collection(scene)

    hero = bpy.context.view_layer.objects.active
    if hero is None or hero.type != "MESH" or hero.name not in scene.objects or _is_any_managed(hero):
        hero = next(
            (o for o in scene.objects if o.type == "MESH" and not _is_any_managed(o)),
            None,
        )

    snapshot = {
        "snapshotVersion": 2,
        "studioApplied": True,
        "sceneUid": scene_uid,
        "appliedAt": _now_ms(),
        "heroName": hero.name if hero else None,
        "heroSlotMode": None,
        "heroSlotLinks": [],
        "worldColor": list(scene.world.color) if scene.world else None,
    }

    floor_mesh = bpy.data.meshes.new("AN_Studio_Floor_Mesh")
    _mark_owned(floor_mesh, scene_uid)
    floor_mesh.from_pydata(
        [(-8.0, -8.0, -1.01), (8.0, -8.0, -1.01), (8.0, 8.0, -1.01), (-8.0, 8.0, -1.01)],
        [],
        [(0, 1, 2, 3)],
    )
    floor_mesh.update()
    floor_obj = bpy.data.objects.new("AN_Studio_Floor", floor_mesh)
    _mark_owned(floor_obj, scene_uid)
    floor_mat = bpy.data.materials.new("AN_Studio_Floor_Mat")
    _mark_owned(floor_mat, scene_uid)
    floor_mat.use_nodes = True
    bsdf = floor_mat.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = (0.09, 0.11, 0.14, 1.0)
        bsdf.inputs["Roughness"].default_value = 0.35
    floor_obj.data.materials.append(floor_mat)
    col.objects.link(floor_obj)

    light_specs = [
        ("AN_Key_Light", (4.5, -4.0, 5.2), (math.radians(52), 0.0, math.radians(42)), 520.0, (1.0, 0.96, 0.90), 3.0),
        ("AN_Fill_Light", (-5.0, -2.5, 3.0), (math.radians(65), 0.0, math.radians(-62)), 240.0, (0.72, 0.85, 1.0), 4.0),
        ("AN_Rim_Light", (0.0, 5.2, 4.0), (math.radians(122), 0.0, 0.0), 360.0, (0.45, 0.72, 1.0), 2.5),
    ]
    for name, loc, rot, energy, color, size in light_specs:
        ldata = bpy.data.lights.new(name=f"{name}_Data", type="AREA")
        _mark_owned(ldata, scene_uid)
        ldata.energy = energy
        ldata.color = color
        ldata.size = size
        lobj = bpy.data.objects.new(name=name, object_data=ldata)
        _mark_owned(lobj, scene_uid)
        lobj.location = loc
        lobj.rotation_euler = rot
        col.objects.link(lobj)

    if hero is not None:
        hx = str(accent_hex or "#2563EB").lstrip("#")
        if len(hx) == 6:
            r, g, b = int(hx[0:2], 16) / 255.0, int(hx[2:4], 16) / 255.0, int(hx[4:6], 16) / 255.0
        else:
            r, g, b = 0.145, 0.388, 0.922
        hero_mat = bpy.data.materials.new("AN_Hero_Accent_Mat")
        _mark_owned(hero_mat, scene_uid)
        hero_mat.use_nodes = True
        hbsdf = hero_mat.node_tree.nodes.get("Principled BSDF")
        if hbsdf:
            hbsdf.inputs["Base Color"].default_value = (r, g, b, 1.0)
            hbsdf.inputs["Metallic"].default_value = 0.65
            hbsdf.inputs["Roughness"].default_value = 0.22

        scene[HERO_REF_PROP] = hero
        _clear_hero_backup_props(hero, scene_uid)
        if len(hero.material_slots) == 0:
            hero.data.materials.append(hero_mat)
            snapshot["heroSlotMode"] = "appended_empty"
            snapshot["heroSlotLinks"] = []
        else:
            links = []
            for idx, slot in enumerate(hero.material_slots):
                links.append(slot.link)
                orig_mat = slot.material
                if orig_mat is None:
                    hero[f"{ORIG_MAT_PREFIX}{scene_uid}_{idx}_none"] = True
                else:
                    hero[f"{ORIG_MAT_PREFIX}{scene_uid}_{idx}"] = orig_mat
                slot.material = hero_mat
            snapshot["heroSlotMode"] = "swapped_slots"
            snapshot["heroSlotLinks"] = links

    if scene.world is not None:
        scene.world.color = (0.03, 0.04, 0.07)

    _write_state(scene, snapshot)
    add_scene_comment(
        target_name=hero.name if hero else None,
        agent="@claude",
        text=comment_text,
    )
    _safe_undo_push("Agent Native: Apply Studio Showcase")
    return {"ok": True, "studioApplied": True, "context": _scene_context(scene)}


def revert_agent_changes(scene=None):
    scene = scene or bpy.context.scene
    state = _read_state(scene)
    comments = _read_comments(scene)
    scene_uid = (state.get("sceneUid") if state else None) or _get_scene_uid(scene, create=False)

    if not state and not comments and not scene_uid:
        return {"ok": True, "reverted": False, "noop": True, "context": _scene_context(scene)}

    # Legacy v1.0.0 snapshots lack per-scene ownership tags and slot-preserving backups.
    if state and int(state.get("snapshotVersion", 1)) < 2:
        for obj in list(scene.objects):
            if obj.get(MANAGED_PROP) is True and obj.get(OWNER_PROP) in (None, OWNER_TAG):
                bpy.data.objects.remove(obj, do_unlink=True)
        _write_state(scene, None)
        if COMMENTS_PROP in scene:
            del scene[COMMENTS_PROP]
        if HERO_REF_PROP in scene:
            del scene[HERO_REF_PROP]
        if SCENE_UID_PROP in scene:
            del scene[SCENE_UID_PROP]
        return {
            "ok": True,
            "reverted": False,
            "noop": False,
            "legacyContained": True,
            "context": _scene_context(scene),
        }

    if state:
        _restore_hero_materials(scene, state, scene_uid)
        if state.get("worldColor") and scene.world is not None:
            wc = state["worldColor"]
            cur = list(scene.world.color)
            if len(wc) >= 3 and len(cur) >= 3 and all(abs(cur[i] - c) < 1e-3 for i, c in enumerate((0.03, 0.04, 0.07))):
                scene.world.color = (wc[0], wc[1], wc[2])

    removed_any = bool(state or comments)
    if scene_uid:
        for obj in list(bpy.data.objects):
            if _is_owned_by_scene(obj, scene_uid):
                bpy.data.objects.remove(obj, do_unlink=True)
                removed_any = True

        for col in list(bpy.data.collections):
            if _is_owned_by_scene(col, scene_uid):
                bpy.data.collections.remove(col)
                removed_any = True

        for mesh in list(bpy.data.meshes):
            if _is_owned_by_scene(mesh, scene_uid) and mesh.users == 0:
                bpy.data.meshes.remove(mesh)
                removed_any = True

        for light in list(bpy.data.lights):
            if _is_owned_by_scene(light, scene_uid) and light.users == 0:
                bpy.data.lights.remove(light)
                removed_any = True

        for mat in list(bpy.data.materials):
            if _is_owned_by_scene(mat, scene_uid) and mat.users == 0:
                bpy.data.materials.remove(mat)
                removed_any = True

    _write_state(scene, None)
    if COMMENTS_PROP in scene:
        del scene[COMMENTS_PROP]
    if HERO_REF_PROP in scene:
        del scene[HERO_REF_PROP]
    if SCENE_UID_PROP in scene:
        del scene[SCENE_UID_PROP]

    if removed_any:
        _safe_undo_push("Agent Native: Revert Changes")
    return {"ok": True, "reverted": removed_any, "noop": not removed_any, "context": _scene_context(scene)}


def render_preview(width=384, height=216):
    scene = bpy.context.scene
    runtime_dir = os.path.dirname(os.environ.get("AGENT_NATIVE_BLENDER_BRIDGE_FILE", "")) or tempfile.gettempdir()
    os.makedirs(runtime_dir, exist_ok=True)
    out_path = os.path.join(runtime_dir, "preview.png")

    prev_engine = scene.render.engine
    prev_x = scene.render.resolution_x
    prev_y = scene.render.resolution_y
    prev_pct = scene.render.resolution_percentage
    prev_fp = scene.render.filepath
    prev_fmt = scene.render.image_settings.file_format
    prev_samples = getattr(scene.cycles, "samples", None) if hasattr(scene, "cycles") else None
    prev_device = getattr(scene.cycles, "device", None) if hasattr(scene, "cycles") else None
    prev_denoise = getattr(scene.cycles, "use_denoising", None) if hasattr(scene, "cycles") else None
    try:
        scene.render.resolution_x = max(160, min(int(width), 960))
        scene.render.resolution_y = max(90, min(int(height), 540))
        scene.render.resolution_percentage = 100
        scene.render.filepath = out_path
        scene.render.image_settings.file_format = "PNG"
        if bpy.app.background:
            scene.render.engine = "CYCLES"
            if hasattr(scene, "cycles"):
                scene.cycles.device = "CPU"
                scene.cycles.samples = 8
                scene.cycles.use_denoising = False
        bpy.ops.render.render(write_still=True)
        with open(out_path, "rb") as f:
            raw = f.read()
        return {
            "ok": True,
            "path": out_path,
            "mimeType": "image/png",
            "bytes": len(raw),
            "dataUrl": "data:image/png;base64," + base64.b64encode(raw).decode("ascii"),
            "context": _scene_context(scene),
        }
    finally:
        scene.render.engine = prev_engine
        scene.render.resolution_x = prev_x
        scene.render.resolution_y = prev_y
        scene.render.resolution_percentage = prev_pct
        scene.render.filepath = prev_fp
        scene.render.image_settings.file_format = prev_fmt
        if hasattr(scene, "cycles"):
            if prev_samples is not None:
                scene.cycles.samples = prev_samples
            if prev_device is not None:
                scene.cycles.device = prev_device
            if prev_denoise is not None:
                scene.cycles.use_denoising = prev_denoise


def _execute_action(payload):
    action = str(payload.get("action") or "")
    if action == "get_context":
        return _scene_context()
    if action == "apply_studio_showcase":
        return apply_studio_showcase(
            accent_hex=payload.get("accentHex", "#2563EB"),
            comment_text=payload.get("commentText", "Applied 3-point studio lighting + metallic accent"),
        )
    if action == "add_comment":
        return add_scene_comment(
            target_name=payload.get("target"),
            agent=payload.get("agent", "@claude"),
            text=payload.get("text", "Check this object"),
        )
    if action == "revert_changes":
        return revert_agent_changes()
    if action == "render_preview":
        return render_preview(
            width=payload.get("width", 384),
            height=payload.get("height", 216),
        )
    if action == "select_object":
        name = payload.get("name")
        obj = bpy.data.objects.get(name) if name else None
        if obj is None or obj.name not in bpy.context.scene.objects:
            return {"ok": False, "error": f"Object not found in active scene: {name}"}
        for other in bpy.context.scene.objects:
            other.select_set(False)
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        return {"ok": True, "context": _scene_context()}
    if action == "unregister_only":
        def _deferred_unregister():
            unregister()
            return None
        bpy.app.timers.register(_deferred_unregister, first_interval=0.15, persistent=True)
        return {
            "ok": True,
            "reverted": False,
            "noop": True,
            "unregistered": True,
            "context": _scene_context(),
        }
    return {"ok": False, "error": f"Unknown action: {action}"}


def _dispatch_on_main_thread(fn):
    done = threading.Event()
    result_box = {}
    _work_queue.put((fn, result_box, done))
    if not done.wait(timeout=45.0):
        return {"ok": False, "error": "Timed out waiting for Blender main thread."}
    if "error" in result_box:
        return {"ok": False, "error": result_box["error"]}
    return result_box.get("value", {"ok": True})


def _drain_queue():
    while True:
        try:
            fn, result_box, done = _work_queue.get_nowait()
        except queue.Empty:
            break
        try:
            result_box["value"] = fn()
        except Exception as exc:
            result_box["error"] = str(exc)
        finally:
            done.set()
    return 0.05 if _server is not None else None


class _BridgeHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        return

    def _authorized(self):
        expected = os.environ.get("AGENT_NATIVE_BLENDER_TOKEN", "")
        if not expected:
            return False
        auth = self.headers.get("Authorization", "")
        if not auth.startswith("Bearer "):
            return False
        provided = auth[len("Bearer "):]
        return hmac.compare_digest(provided, expected)

    def _send_json(self, code, data):
        body = json.dumps(data).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if not self._authorized():
            return self._send_json(401, {"ok": False, "error": "Unauthorized"})
        if self.path in ("/health", "/context"):
            return self._send_json(200, _dispatch_on_main_thread(_scene_context))
        return self._send_json(404, {"ok": False, "error": "Not found"})

    def do_POST(self):
        if not self._authorized():
            return self._send_json(401, {"ok": False, "error": "Unauthorized"})
        if self.path != "/action":
            return self._send_json(404, {"ok": False, "error": "Not found"})
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length > 256 * 1024:
            return self._send_json(413, {"ok": False, "error": "Payload too large"})
        raw = self.rfile.read(length) if length > 0 else b"{}"
        try:
            payload = json.loads(raw.decode("utf-8"))
        except Exception:
            return self._send_json(400, {"ok": False, "error": "Invalid JSON"})
        result = _dispatch_on_main_thread(lambda: _execute_action(payload))
        return self._send_json(200 if result.get("ok") else 400, result)


class _ThreadedHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def server_bind(self):
        # Avoid socket.getfqdn() reverse-DNS stalls (20s+ on macOS) during loopback startup.
        socketserver.TCPServer.server_bind(self)
        host, port = self.server_address[:2]
        self.server_name = host or "127.0.0.1"
        self.server_port = port


def _write_bridge_file(port):
    path = os.environ.get("AGENT_NATIVE_BLENDER_BRIDGE_FILE")
    token = os.environ.get("AGENT_NATIVE_BLENDER_TOKEN")
    if not path or not token:
        return
    os.makedirs(os.path.dirname(path), exist_ok=True)
    payload = {
        "pid": os.getpid(),
        "port": port,
        "token": token,
        "blenderVersion": ".".join(str(v) for v in bpy.app.version),
        "modId": "agent-native-studio",
        "modVersion": "1.0.1",
        "startedAt": _now_ms(),
    }
    tmp = f"{path}.{os.getpid()}.tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        json.dump(payload, handle)
    os.replace(tmp, path)


def _remove_bridge_file():
    path = os.environ.get("AGENT_NATIVE_BLENDER_BRIDGE_FILE")
    if path and os.path.exists(path):
        try:
            os.remove(path)
        except OSError:
            pass


def _start_bridge():
    global _server, _server_thread, _bridge_info
    if _server is not None:
        return
    if not os.environ.get("AGENT_NATIVE_BLENDER_TOKEN"):
        return
    _server = _ThreadedHTTPServer(("127.0.0.1", 0), _BridgeHandler)
    port = _server.server_address[1]
    _bridge_info = {"port": port}
    _write_bridge_file(port)
    _server_thread = threading.Thread(target=_server.serve_forever, daemon=True)
    _server_thread.start()
    if not bpy.app.timers.is_registered(_drain_queue):
        bpy.app.timers.register(_drain_queue, first_interval=0.05, persistent=True)


def _stop_bridge():
    global _server, _server_thread, _bridge_info
    srv = _server
    _server = None
    _server_thread = None
    _bridge_info = {}
    if srv is not None:
        def _close_server():
            try:
                srv.shutdown()
                srv.server_close()
            except Exception:
                pass
        threading.Thread(target=_close_server, daemon=True).start()
    _remove_bridge_file()


class AGENT_NATIVE_OT_apply_studio(bpy.types.Operator):
    bl_idname = "agent_native.apply_studio_showcase"
    bl_label = "Apply Studio Showcase"
    bl_description = "Stage 3-point studio lighting, floor backdrop, metallic accent, and @claude comment"
    bl_options = {"REGISTER", "UNDO"}

    def execute(self, context):
        apply_studio_showcase()
        self.report({"INFO"}, "Agent Native: Studio Showcase applied (reversible).")
        return {"FINISHED"}


class AGENT_NATIVE_OT_add_comment(bpy.types.Operator):
    bl_idname = "agent_native.add_comment"
    bl_label = "Pin @agent Comment"
    bl_description = "Add a visible 3D @agent comment marker on the selected object"
    bl_options = {"REGISTER", "UNDO"}

    def execute(self, context):
        props = context.scene.agent_native_props
        add_scene_comment(agent=props.comment_agent, text=props.comment_text)
        self.report({"INFO"}, f"Pinned {props.comment_agent} comment in 3D Viewport.")
        return {"FINISHED"}


class AGENT_NATIVE_OT_revert(bpy.types.Operator):
    bl_idname = "agent_native.revert_changes"
    bl_label = "Revert Agent Changes"
    bl_description = "Safely revert Agent Native studio lighting, material overrides, and 3D comments"
    bl_options = {"REGISTER", "UNDO"}

    def execute(self, context):
        res = revert_agent_changes()
        if res.get("noop"):
            self.report({"INFO"}, "No Agent Native changes to revert.")
        else:
            self.report({"INFO"}, "Agent Native changes reverted.")
        return {"FINISHED"}


class AgentNativeSceneProps(bpy.types.PropertyGroup):
    comment_agent: bpy.props.StringProperty(name="Agent", default="@claude")
    comment_text: bpy.props.StringProperty(
        name="Comment",
        default="Adjust key light warmth and bevel edges",
    )


class VIEW3D_PT_agent_native(bpy.types.Panel):
    bl_label = "Agent Native"
    bl_idname = "VIEW3D_PT_agent_native"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "Agent Native"

    def draw(self, context):
        layout = self.layout
        scene = context.scene
        props = scene.agent_native_props
        active = context.view_layer.objects.active
        state = _read_state(scene)
        comments = _read_comments(scene)

        box = layout.box()
        port = _bridge_info.get("port")
        box.label(text=f"Bridge: 127.0.0.1:{port}" if port else "Bridge: Local Panel Active", icon="LINKED")
        box.label(text=f"Selected: {active.name}" if active else "Selected: None", icon="OBJECT_DATA")

        col = layout.column(align=True)
        col.operator("agent_native.apply_studio_showcase", icon="LIGHT_AREA")
        col.operator("agent_native.revert_changes", icon="LOOP_BACK")

        cbox = layout.box()
        cbox.label(text=f"3D @agent Comments ({len(comments)})", icon="GREASEPENCIL")
        cbox.prop(props, "comment_agent")
        cbox.prop(props, "comment_text")
        cbox.operator("agent_native.add_comment", icon="ADD")
        for item in comments[-4:]:
            cbox.label(text=f"{item.get('agent', '@agent')}: {item.get('text', '')[:36]}")
        if state and state.get("studioApplied"):
            layout.label(text="Studio mod active (reversible)", icon="CHECKMARK")


_CLASSES = (
    AgentNativeSceneProps,
    AGENT_NATIVE_OT_apply_studio,
    AGENT_NATIVE_OT_add_comment,
    AGENT_NATIVE_OT_revert,
    VIEW3D_PT_agent_native,
)


def register():
    global _registered
    if _registered:
        return
    for cls in _CLASSES:
        bpy.utils.register_class(cls)
    bpy.types.Scene.agent_native_props = bpy.props.PointerProperty(type=AgentNativeSceneProps)
    _registered = True
    _start_bridge()


def unregister():
    global _registered
    _stop_bridge()
    if not _registered:
        return
    if hasattr(bpy.types.Scene, "agent_native_props"):
        del bpy.types.Scene.agent_native_props
    for cls in reversed(_CLASSES):
        try:
            bpy.utils.unregister_class(cls)
        except Exception:
            pass
    _registered = False


if __name__ == "__main__" or __name__ == "agent_native_bridge":
    register()
`;

const BLENDER_ADDON_SHA256 = NodeCrypto.createHash("sha256")
  .update(BLENDER_ADDON_PYTHON)
  .digest("hex");

export function activeModScriptsRoot(blenderRoot: string) {
  return NodePath.join(blenderRoot, "mods", "active", "scripts");
}

export function activeModScriptPath(blenderRoot: string) {
  return NodePath.join(activeModScriptsRoot(blenderRoot), "startup", BLENDER_BRIDGE_SCRIPT_NAME);
}

export async function syncBlenderModFiles(blenderRoot: string, enabled: boolean) {
  const scriptsRoot = activeModScriptsRoot(blenderRoot);
  if (!enabled) {
    await NodeFSP.rm(NodePath.join(blenderRoot, "mods"), { recursive: true, force: true }).catch(
      () => {},
    );
    return { installed: false, path: null as string | null };
  }
  const startupDir = NodePath.join(scriptsRoot, "startup");
  const target = NodePath.join(startupDir, BLENDER_BRIDGE_SCRIPT_NAME);
  const existing = await NodeFSP.readFile(target, "utf8").catch(() => null);
  if (existing !== null) {
    const digest = NodeCrypto.createHash("sha256").update(existing).digest("hex");
    if (digest === BLENDER_ADDON_SHA256) return { installed: true, path: target };
  }
  await NodeFSP.mkdir(startupDir, { recursive: true, mode: 0o700 });
  const temp = NodePath.join(startupDir, `.${NodeCrypto.randomUUID()}.tmp`);
  try {
    await NodeFSP.writeFile(temp, BLENDER_ADDON_PYTHON, { flag: "wx", mode: 0o600 });
    await NodeFSP.rename(temp, target);
  } catch (error) {
    await NodeFSP.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
  return { installed: true, path: target };
}

export async function hasActiveBlenderMod(blenderRoot: string) {
  const info = await NodeFSP.lstat(activeModScriptPath(blenderRoot)).catch(() => undefined);
  return Boolean(info?.isFile());
}
