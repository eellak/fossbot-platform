import { StageLineControls, type LineEditorActions } from './StageLineControls';
import React from 'react';
import { Object3D } from 'three';
import { freeLabelOrientation } from '../../simulator/stages/labelAttachment';
import {
  Accordion, AccordionDetails, AccordionSummary, Alert, Box, Button, Checkbox, FormControlLabel,
  MenuItem, Popover, Stack, Switch, TextField, Typography,
} from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { Sketch } from '@uiw/react-color';
import type { EditorCameraObject, EditorStageObject, StageAudioSourceType, StageLabelAttachment, StageLabelFace, StageLightSubtype, StageModelCollisionMode, StageSemanticKind, Vec2, Vec3 } from './types';
import { displayObjectType, STAGE_OBJECT_CATALOG } from './stageBuilderCatalog';
import { applyAttachedLabelTransform, canAttachLabelTo, defaultLabelAttachment, freeLabelRotation } from './stageBuilderLabelPlacement';
import { useEditorTheme } from './stageBuilderEditorTheme';
import { StageBuilderNumberField } from './StageBuilderNumberField';
import { CUSTOM_OBJECT_FIT_PRESETS, CUSTOM_OBJECT_MIN_SCALE, CUSTOM_OBJECT_SCALE_STEP } from './stageBuilderCustomObjects';

function num(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function supportsColor(object: EditorStageObject): object is Extract<EditorStageObject, { color: string }> {
  return object.kind === 'base' || object.kind === 'cube' || object.kind === 'cylinder' || object.kind === 'sphere' || object.kind === 'wedge' || object.kind === 'arrow' || object.kind === 'line' || object.kind === 'text' || object.kind === 'light' || (object.kind === 'model' && object.format !== 'glb');
}

function supportsAppearance(object: EditorStageObject): boolean {
  return supportsColor(object);
}

function updateVec3(vec: Vec3, index: number, value: unknown): Vec3 {
  const next: Vec3 = [...vec] as Vec3;
  next[index] = num(value, vec[index]);
  return next;
}

function updateVec2(vec: Vec2, index: number, value: unknown): Vec2 {
  const next: Vec2 = [...vec] as Vec2;
  next[index] = num(value, vec[index]);
  return next;
}

function deg(rad: number): number {
  return Number((rad * 180 / Math.PI).toFixed(2));
}

function rad(degValue: number): number {
  return degValue * Math.PI / 180;
}

function labelStyle(object: Extract<EditorStageObject, { kind: 'text' }>) {
  return {
    backgroundVisible: object.style?.backgroundVisible ?? true,
    backgroundSize: object.style?.backgroundSize || [object.scale, object.scale * 0.3125] as [number, number],
    backgroundColor: object.style?.backgroundColor || '#ffffff',
    backgroundOpacity: object.style?.backgroundOpacity ?? 0.9,
    borderVisible: object.style?.borderVisible ?? true,
    borderColor: object.style?.borderColor || '#0f172a',
    borderWidth: object.style?.borderWidth ?? 8,
    fontSize: object.style?.fontSize ?? 56,
  };
}

function collisionEnabled(object: Extract<EditorStageObject, { kind: 'cube' | 'cylinder' | 'sphere' | 'wedge' | 'model' }>): boolean {
  return object.collision !== 'none';
}

function modelCollisionMode(object: Extract<EditorStageObject, { kind: 'model' }>): StageModelCollisionMode {
  return object.collision || 'auto';
}

function minPositive(value: unknown, fallback = 0.01, minimum = 0.01): number {
  return Math.max(minimum, num(value, fallback));
}

function clamp01(value: unknown, fallback: number): number {
  return Math.min(1, Math.max(0, num(value, fallback)));
}

function resolveAudioPreviewUrl(source: string, sourceType: StageAudioSourceType): string | null {
  const trimmed = source.trim();
  if (!trimmed) return null;
  if (/^(https?:|data:|blob:)/.test(trimmed)) return trimmed;
  if (trimmed.startsWith('/js-simulator/')) return `/simulator${trimmed.slice('/js-simulator'.length)}`;
  if (trimmed.startsWith('js-simulator/')) return `/simulator/${trimmed.slice('js-simulator/'.length)}`;
  if (trimmed.startsWith('/')) return trimmed;
  return sourceType === 'file' ? `/simulator/${trimmed}` : trimmed;
}

const COLOR_PRESETS = [
  '#4D4D4D', '#999999', '#FFFFFF', '#F44E3B', '#FE9200', '#FCDC00',
  '#DBDF00', '#A4DD00', '#68CCCA', '#73D8FF', '#AEA1FF', '#FDA1FF',
  '#333333', '#808080', '#CCCCCC', '#D33115', '#E27300', '#FCC400',
  '#B0BC00', '#68BC00', '#16A5A5', '#009CE0', '#7B64FF', '#FA28FF',
  '#000000', '#666666', '#B3B3B3', '#9F0500', '#C45100', '#FB9E00',
  '#808900', '#194D33', '#0C797D', '#0062B1', '#653294', '#AB149E',
];

let colorParserCanvas: HTMLCanvasElement | null = null;

function channelToHex(channel: number): string {
  return channel.toString(16).padStart(2, '0');
}

function normalizeHexColor(value: string): string | null {
  const match = value.match(/^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/);
  if (!match) return null;
  const hex = match[1].length === 3 ? match[1].split('').map((char) => char + char).join('') : match[1];
  return `#${hex.toLowerCase()}`;
}

function cssColorToHex(value: string): string | null {
  if (typeof document === 'undefined') return null;

  const canvas = colorParserCanvas || (colorParserCanvas = document.createElement('canvas'));
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  try {
    ctx.fillStyle = '#000001';
    ctx.fillStyle = value;
    const first = String(ctx.fillStyle);
    ctx.fillStyle = '#000002';
    ctx.fillStyle = value;
    const second = String(ctx.fillStyle);
    if (first === '#000001' && second === '#000002') return null;

    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = first;
    ctx.fillRect(0, 0, 1, 1);
    const [red, green, blue] = ctx.getImageData(0, 0, 1, 1).data;
    return `#${channelToHex(red)}${channelToHex(green)}${channelToHex(blue)}`;
  } catch {
    return null;
  }
}

function normalizeColorValue(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  return normalizeHexColor(trimmed) || cssColorToHex(trimmed);
}

function colorInputValue(value: string): string {
  return normalizeColorValue(value) || '#ffffff';
}

export interface StageInspectorProps extends LineEditorActions {
  object: EditorStageObject | null;
  selectedCount?: number;
  advancedOpen?: boolean;
  onAdvancedOpenChange?: (open: boolean) => void;
  onChange: (object: EditorStageObject) => void;
  onObjectPreview?: (object: EditorStageObject | null) => void;
  objects?: EditorStageObject[];
  onLookThroughCamera?: (camera: EditorCameraObject) => void;
  /** Moves to the top view with resize handles until Done. */
  onEditFloorImage?: (id: string) => void;
  // Kept for deprecated drawer callers; deletion now lives outside the inspector body.
  onDelete?: (id: string) => void;
}

const commonNumberProps = { type: 'number', size: 'small' as const, fullWidth: true, inputProps: { step: 0.1 } };
const commonFieldProps = { size: 'small' as const, fullWidth: true };
function modelScaleForFit(object: Extract<EditorStageObject, { kind: 'model' }>, targetMeters: number): number {
  const dimensions = object.nativeDimensions || [1, 1, 1];
  const maxDimension = Math.max(...dimensions);
  return maxDimension > 0 ? Number((targetMeters / maxDimension).toPrecision(6)) : object.scale;
}

function modelDimensionsLabel(object: Extract<EditorStageObject, { kind: 'model' }>): string {
  const dimensions = object.nativeDimensions || [1, 1, 1];
  return dimensions.map((value) => `${(value * object.scale).toFixed(3)} m`).join(' × ');
}

function FieldRow({ label, children, align = 'center', noPadding = false }: { label: string; children: React.ReactNode; align?: 'center' | 'start'; noPadding?: boolean }) {
  const { colors: editorColors, type: editorType } = useEditorTheme();
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: '96px minmax(0, 1fr)', gap: 0.75, alignItems: align, px: noPadding ? 0 : 1.25, py: noPadding ? 0 : 0.5 }}>
      <Typography variant="body2" sx={{ ...editorType.body, color: editorColors.textMuted, lineHeight: 1.2 }}>{label}</Typography>
      <Box sx={{ minWidth: 0 }}>{children}</Box>
    </Box>
  );
}

