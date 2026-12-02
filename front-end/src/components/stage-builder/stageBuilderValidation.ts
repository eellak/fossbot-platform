import type { EditorStage, EditorStageObject } from './types';
import { boundsIntersect, objectBounds, objectDimensionsAreValid } from './stageBuilderGeometry';
import { evaluateLineGeometry } from '../../simulator/stages/lineGeometryCore';
import { hiddenEditorObjectIds } from '../../simulator/stages/stageFormatCore';

export type StageBuilderValidationSeverity = 'error' | 'warning' | 'info';

export type StageBuilderValidationResult = {
  id: string;
  severity: StageBuilderValidationSeverity;
  objectIds: string[];
  message: string;
  reason: string;
  overridable: boolean;
  overridden?: boolean;
};

function labelFor(object: EditorStageObject): string {
  return object.name || object.semanticKind || object.kind;
}

function result(
  stage: EditorStage,
  id: string,
  severity: StageBuilderValidationSeverity,
  objectIds: string[],
  message: string,
  reason: string,
  overridable = severity === 'warning',
): StageBuilderValidationResult {
  return {
    id,
    severity,
    objectIds,
    message,
    reason,
    overridable,
    overridden: !!stage.metadata?.validationOverrides?.[id],
  };
}

export function validateStageBuilderStage(stage: EditorStage): StageBuilderValidationResult[] {
  const results: StageBuilderValidationResult[] = [];
  const hidden = hiddenEditorObjectIds(stage.objects);
  for (const object of stage.objects) {
    if (object.kind !== 'line') continue;
    for (const diagnostic of evaluateLineGeometry(object).diagnostics) {
      const severity = diagnostic.severity === 'notice' ? 'info' : hidden.has(object.id) && diagnostic.code !== 'unsupported-curve-version' ? 'warning' : 'error';
      results.push(result(stage, `object:${object.id}:line:${diagnostic.code}:${diagnostic.pointIndex ?? ''}`, severity, [object.id], diagnostic.message,
        hidden.has(object.id) ? 'This path is hidden and excluded from Run Test. Its authored points are retained for repair.' : 'Select the path to continue drawing, edit its nodes or choose Sharp at the affected corner.', false));
    }
  }

  if (!stage.title.trim()) {
    results.push(result(stage, 'stage:title-required', 'error', [], 'Stage title is required.', 'Stages need a title before they can be exported or tested.', false));
  }

  const floorDimensions = stage.floor?.dimensions;
  if (!stage.floor || !Array.isArray(floorDimensions) || floorDimensions.length !== 2 || floorDimensions.some((value) => !Number.isFinite(value) || value <= 0)) {
    results.push(result(stage, 'stage:floor-missing', 'error', [], 'Floor is missing or invalid.', 'Every runnable stage needs a floor with positive width and depth.', false));
  }

  const spawn = stage.objects.find((object) => object.kind === 'fossbot' && !hidden.has(object.id));
  if (!spawn) {
    results.push(result(stage, 'stage:spawn-missing', 'error', [], 'Robot spawn is missing.', 'Place a Robot Spawn so the simulator knows where FOSSBot starts.', false));
  }

  const challengeObjects = stage.objects.filter((object) => !hidden.has(object.id) && object.challenge);
  const markerOwners = new Map<string, EditorStageObject[]>();
  for (const object of challengeObjects) {
    const markerId = object.challenge?.markerId.trim() || '';
    if (!markerId || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(markerId)) {
      results.push(result(stage, `object:${object.id}:challenge-id`, 'error', [object.id], `${labelFor(object)} needs a valid stable mission ID.`, 'Mission IDs use letters, numbers, underscores, and hyphens and must survive stage revisions.', false));
      continue;
    }
    markerOwners.set(markerId, [...(markerOwners.get(markerId) || []), object]);
    if (object.challenge?.kind === 'checkpoint' && object.challenge.order !== undefined && (!Number.isInteger(object.challenge.order) || object.challenge.order < 1)) {
      results.push(result(stage, `object:${object.id}:checkpoint-order`, 'error', [object.id], `${labelFor(object)} has an invalid checkpoint order.`, 'Checkpoint order must be a positive whole number.', false));
    }
    if (object.challenge?.kind === 'collectible' && (!Number.isFinite(object.challenge.pickupRadius) || (object.challenge.pickupRadius || 0) <= 0)) {
      results.push(result(stage, `object:${object.id}:pickup-radius`, 'error', [object.id], `${labelFor(object)} has an invalid pickup radius.`, 'Collectible pickup radius must be greater than zero.', false));
    }
  }
  for (const [markerId, owners] of markerOwners) {
    if (owners.length > 1) {
      results.push(result(stage, `challenge:duplicate:${markerId}`, 'error', owners.map((object) => object.id), `Mission ID “${markerId}” is duplicated.`, 'Every enabled mission marker and tracked object needs a unique stable ID.', false));
    }
  }

  const physicalObjectCount = stage.objects.filter((object) => (object.kind === 'cube' || object.kind === 'cylinder' || object.kind === 'sphere' || object.kind === 'wedge' || object.kind === 'model') && object.collision !== 'none').length;
  if (physicalObjectCount > 50) {
    results.push(result(stage, 'stage:many-objects', 'warning', [], 'Obstacle count is above 50.', 'Large stages may be slow on older machines.'));
  }

  const visibleCameras = stage.objects.filter((object) => object.kind === 'camera' && !hidden.has(object.id));
  if (visibleCameras.length > 1) {
    results.push(result(stage, 'stage:multiple-cameras', 'warning', visibleCameras.map((object) => object.id), 'Stage has multiple cameras.', 'Run Test uses the last exported camera. Hide or delete extra cameras unless this is intentional.'));
  }

  const bounds = stage.objects
    .map((object) => ({ object, bounds: objectBounds(object) }))
    .filter((entry): entry is { object: EditorStageObject; bounds: NonNullable<ReturnType<typeof objectBounds>> } => !!entry.bounds);

  for (const { object } of bounds) {
    if (object.kind !== 'line' && !objectDimensionsAreValid(object)) {
      results.push(result(stage, `object:${object.id}:invalid-dimensions`, 'error', [object.id], `${labelFor(object)} has invalid size values.`, 'Width, height, radius, line width, and scale values must be positive.', false));
    }

    if (object.kind === 'cube' && object.semanticKind === 'ramp') {
      const angle = Math.abs(object.rampAngle ?? object.orientation?.[0] ?? 0);
      if (angle > Math.PI / 7.2) {
        results.push(result(stage, `object:${object.id}:ramp-steep`, 'warning', [object.id], `${labelFor(object)} may be too steep.`, 'Ramps above about 25° can be difficult for the robot and may make the stage frustrating.'));
      }
    }

    if (object.kind === 'model' && !object.filename.trim()) {
      results.push(result(stage, `object:${object.id}:model-source`, 'error', [object.id], `${labelFor(object)} has no model file.`, 'Import or reference an OBJ, STL, or GLB file before exporting this object.', false));
    }

    if (object.kind === 'model' && !object.immovable && object.collision !== 'convexHull') {
      results.push(result(stage, `object:${object.id}:dynamic-model-collision`, 'error', [object.id], `${labelFor(object)} needs Convex hull collision.`, 'Dynamic custom objects only move and collide reliably with Convex hull collision. Mesh and Auto are for fixed scenery; Compound convex requires a COACD asset.', false));
    }

    if (object.kind === 'light' && object.intensity < 0) {
      results.push(result(stage, `object:${object.id}:light-intensity`, 'error', [object.id], `${labelFor(object)} has negative intensity.`, 'Light intensity must be zero or positive.', false));
    }

    if (object.kind === 'camera' && (object.fov < 10 || object.fov > 120)) {
      results.push(result(stage, `object:${object.id}:camera-fov`, 'error', [object.id], `${labelFor(object)} has an out-of-range field of view.`, 'Camera FOV must be between 10 and 120 degrees.', false));
    }

    if (object.kind === 'audio') {
      const source = typeof object.source === 'string' ? object.source.trim() : '';
      if (!source) {
        results.push(result(stage, `object:${object.id}:audio-source`, 'warning', [object.id], `${labelFor(object)} has no audio source.`, 'Add a URL or file reference before expecting this audio marker to be useful.'));
      }
      if (object.volume < 0 || object.volume > 1) {
        results.push(result(stage, `object:${object.id}:audio-volume`, 'error', [object.id], `${labelFor(object)} has an out-of-range volume.`, 'Audio volume must be between 0 and 1.', false));
      }
      if (object.spatial && object.range <= 0) {
        results.push(result(stage, `object:${object.id}:audio-range`, 'error', [object.id], `${labelFor(object)} has an invalid spatial range.`, 'Spatial audio range must be greater than zero.', false));
      }
    }
  }

  // Surface patches and their small ridges/rocks are intentionally drivable
  // terrain. Their contact with a robot spawn or each other is not a blockage.
  const solidBounds = bounds.filter((entry) => entry.bounds.solid && !(
    (entry.object.kind === 'cube' && entry.object.semanticKind === 'floorMaterial' && entry.object.dimensions[1] <= 0.04)
  ));
  for (let i = 0; i < solidBounds.length; i++) {
    for (let j = i + 1; j < solidBounds.length; j++) {
      const a = solidBounds[i];
      const b = solidBounds[j];
      if (boundsIntersect(a.bounds, b.bounds, 0.001)) {
        const ids = [a.object.id, b.object.id].sort();
        results.push(result(stage, `objects:${ids[0]}:${ids[1]}:overlap`, 'warning', [], `${labelFor(a.object)} overlaps ${labelFor(b.object)}.`, 'Overlapping solid objects can cause physics surprises. Move them apart unless this is intentional.'));
      }
    }
  }

  if (spawn) {
    const spawnBounds = bounds.find((entry) => entry.object.id === spawn.id)?.bounds;
    if (spawnBounds) {
      for (const solid of solidBounds) {
        if (solid.object.id === spawn.id) continue;
        if (boundsIntersect(spawnBounds, solid.bounds, 0.02)) {
          results.push(result(stage, `object:${spawn.id}:spawn-blocked:${solid.object.id}`, 'error', [spawn.id, solid.object.id], 'Robot spawn is blocked.', `${labelFor(solid.object)} overlaps the robot start area. Move the spawn or the obstacle before testing.`, false));
        }
      }
      for (const visual of bounds.filter((entry) => !entry.bounds.solid)) {
        // Floor images are meant to lie under the robot, like a printed track.
        if (visual.object.id === spawn.id || (visual.object.kind === 'base' && visual.object.texture)) continue;
        if (boundsIntersect(spawnBounds, visual.bounds, 0.02)) {
          results.push(result(stage, `object:${spawn.id}:spawn-view-obstructed:${visual.object.id}`, 'warning', [spawn.id, visual.object.id], 'Robot spawn view may be obstructed.', `${labelFor(visual.object)} overlaps the robot start area. It will not block collision, but it may obscure the spawn view or make the start area confusing.`));
        }
      }
    }
  }

  return results;
}

export function activeValidationResults(results: StageBuilderValidationResult[]): StageBuilderValidationResult[] {
  return results.filter((item) => !(item.severity !== 'error' && item.overridable && item.overridden));
}

export function blockingValidationResults(results: StageBuilderValidationResult[]): StageBuilderValidationResult[] {
  return activeValidationResults(results).filter((item) => item.severity === 'error');
}

export function validationSummary(results: StageBuilderValidationResult[]): string {
  const active = activeValidationResults(results);
  if (active.length) return `${active.length} issue${active.length === 1 ? '' : 's'}`;
  return 'Stage looks ready';
}
