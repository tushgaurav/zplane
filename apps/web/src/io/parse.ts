import { prepareMesh, readOBJ, readSTL } from './mesh'
import { read3MF } from './threeMF'

export function parse(bytes: ArrayBuffer, extension: string) {
  const points = extension === '3mf' ? read3MF(bytes) : extension === 'obj' ? readOBJ(bytes) : readSTL(bytes)
  return prepareMesh(points)
}
