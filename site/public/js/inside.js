// Inside Driftwood Harbor: the Driftwood Core and video card in 3D, with the part models from the KiCad boards.
// The boards come from /models/nova-core.glb and /models/video-card.glb; parts with no library
// model are drawn here from their datasheet sizes. Built by Oceanlive-nova docs/inside.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
const glowTex=(c)=>{const t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;return t};
const P={"c:H1":[110,149.87,106.652,146.524,6.693,6.693],"c:H2":[184,149.87,180.652,146.524,6.693,6.693],"c:H3":[110,115.87,106.652,112.524,6.693,6.693],"c:H4":[184,115.87,180.652,112.524,6.693,6.693],"c:H5":[205.5,150.25,202.152,146.904,6.693,6.693],"c:J1":[119,245,109.855,240.675,18.29,17.26],"c:J4":[106,162,100.955,156.555,92.09,10.49],"c:J6":[205.5,110,194.155,103.455,22.69,10.19],"c:J7":[215.5,162,208.155,154.055,14.69,15.49],"c:J10":[214,237.383,206.655,229.438,14.69,15.49],"c:J11":[176,177.925,166.685,175.69,18.63,4.47],"c:F1":[106,205.5,102.975,200.855,6.05,9.29],"c:U801":[215,201.191,208.655,195.346,12.69,11.69],"v:J1":[176,177.93,166.155,175.495,19.69,4.87],"v:J2":[208.6,180,206.755,173.455,11.49,13.09],"v:J3":[208.6,212,206.755,205.455,11.49,13.09]};
const OX=163,OZ=178,T=1.6;
const X=x=>x-OX, Z=y=>y-OZ;

// what each part is. keys: board:ref (c core, v video card) or a drawn part's name
const HOT=[
 {id:'module',keys:['module'],k:'Plug-in module',t:'The brain',s:'Rockchip RK3568 · quad-core · Android',p:'A complete small computer with its own memory and storage. It runs full Android: maps, music and your apps. It plugs into the long socket under it, so it can be replaced or upgraded.',mark:null},
 {id:'sup',keys:['c:U201'],k:'Driftwood Core',t:'The watchman',s:'STM32 microcontroller',p:'A small chip that never runs Android. It watches the car\'s power, decides when Driftwood sleeps and wakes, and keeps listening to the car even when Android is busy or restarting.',mark:'STM32\nG0B1'},
 {id:'can',keys:['c:U301','c:U303','c:U305','c:U307','c:U302','c:U304','c:U306','c:U308'],k:'Driftwood Core',t:'Car network',s:'Four CAN FD channels',p:'Four pairs of chips, one pair per channel. This is how Driftwood reads what the car is doing: charge, speed, gear, doors and more.',mark:null},
 {id:'nrf',keys:['c:U801'],k:'Driftwood Core',t:'The always-on link',s:'Nordic nRF9151 · LTE-M + GPS',p:'A Driftwood Buoy, built into the board. It sips power, so it can stay reachable while the car sleeps and tell the Ocean Live app where the car is and how it\'s doing.',mark:'nRF9151'},
 {id:'modem',keys:['modem'],k:'Plug-in card',t:'Fast LTE',s:'Quectel EM05-G',p:'The fast connection for Android: live maps, streaming and updates. It is a standard card on its own socket, so it can be swapped as mobile networks change.',mark:null},
 {id:'pwr',keys:['c:U101','c:L101'],k:'Driftwood Core',t:'Car power',s:'12 V in, clean power out',p:'Takes the car\'s 12 V, with all the dips and spikes a real car has, and turns it into steady power for everything on the board.',mark:null},
 {id:'sim',keys:['c:J7','c:J10'],k:'Driftwood Core',t:'Two SIM slots',s:'One for each radio',p:'The fast LTE card and the always-on link each have their own SIM, so one never depends on the other.',mark:null},
 {id:'rx',keys:['v:U201'],k:'Video card',t:'Hears the car\'s picture',s:'TI FPD-Link III receiver',p:'Receives the picture the car makes for its center screen. Driftwood always knows what the factory screen would be showing, so it can hand it back at any moment.',mark:'DS90UB\n948-Q1'},
 {id:'tx',keys:['v:U202'],k:'Video card',t:'Sends Driftwood\'s picture',s:'TI FPD-Link III transmitter',p:'Sends Driftwood\'s picture to the center screen over the car\'s own screen cable. Touch comes back to Driftwood the same way.',mark:'DS90UB\n941AS-Q1'},
 {id:'rly',keys:['v:K301','v:K302','v:K303','v:K304'],k:'Video card',t:'Fail-safe relays',s:'Four signal relays',p:'With no power they connect the car straight to its screen, as if Driftwood wasn\'t there. Driftwood has to actively hold them to show its own picture.',mark:null},
 {id:'vmcu',keys:['v:U401'],k:'Video card',t:'Who gets the screen',s:'STM32 microcontroller',p:'The video card\'s own small brain. It decides who has the screen. Reverse always gets the factory camera, and if Driftwood stops answering, the factory screen comes back.',mark:'STM32\nG0B1'},
 {id:'hsd',keys:['v:J2','v:J3'],k:'Video card',t:'Screen cable, in and out',s:'Automotive HSD connectors',p:'The cable from the car plugs into one, the cable to the center screen into the other. Same plugs the car already uses.',mark:null},
 {id:'sw',keys:['v:SW1'],k:'Video card',t:'The off switch',s:'On the board',p:'Switches the takeover off completely. With it off, the card only passes the car\'s picture through.',mark:null}
];
const keyToHot={}; HOT.forEach(h=>h.keys.forEach(k=>keyToHot[k]=h));

