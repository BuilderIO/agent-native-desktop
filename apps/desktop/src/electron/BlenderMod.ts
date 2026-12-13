// @effect-diagnostics nodeBuiltinImport:off -- The native Blender mod writes isolated startup scripts under the desktop launcher profile.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

export const BLENDER_MOD = {
  id: "agent-native-studio",
  name: "Agent Native Bridge & Scene Comments",
  version: "1.0.0",
  summary:
    "Adds a native Agent Native panel inside Blender with live selection sharing, @agent 3D scene comments, one-click studio lighting staging, and safe Undo/Revert.",
} as const;

const BLENDER_BRIDGE_SCRIPT_NAME = "agent_native_bridge.py";

const BLENDER_ADDON_PYTHON = `bl_info = {
    "name": "Agent Native Bridge & Scene Comments",
    "author": "Agent Native",
    "version": (1, 0, 0),
    "blender": (4, 2, 0),
    "location": "View3D > Sidebar > Agent Native",
    "description": "Native Agent Native viewport panel, @agent 3D comments, reversible studio staging, and authenticated local bridge.",
    "category": "3D View",
}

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
import bpy

STUDIO_COLLECTION = "AgentNative_Studio"
COMMENT_PREFIX = "AN_Comment_"
STATE_PROP = "agent_native_mod_state"
COMMENTS_PROP = "agent_native_comments"

_server = None
_server_thread = None
_work_queue = queue.Queue()
_bridge_info = {}
_registered = False


def _now_ms():
    return int(time.time() * 1000)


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


def _get_or_create_studio_collection(scene):
    col = bpy.data.collections.get(STUDIO_COLLECTION)
    if col is None:
        col = bpy.data.collections.new(STUDIO_COLLECTION)
        scene.collection.children.link(col)
    return col


def _safe_undo_push(message):
    try:
        if not bpy.app.background:
            bpy.ops.ed.undo_push(message=message)
    except Exception:
        pass


def _scene_context():
    scene = bpy.context.scene
    active = bpy.context.view_layer.objects.active
    selected = [o.name for o in bpy.context.selected_objects]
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
            "managed": obj.get("agent_native_managed", False) is True,
        })
    return {
        "ok": True,
        "blenderVersion": ".".join(str(v) for v in bpy.app.version),
        "modId": "agent-native-studio",
        "modVersion": "1.0.0",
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
    col = _get_or_create_studio_collection(scene)
    target = bpy.data.objects.get(target_name) if target_name else bpy.context.view_layer.objects.active
    if target is None:
        for obj in scene.objects:
            if obj.type == "MESH" and not obj.get("agent_native_managed", False):
                target = obj
                break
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
    empty["agent_native_managed"] = True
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
    return {"ok": True, "comment": entry, "context": _scene_context()}


def apply_studio_showcase(accent_hex="#2563EB", comment_text="Applied 3-point studio lighting + metallic accent"):
    scene = bpy.context.scene
    existing = _read_state(scene)
    if existing and existing.get("studioApplied"):
        revert_agent_changes()

    hero = bpy.context.view_layer.objects.active
    if hero is None or hero.type != "MESH" or hero.get("agent_native_managed", False):
        hero = next(
            (o for o in scene.objects if o.type == "MESH" and not o.get("agent_native_managed", False)),
            None,
        )

    snapshot = {
        "studioApplied": True,
        "appliedAt": _now_ms(),
        "heroName": hero.name if hero else None,
        "heroOriginalMaterials": [m.name if m else None for m in hero.data.materials] if hero else [],
        "heroHadMaterials": len(hero.data.materials) if hero else 0,
        "worldColor": list(scene.world.color) if scene.world else None,
    }

    col = _get_or_create_studio_collection(scene)

    # Studio backdrop floor plane
    floor_mesh = bpy.data.meshes.new("AN_Studio_Floor_Mesh")
    floor_mesh.from_pydata(
        [(-8.0, -8.0, -1.01), (8.0, -8.0, -1.01), (8.0, 8.0, -1.01), (-8.0, 8.0, -1.01)],
        [],
        [(0, 1, 2, 3)],
    )
    floor_mesh.update()
    floor_obj = bpy.data.objects.new("AN_Studio_Floor", floor_mesh)
    floor_obj["agent_native_managed"] = True
    floor_mat = bpy.data.materials.new("AN_Studio_Floor_Mat")
    floor_mat.use_nodes = True
    bsdf = floor_mat.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = (0.09, 0.11, 0.14, 1.0)
        bsdf.inputs["Roughness"].default_value = 0.35
    floor_obj.data.materials.append(floor_mat)
    col.objects.link(floor_obj)

    # 3-point studio area lights
    light_specs = [
        ("AN_Key_Light", (4.5, -4.0, 5.2), (math.radians(52), 0.0, math.radians(42)), 520.0, (1.0, 0.96, 0.90), 3.0),
        ("AN_Fill_Light", (-5.0, -2.5, 3.0), (math.radians(65), 0.0, math.radians(-62)), 240.0, (0.72, 0.85, 1.0), 4.0),
        ("AN_Rim_Light", (0.0, 5.2, 4.0), (math.radians(122), 0.0, 0.0), 360.0, (0.45, 0.72, 1.0), 2.5),
    ]
    for name, loc, rot, energy, color, size in light_specs:
        ldata = bpy.data.lights.new(name=f"{name}_Data", type="AREA")
        ldata.energy = energy
        ldata.color = color
        ldata.size = size
        lobj = bpy.data.objects.new(name=name, object_data=ldata)
        lobj.location = loc
        lobj.rotation_euler = rot
        lobj["agent_native_managed"] = True
        col.objects.link(lobj)

    # Hero accent material
    if hero is not None:
        hx = str(accent_hex or "#2563EB").lstrip("#")
        if len(hx) == 6:
            r, g, b = int(hx[0:2], 16) / 255.0, int(hx[2:4], 16) / 255.0, int(hx[4:6], 16) / 255.0
        else:
            r, g, b = 0.145, 0.388, 0.922
        hero_mat = bpy.data.materials.new("AN_Hero_Accent_Mat")
        hero_mat.use_nodes = True
        hbsdf = hero_mat.node_tree.nodes.get("Principled BSDF")
        if hbsdf:
            hbsdf.inputs["Base Color"].default_value = (r, g, b, 1.0)
            hbsdf.inputs["Metallic"].default_value = 0.65
            hbsdf.inputs["Roughness"].default_value = 0.22
        hero.data.materials.clear()
        hero.data.materials.append(hero_mat)

    if scene.world is not None:
        scene.world.color = (0.03, 0.04, 0.07)

    _write_state(scene, snapshot)
    add_scene_comment(
        target_name=hero.name if hero else None,
        agent="@claude",
        text=comment_text,
    )
    _safe_undo_push("Agent Native: Apply Studio Showcase")
    return {"ok": True, "studioApplied": True, "context": _scene_context()}


def revert_agent_changes():
    scene = bpy.context.scene
    state = _read_state(scene)

    if state and state.get("heroName"):
        hero = bpy.data.objects.get(state["heroName"])
        if hero is not None and hero.type == "MESH":
            hero.data.materials.clear()
            for mat_name in state.get("heroOriginalMaterials", []):
                mat = bpy.data.materials.get(mat_name) if mat_name else None
                hero.data.materials.append(mat)

    if state and state.get("worldColor") and scene.world is not None:
        wc = state["worldColor"]
        if len(wc) >= 3:
            scene.world.color = (wc[0], wc[1], wc[2])

    # Remove all Agent-Native managed objects and studio collection
    for obj in list(bpy.data.objects):
        if obj.get("agent_native_managed", False) is True or obj.name.startswith(COMMENT_PREFIX):
            bpy.data.objects.remove(obj, do_unlink=True)

    col = bpy.data.collections.get(STUDIO_COLLECTION)
    if col is not None:
        bpy.data.collections.remove(col)

    for mat_name in ("AN_Studio_Floor_Mat", "AN_Hero_Accent_Mat"):
        for mat in list(bpy.data.materials):
            if mat.name == mat_name or mat.name.startswith(mat_name + "."):
                bpy.data.materials.remove(mat)

    for mesh in list(bpy.data.meshes):
        if mesh.name == "AN_Studio_Floor_Mesh" or mesh.name.startswith("AN_Studio_Floor_Mesh."):
            bpy.data.meshes.remove(mesh)

    for light in list(bpy.data.lights):
        if light.name.startswith("AN_") and light.name.endswith("_Data"):
            bpy.data.lights.remove(light)

    _write_state(scene, None)
    if COMMENTS_PROP in scene:
        del scene[COMMENTS_PROP]

    _safe_undo_push("Agent Native: Revert Changes")
    return {"ok": True, "reverted": True, "context": _scene_context()}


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
    try:
        scene.render.resolution_x = max(160, min(int(width), 960))
        scene.render.resolution_y = max(90, min(int(height), 540))
        scene.render.resolution_percentage = 100
        scene.render.filepath = out_path
        scene.render.image_settings.file_format = "PNG"
        # Use fast Workbench/Cycles CPU fallback when running headless so preview always succeeds.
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
            "context": _scene_context(),
        }
    finally:
        scene.render.engine = prev_engine
        scene.render.resolution_x = prev_x
        scene.render.resolution_y = prev_y
        scene.render.resolution_percentage = prev_pct
        scene.render.filepath = prev_fp
        scene.render.image_settings.file_format = prev_fmt
        if prev_samples is not None and hasattr(scene, "cycles"):
            scene.cycles.samples = prev_samples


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
        if obj is None:
            return {"ok": False, "error": f"Object not found: {name}"}
        for other in bpy.context.scene.objects:
            other.select_set(False)
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        return {"ok": True, "context": _scene_context()}
    if action == "revert_and_unregister":
        res = revert_agent_changes()
        threading.Timer(0.15, unregister).start()
        return {**res, "unregistered": True}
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
        "modVersion": "1.0.0",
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
        try:
            srv.shutdown()
            srv.server_close()
        except Exception:
            pass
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
        revert_agent_changes()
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
    bpy.app.timers.register(lambda: (_start_bridge(), None)[1], first_interval=0.1, persistent=False)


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

export function activeModScriptsRoot(blenderRoot: string) {
  return NodePath.join(blenderRoot, "mods", "active", "scripts");
}

export function activeModScriptPath(blenderRoot: string) {
  return NodePath.join(activeModScriptsRoot(blenderRoot), "startup", BLENDER_BRIDGE_SCRIPT_NAME);
}

export async function syncBlenderModFiles(blenderRoot: string, enabled: boolean) {
  const scriptsRoot = activeModScriptsRoot(blenderRoot);
  if (!enabled) {
    await NodeFSP.rm(scriptsRoot, { recursive: true, force: true });
    return { installed: false, path: null as string | null };
  }
  const startupDir = NodePath.join(scriptsRoot, "startup");
  await NodeFSP.mkdir(startupDir, { recursive: true, mode: 0o700 });
  const target = NodePath.join(startupDir, BLENDER_BRIDGE_SCRIPT_NAME);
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
