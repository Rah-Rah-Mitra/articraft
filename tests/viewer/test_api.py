from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

from fastapi.testclient import TestClient

from storage.library_manifest import rebuild_manifest
from storage.repo import StorageRepo
from storage.revisions import INITIAL_REVISION_ID, revision_artifacts_payload
from viewer.api.app import create_app


def _write_record(
    repo: StorageRepo,
    record_id: str,
    *,
    title: str,
    category_slug: str | None = None,
    rating: int | None = None,
) -> None:
    revision_dir = repo.layout.record_revision_dir(record_id, INITIAL_REVISION_ID)
    revision_dir.mkdir(parents=True, exist_ok=True)
    (revision_dir / "prompt.txt").write_text(f"make {title}", encoding="utf-8")
    (revision_dir / "model.py").write_text("object_model = None\n", encoding="utf-8")
    repo.write_json(
        revision_dir / "provenance.json",
        {
            "schema_version": 2,
            "record_id": record_id,
            "generation": {
                "provider": "openai",
                "model_id": "gpt-test",
                "thinking_level": "high",
            },
            "run_summary": {"turn_count": 1, "final_status": "success"},
        },
    )
    repo.write_json(
        repo.layout.record_metadata_path(record_id),
        {
            "schema_version": 3,
            "record_id": record_id,
            "created_at": "2026-01-01T00:00:00Z",
            "updated_at": "2026-01-02T00:00:00Z",
            "rating": rating,
            "kind": "generated_model",
            "prompt_kind": "single_prompt",
            "category_slug": category_slug,
            "source": {"run_id": None, "prompt_index": None},
            "sdk_package": "sdk",
            "provider": "openai",
            "model_id": "gpt-test",
            "display": {"title": title, "prompt_preview": f"make {title}"},
            "artifacts": revision_artifacts_payload(
                revision_id=INITIAL_REVISION_ID,
                has_cost_file=False,
            ),
            "hashes": {},
            "active_revision_id": INITIAL_REVISION_ID,
        },
    )


def _client(tmp_path: Path) -> tuple[TestClient, StorageRepo]:
    repo = StorageRepo(tmp_path)
    repo.ensure_layout()
    return TestClient(create_app(repo_root=tmp_path)), repo


def test_bootstrap_and_browse_records_from_manifest(tmp_path: Path) -> None:
    client, repo = _client(tmp_path)
    _write_record(repo, "rec_lamp", title="Desk Lamp", category_slug="desk_lamp", rating=5)
    rebuild_manifest(repo)

    bootstrap = client.get("/api/bootstrap")
    assert bootstrap.status_code == 200
    assert bootstrap.json()["library_records"][0]["record_id"] == "rec_lamp"

    browse = client.get("/api/records/browse", params={"q": "lamp"})
    assert browse.status_code == 200
    payload = browse.json()
    assert payload["total"] == 1
    assert payload["records"][0]["title"] == "Desk Lamp"
    assert payload["facets"]["categories"] == ["desk_lamp"]


def test_record_summary_search_and_stats(tmp_path: Path) -> None:
    client, repo = _client(tmp_path)
    _write_record(repo, "rec_lamp", title="Desk Lamp", rating=4)
    rebuild_manifest(repo)

    summary = client.get("/api/records/rec_lamp/summary")
    assert summary.status_code == 200
    assert summary.json()["effective_rating"] == 4

    search = client.get("/api/records/search", params={"q": "desk"})
    assert search.status_code == 200
    assert [row["record_id"] for row in search.json()] == ["rec_lamp"]

    stats = client.get("/api/stats")
    assert stats.status_code == 200
    assert stats.json()["total_records"] == 1
    assert stats.json()["rating_distribution"] == {"4": 1}


def test_rating_update_upserts_manifest(tmp_path: Path) -> None:
    client, repo = _client(tmp_path)
    _write_record(repo, "rec_lamp", title="Desk Lamp")
    rebuild_manifest(repo)

    response = client.put("/api/records/rec_lamp/rating", json={"rating": 5})

    assert response.status_code == 200
    assert response.json()["rating"] == 5
    [row] = rebuild_manifest(repo, migrate_metadata=False)
    assert row["rating"] == 5


def test_delete_record_removes_record_and_manifest_row(tmp_path: Path) -> None:
    client, repo = _client(tmp_path)
    _write_record(repo, "rec_lamp", title="Desk Lamp")
    rebuild_manifest(repo)

    response = client.delete("/api/records/rec_lamp")

    assert response.status_code == 200
    assert not repo.layout.record_dir("rec_lamp").exists()
    assert repo.layout.records_manifest_path.read_text(encoding="utf-8") == ""


