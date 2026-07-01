import * as THREE from "three";

import { computeFit } from "@/components/viewer3d/camera-utils";
import { loadGeometryObject } from "@/components/viewer3d/geometry-loader";
import { depthBiasForOrdinal, resolveVisualMaterialSpec } from "@/components/viewer3d/materials";
import { buildRobotSceneGraph } from "@/components/viewer3d/scene-graph-builder";
import {
  describeLinkVisuals,
  originToMatrix4,
  parseUrdf,
  rewriteAbsoluteMeshFilenames,
  type UrdfSpec,
} from "@/components/viewer3d/urdf-parser";

export type ArticraftRobotLoadResult = {
  robotGroup: THREE.Group;
  urdfSpec: UrdfSpec;
  jointNodes: Map<string, THREE.Object3D>;
  jointFrames: Map<string, THREE.Group>;
  linkNodes: Map<string, THREE.Group>;
};

export async function loadArticraftRobot(params: {
  baseFileUrl: string;
  assetRevisionKey?: string | null;
  showCollisions?: boolean;
}): Promise<ArticraftRobotLoadResult> {
  const urdfUrl = new URL(`${params.baseFileUrl}/model.urdf`, window.location.origin);
  if (params.assetRevisionKey) {
    urdfUrl.searchParams.set("rev", params.assetRevisionKey);
  }
  const response = await fetch(urdfUrl.toString(), {
    cache: params.assetRevisionKey ? "no-store" : "default",
  });
  if (!response.ok) {
    throw new Error(`Failed to fetch URDF: ${response.status} ${response.statusText}`);
  }

  const spec = rewriteAbsoluteMeshFilenames(parseUrdf(await response.text()));
  const { root, jointNodes, jointFrames, linkNodes } = buildRobotSceneGraph(spec, {
    showCollisions: params.showCollisions ?? false,
  });
  await attachVisualMeshGeometry(spec, linkNodes, params.baseFileUrl, params.assetRevisionKey ?? null);

  const robotGroup = new THREE.Group();
  robotGroup.name = "__articraft_mobile_robot__";
  robotGroup.rotation.x = -Math.PI / 2;
  robotGroup.add(root);
  normalizeRobotGroupToGroundOrigin(robotGroup);

  return {
    robotGroup,
    urdfSpec: spec,
    jointNodes,
    jointFrames,
    linkNodes,
  };
}

export function fitCameraToObjects(
  camera: THREE.PerspectiveCamera,
  target: THREE.Object3D,
): { position: THREE.Vector3; target: THREE.Vector3 } {
  const fit = computeFit(camera, target);
  camera.position.copy(fit.position);
  camera.near = fit.near;
  camera.far = fit.far;
  camera.updateProjectionMatrix();
  return { position: fit.position, target: fit.target };
}

export function normalizeRobotGroupToGroundOrigin(robotGroup: THREE.Group): void {
  robotGroup.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(robotGroup);
  if (box.isEmpty()) {
    return;
  }

  const center = box.getCenter(new THREE.Vector3());
  robotGroup.position.x -= center.x;
  robotGroup.position.y -= box.min.y;
  robotGroup.position.z -= center.z;
  robotGroup.updateMatrixWorld(true);
}

export function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((object) => {
    if ("geometry" in object) {
      const geometry = (object as { geometry?: THREE.BufferGeometry }).geometry;
      geometry?.dispose();
    }

    if ("material" in object) {
      const material = (object as { material?: THREE.Material | THREE.Material[] }).material;
      if (Array.isArray(material)) {
        material.forEach(disposeMaterial);
      } else if (material) {
        disposeMaterial(material);
      }
    }
  });
}

async function attachVisualMeshGeometry(
  spec: UrdfSpec,
  linkNodes: Map<string, THREE.Group>,
  baseUrl: string,
  assetRevisionKey: string | null,
): Promise<void> {
  const pending: Array<Promise<void>> = [];
  let visualIndex = 0;

  for (const link of spec.links) {
    const linkGroup = linkNodes.get(link.name);
    if (!linkGroup) {
      continue;
    }
    const visualDescriptors = describeLinkVisuals(link);

    for (const [visualIndexWithinLink, visual] of link.visuals.entries()) {
      const depthBias = depthBiasForOrdinal(visualIndex);
      visualIndex += 1;
      if (visual.geometry.type !== "mesh") {
        continue;
      }

      const visualDescriptor = visualDescriptors[visualIndexWithinLink];
      pending.push(
        loadGeometryObject(visual.geometry, baseUrl, {
          kind: "visual",
          assetRevisionKey,
          depthBias,
          materialSpec: resolveVisualMaterialSpec(visual),
        }).then((meshGroup) => {
          if (visual.origin) {
            meshGroup.applyMatrix4(originToMatrix4(visual.origin));
          }
          meshGroup.userData.articraftLinkName = link.name;
          meshGroup.userData.articraftVisualKey = visualDescriptor.key;
          meshGroup.userData.articraftVisualLabel = visualDescriptor.label;
          meshGroup.name = visual.name ?? `visual:${link.name}`;
          linkGroup.add(meshGroup);
        }),
      );
    }
  }

  await Promise.all(pending);
}

function disposeMaterial(material: THREE.Material): void {
  if (material instanceof THREE.SpriteMaterial) {
    material.map?.dispose();
  }
  material.dispose();
}
