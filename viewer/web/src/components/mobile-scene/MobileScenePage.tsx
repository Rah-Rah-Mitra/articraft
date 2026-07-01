import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
} from "react";
import {
  BoxIcon,
  CrosshairIcon,
  Move3DIcon,
  RotateCcwIcon,
  RotateCwIcon,
  Share2Icon,
  SlidersHorizontalIcon,
  SmartphoneIcon,
} from "lucide-react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

import { AholoSceneLayer } from "@/components/mobile-scene/AholoSceneLayer";
import {
  disposeObject3D,
  fitCameraToObjects,
  loadArticraftRobot,
  type ArticraftRobotLoadResult,
} from "@/components/viewer3d/articraft-robot-loader";
import {
  applyResolvedJointValues,
  createJointRuntimeMap,
  resolveJointValues,
  type JointRuntime,
} from "@/components/viewer3d/useJointController";
import type { UrdfJoint } from "@/components/viewer3d/urdf-parser";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { fetchMobileAssetManifest, fetchMobileScene, fetchMobileScenes } from "@/lib/api";
import {
  DEFAULT_MOBILE_TRANSFORM,
  cloneTransform,
  parseMobileSceneUrlState,
  serializeMobileSceneUrlState,
  stateFromSceneConfig,
  type MobileSceneUrlAssetStateV1,
  type MobileSceneUrlStateV1,
} from "@/lib/mobile-scene-state";
import type { MobileAssetManifest, MobileSceneConfig } from "@/lib/types";

type SceneMode = "inspect" | "place" | "scale" | "yaw" | "joints";

type ThreeRuntime = {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  assetRoot: THREE.Group;
};

type AssetRuntime = {
  assetId: string;
  recordId: string;
  placementGroup: THREE.Group;
  robot: ArticraftRobotLoadResult;
  runtimeMap: Map<string, JointRuntime>;
  explicitJointValues: Map<string, number>;
  jointValues: Map<string, number>;
  manifest: MobileAssetManifest;
};

type AssetStatus = {
  loading: boolean;
  error: string | null;
  manifest: MobileAssetManifest | null;
  joints: Record<string, number>;
};

const MOVABLE_JOINT_TYPES = new Set(["revolute", "continuous", "prismatic"]);
const EMPTY_ASSETS: MobileSceneUrlAssetStateV1[] = [];
const EMPTY_JOINTS: UrdfJoint[] = [];

