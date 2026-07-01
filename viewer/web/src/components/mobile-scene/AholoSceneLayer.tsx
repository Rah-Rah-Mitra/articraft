import { useEffect, useRef, type JSX, type RefObject } from "react";
import * as THREE from "three";

import type { MobileSceneAholoConfig } from "@/lib/types";

type AholoSceneLayerProps = {
  config: MobileSceneAholoConfig | null;
  cameraRef: RefObject<THREE.PerspectiveCamera | null>;
  controlsTargetRef: RefObject<THREE.Vector3 | null>;
};

type AholoViewer = {
  destroy?: () => void;
  render?: () => void;
  resize?: () => void;
  getScene?: () => { add?: (object: unknown) => void };
  defaultViewport?: { camera?: unknown };
  camera?: unknown;
};

export function AholoSceneLayer({
  config,
  cameraRef,
  controlsTargetRef,
}: AholoSceneLayerProps): JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewerRef = useRef<AholoViewer | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    const sourceUrl = config?.source_url;
    if (!host || !sourceUrl) {
      return;
    }

    let cancelled = false;
    let viewer: AholoViewer | null = null;

    const load = async () => {
      try {
        const module = await import("@manycore/aholo-viewer");
        if (cancelled) {
          return;
        }
        viewer = module.createViewer(`articraft-mobile-${Date.now()}`, host, {
          alpha: true,
          antialias: true,
        } as never) as AholoViewer;
        viewerRef.current = viewer;

        const resolvedUrl = new URL(sourceUrl, window.location.href).toString();
        const response = await fetch(resolvedUrl);
        if (!response.ok) {
          throw new Error(`Failed to fetch Aholo scene: ${response.status}`);
        }
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (cancelled) {
          return;
        }

        const loader = module.SplatLoader;
        const fileType = loader.detectSplatFileType(resolvedUrl, bytes);
        if (fileType == null) {
          throw new Error("Unsupported Aholo splat format");
        }
        const splatData = await loader.parseSplatData(fileType, bytes);
        const splat = await module.SplatUtils.createSplat(splatData);
        viewer.getScene?.().add?.(splat);
        viewer.render?.();
      } catch {
        viewer?.destroy?.();
        if (viewerRef.current === viewer) {
          viewerRef.current = null;
        }
      }
    };

    void load();

    return () => {
      cancelled = true;
      viewer?.destroy?.();
      if (viewerRef.current === viewer) {
        viewerRef.current = null;
      }
    };
  }, [config?.source_url]);

  useEffect(() => {
    let frameId = 0;

    const sync = () => {
      const viewer = viewerRef.current;
      const threeCamera = cameraRef.current;
      const controlsTarget = controlsTargetRef.current;
      if (viewer && threeCamera) {
        copyCameraPose(viewer, threeCamera, controlsTarget);
        viewer.render?.();
      }
      frameId = window.requestAnimationFrame(sync);
    };

    frameId = window.requestAnimationFrame(sync);
    return () => window.cancelAnimationFrame(frameId);
  }, [cameraRef, controlsTargetRef]);

  return (
    <div
      ref={hostRef}
      aria-hidden="true"
      className="absolute inset-0 bg-[var(--surface-1)]"
    />
  );
}

function copyCameraPose(
  viewer: AholoViewer,
  threeCamera: THREE.PerspectiveCamera,
  controlsTarget: THREE.Vector3 | null,
): void {
  const aholoCamera = resolveAholoCamera(viewer);
  if (!aholoCamera || typeof aholoCamera !== "object") {
    return;
  }
  const camera = aholoCamera as {
    position?: { set?: (x: number, y: number, z: number) => void };
    lookAt?: (x: number, y: number, z: number) => void;
    notifyCameraChanged?: () => void;
  };
  camera.position?.set?.(threeCamera.position.x, threeCamera.position.y, threeCamera.position.z);
  if (controlsTarget) {
    camera.lookAt?.(controlsTarget.x, controlsTarget.y, controlsTarget.z);
  }
  camera.notifyCameraChanged?.();
}

function resolveAholoCamera(viewer: AholoViewer): unknown {
  return viewer.defaultViewport?.camera ?? viewer.camera;
}