function FullRow({ children }: { children: React.ReactNode }) {
  return <Box sx={{ px: 1.25, py: 0.75 }}>{children}</Box>;
}

function InlineFields({ children }: { children: React.ReactNode }) {
  return (
    <Stack direction="row" spacing={0.75} sx={{ minWidth: 0, '& > *': { flex: 1, minWidth: 0 } }}>
      {children}
    </Stack>
  );
}

function Section({ title, children, meta, defaultExpanded = true, expanded, onChange }: { title: string; children: React.ReactNode; meta?: string; defaultExpanded?: boolean; expanded?: boolean; onChange?: (open: boolean) => void }) {
  const { colors: editorColors, type: editorType } = useEditorTheme();
  return (
    <Accordion defaultExpanded={expanded === undefined ? defaultExpanded : undefined} expanded={expanded} onChange={(_, open) => onChange?.(open)} disableGutters square>
      <AccordionSummary expandIcon={<ExpandMoreIcon sx={{ width: 18, height: 18, color: editorColors.textMuted }} />}>
        <Stack direction="row" spacing={1} alignItems="center" sx={{ minWidth: 0, width: '100%' }}>
          <Typography variant="caption" noWrap sx={{ ...editorType.sectionLabel, color: editorColors.textStrong }}>{title}</Typography>
          {meta && <Typography variant="caption" noWrap sx={{ ...editorType.caption, ml: 'auto' }}>{meta}</Typography>}
        </Stack>
      </AccordionSummary>
      <AccordionDetails>
        <Box sx={{ py: 0.5 }}>{children}</Box>
      </AccordionDetails>
    </Accordion>
  );
}

function EnabledSwitch({ checked, disabled, onChange }: { checked: boolean; disabled?: boolean; onChange?: (checked: boolean) => void }) {
  return <Switch size="small" checked={checked} disabled={disabled} onChange={(event) => onChange?.(event.target.checked)} />;
}

export function ColorPickerField({ value, disabled, onChange, onPreview, pickerAriaLabel = 'Colour picker', valueAriaLabel = 'Colour value' }: {
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void;
  onPreview?: (value: string | null) => void;
  pickerAriaLabel?: string;
  valueAriaLabel?: string;
}) {
  const { colors } = useEditorTheme();
  const [anchor, setAnchor] = React.useState<HTMLElement | null>(null);
  const [draft, setDraft] = React.useState(colorInputValue(value));
  const original = React.useRef(value);
  const previewRef = React.useRef(onPreview);
  previewRef.current = onPreview;
  React.useEffect(() => () => { previewRef.current?.(null); }, []);
  const close = () => { onPreview?.(null); setAnchor(null); };
  const preview = (next: string) => {
    setDraft(next);
    const valid = normalizeColorValue(next);
    if (valid) onPreview?.(valid);
  };
  const valid = normalizeColorValue(draft);
  return <>
    <Button size="small" variant="outlined" disabled={disabled} aria-label={pickerAriaLabel} aria-haspopup="dialog" aria-expanded={!!anchor}
      onClick={(event) => { original.current = value; setDraft(colorInputValue(value)); setAnchor(event.currentTarget); }}
      sx={{ justifyContent: 'flex-start', gap: 0.75, width: '100%', minHeight: 32, height: 32, px: 0.5, py: 0.5, borderRadius: 0.75, color: colors.text, borderColor: colors.border, '&:hover': { borderColor: colors.borderStrong } }}>
      <Box component="span" sx={{ width: 22, height: 22, flexShrink: 0, borderRadius: 0.5, bgcolor: value, boxShadow: `inset 0 0 0 1px ${colors.border}` }} />
      <Box component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{colorInputValue(value)}</Box>
    </Button>
    <Popover open={!!anchor} anchorEl={anchor} onClose={close} anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}>
      <Stack role="dialog" aria-label={pickerAriaLabel} spacing={1.5} sx={{ p: 2, width: 256, maxHeight: 'calc(100dvh - 32px)', overflow: 'auto', boxSizing: 'border-box', bgcolor: colors.panel, color: colors.text }}>
        <Typography variant="subtitle2">Choose colour</Typography>
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 0.5 }}>
          {COLOR_PRESETS.map(color => <Button key={color} aria-label={`Colour ${color}`} onClick={() => preview(color)} sx={{ minWidth: 0, minHeight: 28, height: 28, bgcolor: color, border: `1px solid ${colors.borderStrong}`, '&:hover': { bgcolor: color, outline: `2px solid ${colors.accent}` }, '&:focus-visible': { outline: `2px solid ${colors.accent}` } }} />)}
        </Box>
        <Sketch color={valid || colorInputValue(value)} width={224} disableAlpha editableDisable={false} presetColors={false} onChange={color => preview(color.hex)} style={{ background: colors.panel, boxShadow: 'none' }} />
        <TextField autoFocus sx={{ '& .MuiInputBase-root': { color: colors.text }, '& .MuiInputLabel-root, & .MuiFormHelperText-root': { color: colors.textMuted }, '& .MuiOutlinedInput-notchedOutline': { borderColor: colors.border } }} size="small" label="Colour value" inputProps={{ 'aria-label': valueAriaLabel }} value={draft} error={!valid} helperText={!valid ? 'Enter a hex colour, for example #ff8800.' : 'Preview only until you apply.'} onChange={event => preview(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && valid) { close(); if (valid !== colorInputValue(original.current)) onChange(valid); } }} />
        <Stack direction="row" spacing={1} justifyContent="flex-end">
          <Button onClick={close}>Cancel</Button>
          <Button variant="contained" disabled={!valid} onClick={() => { close(); if (valid && valid !== colorInputValue(original.current)) onChange(valid); }}>Apply</Button>
        </Stack>
      </Stack>
    </Popover>
  </>;
}

