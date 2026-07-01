from __future__ import annotations

import asyncio

from fastapi import APIRouter, HTTPException

from storage.identifiers import validate_record_id
from viewer.api.dependencies import ViewerStoreDep
from viewer.api.schemas import (
    MobileAssetManifestResponse,
    MobileSceneConfigResponse,
    MobileSceneListResponse,
)

router = APIRouter()


@router.get("/api/mobile-scenes", response_model=MobileSceneListResponse)
async def mobile_scenes(store: ViewerStoreDep) -> MobileSceneListResponse:
    return await asyncio.to_thread(store.mobile.list_mobile_scenes)


@router.get("/api/mobile-scenes/{scene_id}", response_model=MobileSceneConfigResponse)
async def mobile_scene(scene_id: str, store: ViewerStoreDep) -> MobileSceneConfigResponse:
    try:
        return await asyncio.to_thread(store.mobile.load_mobile_scene, scene_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get(
    "/api/records/{record_id}/mobile-assets",
    response_model=MobileAssetManifestResponse,
)
async def record_mobile_assets(
    record_id: str,
    store: ViewerStoreDep,
) -> MobileAssetManifestResponse:
    try:
        validate_record_id(record_id)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    try:
        return await asyncio.to_thread(store.mobile.mobile_asset_manifest, record_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