def test_mobile_scene_api_loads_static_scene_config(tmp_path: Path) -> None:
    client, repo = _client(tmp_path)
    repo.write_json(
        repo.layout.mobile_scene_path("kitchen_table"),
        {
            "schema_version": 1,
            "scene_id": "kitchen_table",
            "title": "Kitchen table",
            "description": "Captured tabletop context.",
            "meter_scale": 1.0,
            "aholo": {
                "source_url": "/captures/kitchen_table.splat",
                "format": "3dgs",
                "transform": {
                    "position": {"x": 0.0, "y": 0.0, "z": 0.0},
                    "yaw": 0.0,
                    "scale": 1.0,
                },
            },
            "assets": [
                {
                    "asset_id": "hinge_a",
                    "record_id": "rec_hinge_001",
                    "label": "Hinge A",
                    "transform": {
                        "position": {"x": 0.25, "y": 0.0, "z": -0.1},
                        "yaw": 0.5,
                        "scale": 1.25,
                    },
                },
                {
                    "asset_id": "latch_b",
                    "record_id": "rec_latch_001",
                    "label": "Latch B",
                },
            ],
        },
    )

    scenes_response = client.get("/api/mobile-scenes")
    assert scenes_response.status_code == 200
    assert scenes_response.json()["scenes"] == [
        {
            "scene_id": "kitchen_table",
            "title": "Kitchen table",
            "description": "Captured tabletop context.",
            "asset_count": 2,
        }
    ]

    scene_response = client.get("/api/mobile-scenes/kitchen_table")
    assert scene_response.status_code == 200
    scene = scene_response.json()
    assert scene["scene_id"] == "kitchen_table"
    assert scene["assets"][0]["asset_id"] == "hinge_a"
    assert scene["assets"][0]["transform"]["position"]["x"] == 0.25
    assert scene["assets"][1]["transform"]["scale"] == 1.0


def test_mobile_asset_manifest_derives_articulation_and_optional_usdz(
    tmp_path: Path,
    monkeypatch,
) -> None:
    client, repo = _client(tmp_path)
    _write_record(
        repo,
        "rec_mobile_001",
        title="Mobile hinge",
        category_slug="hinges",
    )

    def fake_compile(
        script_path: Path,
        *,
        sdk_package: str = "sdk",
        ignore_geom_qc: bool = False,
        run_checks: bool = True,
        target: str = "full",
    ) -> SimpleNamespace:
        assert sdk_package == "sdk"
        assert ignore_geom_qc is False
        assert run_checks is False
        assert target == "visual"
        glb_dir = script_path.parent / "assets" / "glb"
        glb_dir.mkdir(parents=True, exist_ok=True)
        (glb_dir / "hinge.glb").write_bytes(b"glb payload")
        return SimpleNamespace(
            urdf_xml=(
                "<robot name='mobile_hinge'>"
                "<link name='base'/>"
                "<link name='leaf'/>"
                "<joint name='hinge_joint' type='revolute'>"
                "<parent link='base'/>"
                "<child link='leaf'/>"
                "<origin xyz='0 0 0.1' rpy='0 0 0'/>"
                "<axis xyz='0 0 1'/>"
                "<limit lower='-1.57' upper='1.57' effort='1' velocity='1'/>"
                "</joint>"
                "</robot>"
            ),
            warnings=[],
            signal_bundle=None,
        )

    monkeypatch.setattr("agent.compiler.compile_urdf_report", fake_compile)
    monkeypatch.setattr("agent.compiler.compile_urdf_report_maybe_timeout", fake_compile)

    response = client.get("/api/records/rec_mobile_001/mobile-assets")
    assert response.status_code == 200
    manifest = response.json()
    assert manifest["record_id"] == "rec_mobile_001"
    assert manifest["model_urdf_url"] == "/api/records/rec_mobile_001/files/model.urdf"
    assert (
        manifest["articulation_url"]
        == "/api/records/rec_mobile_001/files/assets/viewer/mobile/articulation.json"
    )
    assert manifest["asset_glb_url"].endswith("/assets/viewer/mobile/asset.glb")
    assert manifest["asset_usdz_url"] is None
    assert manifest["quick_look_available"] is False

    articulation_response = client.get(manifest["articulation_url"])
    assert articulation_response.status_code == 200
    articulation = articulation_response.json()
    assert articulation["schema_version"] == 1
    assert articulation["record_id"] == "rec_mobile_001"
    assert articulation["robot_name"] == "mobile_hinge"
    assert articulation["units"] == {"length": "meter", "angle": "radian"}
    assert articulation["links"] == ["base", "leaf"]
    assert articulation["joints"][0]["name"] == "hinge_joint"
    assert articulation["joints"][0]["type"] == "revolute"
    assert articulation["joints"][0]["axis"] == [0.0, 0.0, 1.0]
    assert articulation["joints"][0]["limit"] == {"lower": -1.57, "upper": 1.57}

    glb_response = client.get(manifest["asset_glb_url"])
    assert glb_response.status_code == 200
    assert glb_response.content == b"glb payload"

    usdz_path = (
        repo.layout.record_materialization_asset_viewer_dir("rec_mobile_001")
        / "mobile"
        / "asset.usdz"
    )
    usdz_path.write_bytes(b"usdz payload")
    usdz_response = client.get("/api/records/rec_mobile_001/files/assets/viewer/mobile/asset.usdz")
    assert usdz_response.status_code == 200
    assert usdz_response.headers["content-type"].startswith("model/vnd.usdz+zip")

    manifest_with_usdz = client.get("/api/records/rec_mobile_001/mobile-assets").json()
    assert (
        manifest_with_usdz["asset_usdz_url"]
        == "/api/records/rec_mobile_001/files/assets/viewer/mobile/asset.usdz"
    )
    assert manifest_with_usdz["quick_look_available"] is True
