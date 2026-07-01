from __future__ import annotations

import re
import shutil
import xml.etree.ElementTree as ET
from pathlib import Path

from viewer.api.schemas import (
    MobileArticulationJoint,
    MobileArticulationJointLimit,
    MobileArticulationResponse,
    MobileAssetManifestResponse,
    MobileSceneConfigResponse,
    MobileSceneListResponse,
    MobileSceneSummaryResponse,
)
from viewer.api.store_components import ViewerStoreComponent

SAFE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]*$")
MOBILE_ASSET_DIR = Path("assets") / "viewer" / "mobile"


class ViewerMobileStore(ViewerStoreComponent):
    def list_mobile_scenes(self) -> MobileSceneListResponse:
        scenes_root = self.repo.layout.mobile_scenes_root
        if not scenes_root.exists():
            return MobileSceneListResponse()

        summaries: list[MobileSceneSummaryResponse] = []
        for scene_path in sorted(scenes_root.glob("*.json")):
            scene = self.load_mobile_scene(scene_path.stem)
            summaries.append(
                MobileSceneSummaryResponse(
                    scene_id=scene.scene_id,
                    title=scene.title,
                    description=scene.description,
                    asset_count=len(scene.assets),
                )
            )
        return MobileSceneListResponse(scenes=summaries)

    def load_mobile_scene(self, scene_id: str) -> MobileSceneConfigResponse:
        scene_id = _validate_safe_id(scene_id, label="scene_id")
        path = self.repo.layout.mobile_scene_path(scene_id)
        payload = self.repo.read_json(path)
        if not isinstance(payload, dict):
            raise FileNotFoundError(f"Mobile scene not found: {scene_id}")
        scene = MobileSceneConfigResponse.model_validate(payload)
        if scene.scene_id != scene_id:
            raise ValueError(
                f"Mobile scene id mismatch: expected {scene_id!r}, found {scene.scene_id!r}."
            )
        return scene

    def mobile_asset_manifest(self, record_id: str) -> MobileAssetManifestResponse:
        result = self.materialization.materialize_record_assets(
            record_id,
            ignore_geom_qc=False,
            validate=False,
            target="visual",
        )
        urdf_path = self.repo.layout.record_materialization_urdf_path(record_id)
        if not urdf_path.exists():
            raise FileNotFoundError(f"Materialized URDF not found for record: {record_id}")

        mobile_dir = self.repo.layout.record_materialization_asset_viewer_dir(record_id) / "mobile"
        mobile_dir.mkdir(parents=True, exist_ok=True)

        articulation = _derive_articulation(record_id=record_id, urdf_path=urdf_path)
        self.repo.write_json(mobile_dir / "articulation.json", articulation.model_dump())

        asset_glb_path = _ensure_mobile_glb_copy(
            glb_dir=self.repo.layout.record_materialization_asset_glb_dir(record_id),
            mobile_dir=mobile_dir,
        )
        asset_usdz_path = mobile_dir / "asset.usdz"
        thumbnail_path = mobile_dir / "thumbnail.png"

        manifest = MobileAssetManifestResponse(
            record_id=record_id,
            manifest_url=_record_file_url(record_id, MOBILE_ASSET_DIR / "manifest.json"),
            model_urdf_url=_record_file_url(record_id, Path("model.urdf")),
            articulation_url=_record_file_url(record_id, MOBILE_ASSET_DIR / "articulation.json"),
            asset_glb_url=(
                _record_file_url(record_id, MOBILE_ASSET_DIR / "asset.glb")
                if asset_glb_path is not None
                else None
            ),
            asset_usdz_url=(
                _record_file_url(record_id, MOBILE_ASSET_DIR / "asset.usdz")
                if asset_usdz_path.exists()
                else None
            ),
            thumbnail_url=(
                _record_file_url(record_id, MOBILE_ASSET_DIR / "thumbnail.png")
                if thumbnail_path.exists()
                else None
            ),
            link_glb_urls=_linked_glb_urls(
                record_id, self.repo.layout.record_materialization_asset_glb_dir(record_id)
            ),
            materialization_status=result.materialization_status,
            quick_look_available=asset_usdz_path.exists(),
        )
        self.repo.write_json(mobile_dir / "manifest.json", manifest.model_dump())
        return manifest


