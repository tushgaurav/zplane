import * as T from 'three'
import type { SliceResult, Settings } from '../engine'

export const pathColors = ['#98a6ba', '#325eff', '#527ff9', '#ef963a', '#14af9a', '#a558df', '#ed5e81']

// Eight shared corners per move. The local X axis follows the path, Y spans
// its width, and the top of the extrusion is the print Z reported by the kernel.
const corners = [0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0, 0, -1, 1, 1, -1, 1, 1, 1, 1, 0, 1, 1]
// Each instance draws a block of paths. Fetching two RGBA texels per move
// lets layer playback and isolation change just the first index and count.
const blockSize = 1024
const texelsPerRow = 4096
function beadGeometry() {
  const geometry = new T.InstancedBufferGeometry()
  // The orthographic camera sees at most three faces. The vertex shader
  // mirrors the template along each axis to pick those facing the camera.
  const faces = [4, 5, 6, 4, 6, 7, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6]
  const positions = new Int8Array(blockSize * corners.length)
  const indices = new Uint16Array(blockSize * faces.length)
  for (let i = 0; i < blockSize; i++) {
    positions.set(corners, i * corners.length)
    for (let j = 0; j < faces.length; j++) indices[i * faces.length + j] = i * 8 + faces[j]
  }
  geometry.setAttribute('position', new T.BufferAttribute(positions, 3))
  geometry.setIndex(new T.BufferAttribute(indices, 1))
  geometry.instanceCount = 0
  return geometry
}

function beadMaterial(role: number, height: number, atlas: T.DataTexture) {
  return new T.ShaderMaterial({
    side: T.DoubleSide,
    uniforms: {
      moves: { value: atlas },
      first: { value: 0 },
      count: { value: 0 },
      tone: { value: new T.Color(pathColors[role]) },
      layerHeight: { value: height },
      top: { value: 0 },
    },
    depthFunc: T.LessDepth,
    vertexShader: `
      uniform highp sampler2D moves;
      uniform int first,count;
      uniform float layerHeight,top;
      varying vec3 shade;
      varying vec2 crossSection;
      void main(){
        int index=gl_InstanceID*${blockSize}+gl_VertexID/8;
        if(index>=count){gl_Position=vec4(2.,2.,2.,1.);return;}
        int addr=(index+first)*2;
        ivec2 pixel=ivec2(addr % ${texelsPerRow}, addr / ${texelsPerRow});
        vec4 endpoints=texelFetch(moves,pixel,0);
        vec2 section=texelFetch(moves,pixel+ivec2(1,0),0).xy;
        vec2 delta=endpoints.zw-endpoints.xy;
        vec2 along=delta/max(length(delta),0.000001);
        vec2 across=vec2(-along.y,along.x);
        float width=section.y;
        vec3 toward=vec3(viewMatrix[0].z,viewMatrix[1].z,viewMatrix[2].z);
        vec3 facing=vec3(dot(along,toward.xy),dot(across,toward.xy),toward.z);
        vec3 corner=vec3(position.x*2.-1.,position.y,position.z*2.-1.)*mix(vec3(-1.),vec3(1.),step(vec3(0.),facing));
        // Extend the ends to meet the next move at corners.
        vec2 xy=mix(endpoints.xy,endpoints.zw,.5+.5*corner.x)
              +width*(0.5*across*corner.y+0.16*along*corner.x);
        float z=section.x-(1.-corner.z)*.5*layerHeight;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(xy,z,1.);
        crossSection=corner.yz;
        vec3 key=normalize(vec3(-.57,.7,.51));
        shade=vec3(dot(normalMatrix*vec3(across,0.),key),
                   dot(normalMatrix*vec3(0.,0.,1.),key),
                   smoothstep(top-65.,top,section.x));
      }`,
    fragmentShader: `
      uniform vec3 tone;
      varying vec3 shade;
      varying vec2 crossSection;
      void main(){
        // Fade the fine filament grooves when a layer is smaller than a pixel.
        vec2 uv=clamp(crossSection,-1.,1.);
        vec2 face=abs(uv);
        float edge=min(face.x,face.y);
        float filterWidth=length(fwidth(uv));
        float detail=1.-smoothstep(.55,2.0,filterWidth);
        vec2 normal=uv*pow(face,vec2(3.));
        float light=dot(normal/max(length(normal),.001),shade.xy);
        float diffuse=.42+.77*max(light,0.)+.08*light;
        float groove=1.-.28*detail*smoothstep(.50,1.,edge);
        vec3 color=(tone*diffuse+vec3(.095,.12,.17)*pow(max(light,0.),6.))
                  *groove*mix(.63,1.,shade.z);
        gl_FragColor=vec4(color,1.);
        #include <colorspace_fragment>
      }`,
  })
}

