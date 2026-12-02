import { configToEditorStage, createDemoEditorStage, editorStageToRecord } from './serialize';
import { fitFloorImage } from './stageBuilderCustomObjects';
import { displayObjectType } from './stageBuilderCatalog';
import { validateStageBuilderStage } from './stageBuilderValidation';
import { baseCornerScale, resizeBaseFromCorner } from './stageBuilderFaceResize';
import { getSnapSettings } from './stageBuilderSnapping';
import { tileImageRepeat } from '../../simulator/stages/tileImage';
import type { EditorBaseObject, EditorFossbotObject } from './types';

declare const test: any, expect: any;

const image = 'data:image/png;base64,iVBORw0KGgo=';

test('a floor image saves as a textured base tile and reopens from the stage JSON alone', () => {
  const stage = createDemoEditorStage();
  const tile: EditorBaseObject = { id: 'img', kind: 'base', name: 'track', position: [0.5, 0, -1], dimensions: [4, 2], color: '#ffffff', texture: image, tile: [1, 0.5] };
  stage.objects.push(tile);
  const record = editorStageToRecord(stage);
  expect(record.config).toContainEqual(expect.objectContaining({ type: 'base', position: [0.5, -1], dimensions: [4, 2], texture: image, tile: [1, 0.5] }));
  const restored = configToEditorStage({ ...record, editor: undefined }).objects.find(object => object.kind === 'base' && object.texture);
  expect(restored).toMatchObject({ position: [0.5, 0, -1], dimensions: [4, 2], texture: image, tile: [1, 0.5] });
  expect(displayObjectType(restored!)).toBe('Floor image');
});

test('untiled images stretch once and tiles repeat by size', () => {
  expect(tileImageRepeat([4, 2])).toEqual([1, 1]);
  expect(tileImageRepeat([4, 2], [1, 0.5])).toEqual([4, 4]);
  expect(tileImageRepeat([4, 2], [0, 1])).toEqual([1, 1]);
});

test('uploaded images fill the floor without changing their shape', () => {
  expect(fitFloorImage(2000, 1000, [10, 10])).toEqual([10, 5]);
  expect(fitFloorImage(1000, 2000, [10, 10])).toEqual([5, 10]);
  expect(fitFloorImage(1000, 1000, [6, 3])).toEqual([3, 3]);
});

test('a floor image under the robot spawn is not a warning, a plain floor marker still is', () => {
  const stage = createDemoEditorStage();
  stage.objects = stage.objects.filter(object => object.kind === 'fossbot');
  const spawn = stage.objects[0] as EditorFossbotObject;
  const marker: EditorBaseObject = { id: 'marker', kind: 'base', name: 'marker', position: [...spawn.position] as [number, number, number], dimensions: [2, 2], color: '#ff0000' };
  const warnings = (objects: EditorBaseObject[]) => validateStageBuilderStage({ ...stage, objects: [spawn, ...objects] }).filter(item => item.id.includes('spawn-view-obstructed'));
  expect(warnings([{ ...marker, texture: image }])).toEqual([]);
  expect(warnings([marker])).toHaveLength(1);
});

test('dragging a corner scales the image in proportion and keeps the opposite corner fixed', () => {
  const tile: EditorBaseObject = { id: 'img', kind: 'base', name: 'track', position: [1, 0, 1], dimensions: [4, 2], color: '#ffffff', texture: image };
  // The right-front corner sits at (3, 2); the fixed left-back corner at (-1, 0).
  const scale = baseCornerScale(tile, 'right-front', 5, 3);
  expect(scale).toBeCloseTo(1.5);
  const next = resizeBaseFromCorner(tile, 'right-front', scale, getSnapSettings('off', 'off'));
  expect(next.dimensions).toEqual([6, 3]);
  expect(next.position).toEqual([2, 0, 1.5]);
  expect(resizeBaseFromCorner(tile, 'left-back', -2, getSnapSettings('off', 'off')).dimensions[0]).toBeGreaterThan(0);
});