const canvas=document.getElementById('in-c'), stage=document.getElementById('in-stage');
const R=new THREE.WebGLRenderer({canvas,antialias:true,alpha:true,preserveDrawingBuffer:true});
R.setPixelRatio(Math.min(devicePixelRatio||1,2));
R.toneMapping=THREE.ACESFilmicToneMapping; R.toneMappingExposure=1.0;
const scene=new THREE.Scene();
const cam=new THREE.PerspectiveCamera(32,1,2,4000);
const HOME=new THREE.Vector3(150,190,230); cam.position.copy(HOME);
const ctl=new OrbitControls(cam,canvas); ctl.enableDamping=true; ctl.dampingFactor=.08; ctl.minDistance=35; ctl.maxDistance=700; ctl.target.set(0,4,0); ctl.autoRotate=true; ctl.autoRotateSpeed=.7;

// soft studio reflections, built here so metal parts look like metal
(function(){
  const s=new THREE.Scene(); s.background=new THREE.Color(0x03070e);
  const g=new THREE.BoxGeometry(1,1,1);
  const lamp=(c,i,x,y,z,sx,sy,sz)=>{const m=new THREE.Mesh(g,new THREE.MeshBasicMaterial({color:new THREE.Color(c).multiplyScalar(i)}));m.position.set(x,y,z);m.scale.set(sx,sy,sz);s.add(m)};
  lamp(0xffffff,2.2,0,60,0,60,2,60); lamp(0x9fefff,1.6,-80,10,20,2,40,60); lamp(0xfff0dd,1.4,80,20,-30,2,30,50); lamp(0x5CE1E6,.9,0,5,-90,100,24,2); lamp(0x16304f,.5,0,-60,0,200,2,200);
  const pm=new THREE.PMREMGenerator(R); scene.environment=pm.fromScene(s,0.04).texture; pm.dispose(); scene.environmentIntensity=2.4;
})();
scene.add(new THREE.HemisphereLight(0xcfe9ff,0x0a1830,1.1));
const sun=new THREE.DirectionalLight(0xffffff,2.8); sun.position.set(120,220,90); scene.add(sun);
const rim=new THREE.DirectionalLight(0x5CE1E6,1.6); rim.position.set(-160,60,-140); scene.add(rim);