export function StageInspector({ object, selectedCount = object ? 1 : 0, advancedOpen = false, onAdvancedOpenChange, onChange, onObjectPreview, objects = [], onLookThroughCamera, onEditFloorImage, lineOperation, onLineOperationChange, onDeleteLine, onLinePreview }: StageInspectorProps) {
  const { colors: editorColors, type: editorType } = useEditorTheme();
  const audioPreviewRef = React.useRef<HTMLAudioElement | null>(null);
  const [audioPreviewPlaying, setAudioPreviewPlaying] = React.useState(false);
  const [audioPreviewError, setAudioPreviewError] = React.useState<string | null>(null);
  const stopAudioPreview = React.useCallback(() => {
    if (audioPreviewRef.current) {
      audioPreviewRef.current.pause();
      audioPreviewRef.current.currentTime = 0;
      audioPreviewRef.current.onended = null;
      audioPreviewRef.current.onerror = null;
    }
    audioPreviewRef.current = null;
    setAudioPreviewPlaying(false);
  }, []);
  const testAudioPreview = React.useCallback((source: string, sourceType: StageAudioSourceType, volume: number) => {
    const url = resolveAudioPreviewUrl(source, sourceType);
    setAudioPreviewError(null);
    if (!url) {
      setAudioPreviewError('Add an audio source before testing.');
      return;
    }
    stopAudioPreview();
    const preview = new Audio(url);
    preview.volume = clamp01(volume, 0.8);
    preview.onended = () => {
      if (audioPreviewRef.current === preview) {
        audioPreviewRef.current = null;
        setAudioPreviewPlaying(false);
      }
    };
    preview.onerror = () => {
      if (audioPreviewRef.current !== preview) return;
      audioPreviewRef.current = null;
      setAudioPreviewPlaying(false);
      setAudioPreviewError('Could not load this audio source. Check the path, file type, or CORS settings.');
    };
    audioPreviewRef.current = preview;
    setAudioPreviewPlaying(true);
    preview.play().catch((error) => {
      if (audioPreviewRef.current !== preview) return;
      console.warn('[stage-builder] audio preview failed', error);
      audioPreviewRef.current = null;
      setAudioPreviewPlaying(false);
      setAudioPreviewError('Could not play this audio source. Check the path, file type, or browser audio permissions.');
    });
  }, [stopAudioPreview]);
  React.useEffect(() => stopAudioPreview, [stopAudioPreview]);
  React.useEffect(() => { stopAudioPreview(); }, [object?.id, object?.kind === 'audio' ? object.source : null, object?.kind === 'audio' ? object.sourceType : null, stopAudioPreview]);

  if (!object) {
    return <FullRow><Alert severity="info">Select an object in the viewport or Scene hierarchy to inspect it.</Alert></FullRow>;
  }

  const set = (patch: Partial<EditorStageObject>) => onChange({ ...object, ...patch } as EditorStageObject);
  const locked = !!object.locked;
  const role = object.semanticKind || (object.kind === 'fossbot' ? 'robotSpawn' : undefined);
  const challengeKind = role === 'robotSpawn' ? 'spawn'
    : role === 'target' ? 'target'
      : role === 'checkpoint' ? 'checkpoint'
        : role === 'dangerZone' ? 'danger_zone'
          : role === 'sensorZone' ? 'sensor_region'
            : role === 'collectible' ? 'collectible'
              : role === 'pushObject' ? 'push_object'
                : role === 'targetZone' ? 'target_zone'
                  : null;

  const changeAttachment = (attachment?: StageLabelAttachment) => {
    if (object.kind !== 'text') return;
    const source = attachment ?? object.attachment;
    const parent = source && objects.find(item => item.id === source.parentId);
    const next = { ...object, parentId: attachment?.parentId, attachment, onFloor: false };
    if (parent && source) {
      const pose = new Object3D();
      applyAttachedLabelTransform(pose, source, parent);
      next.position = pose.position.toArray() as Vec3;
      if (!attachment) next.orientation = [pose.rotation.x, pose.rotation.y, pose.rotation.z];
    }
    onChange(next);
  };
  const setRotationY = (degrees: number) => {
    const rotationY = rad(degrees);
    if (object.kind === 'cube' || object.kind === 'wedge' || object.kind === 'arrow' || object.kind === 'model') {
      const orientation = object.orientation ? [object.orientation[0], rotationY, object.orientation[2]] as Vec3 : undefined;
      onChange({ ...object, rotationY, orientation });
    } else if ('rotationY' in object) set({ rotationY } as Partial<EditorStageObject>);
  };

  return (
    <Stack spacing={0} sx={{ color: editorColors.text }}>
      <Section title="Object" meta={`${displayObjectType(object)}${selectedCount > 1 ? ` · ${selectedCount} selected` : ''}${locked ? ' · Locked' : ''}`}>
        <FieldRow label="Name">
          <TextField {...commonFieldProps} value={object.name} disabled={locked} inputProps={{ 'aria-label': 'Object name' }} onChange={(event) => set({ name: event.target.value } as Partial<EditorStageObject>)} />
        </FieldRow>
        <FieldRow label="Geometry">
          <Typography variant="body2" aria-label="Object geometry">{displayObjectType({ ...object, semanticKind: undefined })}</Typography>
        </FieldRow>
        <FieldRow label="State">
          <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', rowGap: 0.25 }}>
            <FormControlLabel control={<EnabledSwitch checked={!!object.hidden} onChange={(checked) => set({ hidden: checked } as Partial<EditorStageObject>)} />} label="Hidden" />
            <FormControlLabel control={<EnabledSwitch checked={!!object.locked} onChange={(checked) => set({ locked: checked } as Partial<EditorStageObject>)} />} label="Locked" />
            <Typography variant="caption">Hidden objects and their attachments stay editable. They are excluded from simulation rendering, collisions and sensor effects.</Typography>
          </Stack>
        </FieldRow>
        <FieldRow label="Role">
          <TextField {...commonFieldProps} select value={role || ''} disabled={locked || (object.kind === 'cube' && Number.isInteger(object.floorMaterialCode))} inputProps={{ 'aria-label': 'Category or role' }} onChange={(event) => {
            const semanticKind = event.target.value as StageSemanticKind;
            const kind = semanticKind === 'robotSpawn' ? 'spawn'
              : semanticKind === 'target' ? 'target'
                : semanticKind === 'checkpoint' ? 'checkpoint'
                  : semanticKind === 'dangerZone' ? 'danger_zone'
                    : semanticKind === 'sensorZone' ? 'sensor_region'
                      : semanticKind === 'collectible' ? 'collectible'
                        : semanticKind === 'pushObject' ? 'push_object'
                          : semanticKind === 'targetZone' ? 'target_zone'
                            : null;
            set({
              semanticKind,
              challenge: kind ? {
                markerId: object.challenge?.markerId || object.id,
                kind,
                order: kind === 'checkpoint' ? object.challenge?.order ?? 1 : undefined,
                pickupRadius: kind === 'collectible' ? object.challenge?.pickupRadius ?? 0.28 : undefined,
              } : undefined,
            } as Partial<EditorStageObject>);
          }}>
            <MenuItem value="">Object</MenuItem>
            {STAGE_OBJECT_CATALOG.filter((item) => (item.placeable && item.id !== 'floorImage') || item.id === role).map((item) => <MenuItem key={item.id} value={item.id}>{item.label}</MenuItem>)}
          </TextField>
        </FieldRow>
        {object.kind === 'cube' && Number.isInteger(object.floorMaterialCode) && <FullRow>
          <Alert severity="info" sx={{ py: 0 }}>Sensor label {object.floorMaterialCode}: {['smooth tile', 'carpet', 'rough mat', 'dirt and small rocks'][object.floorMaterialCode!] || 'floor material'}. Surface texture follows this patch when you move or resize it.</Alert>
        </FullRow>}
        {challengeKind && <FieldRow label="Mission ID">
          <TextField {...commonFieldProps} value={object.challenge?.markerId || object.id} disabled={locked} inputProps={{ 'aria-label': 'Stable mission ID' }} onChange={(event) => set({ challenge: { markerId: event.target.value, kind: challengeKind, order: object.challenge?.order, pickupRadius: object.challenge?.pickupRadius } } as Partial<EditorStageObject>)} />
        </FieldRow>}
        {challengeKind === 'checkpoint' && <FieldRow label="Order">
          <StageBuilderNumberField {...commonNumberProps} disabled={locked} inputProps={{ min: 1, step: 1, 'aria-label': 'Checkpoint order' }} value={object.challenge?.order ?? 1} onChange={(event) => set({ challenge: { markerId: object.challenge?.markerId || object.id, kind: 'checkpoint', order: Math.max(1, Math.round(num(event.target.value, object.challenge?.order || 1))) } } as Partial<EditorStageObject>)} />
        </FieldRow>}
        {challengeKind === 'collectible' && <FieldRow label="Pickup radius">
          <StageBuilderNumberField {...commonNumberProps} disabled={locked} inputProps={{ min: 0.05, step: 0.05, 'aria-label': 'Collectible pickup radius' }} value={object.challenge?.pickupRadius ?? 0.28} onChange={(event) => set({ challenge: { markerId: object.challenge?.markerId || object.id, kind: 'collectible', pickupRadius: minPositive(event.target.value, object.challenge?.pickupRadius || 0.28, 0.05) } } as Partial<EditorStageObject>)} />
        </FieldRow>}
      </Section>

      <Section title={object.kind === 'line' ? 'Path' : 'Transform'}>
        {object.kind === 'base' && (
          <FieldRow label="Position">
            <InlineFields>
              <StageBuilderNumberField axis="X" {...commonNumberProps} disabled={locked} value={object.position[0]} onChange={(event) => set({ position: updateVec3(object.position, 0, event.target.value) } as Partial<EditorStageObject>)} />
              <StageBuilderNumberField axis="Z" {...commonNumberProps} disabled={locked} value={object.position[2]} onChange={(event) => set({ position: updateVec3(object.position, 2, event.target.value) } as Partial<EditorStageObject>)} />
            </InlineFields>
          </FieldRow>
        )}

        {object.kind === 'text' && object.attachment && (
          <>
            <FieldRow label="Surface position">
              <InlineFields>
                <StageBuilderNumberField label="U" {...commonNumberProps} disabled={locked} value={object.attachment.offset[0]} onChange={(event) => changeAttachment({ ...object.attachment!, offset: [num(event.target.value, object.attachment!.offset[0]), object.attachment!.offset[1]] })} />
                <StageBuilderNumberField label="V" {...commonNumberProps} disabled={locked} value={object.attachment.offset[1]} onChange={(event) => changeAttachment({ ...object.attachment!, offset: [object.attachment!.offset[0], num(event.target.value, object.attachment!.offset[1])] })} />
              </InlineFields>
            </FieldRow>
            <FieldRow label="Rotation">
              <StageBuilderNumberField {...commonNumberProps} disabled={locked} value={deg(object.attachment.rotation)} inputProps={{ step: 1, 'aria-label': 'Attached label rotation' }} onChange={(event) => changeAttachment({ ...object.attachment!, rotation: rad(num(event.target.value, deg(object.attachment!.rotation))) })} />
            </FieldRow>
          </>
        )}

        {object.kind !== 'base' && 'position' in object && !(object.kind === 'text' && object.attachment) && (
          <FieldRow label="Position">
            <InlineFields>
              <StageBuilderNumberField axis="X" {...commonNumberProps} disabled={locked} value={object.position[0]} onChange={(event) => set({ position: updateVec3(object.position, 0, event.target.value) } as Partial<EditorStageObject>)} />
              <StageBuilderNumberField axis="Y" {...commonNumberProps} disabled={locked} value={object.position[1]} onChange={(event) => set({ position: updateVec3(object.position, 1, event.target.value) } as Partial<EditorStageObject>)} />
              <StageBuilderNumberField axis="Z" {...commonNumberProps} disabled={locked} value={object.position[2]} onChange={(event) => set({ position: updateVec3(object.position, 2, event.target.value) } as Partial<EditorStageObject>)} />
            </InlineFields>
          </FieldRow>
        )}

        {object.kind === 'text' && !object.attachment && (
          <FieldRow label="Rotation">
            <InlineFields>
              {(['X', 'Y', 'Z'] as const).map((axis, index) => {
                const orientation = freeLabelOrientation(object);
                return <StageBuilderNumberField key={axis} axis={axis} {...commonNumberProps} disabled={locked} value={deg(orientation[index])}
                  inputProps={{ step: 1, 'aria-label': `Label rotation ${axis}` }}
                  onChange={event => onChange({ ...object, ...freeLabelRotation(object, updateVec3(orientation, index, rad(num(event.target.value, deg(orientation[index]))))) })} />;
              })}
            </InlineFields>
          </FieldRow>
        )}

        {(object.kind === 'cube' || object.kind === 'wedge' || object.kind === 'arrow') && (
          <FieldRow label="Rotation">
            <InlineFields>
              <StageBuilderNumberField axis="X" {...commonNumberProps} disabled={locked} value={deg(object.orientation?.[0] || 0)} onChange={(event) => {
                const x = rad(num(event.target.value, deg(object.orientation?.[0] || 0)));
                onChange(object.kind === 'cube'
                  ? { ...object, orientation: [x, object.orientation?.[1] || object.rotationY, object.orientation?.[2] || 0], rampAngle: object.semanticKind === 'ramp' ? x : object.rampAngle }
                  : { ...object, orientation: [x, object.orientation?.[1] || object.rotationY, object.orientation?.[2] || 0] });
              }} />
              <StageBuilderNumberField axis="Y" {...commonNumberProps} disabled={locked} value={deg(object.rotationY)} onChange={(event) => setRotationY(num(event.target.value, deg(object.rotationY)))} />
              <StageBuilderNumberField axis="Z" {...commonNumberProps} disabled={locked} value={deg(object.orientation?.[2] || 0)} onChange={(event) => onChange({ ...object, orientation: [object.orientation?.[0] || 0, object.orientation?.[1] || object.rotationY, rad(num(event.target.value, deg(object.orientation?.[2] || 0)))] })} />
            </InlineFields>
          </FieldRow>
        )}

        {object.kind === 'fossbot' && (
          <FieldRow label="Rotation">
            <InlineFields>
              <StageBuilderNumberField axis="Y" {...commonNumberProps} disabled={locked} value={deg(object.rotationY)} onChange={(event) => setRotationY(num(event.target.value, deg(object.rotationY)))} />
            </InlineFields>
          </FieldRow>
        )}

        {object.kind === 'model' && (
          <FieldRow label="Rotation">
            <InlineFields>
              <StageBuilderNumberField axis="X" {...commonNumberProps} disabled={locked} value={deg(object.orientation?.[0] || 0)} onChange={(event) => onChange({ ...object, orientation: [rad(num(event.target.value, deg(object.orientation?.[0] || 0))), object.orientation?.[1] || object.rotationY, object.orientation?.[2] || 0] })} />
              <StageBuilderNumberField axis="Y" {...commonNumberProps} disabled={locked} value={deg(object.rotationY)} onChange={(event) => setRotationY(num(event.target.value, deg(object.rotationY)))} />
              <StageBuilderNumberField axis="Z" {...commonNumberProps} disabled={locked} value={deg(object.orientation?.[2] || 0)} onChange={(event) => onChange({ ...object, orientation: [object.orientation?.[0] || 0, object.orientation?.[1] || object.rotationY, rad(num(event.target.value, deg(object.orientation?.[2] || 0)))] })} />
            </InlineFields>
          </FieldRow>
        )}

        {object.kind === 'light' && (object.subtype === 'directional' || object.subtype === 'spot') && (
          <FieldRow label="Rotation">
            <InlineFields>
              <StageBuilderNumberField axis="Y" {...commonNumberProps} disabled={locked} value={deg(object.rotationY)} onChange={(event) => set({ rotationY: rad(num(event.target.value, deg(object.rotationY))) } as Partial<EditorStageObject>)} />
            </InlineFields>
          </FieldRow>
        )}

        {object.kind === 'base' && (
          <>
            <FieldRow label="Scale">
              <InlineFields>
                <StageBuilderNumberField axis="X" {...commonNumberProps} disabled={locked} value={object.dimensions[0]} onChange={(event) => onChange({ ...object, dimensions: [minPositive(event.target.value, object.dimensions[0]), object.dimensions[1]] })} />
                <StageBuilderNumberField axis="Z" {...commonNumberProps} disabled={locked} value={object.dimensions[1]} onChange={(event) => onChange({ ...object, dimensions: [object.dimensions[0], minPositive(event.target.value, object.dimensions[1])] })} />
              </InlineFields>
            </FieldRow>
            {object.texture && (
              <FieldRow label="Image">
                <Stack direction="row" spacing={1} alignItems="center">
                  {onEditFloorImage && <Button size="small" variant="outlined" disabled={locked} onClick={() => onEditFloorImage(object.id)}>Edit image</Button>}
                  <FormControlLabel control={<Checkbox checked={!!object.tile} disabled={locked} onChange={(event) => onChange({ ...object, tile: event.target.checked ? [object.dimensions[0] / 2, object.dimensions[1] / 2] : undefined })} />} label="Tile" />
                </Stack>
              </FieldRow>
            )}
            {object.texture && object.tile && (
              <FieldRow label="Tile size">
                <InlineFields>
                  <StageBuilderNumberField axis="X" {...commonNumberProps} disabled={locked} inputProps={{ min: 0.05, step: 0.05, 'aria-label': 'Image tile width' }} value={object.tile[0]} onChange={(event) => onChange({ ...object, tile: [minPositive(event.target.value, object.tile![0], 0.05), object.tile![1]] })} />
                  <StageBuilderNumberField axis="Z" {...commonNumberProps} disabled={locked} inputProps={{ min: 0.05, step: 0.05, 'aria-label': 'Image tile depth' }} value={object.tile[1]} onChange={(event) => onChange({ ...object, tile: [object.tile![0], minPositive(event.target.value, object.tile![1], 0.05)] })} />
                </InlineFields>
              </FieldRow>
            )}
            {['target', 'checkpoint', 'dangerZone', 'sensorZone', 'targetZone'].includes(object.semanticKind || '') && <FullRow><Alert severity="info">Challenge markers export with stable IDs and world-coordinate bounds for mission rules.</Alert></FullRow>}
          </>
        )}

        {(object.kind === 'cube' || object.kind === 'wedge') && (
          <FieldRow label="Scale">
            <InlineFields>
              <StageBuilderNumberField axis="X" {...commonNumberProps} disabled={locked} value={object.dimensions[0]} onChange={(event) => onChange({ ...object, dimensions: updateVec3(object.dimensions, 0, minPositive(event.target.value, object.dimensions[0])) })} />
              <StageBuilderNumberField axis="Y" {...commonNumberProps} disabled={locked} value={object.dimensions[1]} onChange={(event) => onChange({ ...object, dimensions: updateVec3(object.dimensions, 1, minPositive(event.target.value, object.dimensions[1])) })} />
              <StageBuilderNumberField axis="Z" {...commonNumberProps} disabled={locked} value={object.dimensions[2]} onChange={(event) => onChange({ ...object, dimensions: updateVec3(object.dimensions, 2, minPositive(event.target.value, object.dimensions[2])) })} />
            </InlineFields>
          </FieldRow>
        )}

        {object.kind === 'sphere' && (
          <FieldRow label="Diameter">
            <StageBuilderNumberField {...commonNumberProps} disabled={locked} value={object.dimensions[0]} onChange={(event) => onChange({ ...object, dimensions: [minPositive(event.target.value, object.dimensions[0])] })} />
          </FieldRow>
        )}

        {object.kind === 'arrow' && (
          <FieldRow label="Scale">
            <InlineFields>
              <StageBuilderNumberField axis="X" {...commonNumberProps} disabled={locked} value={object.dimensions[0]} onChange={(event) => onChange({ ...object, dimensions: [minPositive(event.target.value, object.dimensions[0]), object.dimensions[1], object.dimensions[2]] })} />
              <StageBuilderNumberField axis="Y" {...commonNumberProps} disabled={locked} value={object.dimensions[2]} inputProps={{ step: 0.01, min: 0.002, 'aria-label': 'Arrow thickness' }} onChange={(event) => onChange({ ...object, dimensions: [object.dimensions[0], object.dimensions[1], minPositive(event.target.value, object.dimensions[2], 0.002)] })} />
              <StageBuilderNumberField axis="Z" {...commonNumberProps} disabled={locked} value={object.dimensions[1]} onChange={(event) => onChange({ ...object, dimensions: [object.dimensions[0], minPositive(event.target.value, object.dimensions[1]), object.dimensions[2]] })} />
            </InlineFields>
          </FieldRow>
        )}

        {object.kind === 'cylinder' && (
          <>
            <FieldRow label="Scale">
              <InlineFields>
                <StageBuilderNumberField label="Top" {...commonNumberProps} disabled={locked} value={object.dimensions[0]} onChange={(event) => onChange({ ...object, dimensions: [Math.max(0, num(event.target.value, object.dimensions[0])), object.dimensions[1], object.dimensions[2], object.dimensions[3]] })} />
                <StageBuilderNumberField label="Height" {...commonNumberProps} disabled={locked} value={object.dimensions[2]} onChange={(event) => onChange({ ...object, dimensions: [object.dimensions[0], object.dimensions[1], minPositive(event.target.value, object.dimensions[2]), object.dimensions[3]] })} />
                <StageBuilderNumberField label="Bottom" {...commonNumberProps} disabled={locked} value={object.dimensions[1]} onChange={(event) => onChange({ ...object, dimensions: [object.dimensions[0], Math.max(0, num(event.target.value, object.dimensions[1])), object.dimensions[2], object.dimensions[3]] })} />
              </InlineFields>
            </FieldRow>
            <FieldRow label="Primitive">
              <TextField {...commonFieldProps} select disabled={locked} value={object.dimensions[0] === 0 ? 'cone' : 'cylinder'} inputProps={{ 'aria-label': 'Primitive' }} onChange={(event) => {
                if (event.target.value === 'cone') onChange({ ...object, semanticKind: 'obstacle', dimensions: [0, object.dimensions[1], object.dimensions[2], object.dimensions[3]] });
                else onChange({ ...object, semanticKind: 'cylinder', dimensions: [object.dimensions[1], object.dimensions[1], object.dimensions[2], object.dimensions[3]] });
              }}>
                <MenuItem value="cylinder">Cylinder</MenuItem>
                <MenuItem value="cone">Cone</MenuItem>
              </TextField>
            </FieldRow>
          </>
        )}

        {object.kind === 'line' && <FullRow><StageLineControls line={object} onChange={onChange} lineOperation={lineOperation} onLineOperationChange={onLineOperationChange} onDeleteLine={onDeleteLine} onLinePreview={onLinePreview} /></FullRow>}

        {object.kind === 'model' && (
          <FieldRow label="Scale">
            <StageBuilderNumberField {...commonNumberProps} disabled={locked} value={object.scale} inputProps={{ step: CUSTOM_OBJECT_SCALE_STEP, min: CUSTOM_OBJECT_MIN_SCALE, 'aria-label': 'Model scale' }} onChange={(event) => onChange({ ...object, scale: minPositive(event.target.value, object.scale, CUSTOM_OBJECT_MIN_SCALE) })} />
          </FieldRow>
        )}

        {object.kind === 'text' && (
          <>
            <FieldRow label="Scale">
              <StageBuilderNumberField {...commonNumberProps} disabled={locked} value={object.scale} inputProps={{ step: 0.05, 'aria-label': 'Text scale' }} onChange={(event) => onChange({ ...object, scale: minPositive(event.target.value, object.scale, 0.05) })} />
            </FieldRow>
            {!object.attachment?.parentId && (
              <FieldRow label="Placement">
                <FormControlLabel control={<Checkbox checked={object.onFloor} disabled={locked} onChange={(event) => onChange({ ...object, onFloor: event.target.checked, orientation: undefined, position: [object.position[0], event.target.checked ? 0.02 : Math.max(0.3, object.position[1]), object.position[2]] })} />} label="Place on floor" />
              </FieldRow>
            )}
          </>
        )}

      </Section>

      {supportsAppearance(object) && (
        <Section title="Appearance">
          {supportsColor(object) && (
            <FieldRow label="Color">
              <ColorPickerField
                value={object.color}
                disabled={locked}
                pickerAriaLabel="Color picker"
                valueAriaLabel="Object color value"
                onPreview={(color) => onObjectPreview?.(color ? { ...object, color } as EditorStageObject : null)}
                onChange={(color) => set({ color } as Partial<EditorStageObject>)}
              />
            </FieldRow>
          )}
          {object.kind === 'text' && (
            <>
              <FieldRow label="Text">
                <TextField {...commonFieldProps} disabled={locked} value={object.text} inputProps={{ 'aria-label': 'Label text' }} onChange={(event) => onChange({ ...object, text: event.target.value })} />
              </FieldRow>
              <FieldRow label="Font size">
                <StageBuilderNumberField {...commonNumberProps} disabled={locked} value={labelStyle(object).fontSize} inputProps={{ step: 1, min: 8, 'aria-label': 'Label font size' }} onChange={(event) => onChange({ ...object, style: { ...labelStyle(object), fontSize: Math.max(8, num(event.target.value, labelStyle(object).fontSize)) } })} />
              </FieldRow>
              <FieldRow label="Background">
                <FormControlLabel control={<Checkbox checked={labelStyle(object).backgroundVisible} disabled={locked} onChange={(event) => onChange({ ...object, style: { ...labelStyle(object), backgroundVisible: event.target.checked } })} />} label="Enabled" />
              </FieldRow>
              {labelStyle(object).backgroundVisible && (
                <>
                  <FieldRow label="Background size">
                    <InlineFields>
                      <StageBuilderNumberField label="W" {...commonNumberProps} disabled={locked} value={labelStyle(object).backgroundSize[0]} onChange={(event) => onChange({ ...object, style: { ...labelStyle(object), backgroundSize: [minPositive(event.target.value, labelStyle(object).backgroundSize[0], 0.05), labelStyle(object).backgroundSize[1]] } })} />
                      <StageBuilderNumberField label="H" {...commonNumberProps} disabled={locked} value={labelStyle(object).backgroundSize[1]} onChange={(event) => onChange({ ...object, style: { ...labelStyle(object), backgroundSize: [labelStyle(object).backgroundSize[0], minPositive(event.target.value, labelStyle(object).backgroundSize[1], 0.03)] } })} />
                    </InlineFields>
                  </FieldRow>
                  <FieldRow label="Background color">
                    <ColorPickerField value={labelStyle(object).backgroundColor} disabled={locked} pickerAriaLabel="Label background color picker" valueAriaLabel="Label background color value" onPreview={(color) => onObjectPreview?.(color ? { ...object, style: { ...labelStyle(object), backgroundColor: color } } : null)} onChange={(color) => onChange({ ...object, style: { ...labelStyle(object), backgroundColor: color } })} />
                  </FieldRow>
                  <FieldRow label="Background opacity">
                    <StageBuilderNumberField {...commonNumberProps} disabled={locked} value={labelStyle(object).backgroundOpacity} inputProps={{ step: 0.05, min: 0, max: 1, 'aria-label': 'Label background opacity' }} onChange={(event) => onChange({ ...object, style: { ...labelStyle(object), backgroundOpacity: clamp01(event.target.value, labelStyle(object).backgroundOpacity) } })} />
                  </FieldRow>
                </>
              )}
              <FieldRow label="Border">
                <FormControlLabel control={<Checkbox checked={labelStyle(object).borderVisible} disabled={locked} onChange={(event) => onChange({ ...object, style: { ...labelStyle(object), borderVisible: event.target.checked } })} />} label="Enabled" />
              </FieldRow>
              {labelStyle(object).borderVisible && (
                <>
                  <FieldRow label="Border color">
                    <ColorPickerField value={labelStyle(object).borderColor} disabled={locked} pickerAriaLabel="Label border color picker" valueAriaLabel="Label border color value" onPreview={(color) => onObjectPreview?.(color ? { ...object, style: { ...labelStyle(object), borderColor: color } } : null)} onChange={(color) => onChange({ ...object, style: { ...labelStyle(object), borderColor: color } })} />
                  </FieldRow>
                  <FieldRow label="Border size">
                    <StageBuilderNumberField {...commonNumberProps} disabled={locked} value={labelStyle(object).borderWidth} inputProps={{ step: 1, min: 0, 'aria-label': 'Label border width' }} onChange={(event) => onChange({ ...object, style: { ...labelStyle(object), borderWidth: Math.max(0, num(event.target.value, labelStyle(object).borderWidth)) } })} />
                  </FieldRow>
                </>
              )}
            </>
          )}
        </Section>
      )}

      {object.kind === 'text' && (
        <Section title="Attachment" meta={object.attachment?.parentId ? 'Local space' : 'Free'}>
          <FieldRow label="Parent">
            <TextField
              {...commonFieldProps}
              select
              disabled={locked}
              value={object.attachment?.parentId || ''}
              inputProps={{ 'aria-label': 'Attached label parent' }}
              onChange={(event) => {
                const parentId = event.target.value;
                if (parentId === object.attachment?.parentId) return;
                const parent = objects.find((item) => item.id === parentId);
                const attachment = parent && defaultLabelAttachment(parent);
                if (attachment && object.attachment) {
                  const { face, offset, rotation } = object.attachment;
                  changeAttachment({ ...attachment, face, offset, rotation });
                } else changeAttachment(attachment);
              }}
            >
              <MenuItem value="">None — free label</MenuItem>
              {objects.filter((item) => item.id !== object.id && (canAttachLabelTo(item) || item.id === object.attachment?.parentId)).map((item) => <MenuItem key={item.id} value={item.id}>{item.name}</MenuItem>)}
            </TextField>
          </FieldRow>
          {object.attachment?.parentId ? (
            <>
              {object.attachment.surface ? <FieldRow label="Face"><Typography variant="body2">Picked model surface</Typography></FieldRow> : <FieldRow label="Face">
                <TextField {...commonFieldProps} select disabled={locked} value={object.attachment.face} inputProps={{ 'aria-label': 'Attached label face' }} onChange={(event) => changeAttachment({ ...object.attachment!, face: event.target.value as StageLabelFace, cylinderAngle: undefined })}>
                  <MenuItem value="front">Front</MenuItem>
                  <MenuItem value="back">Back</MenuItem>
                  <MenuItem value="left">Left</MenuItem>
                  <MenuItem value="right">Right</MenuItem>
                  <MenuItem value="top">Top</MenuItem>
                  <MenuItem value="bottom">Bottom</MenuItem>
                </TextField>
              </FieldRow>}
              <FullRow><Alert severity="info">Move slides the label along this surface. Rotate turns it around the surface normal.</Alert></FullRow>
            </>
          ) : (
            <FullRow><Typography variant="caption" sx={editorType.caption}>Choose a parent object to pin this label to a face or surface.</Typography></FullRow>
          )}
        </Section>
      )}

      {object.kind === 'model' && (
        <Section title="Custom Object">
          <FieldRow label="File">
            <TextField {...commonFieldProps} value={object.originalFileName || object.name || `Imported ${(object.format || 'obj').toUpperCase()}`} disabled inputProps={{ 'aria-label': 'Imported model file' }} />
          </FieldRow>
          <FieldRow label="Format">
            <TextField {...commonFieldProps} value={(object.format || 'obj').toUpperCase()} disabled inputProps={{ 'aria-label': 'Imported model format' }} />
          </FieldRow>
          <FieldRow label="Size">
            <TextField {...commonFieldProps} value={modelDimensionsLabel(object)} disabled inputProps={{ 'aria-label': 'Model current dimensions' }} />
          </FieldRow>
          <FieldRow label="Fit size" align="start">
            <Stack direction="row" spacing={0.5} sx={{ flexWrap: 'wrap', rowGap: 0.5 }}>
              {CUSTOM_OBJECT_FIT_PRESETS.map((preset) => (
                <Button key={preset.label} size="small" variant="outlined" disabled={locked} onClick={() => onChange({ ...object, scale: modelScaleForFit(object, preset.targetMeters), normalize: true })}>{preset.label}</Button>
              ))}
              <Button size="small" variant="outlined" disabled={locked} onClick={() => onChange({ ...object, scale: 1, normalize: true })}>Original</Button>
            </Stack>
          </FieldRow>
          <FullRow><Typography variant="caption" sx={editorType.caption}>Custom objects import OBJ, STL, or GLB files and export with the stage JSON.</Typography></FullRow>
        </Section>
      )}

      {object.kind === 'light' && (
        <Section title="Light">
          <FieldRow label="Type">
            <TextField
              {...commonFieldProps}
              select
              disabled={locked}
              value={object.subtype}
              inputProps={{ 'aria-label': 'Light type' }}
              onChange={(event) => set({ subtype: event.target.value as StageLightSubtype } as Partial<EditorStageObject>)}
            >
              <MenuItem value="point">Point</MenuItem>
              <MenuItem value="spot">Spot</MenuItem>
              <MenuItem value="directional">Directional</MenuItem>
              <MenuItem value="ambient">Ambient</MenuItem>
            </TextField>
          </FieldRow>
          <FieldRow label="Intensity">
            <StageBuilderNumberField
              {...commonNumberProps}
              disabled={locked}
              value={object.intensity}
              inputProps={{ step: 0.1, min: 0, 'aria-label': 'Light intensity' }}
              onChange={(event) => set({ intensity: Math.max(0, num(event.target.value, object.intensity)) } as Partial<EditorStageObject>)}
            />
          </FieldRow>
          {(object.subtype === 'point' || object.subtype === 'spot') && (
            <FieldRow label="Range">
              <StageBuilderNumberField
                {...commonNumberProps}
                disabled={locked}
                value={object.range}
                inputProps={{ step: 0.1, min: 0, 'aria-label': 'Light range' }}
                onChange={(event) => set({ range: Math.max(0, num(event.target.value, object.range)) } as Partial<EditorStageObject>)}
              />
            </FieldRow>
          )}
          {object.subtype === 'spot' && (
            <>
              <FieldRow label="Cone angle">
                <StageBuilderNumberField
                  {...commonNumberProps}
                  disabled={locked}
                  value={deg(object.angle)}
                  inputProps={{ step: 1, min: 0, max: 90, 'aria-label': 'Spot cone angle' }}
                  onChange={(event) => set({ angle: Math.min(Math.PI / 2, Math.max(0, rad(num(event.target.value, deg(object.angle))))) } as Partial<EditorStageObject>)}
                />
              </FieldRow>
              <FieldRow label="Penumbra">
                <StageBuilderNumberField
                  {...commonNumberProps}
                  disabled={locked}
                  value={object.penumbra}
                  inputProps={{ step: 0.05, min: 0, max: 1, 'aria-label': 'Spot penumbra' }}
                  onChange={(event) => set({ penumbra: Math.min(1, Math.max(0, num(event.target.value, object.penumbra))) } as Partial<EditorStageObject>)}
                />
              </FieldRow>
            </>
          )}
          {object.subtype === 'ambient' && (
            <FullRow><Alert severity="info">Ambient light brightens the whole stage evenly. Position and rotation do not affect it.</Alert></FullRow>
          )}
        </Section>
      )}

      {object.kind === 'camera' && (
        <Section title="Camera">
          <FieldRow label="Yaw">
            <StageBuilderNumberField
              {...commonNumberProps}
              disabled={locked}
              value={deg(object.rotationY)}
              inputProps={{ step: 1, 'aria-label': 'Camera yaw' }}
              onChange={(event) => set({ rotationY: rad(num(event.target.value, deg(object.rotationY))) } as Partial<EditorStageObject>)}
            />
          </FieldRow>
          <FieldRow label="Pitch" align="start">
            <Stack spacing={0.5}>
              <StageBuilderNumberField
                {...commonNumberProps}
                disabled={locked}
                value={deg(object.pitch)}
                inputProps={{ step: 1, min: -89, max: 89, 'aria-label': 'Camera pitch' }}
                onChange={(event) => set({ pitch: Math.min(Math.PI / 2 - 0.01, Math.max(-(Math.PI / 2 - 0.01), rad(num(event.target.value, deg(object.pitch))))) } as Partial<EditorStageObject>)}
              />
              <Typography variant="caption" sx={editorType.caption}>Positive values tilt down.</Typography>
            </Stack>
          </FieldRow>
          <FieldRow label="FOV °">
            <StageBuilderNumberField
              {...commonNumberProps}
              disabled={locked}
              value={object.fov}
              inputProps={{ step: 1, min: 10, max: 120, 'aria-label': 'Camera field of view' }}
              onChange={(event) => set({ fov: Math.min(120, Math.max(10, num(event.target.value, object.fov))) } as Partial<EditorStageObject>)}
            />
          </FieldRow>
          <FullRow>
            <Stack spacing={0.5}>
              <Button fullWidth size="small" variant="outlined" disabled={!!object.hidden} onClick={() => onLookThroughCamera?.(object as EditorCameraObject)}>Preview from camera</Button>
              <Typography variant="caption" sx={editorType.caption}>Preview locks editor orbit controls until you exit.</Typography>
            </Stack>
          </FullRow>
        </Section>
      )}

      {object.kind === 'audio' && (
        <Section title="Audio">
          <FieldRow label="Source type">
            <TextField
              {...commonFieldProps}
              select
              disabled={locked}
              value={object.sourceType}
              inputProps={{ 'aria-label': 'Audio source type' }}
              onChange={(event) => set({ sourceType: event.target.value as StageAudioSourceType } as Partial<EditorStageObject>)}
            >
              <MenuItem value="url">URL</MenuItem>
              <MenuItem value="file">File reference</MenuItem>
            </TextField>
          </FieldRow>
          <FieldRow label="Source">
            <TextField
              {...commonFieldProps}
              disabled={locked}
              value={object.source}
              placeholder={object.sourceType === 'url' ? 'https://example.com/sound.mp3' : 'sounds/start.mp3'}
              inputProps={{ 'aria-label': 'Audio source' }}
              onChange={(event) => set({ source: event.target.value } as Partial<EditorStageObject>)}
            />
          </FieldRow>
          <FieldRow label="Volume">
            <StageBuilderNumberField
              {...commonNumberProps}
              disabled={locked}
              value={object.volume}
              inputProps={{ step: 0.05, min: 0, max: 1, 'aria-label': 'Audio volume' }}
              onChange={(event) => set({ volume: Math.min(1, Math.max(0, num(event.target.value, object.volume))) } as Partial<EditorStageObject>)}
            />
          </FieldRow>
          <FieldRow label="Playback">
            <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', rowGap: 0.25 }}>
              {!object.spatial && <FormControlLabel control={<EnabledSwitch checked={object.autoplay} disabled={locked} onChange={(checked) => set({ autoplay: checked } as Partial<EditorStageObject>)} />} label="Start on run" />}
              <FormControlLabel control={<EnabledSwitch checked={object.loop} disabled={locked} onChange={(checked) => set({ loop: checked } as Partial<EditorStageObject>)} />} label="Loop" />
            </Stack>
          </FieldRow>
          <FieldRow label="Spatial">
            <FormControlLabel control={<EnabledSwitch checked={object.spatial} disabled={locked} onChange={(checked) => set({ spatial: checked } as Partial<EditorStageObject>)} />} label="Positional audio" />
          </FieldRow>
          {object.spatial && (
            <FieldRow label="Range">
              <StageBuilderNumberField
                {...commonNumberProps}
                disabled={locked}
                value={object.range}
                inputProps={{ step: 0.1, min: 0.1, 'aria-label': 'Audio range' }}
                onChange={(event) => set({ range: Math.max(0.1, num(event.target.value, object.range)) } as Partial<EditorStageObject>)}
              />
            </FieldRow>
          )}
          {object.spatial && <FullRow><Typography variant="caption" sx={editorType.caption}>Plays only while the robot is inside the range circle.</Typography></FullRow>}
          <FullRow>
            <Stack spacing={0.5}>
              <Stack direction="row" spacing={1}>
                <Button size="small" variant="outlined" sx={{ flex: 1, minWidth: 0 }} disabled={!object.source.trim()} onClick={() => testAudioPreview(object.source, object.sourceType, object.volume)}>Test audio</Button>
                <Button size="small" variant="outlined" sx={{ flex: 1, minWidth: 0 }} disabled={!audioPreviewPlaying} onClick={stopAudioPreview}>Stop audio</Button>
              </Stack>
              <Typography variant="caption" sx={editorType.caption}>Plays this source once in the editor at the configured volume.</Typography>
              {audioPreviewError && <Alert severity="warning" sx={{ py: 0 }}>{audioPreviewError}</Alert>}
            </Stack>
          </FullRow>
        </Section>
      )}

      {(object.kind === 'cube' || object.kind === 'cylinder' || object.kind === 'sphere' || object.kind === 'wedge' || object.kind === 'model') && (
        <Section title="Collision">
          <FieldRow label="Enabled">
            <EnabledSwitch
              checked={object.kind === 'model' && !object.immovable ? true : collisionEnabled(object)}
              disabled={locked || (object.kind === 'model' && !object.immovable)}
              onChange={(enabled) => set({ collision: enabled ? 'auto' : 'none' } as Partial<EditorStageObject>)}
            />
          </FieldRow>
          {object.kind === 'model' ? (
            <FieldRow label="Type">
              <TextField
                {...commonFieldProps}
                select
                disabled={locked || !collisionEnabled(object)}
                value={collisionEnabled(object) ? modelCollisionMode(object) : 'auto'}
                inputProps={{ 'aria-label': 'Model collision type' }}
                onChange={(event) => set({ collision: event.target.value as StageModelCollisionMode } as Partial<EditorStageObject>)}
              >
                <MenuItem value="auto" disabled={!object.immovable}>Auto</MenuItem>
                <MenuItem value="trimesh" disabled={!object.immovable}>Mesh</MenuItem>
                <MenuItem value="convexHull">Convex hull</MenuItem>
                <MenuItem value="compoundConvex" disabled>Compound convex (COACD)</MenuItem>
              </TextField>
            </FieldRow>
          ) : (
            <FieldRow label="Type">
              <Typography variant="body2" aria-label="Collider type">{object.kind === 'cube' ? 'Box' : object.kind === 'sphere' ? 'Sphere' : object.kind === 'wedge' ? 'Convex wedge' : object.dimensions[0] === 0 ? 'Cone approximation' : 'Cylinder'}</Typography>
            </FieldRow>
          )}
          {object.kind === 'model' && (
            <FullRow>
              <Stack spacing={0.5} sx={{ color: editorColors.textMuted }}>
                <Typography variant="caption" sx={editorType.caption}><strong>Auto:</strong> fixed scenery; tries a COACD collider and falls back to mesh.</Typography>
                <Typography variant="caption" sx={editorType.caption}><strong>Mesh:</strong> precise fixed scenery; not suitable for dynamic rigidbodies.</Typography>
                <Typography variant="caption" sx={editorType.caption}><strong>Convex hull:</strong> recommended for moving custom objects.</Typography>
                <Typography variant="caption" sx={editorType.caption}><strong>Compound convex (COACD):</strong> requires a precomputed collider asset.</Typography>
              </Stack>
            </FullRow>
          )}
        </Section>
      )}

      {(object.kind === 'cube' || object.kind === 'cylinder' || object.kind === 'sphere' || object.kind === 'wedge' || object.kind === 'model') && (
        <Section title="Rigidbody">
          <FieldRow label="Type">
            <TextField {...commonFieldProps} select disabled={locked} value={object.immovable ? 'fixed' : 'dynamic'} inputProps={{ 'aria-label': 'Rigidbody type' }} onChange={(event) => {
              const dynamic = event.target.value === 'dynamic';
              set({ immovable: !dynamic, mass: dynamic ? Math.max(0.1, object.mass || 0.4) : 0, ...(object.kind === 'model' && dynamic ? { collision: 'convexHull' as StageModelCollisionMode } : {}) } as Partial<EditorStageObject>);
            }}>
              <MenuItem value="fixed">Fixed</MenuItem>
              <MenuItem value="dynamic">Dynamic</MenuItem>
            </TextField>
          </FieldRow>
          <FieldRow label="Mass">
            <StageBuilderNumberField {...commonNumberProps} disabled={locked || object.immovable} value={object.mass} inputProps={{ step: 0.1, 'aria-label': 'Mass' }} onChange={(event) => set({ mass: Math.max(0, num(event.target.value, object.mass)) } as Partial<EditorStageObject>)} />
          </FieldRow>
        </Section>
      )}

      <Section title="Advanced" expanded={advancedOpen} onChange={onAdvancedOpenChange} defaultExpanded={false}>
        <FieldRow label="Object ID"><TextField {...commonFieldProps} value={object.id} disabled inputProps={{ 'aria-label': 'Object ID' }} /></FieldRow>
        <FieldRow label="Internal type"><TextField {...commonFieldProps} value={object.kind} disabled inputProps={{ 'aria-label': 'Internal type' }} /></FieldRow>
        <FieldRow label="Group ID"><TextField {...commonFieldProps} value={object.groupId || 'None'} disabled inputProps={{ 'aria-label': 'Group ID' }} /></FieldRow>
        <FieldRow label="Prefab source"><TextField {...commonFieldProps} value={object.prefabSourceId || 'None'} disabled inputProps={{ 'aria-label': 'Prefab source' }} /></FieldRow>
        <FieldRow label="Raw metadata" align="start">
          <TextField {...commonFieldProps} multiline minRows={4} value={JSON.stringify(object, null, 2)} disabled inputProps={{ 'aria-label': 'Raw metadata preview' }} />
        </FieldRow>
      </Section>
    </Stack>
  );
}
