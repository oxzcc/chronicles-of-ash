const $=s=>document.querySelector(s)
const stage=$('article'), sheet=$('#sheet'), track=$('#track'), thumb=track.firstElementChild
const bio=$('#bio'), nickname=$('#nickname'), hero=$('#hero')
const attributes=['Интеллект','Мудрость','Харизма','Сила','Ловкость','Телосложение']
const short=['ИНТ','МДР','ХАР','СИЛ','ЛОВ','ТЕЛ']
const skills={Расследование:0,Уклонение:4,Скрытность:4,Взлом:4,Оккультизм:0,История:0,Психология:1,Естествознание:0,Внимательность:1,Архивы:0,Медицина:1,Атлетика:3,Убеждение:2,Обман:2,Запугивание:2}
const granted=['Расследование','Убеждение','Архивы','Медицина','Атлетика','Оккультизм']
screenEl.querySelectorAll('.talent').forEach((el,i)=>{
 const stat=document.createElement('span')
 stat.textContent=short[skills[granted[i]]]
 el.append(granted[i],' ',stat)
})
const fears=['Темнота','Замкнутые пространства','Высота','Глубокая вода','Кровь','Насекомые','Мертвецы','Толпа']
const cost=[0,1,2,3,4,5,7,9]
const genders=[0,1,0,1,0,1]
const alternatePortraits=['assets/0f.webp','assets/1m.webp','assets/2f.webp','assets/3m.webp','assets/4f.webp','assets/5m.webp']
const portraits=genders.map((g,i)=>{
 const card=$('.portrait.c'+i).getAttribute('xlink:href')
 return g?[alternatePortraits[i],card]:[card,alternatePortraits[i]]
})
let options=[], portraitRun=0
let profession,gender,base,chosen,fear,variant,fade
function renderStarterItems(list,items){
 list.replaceChildren(...items.map(({name,icon,hint})=>{
  const item=document.createElement('li')
  if(hint){
   item.tabIndex=0
   item.addEventListener("focus",()=>activate(item.closest("section")))
   explain(item,hint,screenEl,$("#professionTip"))
  }
  if(icon){
   const img=document.createElement('img')
   img.src=icon
   img.alt=name
   item.append(img)
  }
  if(!icon)item.append(name)
  return item
 }))
}
const explanations={
 Интеллект:'Помогает сопоставлять улики, разгадывать загадки и вспоминать факты.',
 Мудрость:'Помогает замечать опасность и понимать намерения людей.',
 Харизма:'Помогает влиять на людей словами и держаться уверенно.',
 Сила:'Определяет, какой груз вы поднимете и сможете ли выбить дверь.',
 Ловкость:'Помогает быстро реагировать, двигаться тихо и точно работать руками.',
 Телосложение:'Определяет, насколько хорошо вы переносите ранения, болезни и усталость.',
 Расследование:'Помогает связать улики и восстановить ход событий.',
 Уклонение:'Позволяет вовремя уйти от удара или отскочить от опасности.',
 Скрытность:'Помогает незаметно пройти мимо охраны или проследить за подозреваемым.',
 Взлом:'Помогает открывать замки без ключа.',
 Оккультизм:'Позволяет распознавать тайные символы и понимать смысл ритуалов.',
 История:'Помогает связать находку с событиями прошлого.',
 Психология:'Помогает по поведению собеседника понять, что он скрывает.',
 Естествознание:'Помогает определить происхождение необычных следов, растений и веществ.',
 Внимательность:'Позволяет заметить мелкие детали или услышать тихий шорох.',
 Архивы:'Помогает найти нужные сведения в газетах, книгах и старых записях.',
 Медицина:'Помогает оказать первую помощь и определить причину смерти.',
 Атлетика:'Помогает перелезть через ограду, переплыть реку или догнать беглеца.',
 Убеждение:'Помогает доводами склонить собеседника на свою сторону.',
 Обман:'Помогает выдать выдумку за правду или скрыть свои намерения.',
 Запугивание:'Помогает добиться ответа или уступки с помощью угроз.'
}
const tips=Array.from(document.querySelectorAll(".help-tip"))
let tipTimer
function hideTip(){
 clearTimeout(tipTimer)
 tips.forEach(tip=>tip.classList.remove('visible'))
}
function explain(el,text,surface=stage,tip=$('#helpTip')){
 el.setAttribute('aria-description',text)
 function schedule(){
  hideTip()
  tipTimer=setTimeout(()=>{
   if(!el.matches(':hover,:focus-visible')||surface.inert||surface.hidden)return
   tip.textContent=text
   const box=el.getBoundingClientRect(), bounds=surface.getBoundingClientRect()
   const scale=bounds.width/surface.offsetWidth
   const gap=12, rim=2
   const left=(box.left-bounds.left)/scale+rim
   const below=(box.bottom-bounds.top)/scale+gap
   const above=(box.top-bounds.top)/scale-gap-tip.offsetHeight
   tip.style.left=Math.max(rim,Math.min(left,surface.clientWidth-tip.offsetWidth-rim))+'px'
   tip.style.top=(below+tip.offsetHeight+rim<=surface.clientHeight?below:Math.max(above,rim))+'px'
   tip.classList.add('visible')
  },600)
 }
 el.addEventListener('pointerenter',e=>{if(e.pointerType!=='touch')schedule()})
 el.addEventListener('focus',schedule)
 for(const event of ['pointerleave','pointerdown','blur'])el.addEventListener(event,hideTip)
}
sheet.addEventListener('scroll',hideTip)
window.addEventListener('blur',hideTip)
function layout(){
 hideTip()
 const scale=Math.min(innerWidth/1920,innerHeight/1089,1)
 stage.style.setProperty('--scale',scale)
 stage.style.setProperty('--height',Math.min(1600,innerHeight/scale)+'px')
 stage.style.setProperty('--cap',851/scale+'px')
 scrollBar()
}
function scrollBar(){
 const ratio=sheet.clientHeight/sheet.scrollHeight
 track.hidden=!(ratio<1)
 if(track.hidden)return
 thumb.style.height=100*ratio+'%'
 thumb.style.transform='translateY('+track.clientHeight*sheet.scrollTop/sheet.scrollHeight+'px)'
}
sheet.onscroll=scrollBar
new ResizeObserver(scrollBar).observe($('#content'))
window.addEventListener('resize',layout)
let grip
track.onpointerdown=e=>{
 track.setPointerCapture(e.pointerId)
 const rect=thumb.getBoundingClientRect()
 grip=e.target===thumb?e.clientY-rect.top:rect.height/2
 track.onpointermove(e)
}
track.onpointermove=e=>{
 if(!track.hasPointerCapture(e.pointerId))return
 const r=track.getBoundingClientRect()
 sheet.scrollTop=(e.clientY-r.top-grip)/r.height*sheet.scrollHeight
}
function chip(parent,label,fn){
 const el=document.createElement('button')
 el.textContent=label
 el.onclick=fn
 $(parent).append(el)
 return el
}
function select(parent,test){
 Array.from($(parent).children).forEach((el,i)=>el.setAttribute('aria-pressed',test(i)))
}
function ready(){
 $('footer').hidden=!(nickname.value.trim() && chosen.size===2 && fear)
}
nickname.oninput=ready
function counters(){
 const left=27-base.reduce((sum,n)=>sum+cost[n-8],0)
 $('#points').textContent='Свободно очков: '+left
 Array.from($('#stats').children).forEach((cell,i)=>{
  const n=base[i]
  const badge=cell.querySelector('b')
  badge.dataset.value=n
  badge.firstElementChild.textContent=n
  const [minus,plus]=cell.querySelectorAll('button')
  minus.disabled=n===8
  plus.disabled=n===15||cost[n-7]-cost[n-8]>left
 })
}
attributes.forEach((name,i)=>{
 const cell=document.createElement('div')
 cell.innerHTML=name+'<div><button aria-label="Уменьшить '+name+'"></button><b><span></span></b><button aria-label="Увеличить '+name+'"></button></div>'
 cell.querySelectorAll('button').forEach((button,j)=>button.onclick=()=>{base[i]+=j?1:-1;counters()})
 explain(cell,explanations[name])
 $('#stats').append(cell)
})
function showPortrait(index,instant=false){
 variant=index
 select('#variants',i=>[1,2,3,4,0][i]===index)


 clearTimeout(fade)
 function swap(){
  const src=new URL(options[index-1]?.url || portraits[profession][gender],document.baseURI).href
  if(hero.src!==src)hero.src=src
  hero.style.transform='translateX(-50%)'
  hero.classList.toggle('alt',index!==0)
  hero.style.opacity=1
 }
 if(instant||matchMedia('(prefers-reduced-motion:reduce)').matches)swap()
 else{hero.style.opacity=0;fade=setTimeout(swap,245)}
}
$('#gender').querySelectorAll('button').forEach((el,i)=>el.onclick=()=>{
 options=[];portraitRun++;panel("entry");gender=i;select('#gender',j=>j===i);showPortrait(0)
})
for(const i of [1,2,3,4,0])chip('#variants',i||'Исходный',()=>showPortrait(i))
function panel(state){
 for(const id of ['entry','loading','results'])$('#'+id).hidden=id!==state
}
function draft(){
 return {world:'arkham',race:'human',cls:ids[profession],name:nickname.value.trim(),backstory:bio.value.trim(),gender:gender?'f':'m',base:Object.fromEntries(['int','wis','cha','str','dex','con'].map((k,i)=>[k,base[i]])),skills:[...chosen],phobia:fear}
}
function notify(message){
 const error=$('#creator-error')
 error.textContent=message
 error.hidden=!message
}
async function request(url,body){
 const res=await fetch(url,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})
 const data=await res.json()
 if(!res.ok)throw Error(data.error||'Ошибка сервера')
 return data
}
$('#generate').onclick=async()=>{
 const run=++portraitRun
 const notes=$('#description').value.trim()
 $('#caption').textContent=notes
 notify('');panel('loading')
 try{
  const {options:jobs}=await request('/api/portraits',{draft:draft(),notes})
  for(let attempt=0;attempt<180&&run===portraitRun;attempt++){
   await new Promise(r=>setTimeout(r,1000))
   if(run!==portraitRun)return
   const {images}=await request('/api/portraits?ids='+jobs.map(j=>j.id).join(','))
   if(run!==portraitRun)return
   if(images.some(i=>['queued','working'].includes(i.status)))continue
   options=jobs.map(j=>images.find(im=>im.id===j.id&&im.url))
   const first=options.findIndex(Boolean)
   if(first<0)throw Error('Не удалось подготовить портреты')
   Array.from($('#variants').children).forEach((el,i)=>el.disabled=i<4&&!options[i])
   showPortrait(first+1,true);panel('results');return
  }
  if(run===portraitRun)throw Error('Портреты пока не готовы')
 }catch(e){if(run===portraitRun){notify(e.message);panel('entry')}}
}
fears.forEach((label,i)=>chip('#fears',label,()=>{
 fear=label;select('#fears',j=>i===j);ready()
}))
function setBackState(onCards, moving=false){
 const button=$('#back')
 button.disabled=moving
 button.title=onCards?'В главное меню':'Назад'
}
let entrance
function transitionCreator(back=false){
 const card=screenEl.querySelector('.portrait.c'+profession)
 const controller=new AbortController()
 entrance=controller
 setBackState(back,true)
 if(back){
  clearTimeout(fade)
  hero.style.opacity=1
  activate(null)
  screenEl.hidden=false
 }else stage.style.visibility='hidden'
 stage.inert=screenEl.inert=true
 const motions=[]
 function finish(){
  for(const motion of motions)motion.cancel()
  card.style.visibility=''
  stage.style.visibility=''
  stage.inert=screenEl.inert=false
  screenEl.hidden=!back
  stage.hidden=back
  setBackState(back)
  if(back)activate(screenEl.querySelector("section:hover"))
  entrance=null
 }
 controller.signal.onabort=finish
 Promise.all([hero.decode(),document.fonts.ready]).catch(()=>{}).then(()=>{
  if(controller.signal.aborted)return
  const start=card.getBoundingClientRect()
  const end=hero.getBoundingClientRect()
  const scale=stage.getBoundingClientRect().width/1920
  const dx=(start.left+start.width/2-end.left-end.width/2)/scale
  const dy=(start.top+start.height/2-end.top-end.height/2)/scale
  const from='translateX(-50%) translate('+dx+'px,'+dy+'px) scale('+start.height/end.height+')'
  function animate(el,frames,duration,delay=0){
   // Mirror the entire 840 ms timeline, including staggered starts.
   motions.push(el.animate(frames,{duration,delay:back?840-duration-delay:delay,
    direction:back?'reverse':'normal',fill:'both',easing:'cubic-bezier(.35,0,.15,1)'}))
  }
  if(back){
   // Blend into the card's own artwork even if the player changed their avatar.
   animate(card,[{opacity:1},{opacity:0}],190)
   animate(hero,[{opacity:0},{opacity:1}],190)
   if(!$('footer').hidden){
    for(const pseudoElement of ['::before',null]){
     const el=pseudoElement?$('footer'):$('#finish')
     motions.push(el.animate([{opacity:1},{opacity:0}],{duration:240,fill:'both',pseudoElement}))
    }
   }
  }else card.style.visibility='hidden'
  stage.style.visibility=''
  animate(hero,[{transform:from,maskSize:'100% 72%'},{transform:hero.style.transform,maskSize:'100% 100%'}],780)
  animate($('#scenery'),[{opacity:0},{opacity:1}],700)
  animate(screenEl,[{opacity:1},{opacity:0}],640)
  for(const el of [sheet,track,$('aside')]){
   const offset=el.matches('aside')?110:-110
   animate(el,[{opacity:0,transform:'translateX('+offset+'px)'},{opacity:1,transform:'none'}],520,320)
  }
  if(back)for(const motion of motions)motion.playbackRate=2
  Promise.all(motions.map(m=>m.finished)).then(finish,()=>{})
 })
}
function route(){
 hideTip()
 entrance?.abort()
 const fromCards=!screenEl.hidden

 caseRun?.abort()
 dialog.close()
 const next=ids.indexOf(location.hash.split('#step-2/')[1])
 const motion=new URLSearchParams(location.search).get("motion")!=="off"&&!matchMedia("(prefers-reduced-motion:reduce)").matches
 if(next<0&&!stage.hidden&&motion){
  document.title='Выберите профессию'
  transitionCreator(true)
  return
 }
 options=[];portraitRun++;profession=next
 stage.hidden=profession<0
 const move=fromCards&&!stage.hidden&&motion
 screenEl.hidden=!stage.hidden&&!move
 setBackState(stage.hidden,move)
 document.title=stage.hidden?'Выберите профессию':'Создайте персонажа'
 if(stage.hidden){activate(null);return}
 $('#job').textContent=names[profession]
 nickname.value=bio.value=$('#description').value=''
 gender=genders[profession];chosen=new Set();fear=null;base=attributes.map(()=>12)
 select('#gender',i=>i===gender);select('#fears',()=>false)
 counters()
 const fixed=granted[profession]
 const list=[fixed,...Object.keys(skills).filter(x=>x!==fixed)]
 $('#skills').replaceChildren()
 function updateSkills(){
  const left=2-chosen.size
  $('#skillHint span').textContent=left?'Выберите '+left:'Выбрано 2'
  select('#skills',i=>!i||chosen.has(list[i]))
  Array.from($('#skills').children).forEach((el,i)=>{
   el.disabled=!i||(!left&&!chosen.has(list[i]))
  })
  ready()
 }
 list.forEach(name=>{
  const button=chip('#skills',name,()=>{
   if(chosen.has(name))chosen.delete(name)
   else if(chosen.size<2)chosen.add(name)
   updateSkills()
  })
  const tag=document.createElement('span')
  tag.textContent=short[skills[name]]
  button.append(tag)
  explain(button,explanations[name])
  if(name===fixed){
   button.className='fixed'
   button.setAttribute('aria-label',name+' — навык профессии')
  }
 })
 updateSkills()
 panel('entry');showPortrait(0,true);ready();sheet.scrollTop=0;scrollBar()
 if(move)transitionCreator()
}
$('#finish').onclick=()=>{
 if(dialog.open)return
 notify('')
 startCase()
 parent.postMessage({type:'create-arkham',draft:draft(),portraitId:options[variant-1]?.id},location.origin)
}
window.addEventListener('message',e=>{
 if(e.origin!==location.origin||e.source!==parent)return
 if(e.data?.type==='profession-equipment'){
  const professionEquipment=e.data.equipment
  screenEl.querySelectorAll('.starter-items').forEach((list,i)=>{
   const items=professionEquipment[ids[i]]??[]
   renderStarterItems(list,items)
   screenEl.querySelectorAll('.equipment-frame.c'+i).forEach((frame,index)=>{
    frame.classList.toggle('unused',index>=items.length)
   })
  })
 }
 if(e.data?.type==='progress')$('#progressFill').setAttribute('width',432*Math.max(0,Math.min(1,e.data.value)))
 if(e.data?.type==='error'){caseRun?.abort();dialog.close();notify(e.data.message)}
})
const backgrounds=['assets/case1.webp','assets/case2.webp','assets/case3.webp',
 'assets/case4.webp','assets/case5.webp','assets/case6.webp']