def _validate_safe_id(value: str, *, label: str) -> str:
    safe_id = str(value or "").strip()
    if not safe_id:
        raise ValueError(f"{label} is required.")
    if not SAFE_ID_RE.fullmatch(safe_id):
        raise ValueError(
            f"{label} must contain only letters, digits, underscores, periods, or hyphens."
        )
    return safe_id


def _record_file_url(record_id: str, relative_path: Path) -> str:
    path = "/".join(relative_path.parts)
    return f"/api/records/{record_id}/files/{path}"


def _derive_articulation(*, record_id: str, urdf_path: Path) -> MobileArticulationResponse:
    root = ET.fromstring(urdf_path.read_text(encoding="utf-8"))
    links = [
        str(link.attrib["name"])
        for link in root.findall("link")
        if isinstance(link.attrib.get("name"), str)
    ]
    joints: list[MobileArticulationJoint] = []
    neutral_pose: dict[str, float] = {}

    for joint in root.findall("joint"):
        joint_name = str(joint.attrib.get("name") or "")
        joint_type = str(joint.attrib.get("type") or "fixed")
        if not joint_name:
            continue
        origin = joint.find("origin")
        axis = joint.find("axis")
        limit = joint.find("limit")
        joint_limit = _joint_limit(limit)
        if joint_type != "fixed":
            neutral_pose[joint_name] = 0.0
        joints.append(
            MobileArticulationJoint(
                name=joint_name,
                type=joint_type,
                parent=_link_ref(joint.find("parent")),
                child=_link_ref(joint.find("child")),
                origin_xyz=_float_triplet(origin.attrib.get("xyz") if origin is not None else None),
                origin_rpy=_float_triplet(origin.attrib.get("rpy") if origin is not None else None),
                axis=_float_triplet(
                    axis.attrib.get("xyz") if axis is not None else None, default=(0.0, 0.0, 1.0)
                ),
                limit=joint_limit,
                neutral=0.0,
            )
        )

    return MobileArticulationResponse(
        record_id=record_id,
        robot_name=root.attrib.get("name"),
        links=links,
        joints=joints,
        neutral_pose=neutral_pose,
    )


def _link_ref(element: ET.Element[str] | None) -> str | None:
    if element is None:
        return None
    value = element.attrib.get("link")
    return str(value) if value is not None else None


def _joint_limit(element: ET.Element[str] | None) -> MobileArticulationJointLimit | None:
    if element is None:
        return None
    lower = _optional_float(element.attrib.get("lower"))
    upper = _optional_float(element.attrib.get("upper"))
    if lower is None and upper is None:
        return None
    return MobileArticulationJointLimit(lower=lower, upper=upper)


def _optional_float(value: str | None) -> float | None:
    if value is None or str(value).strip() == "":
        return None
    return float(value)


def _float_triplet(
    value: str | None,
    *,
    default: tuple[float, float, float] = (0.0, 0.0, 0.0),
) -> list[float]:
    if value is None:
        return list(default)
    parts = str(value).split()
    if len(parts) != 3:
        return list(default)
    try:
        return [float(part) for part in parts]
    except ValueError:
        return list(default)


def _ensure_mobile_glb_copy(*, glb_dir: Path, mobile_dir: Path) -> Path | None:
    target = mobile_dir / "asset.glb"
    if target.exists():
        return target
    if not glb_dir.exists():
        return None
    glb_paths = sorted(path for path in glb_dir.rglob("*.glb") if path.is_file())
    if len(glb_paths) != 1:
        return None
    shutil.copy2(glb_paths[0], target)
    return target


def _linked_glb_urls(record_id: str, glb_dir: Path) -> dict[str, str]:
    if not glb_dir.exists():
        return {}
    urls: dict[str, str] = {}
    for glb_path in sorted(path for path in glb_dir.rglob("*.glb") if path.is_file()):
        relative = glb_path.relative_to(glb_dir)
        key = relative.as_posix()
        urls[key] = _record_file_url(record_id, Path("assets") / "glb" / relative)
    return urls