// glow under the boards
(function(){const c=document.createElement('canvas');c.width=c.height=256;const x=c.getContext('2d');const g=x.createRadialGradient(128,128,10,128,128,128);g.addColorStop(0,'rgba(127,214,203,.34)');g.addColorStop(1,'rgba(127,214,203,0)');x.fillStyle=g;x.fillRect(0,0,256,256);
 const m=new THREE.Mesh(new THREE.PlaneGeometry(420,420),new THREE.MeshBasicMaterial({map:glowTex(c),transparent:true,depthWrite:false}));m.rotation.x=-Math.PI/2;m.position.y=-14;scene.add(m)})();

const G={core:new THREE.Group(),module:new THREE.Group(),modem:new THREE.Group(),card:new THREE.Group()};
const LIFT={core:0,module:34,modem:24,card:58};
const root=new THREE.Group(); scene.add(root); Object.values(G).forEach(g=>root.add(g));
G.card.userData.base=T+3.0;  // the card rides 3 mm above the main board on its connector

const M={
 black:new THREE.MeshStandardMaterial({color:0x15181d,roughness:.55,metalness:.05}),
 chip:new THREE.MeshStandardMaterial({color:0x1b1e24,roughness:.42,metalness:.1}),
 steel:new THREE.MeshStandardMaterial({color:0xc9d0d8,roughness:.28,metalness:1}),
 brass:new THREE.MeshStandardMaterial({color:0xd0a850,roughness:.3,metalness:1}),
 cream:new THREE.MeshStandardMaterial({color:0xe6dcc2,roughness:.6}),
 pcb:new THREE.MeshStandardMaterial({color:0x0a1830,roughness:.6,metalness:0,envMapIntensity:.5}),
 gold:new THREE.MeshStandardMaterial({color:0xd9b45c,roughness:.3,metalness:1}),
 tan:new THREE.MeshStandardMaterial({color:0xb08a5a,roughness:.6}),
 zinc:new THREE.MeshStandardMaterial({color:0x9aa3ad,roughness:.45,metalness:.9}),
 blue:new THREE.MeshStandardMaterial({color:0x2f63c9,roughness:.5}),
 green:new THREE.MeshStandardMaterial({color:0x1f3a2a,roughness:.6})
};
function label(text,w,h,fg,bg,font){ // a printed marking as a texture
  const c=document.createElement('canvas'),s=24;c.width=Math.round(w*s);c.height=Math.round(h*s);const x=c.getContext('2d');
  if(bg){x.fillStyle=bg;x.fillRect(0,0,c.width,c.height)}
  x.fillStyle=fg;x.textAlign='center';x.textBaseline='middle';
  const L=text.split('\n');const fs=Math.min(c.height/(L.length*1.25),c.width/(Math.max(...L.map(l=>l.length))*.62));
  x.font=(font||'600')+' '+fs+'px Sora,"Nunito Sans",Arial,sans-serif';
  L.forEach((l,i)=>x.fillText(l,c.width/2,c.height/2+(i-(L.length-1)/2)*fs*1.2));
  const t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;t.anisotropy=8;return t;
}
function decal(g,text,cx,y,cz,w,h,fg,bg){
  const m=new THREE.Mesh(new THREE.PlaneGeometry(w,h),new THREE.MeshStandardMaterial({map:label(text,w,h,fg||'#aeb6c0',bg),transparent:!bg,roughness:.6,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-2}));
  m.rotation.x=-Math.PI/2;m.position.set(cx,y+.02,cz);m.userData.decal=true;g.add(m);return m;
}
function box(g,key,x0,z0,w,d,y0,h,mat){ // x0,z0 in board mm (top-left corner)
  const m=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),mat);m.position.set(X(x0)+w/2,y0+h/2,Z(z0)+d/2);if(key)m.userData.key=key;g.add(m);return m;
}
function cyl(g,key,x,z,r,y0,h,mat){const m=new THREE.Mesh(new THREE.CylinderGeometry(r,r,h,28),mat);m.position.set(X(x),y0+h/2,Z(z));if(key)m.userData.key=key;g.add(m);return m}
function court(k,inset){const p=P[k];return [p[2]+inset,p[3]+inset,p[4]-2*inset,p[5]-2*inset]}