export function buildPaths(result: SliceResult, settings: Settings) {
  const groups = pathColors.map(() => ({ count: 0, ends: [0] }))
  for (const { segments: s } of result.layers) {
    for (let i = 4; i < s.length; i += 5) groups[s[i]].count++
    groups.forEach((g) => {
      g.ends.push(g.count)
    })
  }
  const buffers = groups.map(
    ({ count }, role) =>
      new Float32Array(role ? Math.ceil((count * 2) / texelsPerRow) * texelsPerRow * 4 : count * 6),
  )
  const cursor = groups.map(() => 0)
  const [w, d] = settings.bed
  for (const { segments: s, z, widths } of result.layers) {
    for (let i = 0; i < s.length; i += 5) {
      const k = s[i + 4],
        b = buffers[k],
        j = cursor[k]
      b[j] = s[i] - w / 2
      b[j + 1] = s[i + 1] - d / 2
      if (k === 0) {
        // Travel moves have no deposited material. Keep them as thin guides.
        b[j + 2] = b[j + 5] = z + 0.005
        b[j + 3] = s[i + 2] - w / 2
        b[j + 4] = s[i + 3] - d / 2
      } else {
        b[j + 2] = s[i + 2] - w / 2
        b[j + 3] = s[i + 3] - d / 2
        b[j + 4] = z
        b[j + 5] = widths[i / 5] > 0 ? widths[i / 5] : settings.nozzle * 1.05
      }
      cursor[k] += k === 0 ? 6 : 8
    }
  }
  const root = new T.Group()
  const updates = groups.map(({ ends, count }, role) => {
    if (!count) return
    const moves = buffers[role]
    if (role === 0) {
      const geometry = new T.BufferGeometry()
      geometry.setAttribute('position', new T.BufferAttribute(moves, 3))
      const travel = new T.LineSegments(
        geometry,
        new T.LineBasicMaterial({
          color: pathColors[0],
          transparent: true,
          depthWrite: false,
          opacity: 0.5,
        }),
      )
      root.add(travel)
      return (layer: number, solo: boolean, visible: boolean) => {
        const start = solo ? ends[layer - 1] : 0
        geometry.setDrawRange(start * 2, (ends[layer] - start) * 2)
        travel.visible = visible
      }
    }
    const atlas = new T.DataTexture(
      moves,
      texelsPerRow,
      moves.length / (texelsPerRow * 4),
      T.RGBAFormat,
      T.FloatType,
    )
    atlas.needsUpdate = true
    const material = beadMaterial(role, settings.layerHeight, atlas)
    material.addEventListener('dispose', () => atlas.dispose())
    const geometry = beadGeometry()
    const solid = new T.Mesh(geometry, material)
    solid.frustumCulled = false
    root.add(solid)
    return (layer: number, solo: boolean, visible: boolean) => {
      const first = solo ? ends[layer - 1] : 0
      const length = ends[layer] - first
      material.uniforms.top.value = result.layers[layer - 1].z
      material.uniforms.first.value = first
      material.uniforms.count.value = length
      solid.visible = visible && length > 0
      geometry.instanceCount = Math.ceil(length / blockSize)
    }
  })
  return {
    root,
    update(layer: number, solo: boolean, paths: boolean[]) {
      updates.forEach((update, role) => update?.(layer, solo, paths[role]))
    },
  }
}
