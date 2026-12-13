export const filamentDiameter = 1.75
const materials = {
  PLA: { density: 1.24, fan: 100, flow: 12 },
  PETG: { density: 1.27, fan: 40, flow: 8 },
  ABS: { density: 1.04, fan: 0, flow: 11 },
  ASA: { density: 1.07, fan: 10, flow: 10 },
  TPU: { density: 1.21, fan: 70, flow: 3 },
  PA: { density: 1.14, fan: 0, flow: 7 },
}

export function properties(material: string) {
  const id = Object.keys(materials).find((key) => material.toUpperCase().includes(key))
  return materials[id as keyof typeof materials] ?? materials.PLA
}