function drawn(){
  const c=G.core;
  // standoffs
  ['H1','H2','H3','H4','H5'].forEach(h=>cyl(c,null,P['c:'+h][0],P['c:'+h][1],2.3,T,1.5,M.brass));
  // SMARC socket and M.2 socket
  let b=court('c:J4',1.2); box(c,null,b[0]+3,b[1]+1.2,b[2]-6,6.2,T,4.3,M.black);
  box(c,null,b[0]+5,b[1]+1.0,b[2]-10,.5,T+1.3,1.3,M.gold);
  b=court('c:J6',.8); box(c,null,b[0],b[1]+3.2,b[2],5.6,T,3.2,M.black);
  // power plug, fuse, SIMs, card socket, LTE-M chip
  b=court('c:J1',.6); box(c,null,b[0]+1,b[1]+3,b[2]-2,b[3]-3.6,T,9.6,M.black);
  for(let i=0;i<3;i++)for(let j=0;j<2;j++)box(c,null,b[0]+3.1+i*3.6,b[1]+b[3]-.65,2.6,.2,T+1.2+j*4.1,2.9,M.chip).material=new THREE.MeshStandardMaterial({color:0x050608,roughness:.9});
  b=court('c:F1',.5); box(c,null,b[0],b[1]+.4,b[2],b[3]-.8,T,.9,M.green); box(c,null,b[0],b[1],b[2],.9,T,.95,M.steel); box(c,null,b[0],b[1]+b[3]-.9,b[2],.9,T,.95,M.steel);
  ['J7','J10'].forEach(k=>{b=court('c:'+k,1.1);box(c,'c:'+k,b[0],b[1],b[2],b[3],T,1.35,M.steel);box(c,'c:'+k,b[0]+1.5,b[1]+b[3]-.3,b[2]-3,.8,T+.25,.7,M.black)});
  b=court('c:J11',.5); box(c,null,b[0]+1,b[1]+.6,b[2]-2,b[3]-1.2,T,1.5,M.cream);
  b=court('c:U801',.3); box(c,'c:U801',b[0],b[1],b[2],b[3],T,.55,M.pcb); box(c,'c:U801',b[0]+.4,b[1]+.4,b[2]-.8,b[3]-.8,T+.55,1.05,M.steel);
  decal(c,'NORDIC\nnRF9151',X(b[0])+b[2]/2,T+1.6,Z(b[1])+b[3]/2,8.5,5.2,'#2a2f36');

  // the compute module: 82 x 50 mm, on its standoffs
  const m=G.module, y=T+1.5, mx=106, mz=111.87;
  box(m,'module',mx,mz,82,50,y,1.2,M.pcb);
  const top=y+1.2;
  for(let i=0;i<150;i++) box(m,'module',mx+1.2+i*.53,mz+49.1,.32,.8,top-.01,.03,M.gold); // edge contacts
  box(m,'module',mx+31,mz+13,19,19,top,1.25,M.chip); decal(m,'Rockchip\nRK3568',X(mx+31)+9.5,top+1.25,Z(mz+13)+9.5,14,8,'#b9c1cb');
  box(m,'module',mx+55,mz+8,10,14.5,top,.95,M.chip); decal(m,'LPDDR4',X(mx+55)+5,top+.95,Z(mz+8)+7.25,8,2.4);
  box(m,'module',mx+55,mz+26,11.5,13,top,.95,M.chip); decal(m,'eMMC',X(mx+55)+5.75,top+.95,Z(mz+26)+6.5,8,2.6);
  box(m,'module',mx+14,mz+30,7,7,top,.85,M.chip); decal(m,'RK809',X(mx+14)+3.5,top+.85,Z(mz+30)+3.5,5.4,1.7);
  box(m,'module',mx+8,mz+6,16,13,top,2.0,M.steel); decal(m,'Wi-Fi · Bluetooth',X(mx+8)+8,top+2,Z(mz+6)+6.5,13,2.2,'#39414b');
  cyl(m,'module',mx+27.5,mz+8,1.0,top,1.2,M.gold); cyl(m,'module',mx+27.5,mz+15,1.0,top,1.2,M.gold);
  box(m,'module',mx+70,mz+12,4,4,top,1.9,M.chip); box(m,'module',mx+70,mz+20,4,4,top,1.9,M.chip); box(m,'module',mx+70,mz+30,3.2,2.5,top,.7,M.steel);
  let seed=7; const rnd=()=>(seed=(seed*16807)%2147483647)/2147483647;
  const busy=[[29,11,23,23],[53,6,15,35],[12,28,11,11],[6,4,24,17],[68,10,8,24],[0,0,9,9],[73,0,9,9],[0,33,9,9],[73,33,9,9]];
  for(let i=0;i<170;i++){const px=3+rnd()*75,pz=3+rnd()*41; if(busy.some(q=>px>q[0]-1.4&&px<q[0]+q[2]+.2&&pz>q[1]-1&&pz<q[1]+q[3]+.2))continue;
    const r=rnd(); if(r<.6)box(m,'module',mx+px,mz+pz,1.0,.5,top,.5,M.tan); else if(r<.9)box(m,'module',mx+px,mz+pz,1.0,.5,top,.35,M.chip); else box(m,'module',mx+px,mz+pz,2,2,top,.8,M.chip);}
  [[110,115.87],[184,115.87],[110,149.87],[184,149.87]].forEach(q=>{cyl(m,'module',q[0],q[1],2.2,top,1.3,M.steel)});

  // the LTE card: 30 x 42 mm
  const d=G.modem, dx=190.5, dz=108.25;
  box(d,'modem',dx,dz,30,42,y,.8,M.pcb);
  box(d,'modem',dx+1.2,dz+5.5,27.6,29,y+.8,1.6,M.steel);
  decal(d,'QUECTEL\nEM05-G\nLTE Cat 4',X(dx)+15,y+2.4,Z(dz)+20,22,16,'#1b232d','#eef2f6');
  cyl(d,'modem',dx+6,dz+38,1.0,y+.8,1.2,M.gold); cyl(d,'modem',dx+24,dz+38,1.0,y+.8,1.2,M.gold);
  for(let i=0;i<34;i++) if(i<5||i>9) box(d,'modem',dx+2.2+i*.76,dz+.1,.42,1.6,y+.79,.03,M.gold);
  cyl(d,'modem',205.5,150.25,2.0,y+.8,1.1,M.steel);

  // video card: its connector underneath, and the two screen-cable connectors
  const v=G.card;
  b=court('v:J1',.6); box(v,null,b[0]+1,b[1]+.5,b[2]-2,b[3]-1,-2.6,2.6,M.cream);
  ['J2','J3'].forEach((k,i)=>{b=court('v:'+k,.5); box(v,'v:'+k,b[0],b[1]+.8,7.2,b[3]-1.6,T,8.6,M.zinc); box(v,'v:'+k,b[0]+7.2,b[1]+1.3,b[2]-7.2,b[3]-2.6,T+.6,7.4,i?M.black:M.blue);
    box(v,'v:'+k,b[0]+b[2]-.05,b[1]+2.6,.2,b[3]-5.2,T+2,4.6,new THREE.MeshStandardMaterial({color:0x06080a,roughness:.9}))});
}

