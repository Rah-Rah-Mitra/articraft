import type {
  MobileSceneAssetConfig,
  MobileSceneAssetTransform,
  MobileSceneConfig,
  MobileSceneVector3,
} from "@/lib/types";

export type MobileSceneUrlAssetStateV1 = {
  assetId: string;
  recordId: string;
  transform: MobileSceneAssetTransform;
  joints: Record<string, number>;
};

export type MobileSceneUrlStateV1 = {
  v: 1;
  sceneId: string;
  activeAssetId: string | null;
  assets: MobileSceneUrlAssetStateV1[];
};

export const DEFAULT_MOBILE_TRANSFORM: MobileSceneAssetTransform = {
  position: { x: 0, y: 0, z: 0 },
  yaw: 0,
  scale: 1,
};

export function parseMobileSceneUrlState(search = window.location.search): MobileSceneUrlStateV1 | null {
  const params = new URLSearchParams(search);
  const encodedState = params.get("state");
  if (encodedState) {
    const parsed = parseEncodedState(encodedState);
    if (parsed) {
      return parsed;
    }
  }

  const sceneId = params.get("scene")?.trim();
  if (!sceneId) {
    return null;
  }

  const recordIds = params
    .getAll("record")
    .map((recordId) => recordId.trim())
    .filter((recordId) => recordId.length > 0);
  const assets = recordIds.map((recordId, index) => ({
    assetId: `${recordId}_${index + 1}`,
    recordId,
    transform: cloneTransform(DEFAULT_MOBILE_TRANSFORM),
    joints: {},
  }));
  return {
    v: 1,
    sceneId,
    activeAssetId: assets[0]?.assetId ?? null,
    assets,
  };
}

export function stateFromSceneConfig(
  scene: MobileSceneConfig,
  parsedState: MobileSceneUrlStateV1 | null,
): MobileSceneUrlStateV1 {
  const parsedAssetsById = new Map(
    parsedState?.assets.map((asset) => [asset.assetId, asset] as const) ?? [],
  );
  const sceneAssets = scene.assets.map((asset) => {
    const parsed = parsedAssetsById.get(asset.asset_id);
    return {
      assetId: asset.asset_id,
      recordId: asset.record_id,
      transform: cloneTransform(parsed?.transform ?? asset.transform),
      joints: { ...asset.joints, ...(parsed?.joints ?? {}) },
    };
  });
  const extraParsedAssets =
    parsedState?.assets.filter((asset) => !sceneAssets.some((entry) => entry.assetId === asset.assetId)) ?? [];
  const assets = [...sceneAssets, ...extraParsedAssets];
  const activeAssetId =
    parsedState?.activeAssetId && assets.some((asset) => asset.assetId === parsedState.activeAssetId)
      ? parsedState.activeAssetId
      : assets[0]?.assetId ?? null;

  return {
    v: 1,
    sceneId: scene.scene_id,
    activeAssetId,
    assets,
  };
}

export function assetStateFromSceneAsset(
  asset: MobileSceneAssetConfig,
): MobileSceneUrlAssetStateV1 {
  return {
    assetId: asset.asset_id,
    recordId: asset.record_id,
    transform: cloneTransform(asset.transform),
    joints: { ...asset.joints },
  };
}

export function serializeMobileSceneUrlState(
  state: MobileSceneUrlStateV1,
  locationLike: Pick<Location, "origin" | "pathname"> = window.location,
): string {
  const payload = encodeBase64Url(JSON.stringify(state));
  const url = new URL("/scene", locationLike.origin);
  url.searchParams.set("state", payload);
  return url.toString();
}

export function cloneTransform(transform: MobileSceneAssetTransform): MobileSceneAssetTransform {
  return {
    position: cloneVector3(transform.position),
    yaw: finiteOrDefault(transform.yaw, DEFAULT_MOBILE_TRANSFORM.yaw),
    scale: Math.max(0.01, finiteOrDefault(transform.scale, DEFAULT_MOBILE_TRANSFORM.scale)),
  };
}

function cloneVector3(vector: MobileSceneVector3): MobileSceneVector3 {
  return {
    x: finiteOrDefault(vector.x, 0),
    y: finiteOrDefault(vector.y, 0),
    z: finiteOrDefault(vector.z, 0),
  };
}

function parseEncodedState(encodedState: string): MobileSceneUrlStateV1 | null {
  try {
    const payload = JSON.parse(decodeBase64Url(encodedState)) as unknown;
    return normalizeUrlState(payload);
  } catch {
    return null;
  }
}

function normalizeUrlState(payload: unknown): MobileSceneUrlStateV1 | null {
  if (!payload || typeof payload !== "object") {
    return null;
  }
  const candidate = payload as Partial<MobileSceneUrlStateV1>;
  if (candidate.v !== 1 || typeof candidate.sceneId !== "string" || !Array.isArray(candidate.assets)) {
    return null;
  }
  const assets = candidate.assets
    .map((asset) => normalizeAssetState(asset))
    .filter((asset): asset is MobileSceneUrlAssetStateV1 => asset !== null);
  return {
    v: 1,
    sceneId: candidate.sceneId,
    activeAssetId:
      typeof candidate.activeAssetId === "string" && candidate.activeAssetId.length > 0
        ? candidate.activeAssetId
        : assets[0]?.assetId ?? null,
    assets,
  };
}

function normalizeAssetState(payload: unknown): MobileSceneUrlAssetStateV1 | null {
  if (!payload || typeof payload !== "object") {
    return null;
  }
  const candidate = payload as Partial<MobileSceneUrlAssetStateV1>;
  if (typeof candidate.assetId !== "string" || typeof candidate.recordId !== "string") {
    return null;
  }
  const joints = candidate.joints && typeof candidate.joints === "object" ? candidate.joints : {};
  return {
    assetId: candidate.assetId,
    recordId: candidate.recordId,
    transform: cloneTransform(candidate.transform ?? DEFAULT_MOBILE_TRANSFORM),
    joints: Object.fromEntries(
      Object.entries(joints).filter((entry): entry is [string, number] => Number.isFinite(entry[1])),
    ),
  };
}

function encodeBase64Url(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodeBase64Url(value: string): string {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function finiteOrDefault(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}
