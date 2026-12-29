from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
from typing import Any, Dict, List, Optional

DRIVE_FOLDER_NAME = os.environ.get("FM2000D_DRIVE_FOLDER", "FM2000D_Embroidery")


def _gdrive_bin() -> Optional[str]:
    return shutil.which("gdrive")


def _run_gdrive(args: List[str], timeout: int = 25) -> Dict[str, Any]:
    exe = _gdrive_bin()
    if not exe:
        raise RuntimeError("gdrive CLI が利用できない環境です")
    proc = subprocess.run(
        [exe, "--json", *args],
        capture_output=True,
        text=True,
        timeout=timeout,
    )
    if proc.returncode != 0:
        msg = (proc.stderr or proc.stdout or "").strip()
        raise RuntimeError(f"Google Drive 操作に失敗しました: {msg}")
    out = proc.stdout.strip()
    if not out:
        return {}
    try:
        return json.loads(out)
    except json.JSONDecodeError:
        return {"raw": out}


def is_drive_available() -> bool:
    exe = _gdrive_bin()
    if not exe:
        return False
    try:
        proc = subprocess.run(
            [exe, "auth", "status"],
            capture_output=True,
            text=True,
            timeout=8,
        )
        return proc.returncode == 0 and "logged in" in (proc.stdout + proc.stderr).lower()
    except Exception:
        return False


def _ensure_folder_id(create_if_missing: bool = False) -> Optional[str]:
    res = _run_gdrive(["readonly", "search", "--name-exact", DRIVE_FOLDER_NAME, "--type", "folder"])
    items = res if isinstance(res, list) else res.get("files", res.get("items", []))
    if isinstance(items, list):
        for it in items:
            if isinstance(it, dict) and it.get("id"):
                return str(it["id"])
    if not create_if_missing:
        return None
    created = _run_gdrive(["mutate", "mkdir", DRIVE_FOLDER_NAME])
    if isinstance(created, dict) and created.get("id"):
        return str(created["id"])
    return None


def list_drive_files() -> Dict[str, Any]:
    if not is_drive_available():
        return {
            "available": False,
            "folder_name": DRIVE_FOLDER_NAME,
            "files": [],
            "message": "サーバー側の Google Drive 連携が未接続です（ローカルダウンロードまたはブラウザ版 Google Drive 保存を利用できます）",
        }
    try:
        folder_id = _ensure_folder_id(create_if_missing=False)
        if not folder_id:
            return {
                "available": True,
                "folder_name": DRIVE_FOLDER_NAME,
                "files": [],
                "message": f"保存時に Google Drive フォルダ「{DRIVE_FOLDER_NAME}」を自動作成します。",
            }
        res = _run_gdrive(["readonly", "ls", folder_id, "--max", "50"])
        raw_items = res if isinstance(res, list) else res.get("files", res.get("items", []))
        files = []
        if isinstance(raw_items, list):
            for it in raw_items:
                if not isinstance(it, dict) or not it.get("id"):
                    continue
                files.append(
                    {
                        "id": str(it["id"]),
                        "name": str(it.get("name", "untitled")),
                        "modified_time": str(it.get("modifiedTime", it.get("modified_time", ""))),
                        "size_bytes": int(it["size"]) if str(it.get("size", "")).isdigit() else None,
                        "web_view_link": it.get("webViewLink") or f"https://drive.google.com/file/d/{it['id']}/view",
                    }
                )
        return {
            "available": True,
            "folder_name": DRIVE_FOLDER_NAME,
            "folder_id": folder_id,
            "files": files,
        }
    except Exception as exc:
        raw_msg = str(exc)
        if "rateLimitExceeded" in raw_msg or "Quota exceeded" in raw_msg:
            friendly = "Google Drive API が一時的にレート制限中です。少し時間を置いて「更新」または「保存」をお試しください。"
        else:
            friendly = "Google Drive 一覧の取得に失敗しました。通信状態を確認して再度お試しください。"
        return {
            "available": True,
            "folder_name": DRIVE_FOLDER_NAME,
            "files": [],
            "message": friendly,
        }


def save_pes_and_project_to_drive(
    design_name: str,
    pes_bytes: bytes,
    project_meta: Dict[str, Any],
) -> Dict[str, Any]:
    if not is_drive_available():
        raise RuntimeError("Google Drive 連携が利用できません")

    folder_id = _ensure_folder_id(create_if_missing=True)
    if not folder_id:
        raise RuntimeError(f"Google Drive フォルダ「{DRIVE_FOLDER_NAME}」を作成できませんでした")

    safe_name = "".join(ch for ch in design_name.strip() if ch not in '\\/:*?"<>|') or "FM2000D_Design"
    tmpdir = tempfile.mkdtemp(prefix="fm2000d_drive_")
    try:
        pes_path = os.path.join(tmpdir, f"{safe_name}.pes")
        with open(pes_path, "wb") as f:
            f.write(pes_bytes)

        meta_path = os.path.join(tmpdir, f"{safe_name}.fm2000d.json")
        with open(meta_path, "w", encoding="utf-8") as f:
            json.dump(project_meta, f, ensure_ascii=False, indent=2)

        pes_up = _run_gdrive(["mutate", "upload", pes_path, "--parent", folder_id])
        meta_up = _run_gdrive(["mutate", "upload", meta_path, "--parent", folder_id])

        def _fmt(obj: Dict[str, Any], fallback_name: str) -> Dict[str, Any]:
            fid = str(obj.get("id", ""))
            return {
                "id": fid,
                "name": str(obj.get("name", fallback_name)),
                "modified_time": str(obj.get("modifiedTime", "")),
                "web_view_link": obj.get("webViewLink") or (f"https://drive.google.com/file/d/{fid}/view" if fid else ""),
            }

        return {
            "status": "saved",
            "folder_name": DRIVE_FOLDER_NAME,
            "folder_id": folder_id,
            "pes_file": _fmt(pes_up, f"{safe_name}.pes"),
            "project_file": _fmt(meta_up, f"{safe_name}.fm2000d.json"),
        }
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)