function plane(g,url,w,h,cx,cz,y,up,done){
  new THREE.TextureLoader().load(url,t=>{t.colorSpace=THREE.SRGBColorSpace;t.anisotropy=R.capabilities.getMaxAnisotropy();
    const m=new THREE.Mesh(new THREE.PlaneGeometry(w,h),new THREE.MeshStandardMaterial({map:t,roughness:.62,metalness:0,envMapIntensity:.5,polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1}));
    m.rotation.x=up?-Math.PI/2:Math.PI/2;m.position.set(cx,y,cz);g.add(m);done()},undefined,done);
}
let pending=0,total=0; const prog=document.getElementById('in-prog');
function step(){pending--;prog.style.width=(100*(total-pending)/total)+'%';if(pending<=0){document.getElementById('in-load').style.opacity=0;window.__ready=true}}
function job(){pending++;total++;return step}

function loadBoard(url,g,pref,marks){
  const done=job();
  {
    new GLTFLoader().load(url,gl=>{
      const s=gl.scene;s.scale.setScalar(1000);s.position.set(-OX,0,-OZ);g.add(s);s.updateMatrixWorld(true);
      s.traverse(o=>{if(o.isMesh&&o.material){o.material.envMapIntensity=1}});
      // every named part knows which board it is on
      const kids=(s.children.length===1&&!s.children[0].isMesh&&s.children[0].children.length>5)?s.children[0].children:s.children;
      kids.forEach(o=>{if(o.name){o.userData.key=pref+o.name}});
      // printed markings on the chips that matter
      HOT.forEach(h=>{if(!h.mark)return;h.keys.forEach(k=>{if(k.slice(0,2)!==pref)return;const o=kids.find(q=>q.userData.key===k);if(!o)return;
        const bb=new THREE.Box3().setFromObject(o),c=bb.getCenter(new THREE.Vector3()),sz=bb.getSize(new THREE.Vector3());const lead=k.endsWith('U201')&&pref==='c:'||k.endsWith('U401')?3.6:2.2;
        decal(g,h.mark,c.x,bb.max.y-g.position.y,c.z,sz.x-lead,Math.min(sz.z-lead,(sz.x-lead)*.62),'#aab3bd')})});
      done();
    },undefined,e=>{console.error(e);done()});
  }
}