let caseRun
async function startCase(){
 const run=caseRun=new AbortController()
 const still=matchMedia('(prefers-reduced-motion: reduce)').matches ||
  new URLSearchParams(location.search).get('motion')==='off'
 
 const art=$('#caseArt')
 const scenes=$('#scenes')
 const fill=$('#progressFill')
 const pool=backgrounds.slice()
 scenes.replaceChildren()
 for(let i=0;i<2;i++){
  const scene=document.createElementNS(art.namespaceURI,'image')
  scene.setAttribute('href',pool.splice(Math.floor(Math.random()*pool.length),1)[0])
  scene.setAttribute('y',199)
  scene.setAttribute('width',1920)
  scene.setAttribute('height',1088)
  scene.setAttribute('preserveAspectRatio','xMidYMid slice')
  scene.style.opacity=0
  scenes.append(scene)
 }
 dialog.className=still?'still':''
 
 art.style.opacity=1
 fill.setAttribute('width',0)
 dialog.showModal()
 dialog.oncancel=e=>e.preventDefault()
 const fade=(el,from,to)=>el.animate([{opacity:from},{opacity:to}],
  {duration:still?0:650,easing:'ease-in-out'}).finished
 await fade(dialog,0,1)
 if(run.signal.aborted)return
 if(!still)Array.from(scenes.children).forEach((el,i)=>el.animate([{opacity:0},{opacity:1}],{duration:1500,delay:(i+1)*9000,fill:'forwards'}))
}
window.onhashchange=route
layout()
route()
// Both screens reuse these URLs. Decode the art before the curtain reveals the cards.
const transitionArt=[...new Set([
 ...Array.from(screenEl.querySelectorAll('image'),image=>image.getAttribute('xlink:href')),
 ...['stage.jpg','counter.webp','back.webp','finish.webp','take.svg','field.svg','prompt.svg','look-title.svg','stripes.svg'].map(name=>'assets/'+name)
])].map(src=>{
 const image=new Image()
 image.src=src
 return image
})
const transitionArtReady=Promise.allSettled([
 ...transitionArt.map(image=>image.decode()),
 document.fonts.load('500 20px book'),
 document.fonts.load('48px sc'),
])
async function revealCards(){
 const curtain=$('#curtain')
 if(!stage.hidden){curtain.remove();return}
 await transitionArtReady
 await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
 if(stage.hidden && !matchMedia('(prefers-reduced-motion: reduce)').matches &&
    new URLSearchParams(location.search).get('motion')!=='off'){
  await curtain.animate([{opacity:1},{opacity:0}],{
   duration:600,easing:'ease-in-out',fill:'forwards'
  }).finished
 }
 curtain.remove()
}
revealCards()
$('#back').onclick=()=>{
 if(stage.hidden){
  window.top.location.href='/'
  return
 }
 history.replaceState(null,'',location.href.split('#')[0])
 route()
}