export function MobileScenePage(): JSX.Element {
  const parsedUrlStateRef = useRef<MobileSceneUrlStateV1 | null>(parseMobileSceneUrlState());
  const [sceneId, setSceneId] = useState<string | null>(parsedUrlStateRef.current?.sceneId ?? null);
  const [sceneConfig, setSceneConfig] = useState<MobileSceneConfig | null>(null);
  const [urlState, setUrlState] = useState<MobileSceneUrlStateV1 | null>(null);
  const [mode, setMode] = useState<SceneMode>("inspect");
  const [assetStatuses, setAssetStatuses] = useState<Record<string, AssetStatus>>({});
  const [sceneError, setSceneError] = useState<string | null>(null);
  const [shareState, setShareState] = useState<"idle" | "copied" | "failed">("idle");
  const [webXrSupported, setWebXrSupported] = useState(false);
  const [arActive, setArActive] = useState(false);
  const [threeReadyToken, setThreeReadyToken] = useState(0);

  const threeHostRef = useRef<HTMLDivElement | null>(null);
  const controlsOverlayRef = useRef<HTMLDivElement | null>(null);
  const threeRuntimeRef = useRef<ThreeRuntime | null>(null);
  const assetRuntimesRef = useRef<Map<string, AssetRuntime>>(new Map());
  const loadingAssetsRef = useRef<Set<string>>(new Set());
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsTargetRef = useRef<THREE.Vector3 | null>(null);
  const hasFitInitialViewRef = useRef(false);

  const assets = urlState?.assets ?? EMPTY_ASSETS;
  const activeAssetId = urlState?.activeAssetId ?? null;
  const activeAsset = useMemo(
    () => assets.find((asset) => asset.assetId === activeAssetId) ?? assets[0] ?? null,
    [activeAssetId, assets],
  );
  const activeStatus = activeAsset ? assetStatuses[activeAsset.assetId] : null;
  const activeRuntime = activeAsset ? assetRuntimesRef.current.get(activeAsset.assetId) ?? null : null;
  const movableJoints = activeRuntime
    ? activeRuntime.robot.urdfSpec.joints.filter(
        (joint) => MOVABLE_JOINT_TYPES.has(joint.type) && !joint.mimic,
      )
    : EMPTY_JOINTS;

  useEffect(() => {
    if (sceneId) {
      return;
    }
    let cancelled = false;
    void fetchMobileScenes()
      .then((response) => {
        if (!cancelled) {
          setSceneId(response.scenes[0]?.scene_id ?? null);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setSceneError(errorMessage(error));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [sceneId]);

  useEffect(() => {
    if (!sceneId) {
      return;
    }
    let cancelled = false;
    setSceneError(null);
    void fetchMobileScene(sceneId)
      .then((scene) => {
        if (cancelled) {
          return;
        }
        const nextState = stateFromSceneConfig(scene, parsedUrlStateRef.current);
        setSceneConfig(scene);
        setUrlState(nextState);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setSceneConfig(null);
          setUrlState(null);
          setSceneError(errorMessage(error));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [sceneId]);

  useEffect(() => {
    const host = threeHostRef.current;
    if (!host) {
      return;
    }

    const scene = new THREE.Scene();
    const assetRuntimes = assetRuntimesRef.current;
    const camera = new THREE.PerspectiveCamera(48, host.clientWidth / host.clientHeight, 0.01, 1000);
    camera.position.set(1.4, 1.0, 1.8);
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setClearColor(0x000000, 0);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(host.clientWidth, host.clientHeight);
    renderer.xr.enabled = true;
    renderer.domElement.className = "absolute inset-0 h-full w-full touch-none";
    host.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.target.set(0, 0.35, 0);
    controls.update();

    const assetRoot = new THREE.Group();
    assetRoot.name = "mobile-scene-assets";
    scene.add(assetRoot);
    scene.add(new THREE.HemisphereLight(0xffffff, 0xc8ccd2, 1.6));
    const keyLight = new THREE.DirectionalLight(0xffffff, 2.4);
    keyLight.position.set(3, 5, 2);
    scene.add(keyLight);

    const grid = new THREE.GridHelper(4, 24, 0x9aa0a6, 0xd7dadd);
    const gridMaterial = grid.material as THREE.Material;
    gridMaterial.transparent = true;
    gridMaterial.opacity = 0.38;
    scene.add(grid);

    const resizeObserver = new ResizeObserver(() => {
      const width = Math.max(1, host.clientWidth);
      const height = Math.max(1, host.clientHeight);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height);
    });
    resizeObserver.observe(host);

    renderer.setAnimationLoop(() => {
      controls.update();
      renderer.render(scene, camera);
    });

    threeRuntimeRef.current = { renderer, scene, camera, controls, assetRoot };
    cameraRef.current = camera;
    controlsTargetRef.current = controls.target;
    setThreeReadyToken((value) => value + 1);

    return () => {
      resizeObserver.disconnect();
      renderer.setAnimationLoop(null);
      for (const runtime of assetRuntimes.values()) {
        runtime.placementGroup.removeFromParent();
        disposeObject3D(runtime.placementGroup);
      }
      assetRuntimes.clear();
      renderer.dispose();
      renderer.domElement.remove();
      threeRuntimeRef.current = null;
      cameraRef.current = null;
      controlsTargetRef.current = null;
    };
  }, []);

  useEffect(() => {
    const threeRuntime = threeRuntimeRef.current;
    if (!threeRuntime || !urlState) {
      return;
    }

    const desiredIds = new Set(urlState.assets.map((asset) => asset.assetId));
    for (const [assetId, runtime] of assetRuntimesRef.current) {
      if (!desiredIds.has(assetId)) {
        runtime.placementGroup.removeFromParent();
        disposeObject3D(runtime.placementGroup);
        assetRuntimesRef.current.delete(assetId);
      }
    }

    for (const asset of urlState.assets) {
      const runtime = assetRuntimesRef.current.get(asset.assetId);
      if (runtime) {
        applyAssetStateToRuntime(runtime, asset);
        continue;
      }
      if (loadingAssetsRef.current.has(asset.assetId)) {
        continue;
      }
      loadingAssetsRef.current.add(asset.assetId);
      setAssetStatus(asset.assetId, { loading: true, error: null });
      void loadAssetRuntime(asset, threeRuntime)
        .then((runtime) => {
          assetRuntimesRef.current.set(asset.assetId, runtime);
          applyAssetStateToRuntime(runtime, asset);
          threeRuntime.assetRoot.add(runtime.placementGroup);
          maybeFitInitialView(threeRuntime, hasFitInitialViewRef);
          setAssetStatus(asset.assetId, {
            loading: false,
            error: null,
            manifest: runtime.manifest,
            joints: Object.fromEntries(runtime.jointValues),
          });
        })
        .catch((error: unknown) => {
          setAssetStatus(asset.assetId, { loading: false, error: errorMessage(error) });
        })
        .finally(() => {
          loadingAssetsRef.current.delete(asset.assetId);
        });
    }
  }, [threeReadyToken, urlState]);

  useEffect(() => {
    const navigatorWithXR = navigator as NavigatorWithXR;
    let cancelled = false;
    void navigatorWithXR.xr?.isSessionSupported("immersive-ar").then((supported) => {
      if (!cancelled) {
        setWebXrSupported(supported);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const setActiveAssetId = useCallback((assetId: string) => {
    setUrlState((current) => (current ? { ...current, activeAssetId: assetId } : current));
  }, []);

  const updateActiveAsset = useCallback(
    (update: (asset: MobileSceneUrlAssetStateV1) => MobileSceneUrlAssetStateV1) => {
      setUrlState((current) => {
        if (!current?.activeAssetId) {
          return current;
        }
        return {
          ...current,
          assets: current.assets.map((asset) =>
            asset.assetId === current.activeAssetId ? update(asset) : asset,
          ),
        };
      });
    },
    [],
  );

  const updateActiveTransform = useCallback(
    (patch: Partial<MobileSceneUrlAssetStateV1["transform"]>) => {
      updateActiveAsset((asset) => ({
        ...asset,
        transform: cloneTransform({ ...asset.transform, ...patch }),
      }));
    },
    [updateActiveAsset],
  );

  const updateActivePosition = useCallback(
    (axis: "x" | "y" | "z", value: number) => {
      updateActiveAsset((asset) => ({
        ...asset,
        transform: cloneTransform({
          ...asset.transform,
          position: { ...asset.transform.position, [axis]: value },
        }),
      }));
    },
    [updateActiveAsset],
  );

  const updateActiveJoint = useCallback(
    (jointName: string, value: number) => {
      updateActiveAsset((asset) => ({
        ...asset,
        joints: { ...asset.joints, [jointName]: value },
      }));
      const runtime = activeAssetId ? assetRuntimesRef.current.get(activeAssetId) : null;
      if (!runtime) {
        return;
      }
      runtime.explicitJointValues.set(jointName, value);
      runtime.jointValues = resolveJointValues(runtime.explicitJointValues, runtime.runtimeMap);
      applyResolvedJointValues(runtime.robot.jointNodes, runtime.runtimeMap, runtime.jointValues);
      setAssetStatus(runtime.assetId, { joints: Object.fromEntries(runtime.jointValues) });
    },
    [activeAssetId, updateActiveAsset],
  );

  const resetActiveAsset = useCallback(() => {
    if (!activeAsset) {
      return;
    }
    const sceneAsset = sceneConfig?.assets.find((asset) => asset.asset_id === activeAsset.assetId);
    updateActiveAsset((asset) => ({
      ...asset,
      transform: cloneTransform(sceneAsset?.transform ?? DEFAULT_MOBILE_TRANSFORM),
      joints: { ...(sceneAsset?.joints ?? {}) },
    }));
  }, [activeAsset, sceneConfig?.assets, updateActiveAsset]);

  const shareScene = useCallback(() => {
    if (!urlState) {
      return;
    }
    const shareUrl = serializeMobileSceneUrlState(urlState);
    void navigator.clipboard
      ?.writeText(shareUrl)
      .then(() => {
        setShareState("copied");
        window.setTimeout(() => setShareState("idle"), 1600);
      })
      .catch(() => {
        setShareState("failed");
        window.setTimeout(() => setShareState("idle"), 1600);
      });
  }, [urlState]);

  const startAr = useCallback(() => {
    void startWebXrAr({
      threeRuntime: threeRuntimeRef.current,
      controlsOverlay: controlsOverlayRef.current,
      activeAssetId,
      runtimes: assetRuntimesRef.current,
      onActiveAssetPlaced: (position) => {
        updateActiveTransform({
          position: {
            x: position.x,
            y: position.y,
            z: position.z,
          },
        });
      },
      setArActive,
    });
  }, [activeAssetId, updateActiveTransform]);

  return (
    <div
      ref={controlsOverlayRef}
      className="fixed inset-0 overflow-hidden bg-[var(--surface-2)] text-[var(--text-primary)] tracking-normal"
    >
      <AholoSceneLayer
        config={sceneConfig?.aholo ?? null}
        cameraRef={cameraRef}
        controlsTargetRef={controlsTargetRef}
      />
      <div ref={threeHostRef} className="absolute inset-0" />

      <div className="pointer-events-none absolute inset-x-0 top-0 flex flex-col gap-2 px-3 pt-[max(12px,env(safe-area-inset-top))]">
        <div className="pointer-events-auto flex items-center justify-between gap-2 rounded-md border border-[var(--border-default)] bg-[rgba(255,255,255,0.92)] px-2 py-2 shadow-[0_4px_20px_rgba(0,0,0,0.08)] backdrop-blur">
          <div className="min-w-0">
            <div className="truncate text-[13px] font-semibold leading-4">
              {sceneConfig?.title ?? "Mobile scene"}
            </div>
            <div className="truncate text-[10px] text-[var(--text-tertiary)]">
              {activeAsset ? activeLabel(activeAsset, sceneConfig) : sceneError ?? "No assets"}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {webXrSupported ? (
              <Button
                size="sm"
                variant={arActive ? "default" : "outline"}
                className="gap-1.5"
                onClick={startAr}
              >
                <CrosshairIcon data-icon="inline-start" className="size-3.5" />
                AR
              </Button>
            ) : null}
            {isLikelyIosSafari() ? (
              activeStatus?.manifest?.asset_usdz_url ? (
                <a
                  rel="ar"
                  href={activeStatus.manifest.asset_usdz_url}
                  className="inline-flex h-7 items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--border-default)] bg-[var(--surface-0)] px-2 text-[11px] font-medium text-[var(--text-primary)] transition-all duration-150 hover:bg-[var(--surface-1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-1"
                >
                  <SmartphoneIcon data-icon="inline-start" className="size-3.5" />
                  USDZ
                </a>
              ) : (
                <Button size="sm" variant="outline" className="gap-1.5" disabled>
                  <SmartphoneIcon data-icon="inline-start" className="size-3.5" />
                  USDZ
                </Button>
              )
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              className="gap-1.5"
              onClick={resetActiveAsset}
              disabled={!activeAsset}
            >
              <RotateCcwIcon data-icon="inline-start" className="size-3.5" />
              Reset
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="gap-1.5"
              onClick={shareScene}
              disabled={!urlState}
            >
              <Share2Icon data-icon="inline-start" className="size-3.5" />
              {shareState === "copied" ? "Copied" : shareState === "failed" ? "Copy" : "Share"}
            </Button>
          </div>
        </div>

        {assets.length > 1 ? (
          <div className="pointer-events-auto flex items-center gap-2">
            <Select value={activeAssetId ?? ""} onValueChange={setActiveAssetId}>
              <SelectTrigger className="h-8 w-full bg-[rgba(255,255,255,0.92)]">
                <SelectValue placeholder="Asset" />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {assets.map((asset) => (
                    <SelectItem key={asset.assetId} value={asset.assetId}>
                      {activeLabel(asset, sceneConfig)}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
        ) : null}
      </div>

      <div className="pointer-events-none absolute inset-x-0 bottom-0 px-3 pb-[max(12px,env(safe-area-inset-bottom))]">
        <div className="pointer-events-auto flex max-h-[48vh] flex-col gap-3 overflow-hidden rounded-md border border-[var(--border-default)] bg-[rgba(255,255,255,0.94)] p-3 shadow-[0_-6px_24px_rgba(0,0,0,0.08)] backdrop-blur">
          <div className="flex items-center justify-between gap-2">
            <ToggleGroup
              type="single"
              value={mode}
              onValueChange={(value) => value && setMode(value as SceneMode)}
              variant="outline"
              size="sm"
              className="min-w-0 flex-1"
            >
              <ToggleGroupItem value="inspect" aria-label="Inspect">
                <BoxIcon className="size-3.5" />
              </ToggleGroupItem>
              <ToggleGroupItem value="place" aria-label="Place">
                <Move3DIcon className="size-3.5" />
              </ToggleGroupItem>
              <ToggleGroupItem value="scale" aria-label="Scale">
                <SlidersHorizontalIcon className="size-3.5" />
              </ToggleGroupItem>
              <ToggleGroupItem value="yaw" aria-label="Rotate">
                <RotateCwIcon className="size-3.5" />
              </ToggleGroupItem>
              <ToggleGroupItem value="joints" aria-label="Joints">
                <CrosshairIcon className="size-3.5" />
              </ToggleGroupItem>
            </ToggleGroup>
            <AssetLoadBadge status={activeStatus} />
          </div>

          <div className="custom-scrollbar min-h-0 overflow-y-auto pr-1">
            {activeAsset ? (
              <MobileControls
                mode={mode}
                asset={activeAsset}
                joints={movableJoints}
                jointValues={activeStatus?.joints ?? {}}
                onPositionChange={updateActivePosition}
                onTransformChange={updateActiveTransform}
                onJointChange={updateActiveJoint}
              />
            ) : (
              <div className="py-4 text-center text-[12px] text-[var(--text-tertiary)]">
                {sceneError ?? "No mobile scene assets"}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  function setAssetStatus(assetId: string, patch: Partial<AssetStatus>): void {
    setAssetStatuses((current) => ({
      ...current,
      [assetId]: {
        ...(current[assetId] ?? {
          loading: false,
          error: null,
          manifest: null,
          joints: {},
        }),
        ...patch,
      },
    }));
  }
}

function MobileControls({
  mode,
  asset,
  joints,
  jointValues,
  onPositionChange,
  onTransformChange,
  onJointChange,
}: {
  mode: SceneMode;
  asset: MobileSceneUrlAssetStateV1;
  joints: UrdfJoint[];
  jointValues: Record<string, number>;
  onPositionChange: (axis: "x" | "y" | "z", value: number) => void;
  onTransformChange: (patch: Partial<MobileSceneUrlAssetStateV1["transform"]>) => void;
  onJointChange: (name: string, value: number) => void;
}): JSX.Element {
  if (mode === "place") {
    return (
      <div className="flex flex-col gap-3">
        <NumberSlider label="X" min={-2} max={2} step={0.01} value={asset.transform.position.x} onChange={(value) => onPositionChange("x", value)} />
        <NumberSlider label="Y" min={-0.5} max={2} step={0.01} value={asset.transform.position.y} onChange={(value) => onPositionChange("y", value)} />
        <NumberSlider label="Z" min={-2} max={2} step={0.01} value={asset.transform.position.z} onChange={(value) => onPositionChange("z", value)} />
      </div>
    );
  }

  if (mode === "scale") {
    return (
      <NumberSlider
        label="Scale"
        min={0.1}
        max={3}
        step={0.01}
        value={asset.transform.scale}
        onChange={(value) => onTransformChange({ scale: value })}
      />
    );
  }

  if (mode === "yaw") {
    return (
      <NumberSlider
        label="Yaw"
        min={-Math.PI}
        max={Math.PI}
        step={0.01}
        value={asset.transform.yaw}
        formatter={(value) => `${Math.round((value * 180) / Math.PI)}°`}
        onChange={(value) => onTransformChange({ yaw: value })}
      />
    );
  }

  if (mode === "joints") {
    return (
      <div className="flex flex-col gap-3">
        {joints.length === 0 ? (
          <div className="py-4 text-center text-[12px] text-[var(--text-tertiary)]">
            No movable joints
          </div>
        ) : (
          joints.map((joint) => (
            <JointControl
              key={joint.name}
              joint={joint}
              value={jointValues[joint.name] ?? 0}
              onChange={onJointChange}
            />
          ))
        )}
      </div>
    );
  }

  return (
    <div className="flex items-center justify-between gap-3 py-1 text-[11px] text-[var(--text-tertiary)]">
      <span className="truncate font-mono">{asset.recordId}</span>
      <span className="shrink-0">x{asset.transform.scale.toFixed(2)}</span>
    </div>
  );
}

function NumberSlider({
  label,
  min,
  max,
  step,
  value,
  formatter = (entry) => entry.toFixed(2),
  onChange,
}: {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  formatter?: (value: number) => string;
  onChange: (value: number) => void;
}): JSX.Element {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="font-mono text-[var(--text-secondary)]">{label}</span>
        <span className="font-mono text-[var(--text-tertiary)]">{formatter(value)}</span>
      </div>
      <Slider min={min} max={max} step={step} value={[value]} onValueChange={([next]) => onChange(next)} />
    </div>
  );
}

function JointControl({
  joint,
  value,
  onChange,
}: {
  joint: UrdfJoint;
  value: number;
  onChange: (name: string, value: number) => void;
}): JSX.Element {
  const [min, max] = jointRange(joint);
  return (
    <div className="flex flex-col gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-0)] px-2.5 py-2">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate font-mono text-[11px]" title={joint.name}>
          {joint.name}
        </span>
        <Badge variant="secondary" className="shrink-0 font-mono text-[10px]">
          {joint.type}
        </Badge>
      </div>
      <Slider min={min} max={max} step={0.01} value={[value]} onValueChange={([next]) => onChange(joint.name, next)} />
      <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-[var(--text-tertiary)]">
        <span>{formatJointValue(joint, min)}</span>
        <span className="text-[var(--text-secondary)]">{formatJointValue(joint, value)}</span>
        <span>{formatJointValue(joint, max)}</span>
      </div>
    </div>
  );
}

function AssetLoadBadge({ status }: { status: AssetStatus | null }): JSX.Element {
  if (status?.error) {
    return <Badge variant="secondary">Error</Badge>;
  }
  if (status?.loading) {
    return <Badge variant="secondary">Loading</Badge>;
  }
  if (status?.manifest?.asset_usdz_url) {
    return <Badge variant="secondary">USDZ</Badge>;
  }
  if (status?.manifest?.asset_glb_url) {
    return <Badge variant="secondary">GLB</Badge>;
  }
  return <Badge variant="secondary">URDF</Badge>;
}

async function loadAssetRuntime(
  asset: MobileSceneUrlAssetStateV1,
  threeRuntime: ThreeRuntime,
): Promise<AssetRuntime> {
  const manifest = await fetchMobileAssetManifest(asset.recordId);
  const robot = await loadArticraftRobot({
    baseFileUrl: `/api/records/${encodeURIComponent(asset.recordId)}/files`,
  });
  const placementGroup = new THREE.Group();
  placementGroup.name = `mobile-asset:${asset.assetId}`;
  placementGroup.add(robot.robotGroup);
  const runtimeMap = createJointRuntimeMap(robot.urdfSpec);
  const explicitJointValues = new Map(Object.entries(asset.joints));
  const jointValues = resolveJointValues(explicitJointValues, runtimeMap);
  applyResolvedJointValues(robot.jointNodes, runtimeMap, jointValues);
  threeRuntime.scene.updateMatrixWorld(true);
  return {
    assetId: asset.assetId,
    recordId: asset.recordId,
    placementGroup,
    robot,
    runtimeMap,
    explicitJointValues,
    jointValues,
    manifest,
  };
}

function applyAssetStateToRuntime(runtime: AssetRuntime, asset: MobileSceneUrlAssetStateV1): void {
  runtime.placementGroup.position.set(
    asset.transform.position.x,
    asset.transform.position.y,
    asset.transform.position.z,
  );
  runtime.placementGroup.rotation.set(0, asset.transform.yaw, 0);
  runtime.placementGroup.scale.setScalar(asset.transform.scale);
  runtime.explicitJointValues = new Map(Object.entries(asset.joints));
  runtime.jointValues = resolveJointValues(runtime.explicitJointValues, runtime.runtimeMap);
  applyResolvedJointValues(runtime.robot.jointNodes, runtime.runtimeMap, runtime.jointValues);
}

function maybeFitInitialView(
  threeRuntime: ThreeRuntime,
  hasFitInitialViewRef: { current: boolean },
): void {
  if (hasFitInitialViewRef.current || threeRuntime.assetRoot.children.length === 0) {
    return;
  }
  const fit = fitCameraToObjects(threeRuntime.camera, threeRuntime.assetRoot);
  threeRuntime.controls.target.copy(fit.target);
  threeRuntime.controls.update();
  hasFitInitialViewRef.current = true;
}

async function startWebXrAr({
  threeRuntime,
  controlsOverlay,
  activeAssetId,
  runtimes,
  onActiveAssetPlaced,
  setArActive,
}: {
  threeRuntime: ThreeRuntime | null;
  controlsOverlay: HTMLElement | null;
  activeAssetId: string | null;
  runtimes: Map<string, AssetRuntime>;
  onActiveAssetPlaced: (position: THREE.Vector3) => void;
  setArActive: (active: boolean) => void;
}): Promise<void> {
  const navigatorWithXR = navigator as NavigatorWithXR;
  if (!threeRuntime || !navigatorWithXR.xr) {
    return;
  }

  const reticle = createReticle();
  reticle.visible = false;
  threeRuntime.scene.add(reticle);
  try {
    const session = await navigatorWithXR.xr.requestSession("immersive-ar", {
      requiredFeatures: ["hit-test"],
      optionalFeatures: ["dom-overlay"],
      domOverlay: controlsOverlay ? { root: controlsOverlay } : undefined,
    });
    setArActive(true);
    await threeRuntime.renderer.xr.setSession(
      session as Parameters<typeof threeRuntime.renderer.xr.setSession>[0],
    );

    const viewerSpace = await session.requestReferenceSpace("viewer");
    const localSpace = await session.requestReferenceSpace("local");
    const hitTestSource = await session.requestHitTestSource?.({ space: viewerSpace });

    const placeActiveAsset = () => {
      const runtime = activeAssetId ? runtimes.get(activeAssetId) : null;
      if (!runtime || !reticle.visible) {
        return;
      }
      const position = new THREE.Vector3().setFromMatrixPosition(reticle.matrix);
      runtime.placementGroup.position.copy(position);
      onActiveAssetPlaced(position);
    };

    session.addEventListener("select", placeActiveAsset);
    session.addEventListener("end", () => {
      session.removeEventListener("select", placeActiveAsset);
      reticle.removeFromParent();
      reticle.geometry.dispose();
      (reticle.material as THREE.Material).dispose();
      setArActive(false);
    });

    threeRuntime.renderer.setAnimationLoop((_, frame) => {
      if (frame && hitTestSource) {
        const hits = frame.getHitTestResults(hitTestSource as never);
        const hit = hits[0];
        if (hit) {
          const pose = hit.getPose(localSpace as never);
          if (pose) {
            reticle.visible = true;
            reticle.matrix.fromArray(pose.transform.matrix);
          }
        } else {
          reticle.visible = false;
        }
      }
      threeRuntime.renderer.render(threeRuntime.scene, threeRuntime.camera);
    });
  } catch {
    reticle.removeFromParent();
    reticle.geometry.dispose();
    (reticle.material as THREE.Material).dispose();
    setArActive(false);
  }
}

function createReticle(): THREE.Mesh {
  const geometry = new THREE.RingGeometry(0.08, 0.1, 32).rotateX(-Math.PI / 2);
  const material = new THREE.MeshBasicMaterial({ color: 0x0c8ce9, transparent: true, opacity: 0.95 });
  const reticle = new THREE.Mesh(geometry, material);
  reticle.matrixAutoUpdate = false;
  return reticle;
}

function activeLabel(asset: MobileSceneUrlAssetStateV1, sceneConfig: MobileSceneConfig | null): string {
  return sceneConfig?.assets.find((entry) => entry.asset_id === asset.assetId)?.label ?? asset.recordId;
}

function jointRange(joint: UrdfJoint): [number, number] {
  if (joint.type === "continuous") {
    return [-Math.PI, Math.PI];
  }
  return [joint.limit?.lower ?? 0, joint.limit?.upper ?? 0];
}

function formatJointValue(joint: UrdfJoint, value: number): string {
  if (joint.type === "revolute" || joint.type === "continuous") {
    return `${Math.round((value * 180) / Math.PI)}°`;
  }
  return `${value.toFixed(3)}m`;
}

function isLikelyIosSafari(): boolean {
  const userAgent = navigator.userAgent;
  const isAppleMobile = /iPad|iPhone|iPod/.test(userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  return isAppleMobile && /Safari/.test(userAgent) && !/CriOS|FxiOS|EdgiOS/.test(userAgent);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error";
}

type NavigatorWithXR = Navigator & {
  xr?: {
    isSessionSupported: (mode: string) => Promise<boolean>;
    requestSession: (mode: string, options?: unknown) => Promise<XRSessionLike>;
  };
};

type XRSessionLike = {
  requestReferenceSpace: (type: string) => Promise<unknown>;
  requestHitTestSource?: (options: { space: unknown }) => Promise<unknown>;
  addEventListener: (type: string, listener: EventListenerOrEventListenerObject) => void;
  removeEventListener: (type: string, listener: EventListenerOrEventListenerObject) => void;
};