drawn();
plane(G.core,'/img/inside/core-top.jpg',126,156,0,0,T+.012,true,job());
plane(G.core,'/img/inside/core-bot.jpg',126,156,0,0,-.012,false,job());
plane(G.card,'/img/inside/card-top.jpg',72,56,X(182),Z(198),T+.012,true,job());
plane(G.card,'/img/inside/card-bot.jpg',72,56,X(182),Z(198),-.012,false,job());
loadBoard('/models/nova-core.glb',G.core,'c:');
loadBoard('/models/video-card.glb',G.card,'v:');

// pull apart
const ex=document.getElementById('in-ex'); let exNow=0,exGoal=0;
ex.addEventListener('input',()=>{exGoal=+ex.value});
function place(){for(const k in G)G[k].position.y=(G[k].userData.base||0)+LIFT[k]*exNow}
place();

// picking
const ray=new THREE.Raycaster(),mouse=new THREE.Vector2();
const hl=new THREE.Group();scene.add(hl);
function hotOf(o){while(o){if(o.userData&&o.userData.key&&keyToHot[o.userData.key])return keyToHot[o.userData.key];o=o.parent}return null}
function objsOf(h){const a=[];root.traverse(o=>{if(o.userData.key&&h.keys.includes(o.userData.key))a.push(o)});return a}
function pick(ev){const r=canvas.getBoundingClientRect();mouse.set((ev.clientX-r.left)/r.width*2-1,-(ev.clientY-r.top)/r.height*2+1);ray.setFromCamera(mouse,cam);
  const hits=ray.intersectObjects(root.children,true);for(const h of hits){if(h.object.userData.decal)continue;return hotOf(h.object)}return null}
let sel=null,hover=null;
function outline(h){while(hl.children.length)hl.remove(hl.children[0]);if(!h)return;
  const groups={};objsOf(h).forEach(o=>{const k=o.userData.key;(groups[k]=groups[k]||new THREE.Box3()).expandByObject(o)});
  Object.values(groups).forEach(b=>{b.expandByScalar(.5);const x=new THREE.Box3Helper(b,0x5CE1E6);x.material.depthTest=false;x.material.transparent=true;x.material.opacity=.95;hl.add(x)})}
