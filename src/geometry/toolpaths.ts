import * as T from 'three'
import type { SliceResult, Settings } from '../engine'

export const pathColors = ['#98a6ba', '#325eff', '#527ff9', '#ef963a', '#14af9a', '#a558df', '#ed5e81']

// Eight shared corners per move. The local X axis follows the path, Y spans
// its width, and the top of the extrusion is the print Z reported by the kernel.
const corners = [
  0,-1,0, 1,-1,0, 1,1,0, 0,1,0,
  0,-1,1, 1,-1,1, 1,1,1, 0,1,1,
]
const triangles = [
  4,5,6, 4,6,7, 0,2,1, 0,3,2,
  0,1,5, 0,5,4, 1,2,6, 1,6,5,
  2,3,7, 2,7,6, 3,0,4, 3,4,7,
]
const stride = 6
function beadGeometry(moves: Float32Array) {
  const geometry = new T.InstancedBufferGeometry()
  geometry.setAttribute('position',new T.Float32BufferAttribute(corners,3))
  geometry.setIndex(triangles)
  const data = new T.InstancedInterleavedBuffer(moves,stride)
  geometry.setAttribute('endpoints', new T.InterleavedBufferAttribute(data,4,0))
  geometry.setAttribute('section', new T.InterleavedBufferAttribute(data,2,4))
  geometry.instanceCount = 0
  return {geometry,data}
}

function beadMaterial(role:number, height:number) {
  return new T.ShaderMaterial({
    uniforms: {
      tone:{value:new T.Color(pathColors[role])},
      layerHeight:{value:height},
      top:{value:0},
    },
    depthFunc:T.LessDepth,
    vertexShader:`
      attribute vec4 endpoints;
      attribute vec2 section;
      uniform float layerHeight,top;
      varying vec3 shade;
      varying vec2 crossSection;
      void main(){
        vec2 delta=endpoints.zw-endpoints.xy;
        vec2 along=delta/max(length(delta),0.000001);
        vec2 across=vec2(-along.y,along.x);
        float width=section.y;
        // Extend the ends to meet the next move at corners.
        vec2 xy=mix(endpoints.xy,endpoints.zw,position.x)
              +width*(0.5*across*position.y+0.32*along*(position.x-0.5));
        float z=section.x-(1.-position.z)*layerHeight;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(xy,z,1.);
        crossSection=vec2(position.y,2.*position.z-1.);
        vec3 key=normalize(vec3(-.57,.7,.51));
        shade=vec3(dot(normalMatrix*vec3(across,0.),key),
                   dot(normalMatrix*vec3(0.,0.,1.),key),
                   smoothstep(top-65.,top,section.x));
      }`,
    fragmentShader:`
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

export function buildPaths(result: SliceResult, settings:Settings) {
  const groups = pathColors.map(() => ({ count: 0, ends: [0], largest:0 }))
  for (const { segments: s } of result.layers) {
    for (let i = 4; i < s.length; i += 5) groups[s[i]].count++
    groups.forEach(g=>{
      g.largest=Math.max(g.largest,g.count-g.ends[g.ends.length-1])
      g.ends.push(g.count)
    })
  }
  const buffers = groups.map((g) => new Float32Array(g.count * stride))
  const cursor = groups.map(() => 0)
  const [w,d] = settings.bed
  for (const { segments: s, z, widths } of result.layers) {
    for (let i = 0; i < s.length; i += 5) {
      const k=s[i+4], b=buffers[k], j=cursor[k]
      b[j]=s[i]-w/2
      b[j+1]=s[i+1]-d/2
      if (k===0) {
        // Travel moves have no deposited material. Keep them as thin guides.
        b[j+2]=b[j+5]=z+.005
        b[j+3]=s[i+2]-w/2
        b[j+4]=s[i+3]-d/2
      } else {
        b[j+2]=s[i+2]-w/2
        b[j+3]=s[i+3]-d/2
        b[j+4]=z
        b[j+5]=widths[i/5]>0?widths[i/5]:settings.nozzle*1.05
      }
      cursor[k]+=stride
    }
  }
  const root=new T.Group()
  const updates=groups.map(({ends,largest,count},role)=>{
    if(!count)return
    const moves=buffers[role]
    if(role===0){
      const geometry=new T.BufferGeometry()
      geometry.setAttribute('position',new T.BufferAttribute(moves,3))
      const travel=new T.LineSegments(geometry,new T.LineBasicMaterial({
        color:pathColors[0],transparent:true,depthWrite:false,opacity:.5,
      }))
      root.add(travel)
      return (layer:number,solo:boolean,visible:boolean)=>{
        const start=solo?ends[layer-1]:0
        geometry.setDrawRange(start*2,(ends[layer]-start)*2)
        travel.visible=visible
      }
    }
    const material=beadMaterial(role,settings.layerHeight)
    const full=beadGeometry(moves)
    const solid=new T.Mesh(full.geometry,material)
    // WebGL has no base-instance offset. Keep one small, reusable upload
    // for isolated layers instead of drawing and discarding earlier layers.
    const single=beadGeometry(new Float32Array(largest*stride))
    single.data.setUsage(T.DynamicDrawUsage)
    const isolated=new T.Mesh(single.geometry,material)
    solid.frustumCulled=isolated.frustumCulled=false
    root.add(solid,isolated)
    let uploaded=0
    return (layer:number,solo:boolean,visible:boolean)=>{
      material.uniforms.top.value=result.layers[layer-1].z
      solid.visible=visible&&!solo
      isolated.visible=visible&&solo
      full.geometry.instanceCount=ends[layer]
      if(isolated.visible&&uploaded!==layer){
        const begin=ends[layer-1], end=ends[layer]
        single.geometry.instanceCount=end-begin
        single.data.array.set(moves.subarray(begin*stride,end*stride))
        single.data.needsUpdate=true
        uploaded=layer
      }
    }
  })
  return {root,update(layer:number,solo:boolean,paths:boolean[]){
    updates.forEach((update,role)=>update?.(layer,solo,paths[role]))
  }}
}
