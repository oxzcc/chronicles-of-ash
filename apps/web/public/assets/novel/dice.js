/* Presentation only: receives a face value; never decides success or player rules. */
(() => {
 const T=window.THREE;
 window.checkDieFontReady=document.fonts.load('700 230px "Cormorant Infant"','0123456789');
 window.createCheckDie=function(host){
  if(!T)return null;
  let renderer;
  try{renderer=new T.WebGLRenderer({alpha:true,antialias:true});}catch{return null;}
  renderer.setPixelRatio(Math.min(devicePixelRatio,Math.max(1,1.5*host.getBoundingClientRect().width/440),1.5));renderer.setSize(440,400);
  renderer.outputColorSpace=T.SRGBColorSpace;renderer.setClearColor(0,0);
  host.append(renderer.domElement);
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(33,440/400,.1,100);
  // Near-overhead view of the horizontal XZ tabletop, not a frontal showcase.
  camera.up.set(0,0,-1);camera.position.set(0,8.4,1.2);camera.lookAt(0,.8,0);
  scene.add(new T.HemisphereLight(0xb7e8cc,0x111910,2));
  const key=new T.DirectionalLight(0xeeffe5,3.5);key.position.set(-3,6,5);scene.add(key);
  const rim=new T.DirectionalLight(0x7dff7b,2);rim.position.set(4,2,-3);scene.add(rim);
  const die=new T.Group();scene.add(die);
  const geometry=new T.IcosahedronGeometry(1,0),positions=geometry.attributes.position;
  const faces=[];
  for(let i=0;i<positions.count;i+=3){
   const vertices=[0,1,2].map(j=>new T.Vector3().fromBufferAttribute(positions,i+j));
   const center=vertices.reduce((v,p)=>v.add(p),new T.Vector3()).multiplyScalar(1/3);
   const normal=center.clone().normalize(),up=vertices[0].clone().sub(center).normalize();
   faces.push({vertices,center,normal,up});
  }
  // Opposite faces sum to 21; each printed value is permanently attached to its face.
  let number=1;
  faces.forEach(f=>{if(f.value)return;f.value=number;faces.find(g=>!g.value&&g.normal.dot(f.normal)<-.999).value=21-number;number++;});
  const digitMaterials=[];
  function texture(value,digitsOnly=false){
   const c=document.createElement('canvas');c.width=c.height=512;const ctx=c.getContext('2d');
   if(!digitsOnly){
   const gradient=ctx.createLinearGradient(0,0,512,512);gradient.addColorStop(0,'#284638');gradient.addColorStop(.45,'#0b1511');gradient.addColorStop(1,'#14271c');ctx.fillStyle=gradient;ctx.fillRect(0,0,512,512);
   // Deterministic stone veins; visual texture does not consume gameplay randomness.
   for(let j=0;j<38;j++){ctx.beginPath();ctx.moveTo(-50,j*19);ctx.bezierCurveTo(120,j*13-80,280,j*19+80,550,j*15-30);ctx.strokeStyle=`rgba(113,163,112,${.025+(j%4)*.009})`;ctx.lineWidth=1+j%3;ctx.stroke();}
   ctx.beginPath();ctx.moveTo(256,18);ctx.lineTo(490,490);ctx.lineTo(22,490);ctx.closePath();ctx.strokeStyle='#62984c';ctx.lineWidth=5;ctx.stroke();
   }else{
   ctx.font='700 230px "Cormorant Infant", serif';ctx.textAlign='center';ctx.textBaseline='alphabetic';
   const metrics=ctx.measureText(String(value)),marked=value===6||value===9;
   // Center the visible ink (including the 6/9 marker) at an optical center, slightly below the vertical midpoint.
   const descent=metrics.actualBoundingBoxDescent+(marked?15:0);
   const baseline=512*.60+(metrics.actualBoundingBoxAscent-descent)/2;
   ctx.shadowColor='#ffffff';ctx.shadowBlur=18;ctx.fillStyle='#ffffff';ctx.fillText(String(value),256,baseline);ctx.shadowBlur=0;
   if(marked){ctx.fillRect(233,baseline+metrics.actualBoundingBoxDescent+12,46,3);}

   }
   const map=new T.CanvasTexture(c);map.colorSpace=T.SRGBColorSpace;map.anisotropy=renderer.capabilities.getMaxAnisotropy();return map;
  }
  faces.forEach(f=>{
   const geo=new T.BufferGeometry();geo.setAttribute('position',new T.Float32BufferAttribute(f.vertices.flatMap(v=>v.toArray()),3));geo.setAttribute('uv',new T.Float32BufferAttribute([.5,1,0,0,1,0],2));geo.computeVertexNormals();
   const map=texture(f.value);const mat=new T.MeshStandardMaterial({map,roughness:.32,metalness:.42,emissive:0x527d2c,emissiveMap:map,emissiveIntensity:.3});
   die.add(new T.Mesh(geo,mat));
   // Transparent glyph layer keeps result tint/glow off the stone and edges.
   const digits=new T.MeshBasicMaterial({map:texture(f.value,true),color:0xabf76c,transparent:true,depthWrite:false});
   digitMaterials.push(digits);f.digits=digits;f.originalDigitMap=digits.map;
   const labels=new T.Mesh(geo,digits);labels.position.copy(f.normal).multiplyScalar(.003);die.add(labels);
  });
  die.add(new T.LineSegments(new T.EdgesGeometry(geometry),new T.LineBasicMaterial({color:0x7ba957,transparent:true,opacity:.65})));
  // The fixed SVG shadow from the design remains behind the canvas.
  // The outcome faces straight UP; its opposite face lies flat on the table.
  const view=new T.Vector3(0,1,0);
  function orientation(value){
   const f=faces.find(f=>f.value===value),right=new T.Vector3().crossVectors(f.up,f.normal).normalize();
   const basis=new T.Matrix4().makeBasis(right,f.up,f.normal);
   const targetUp=new T.Vector3(0,0,-1),targetRight=new T.Vector3().crossVectors(targetUp,view).normalize();
   return new T.Quaternion().setFromRotationMatrix(new T.Matrix4().makeBasis(targetRight,targetUp,view)).multiply(new T.Quaternion().setFromRotationMatrix(basis).invert());
  }
  let currentHeight=0;
  function draw(height=0,x=0,z=0){
   currentHeight=height;
   let bottom=Infinity;faces.forEach(f=>f.vertices.forEach(v=>{bottom=Math.min(bottom,v.clone().applyQuaternion(die.quaternion).y);}));
   die.position.set(x,-bottom+height,z);renderer.render(scene,camera);
  }
  let frame=0,finish=null,bouncing=false;
  function cancel(){cancelAnimationFrame(frame);host.dataset.hovered='false';if(bouncing){bouncing=false;host.dataset.bouncing='false';draw();}if(finish){finish();finish=null;}}
  function reset(){cancel();faces.forEach(f=>{if(f.digits.map!==f.originalDigitMap){f.digits.map.dispose();f.digits.map=f.originalDigitMap;}});host.dataset.displayValue='20';digitMaterials.forEach(m=>m.color.set(0xabf76c));delete host.dataset.outcome;die.quaternion.copy(orientation(20));draw();host.dataset.face='20';host.dataset.animating='false';}
  const rollPatterns=[
   {id:'short',duration:1100,axis:[.2,0,.98],spin:2,tumble:2,
    bounces:[[0,.68,.055],[.68,1,.012]],
    path:t=>[.28*Math.sin(Math.PI*t)*Math.cos(Math.PI*t),.18*Math.sin(Math.PI*t)]},
   {id:'medium',duration:1625,axis:[-.6,0,.8],spin:-4,tumble:2,
    bounces:[[0,.5,.075],[.5,.8,.03],[.8,1,.01]],
    path:t=>[-.48*Math.sin(2*Math.PI*t)*Math.sin(Math.PI*t),.28*Math.sin(3*Math.PI*t)*Math.sin(Math.PI*t)]},
   {id:'long',duration:2150,axis:[.8,0,.6],spin:6,tumble:4,
    bounces:[[0,.43,.09],[.43,.69,.045],[.69,.85,.02],[.85,1,.008]],
    path:t=>[.65*Math.sin(2*Math.PI*t)*Math.sin(Math.PI*t),.38*Math.cos(2*Math.PI*t)*Math.sin(Math.PI*t)]}
  ];
  let lastPattern=null;
  function play(value,{reduced=false}={}){
   cancel();const target=orientation(value),start=die.quaternion.clone();host.dataset.animating='true';
   // Cosmetic variation is independent of gameplay randomness; avoid back-to-back repeats.
   const candidates=rollPatterns.filter(p=>p.id!==lastPattern);
   const random=crypto.getRandomValues(new Uint32Array(1))[0]/4294967296;
   const pattern=candidates[Math.floor(random*candidates.length)];lastPattern=pattern.id;
   host.dataset.rollPattern=pattern.id;host.dataset.rollDuration=String(reduced?120:pattern.duration);
   return new Promise(resolve=>{
    finish=resolve;const began=performance.now(),duration=reduced?120:pattern.duration;
    const spin=new T.Quaternion(),tumble=new T.Quaternion(),axis=new T.Vector3(...pattern.axis).normalize(),tableNormal=new T.Vector3(0,1,0);
    function tick(now){
     const t=Math.min(1,(now-began)/duration),ease=1-Math.pow(1-t,3);
     die.quaternion.slerpQuaternions(start,target,ease);
     if(!reduced){
      // Spin around the table normal while rolling over edges, then settle flat.
      const remaining=Math.pow(1-t,2);
      spin.setFromAxisAngle(tableNormal,pattern.spin*Math.PI*remaining);
      tumble.setFromAxisAngle(axis,pattern.tumble*Math.PI*remaining+.22*Math.sin(t*38)*Math.pow(t,4)*(1-t));
      die.quaternion.premultiply(tumble).premultiply(spin);
     }
     let height=0,x=0,z=0;
     if(!reduced){
      const segments=pattern.bounces;
      const [a,b,h]=segments.find(([a,b])=>t>=a&&t<=b)||segments[segments.length-1];height=h*Math.sin(Math.PI*(t-a)/(b-a));
      [x,z]=pattern.path(t);
     }
     draw(height,x,z);
     if(t<1){frame=requestAnimationFrame(tick);}else{host.dataset.face=String(value);host.dataset.displayValue=String(value);host.dataset.animating='false';finish=null;resolve();}
    }
    frame=requestAnimationFrame(tick);
   });
  }
  function bounce(){
   cancel();bouncing=true;host.dataset.bouncing='true';
   return new Promise(resolve=>{
    finish=resolve;const began=performance.now();
    function tick(now){
     const t=Math.min(1,(now-began)/620);
     const height=t<.72?.19*Math.sin(Math.PI*t/.72):.035*Math.sin(Math.PI*(t-.72)/.28);
     draw(height);
     if(t<1)frame=requestAnimationFrame(tick);
     else{bouncing=false;host.dataset.bouncing='false';finish=null;resolve();}
    }
    frame=requestAnimationFrame(tick);
   });
  }
  function stopBounce(){if(bouncing)cancel();}
  function hover(raised,{reduced=false}={}){
   const from=currentHeight;cancel();host.dataset.hovered=String(raised&&!reduced);
   const target=raised&&!reduced?.19:0;
   if(reduced){draw(target);return;}
   const began=performance.now();
   function tick(now){
    const t=Math.min(1,(now-began)/220);
    draw(from+(target-from)*(1-Math.pow(1-t,3)));
    if(t<1)frame=requestAnimationFrame(tick);
   }
   frame=requestAnimationFrame(tick);
  }
  function setDisplayedValue(value){
   const selected=faces.find(f=>f.value===Number(host.dataset.face));
   if(selected.digits.map!==selected.originalDigitMap)selected.digits.map.dispose();
   selected.digits.map=value===selected.value?selected.originalDigitMap:texture(value,true);
   host.dataset.displayValue=String(value);draw();
  }
  function numberPosition(){
   const selected=faces.find(f=>f.value===Number(host.dataset.face));
   // Match the optical text center at 60% of the face's UV height.
   const point=selected.vertices[0].clone().multiplyScalar(.4)
    .addScaledVector(selected.vertices[1],.3).addScaledVector(selected.vertices[2],.3);
   die.localToWorld(point);point.project(camera);
   return {x:(point.x+1)*220,y:(1-point.y)*200};
  }
  function showOutcome(success,{reduced=false}={}){
   cancel();host.dataset.outcome=success?'success':'failure';
   const selected=faces.find(f=>f.value===Number(host.dataset.face)).digits;
   const from=selected.color.clone(),to=new T.Color(success?0xf1ff99:0xff5353),began=performance.now();
   function glow(now){
    const t=reduced?1:Math.min(1,(now-began)/260);
    selected.color.lerpColors(from,to,1-Math.pow(1-t,3));draw();
    if(t<1)frame=requestAnimationFrame(glow);
   }
   frame=requestAnimationFrame(glow);
  }
  function dispose(){
   cancel();
   scene.traverse(obj=>{
    obj.geometry?.dispose();
    obj.material?.map?.dispose();
    obj.material?.dispose();
   });
   faces.forEach(f=>f.originalDigitMap.dispose());
   renderer.dispose();
   renderer.domElement.remove();
  }
  reset();return {dispose,play,reset,cancel,showOutcome,bounce,stopBounce,hover,setDisplayedValue,numberPosition};
 };
})();