const cardEl=document.getElementById('in-card');
let fly=null;
function show(h,move){sel=h;document.querySelectorAll('#in-tour button').forEach(b=>b.classList.toggle('on',h&&b.dataset.id===h.id));
  if(!h){cardEl.classList.remove('on');outline(hover);return}
  document.getElementById('in-k').textContent=h.k;document.getElementById('in-t').textContent=h.t;document.getElementById('in-s').textContent=h.s;document.getElementById('in-p').textContent=h.p;cardEl.classList.add('on');
  outline(h);ctl.autoRotate=false;spinB.setAttribute('aria-pressed','false');
  if(move){const b=new THREE.Box3();objsOf(h).forEach(o=>b.expandByObject(o));const c=b.getCenter(new THREE.Vector3()),s=b.getSize(new THREE.Vector3()).length();
    const dir=cam.position.clone().sub(ctl.target).normalize();if(dir.y<.45){dir.y=.6;dir.normalize()}
    fly={t:0,p0:cam.position.clone(),q0:ctl.target.clone(),p1:c.clone().add(dir.multiplyScalar(Math.max(70,s*2.6))),q1:c}}}
let down=null;
canvas.addEventListener('pointerdown',e=>{down=[e.clientX,e.clientY]});
canvas.addEventListener('pointerup',e=>{if(!down)return;const d=Math.hypot(e.clientX-down[0],e.clientY-down[1]);down=null;if(d>6)return;const h=pick(e);show(h,!!h)});
canvas.addEventListener('pointermove',e=>{if(e.pointerType==='touch'||down)return;const h=pick(e);if(h!==hover){hover=h;canvas.classList.toggle('in-hot',!!h);outline(sel||h)}});
document.getElementById('in-close').onclick=()=>show(null);
const spinB=document.getElementById('in-spin');
spinB.onclick=()=>{ctl.autoRotate=!ctl.autoRotate;spinB.setAttribute('aria-pressed',ctl.autoRotate)};
ctl.addEventListener('start',()=>{fly=null});
document.getElementById('in-home').onclick=()=>{show(null);exGoal=0;ex.value=0;fly={t:0,p0:cam.position.clone(),q0:ctl.target.clone(),p1:HOME.clone(),q1:new THREE.Vector3(0,4,0)}};
document.getElementById('in-flip').onclick=()=>{show(null);const under=cam.position.y>0;fly={t:0,p0:cam.position.clone(),q0:ctl.target.clone(),p1:new THREE.Vector3(120,under?-210:190,210),q1:new THREE.Vector3(0,4,0)}};
const tour=document.getElementById('in-tour');
HOT.forEach(h=>{const b=document.createElement('button');b.textContent=h.t;b.dataset.id=h.id;b.onclick=()=>{show(h,true);stage.scrollIntoView({behavior:'smooth',block:'nearest'})};tour.appendChild(b)});

function size(){const w=stage.clientWidth,h=stage.clientHeight;R.setSize(w,h,false);cam.aspect=w/h;cam.fov=w<600?44:32;cam.updateProjectionMatrix()}
new ResizeObserver(size).observe(stage);size();
const ease=t=>t<.5?4*t*t*t:1-Math.pow(-2*t+2,3)/2;
function tick(){requestAnimationFrame(tick);
  if(Math.abs(exGoal-exNow)>.0005){exNow+=(exGoal-exNow)*.12;place();if(sel)outline(sel)}
  if(fly){fly.t=Math.min(1,fly.t+.022);const k=ease(fly.t);cam.position.lerpVectors(fly.p0,fly.p1,k);ctl.target.lerpVectors(fly.q0,fly.q1,k);if(fly.t>=1)fly=null}
  ctl.update();R.render(scene,cam)}
tick();
// for making still pictures
window.__view=(p,t,e,spin)=>{cam.position.set(p[0],p[1],p[2]);ctl.target.set(t[0],t[1],t[2]);exNow=exGoal=e||0;ex.value=exNow;place();ctl.autoRotate=!!spin;ctl.update()};
window.__show=id=>show(HOT.find(h=>h.id===id)||null,false);
