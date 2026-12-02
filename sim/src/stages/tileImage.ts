import * as THREE from 'three'

/**
 * Draws an image on a flat floor tile: stretched once over the tile, or repeated
 * every `tile` metres when a tile size is given. Shared by the stage builder and
 * both simulators so the image lands the same way everywhere.
 */
export function applyTileImage(
  material: THREE.MeshStandardMaterial | THREE.MeshBasicMaterial,
  url: string,
  dimensions: [number, number],
  tile?: [number, number],
  onLoad?: () => void,
): THREE.Texture {
  const texture = new THREE.TextureLoader().load(url, () => onLoad?.())
  texture.colorSpace = THREE.SRGBColorSpace
  const [repeatX, repeatY] = tileImageRepeat(dimensions, tile)
  if (repeatX !== 1 || repeatY !== 1) {
    texture.wrapS = THREE.RepeatWrapping
    texture.wrapT = THREE.RepeatWrapping
  }
  texture.repeat.set(repeatX, repeatY)
  material.map = texture
  material.color.set('#ffffff')
  // Floor images sit under other floor markers: give the mesh a lower renderOrder than they have.
  material.depthWrite = false
  material.needsUpdate = true
  material.addEventListener('dispose', () => texture.dispose())
  return texture
}

export function tileImageRepeat(dimensions: [number, number], tile?: [number, number]): [number, number] {
  if (!tile || !(tile[0] > 0) || !(tile[1] > 0)) return [1, 1]
  return [dimensions[0] / tile[0], dimensions[1] / tile[1]]
}
