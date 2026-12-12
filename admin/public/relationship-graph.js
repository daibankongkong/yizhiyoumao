'use strict';
(function(root) {
  const parent=type=>type==='mother'||type==='father';
  const kin=type=>parent(type)||type==='sibling';
  function select(data,{mode='ego',focus='',query='',type='',certainty='',location='',social=false,isolated=true}={}) {
    const cats=data.cats,ids=new Set(cats.map(c=>c.id));
    let edges=data.edges.filter(e=>ids.has(e.from)&&ids.has(e.to)&&(!type||e.type===type)&&(!certainty||e.certainty===certainty)&&(mode!=='family'||social||kin(e.type)));
    if(mode==='ego'&&!ids.has(focus)) {
      const degree=new Map(cats.map(c=>[c.id,0]));for(const e of edges){degree.set(e.from,degree.get(e.from)+1);degree.set(e.to,degree.get(e.to)+1);}
      focus=[...cats].sort((a,b)=>degree.get(b.id)-degree.get(a.id)||a.id.localeCompare(b.id))[0]?.id||'';
    }
    let scope=null;
    if(focus&&mode==='family') {
      scope=new Set([focus]);let changed=true;
      while(changed){changed=false;for(const e of edges)if(kin(e.type)&&(scope.has(e.from)||scope.has(e.to))){for(const id of [e.from,e.to])if(!scope.has(id)){scope.add(id);changed=true;}}}
      if(social){const family=new Set(scope);for(const e of edges)if(family.has(e.from)||family.has(e.to)){scope.add(e.from);scope.add(e.to);}}
      edges=edges.filter(e=>scope.has(e.from)&&scope.has(e.to));
    } else if(focus)edges=edges.filter(e=>e.from===focus||e.to===focus);
    const text=query.trim().toLowerCase();
    const matches=new Set(cats.filter(c=>(!location||c.location===location)&&(!text||[c.name,c.coatColor,c.location].join(' ').toLowerCase().includes(text))).map(c=>c.id));
    if(location||text)edges=edges.filter(e=>matches.has(e.from)||matches.has(e.to));
    const connected=new Set(edges.flatMap(e=>[e.from,e.to]));
    const visible=cats.filter(c=>connected.has(c.id)||(c.id===focus&&matches.has(c.id))||(isolated&&!focus&&!type&&!certainty&&matches.has(c.id)&&(!scope||scope.has(c.id))));
    // Always keep the focal cat in the drawing, even when it sorts after the cap.
    const graphCats=[...visible].sort((a,b)=>(a.id===focus?-1:b.id===focus?1:0)).slice(0,60),graphIds=new Set(graphCats.map(c=>c.id));
    return {cats:visible,graphCats,edges,graphEdges:edges.filter(e=>graphIds.has(e.from)&&graphIds.has(e.to)),focus};
  }
  function layout(cats,edges,{mode='ego',focus=''}={}) {
    const positions=new Map();if(!cats.length)return {positions,width:960,height:680};
    if(mode==='ego'||mode==='overview') {
      const around=mode==='ego'?cats.filter(c=>c.id!==focus):cats;
      const radius=Math.max(mode==='ego'?330:285,around.length*172/(2*Math.PI));
      const width=Math.max(960,radius*2+230),height=Math.max(740,radius*2+190),cx=width/2,cy=height/2;
      if(mode==='ego'&&cats.some(c=>c.id===focus))positions.set(focus,{x:cx,y:cy});
      const order=cat=>{const e=edges.find(e=>(e.from===focus&&e.to===cat.id)||(e.to===focus&&e.from===cat.id));return !e?3:parent(e.type)?(e.to===focus?0:2):e.type==='sibling'?1:3;};
      around.sort((a,b)=>order(a)-order(b)||a.id.localeCompare(b.id)).forEach((c,i)=>{const angle=-Math.PI/2+2*Math.PI*i/Math.max(1,around.length);positions.set(c.id,{x:cx+radius*Math.cos(angle),y:cy+radius*Math.sin(angle)});});
      return {positions,width,height};
    }
    const ids=new Set(cats.map(c=>c.id)),parents=edges.filter(e=>parent(e.type)&&e.certainty==='confirmed'&&ids.has(e.from)&&ids.has(e.to));
    const levels=new Map(cats.map(c=>[c.id,0]));
    // Confirmed parental edges are a DAG; bound passes for legacy malformed data.
    for(let pass=0;pass<cats.length;pass++){let changed=false;for(const e of parents){const next=Math.min(cats.length-1,levels.get(e.from)+1);if(next>levels.get(e.to)){levels.set(e.to,next);changed=true;}}if(!changed)break;}
    const rows=[...new Set(levels.values())].sort((a,b)=>a-b).map(level=>({level,cats:cats.filter(c=>levels.get(c.id)===level)}));
    const width=Math.max(960,...rows.map(row=>row.cats.length*184+100));
    for(const row of rows){
      const bary=cat=>{const ps=parents.filter(e=>e.to===cat.id).map(e=>positions.get(e.from)?.x).filter(Number.isFinite);return ps.length?ps.reduce((a,b)=>a+b,0)/ps.length:width/2;};
      row.cats.sort((a,b)=>bary(a)-bary(b)||a.id.localeCompare(b.id));
      row.cats.forEach((c,i)=>positions.set(c.id,{x:width/2+(i-(row.cats.length-1)/2)*184,y:110+row.level*300}));
    }
    return {positions,width,height:Math.max(440,240+Math.max(...levels.values())*300)};
  }
  function curve(edge,positions,index=0,total=1) {
    const a=positions.get(edge.from),b=positions.get(edge.to);if(!a||!b)return null;
    const dx=b.x-a.x,dy=b.y-a.y,length=Math.hypot(dx,dy)||1;
    const trim=(point,x,y)=>{const t=Math.min(73/(Math.abs(x)||.001),64/(Math.abs(y)||.001));return {x:point.x+x*t,y:point.y+y*t};};
    const start=trim(a,dx,dy),end=trim(b,-dx,-dy),offset=(index-(total-1)/2)*95;
    const cx=(a.x+b.x)/2-dy/length*offset,cy=(a.y+b.y)/2+dx/length*offset;
    return {path:`M ${start.x} ${start.y} Q ${cx} ${cy} ${end.x} ${end.y}`,x:(start.x+2*cx+end.x)/4,y:(start.y+2*cy+end.y)/4,start,end,cx,cy};
  }
  function viewport(svg,size,handlers) {
    const initial={x:0,y:0,width:size.width,height:size.height};let box={...initial},drag=null,suppress=false,closed=false;
    const update=()=>{svg.setAttribute('viewBox',[box.x,box.y,box.width,box.height].join(' '));handlers.zoom?.(initial.width/box.width);};
    const point=e=>{const p=svg.createSVGPoint();p.x=e.clientX;p.y=e.clientY;return p.matrixTransform(svg.getScreenCTM().inverse());};
    const zoom=(factor,at={x:box.x+box.width/2,y:box.y+box.height/2})=>{const width=Math.max(initial.width/4,Math.min(initial.width/.4,box.width/factor)),ratio=width/box.width;box={x:at.x-(at.x-box.x)*ratio,y:at.y-(at.y-box.y)*ratio,width,height:box.height*ratio};update();};
    const end=()=>{if(!drag)return;const id=drag.id;drag=null;svg.classList.remove('is-dragging');if(svg.hasPointerCapture(id))svg.releasePointerCapture(id);};
    svg.addEventListener('pointerdown',e=>{
      if(drag||e.button!==0)return;suppress=false;const target=e.target.closest('[data-rel-cat]'),id=target?.dataset.relCat,node=id&&handlers.position(id);
      drag={id:e.pointerId,x:e.clientX,y:e.clientY,nodeId:id,node:node?{...node}:null,box:{...box},scale:svg.getScreenCTM()?.a||1,moved:false,edgeId:e.target.closest('[data-rel-edge]')?.dataset.relEdge};
      svg.setPointerCapture(e.pointerId);target?.focus({preventScroll:true});if(!target)svg.focus({preventScroll:true});e.preventDefault();
    });
    svg.addEventListener('pointermove',e=>{
      if(drag?.id!==e.pointerId)return;const dx=e.clientX-drag.x,dy=e.clientY-drag.y;if(!drag.moved&&Math.hypot(dx,dy)<5)return;
      drag.moved=true;suppress=true;svg.classList.add('is-dragging');
      if(drag.node)handlers.move(drag.nodeId,{x:drag.node.x+dx/drag.scale,y:drag.node.y+dy/drag.scale});
      else {box={...drag.box,x:drag.box.x-dx/drag.scale,y:drag.box.y-dy/drag.scale};update();}
    });
    svg.addEventListener('pointerup',e=>{if(drag?.id!==e.pointerId)return;const action=drag;end();if(!action.moved){suppress=true;if(action.nodeId)handlers.cat(action.nodeId);else if(action.edgeId)handlers.edge(action.edgeId);}});
    svg.addEventListener('pointercancel',e=>{if(drag?.id===e.pointerId){suppress=true;end();}});
    svg.addEventListener('lostpointercapture',e=>{if(drag?.id===e.pointerId)end();});root.addEventListener('blur',end);
    svg.addEventListener('wheel',e=>{if(drag)return;e.preventDefault();zoom(e.deltaY<0?1.15:1/1.15,point(e));},{passive:false});
    svg.addEventListener('click',e=>{if(suppress){suppress=false;return;}const cat=e.target.closest('[data-rel-cat]'),edge=e.target.closest('[data-rel-edge]');if(cat)handlers.cat(cat.dataset.relCat);else if(edge)handlers.edge(edge.dataset.relEdge);});
    svg.addEventListener('keydown',e=>{
      const cat=e.target.closest('[data-rel-cat]'),edge=e.target.closest('[data-rel-edge]');
      if(['Enter',' '].includes(e.key)&&(cat||edge)){e.preventDefault();if(cat)handlers.cat(cat.dataset.relCat);else handlers.edge(edge.dataset.relEdge);return;}
      if(['+','=','-','0','ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)){
        e.preventDefault();if(e.key==='0'){box={...initial};update();}else if(['+','=','-'].includes(e.key))zoom(e.key==='-'?1/1.25:1.25);
        else {const distance=box.width*.07;if(e.key==='ArrowLeft')box.x-=distance;if(e.key==='ArrowRight')box.x+=distance;if(e.key==='ArrowUp')box.y-=distance;if(e.key==='ArrowDown')box.y+=distance;update();}
      }
    });update();
    return {zoom,reset(){end();box={...initial};update();},destroy(){if(closed)return;closed=true;end();root.removeEventListener('blur',end);}};
  }
  const api={select,layout,curve,viewport,parent,kin};root.RelationshipGraph=api;if(typeof module==='object'&&module.exports)module.exports=api;
})(typeof window==='object'?window:globalThis);
